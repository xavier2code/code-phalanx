/**
 * API 冒烟：真实 HTTP（app.inject）→ 真实 Postgres（跑完整迁移）。
 *
 *   pnpm --filter @phalanx/api test          # 需要本地/CI 的 Postgres（见 test/setup.mjs）
 *
 * 目的不是覆盖率，而是把「路由层 + SQL」这一层真正执行一遍：
 * 2026-12-21 的 runs 列表 500（sql 模板里 ${runs.id} 渲染成裸列名 → uuid = bigint）
 * 就是这一层没有测试才穿过 CI 的。
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { projects, } from "@phalanx/db/schema";
import { db, } from "../src/db";
import { app, APP, newSession, createProject, insertRun, namedCookie } from "./harness";


test("API smoke：分享链接与预览换证——密码 / 有效期 / 撤销 / 按天访问统计", async () => {
  const s = await newSession(app);
  const projectId = await createProject(app, s);
  const runId = await insertRun(s, projectId, "分享测试", "succeeded");
  await db.update(projects).set({ currentPreviewRunId: runId }).where(sql`${projects.id} = ${projectId}`);
  const rootPath = `/p/${projectId}/${runId}/`;

  // 平台入口必须登录，302 到预览域的一次性换证地址
  const anon = await app.inject({ method: "GET", url: `/api/projects/${projectId}/preview` });
  assert.equal(anon.statusCode, 401);
  const platform = await app.inject({
    method: "GET", url: `/api/projects/${projectId}/preview`, headers: { cookie: s.cookie },
  });
  assert.equal(platform.statusCode, 302, platform.body);
  const accessLocation = platform.headers.location as string;
  assert.ok(accessLocation.startsWith("https://preview.test/access/"), accessLocation);
  const accessPath = new URL(accessLocation).pathname;

  // 换证只能发生在预览域；成功后种独立 HttpOnly cookie，再跳回静态预览
  const wrongHost = await app.inject({ method: "GET", url: accessPath });
  assert.equal(wrongHost.statusCode, 404);
  const exchanged = await app.inject({ method: "GET", url: accessPath, headers: { host: "preview.test" } });
  assert.equal(exchanged.statusCode, 302, exchanged.body);
  assert.equal(exchanged.headers.location, rootPath);
  const memberCookie = namedCookie(exchanged, "phalanx_preview");

  // forward_auth：根文档与静态资源都放行；其它版本不能复用该 cookie
  for (const path of [rootPath, `${rootPath}assets/index.js`]) {
    const auth = await app.inject({ method: "GET", url: "/api/preview/auth", headers: { cookie: memberCookie, "x-original-uri": path } });
    assert.equal(auth.statusCode, 200, `${path}: ${auth.body}`);
  }
  const wrongVersion = await app.inject({
    method: "GET", url: "/api/preview/auth",
    headers: { cookie: memberCookie, "x-original-uri": `/p/${projectId}/${randomUUID()}/` },
  });
  assert.equal(wrongVersion.statusCode, 401);

  // 无密码分享：链接可再次从列表复制；访问换发 share cookie
  const created = await app.inject({
    method: "POST", url: `/api/projects/${projectId}/shares`, payload: { expiresInDays: 7 },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(created.statusCode, 201, created.body);
  const share = (created.json() as { share: { id: string; url: string } }).share;
  const token = new URL(share.url).pathname.split("/").pop()!;
  const listed = await app.inject({ method: "GET", url: `/api/projects/${projectId}/shares`, headers: { cookie: s.cookie } });
  assert.equal(listed.statusCode, 200);
  assert.equal((listed.json() as { shares: Array<{ url: string }> }).shares.find((x) => x.url === share.url)?.url, share.url);

  const opened = await app.inject({ method: "GET", url: `/s/${token}`, headers: { host: "preview.test" } });
  assert.equal(opened.statusCode, 302, opened.body);
  const shareCookie = namedCookie(opened, "phalanx_share");
  const sharedDoc = await app.inject({
    method: "GET", url: "/api/preview/auth", headers: { cookie: shareCookie, "x-original-uri": rootPath },
  });
  assert.equal(sharedDoc.statusCode, 200, sharedDoc.body);
  // 静态资源同样要鉴权，但不能把每个 JS/CSS 请求都算成一次访问
  const sharedAsset = await app.inject({
    method: "GET", url: "/api/preview/auth", headers: { cookie: shareCookie, "x-original-uri": `${rootPath}assets/index.js` },
  });
  assert.equal(sharedAsset.statusCode, 200);
  let shareRow = (await db.execute(sql`select visit_count from preview_shares where id = ${share.id}`)).rows[0] as { visit_count: number };
  assert.equal(Number(shareRow.visit_count), 1, "资源请求不计访问次数");
  await app.inject({ method: "GET", url: "/api/preview/auth", headers: { cookie: shareCookie, "x-original-uri": rootPath } });
  shareRow = (await db.execute(sql`select visit_count from preview_shares where id = ${share.id}`)).rows[0] as { visit_count: number };
  assert.equal(Number(shareRow.visit_count), 2);
  const visits = await app.inject({
    method: "GET", url: `/api/projects/${projectId}/shares/${share.id}/visits?days=30`, headers: { cookie: s.cookie },
  });
  assert.equal(visits.statusCode, 200);
  assert.equal((visits.json() as { visits: Array<{ visits: number }> }).visits.reduce((n, x) => n + Number(x.visits), 0), 2);

  // 数字密码：错误密码 401，正确密码换 cookie；密码不进 token / 列表
  const protectedCreate = await app.inject({
    method: "POST", url: `/api/projects/${projectId}/shares`, payload: { expiresInDays: 1, password: "1234" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(protectedCreate.statusCode, 201, protectedCreate.body);
  const protectedShare = (protectedCreate.json() as { share: { id: string; url: string; hasPassword: boolean } }).share;
  assert.equal(protectedShare.hasPassword, true);
  assert.ok(!protectedShare.url.includes("1234"));
  const protectedToken = new URL(protectedShare.url).pathname.split("/").pop()!;
  const passwordGate = await app.inject({ method: "GET", url: `/s/${protectedToken}`, headers: { host: "preview.test" } });
  assert.equal(passwordGate.statusCode, 200);
  assert.match(passwordGate.body, /这个演示受密码保护/);
  const wrongPassword = await app.inject({
    method: "POST", url: `/s/${protectedToken}/unlock`, payload: "password=0000",
    headers: { host: "preview.test", "content-type": "application/x-www-form-urlencoded" },
  });
  assert.equal(wrongPassword.statusCode, 401, wrongPassword.body);
  const unlocked = await app.inject({
    method: "POST", url: `/s/${protectedToken}/unlock`, payload: "password=1234",
    headers: { host: "preview.test", "content-type": "application/x-www-form-urlencoded" },
  });
  assert.equal(unlocked.statusCode, 302, unlocked.body);
  const protectedCookie = namedCookie(unlocked, "phalanx_share");

  // 撤销立即生效，即使访客手里已有 cookie
  const revoked = await app.inject({
    method: "POST", url: `/api/projects/${projectId}/shares/${share.id}/revoke`, payload: {},
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(revoked.statusCode, 200, revoked.body);
  const afterRevoke = await app.inject({
    method: "GET", url: "/api/preview/auth", headers: { cookie: shareCookie, "x-original-uri": rootPath },
  });
  assert.equal(afterRevoke.statusCode, 401);
  const revokedPage = await app.inject({ method: "GET", url: `/s/${token}`, headers: { host: "preview.test" } });
  assert.equal(revokedPage.statusCode, 404);

  // 过期同样立即生效，入口返回 410
  await db.execute(sql`update preview_shares set expires_at = now() - interval '1 second' where id = ${protectedShare.id}`);
  const expiredPage = await app.inject({ method: "GET", url: `/s/${protectedToken}`, headers: { host: "preview.test" } });
  assert.equal(expiredPage.statusCode, 410);
  const afterExpiry = await app.inject({
    method: "GET", url: "/api/preview/auth", headers: { cookie: protectedCookie, "x-original-uri": rootPath },
  });
  assert.equal(afterExpiry.statusCode, 401);
});
