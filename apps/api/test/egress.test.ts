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
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { db, } from "../src/db";
import { app, APP, newSession, } from "./harness";


test("API smoke：出站白名单——默认关闭、仅管理员可改、域名校验与待同步信号", async () => {
  const member = await newSession(app);

  // 默认关闭；任意登录用户可读
  const initial = await app.inject({ method: "GET", url: "/api/settings/egress", headers: { cookie: member.cookie } });
  assert.equal(initial.statusCode, 200, initial.body);
  const initialState = (initial.json() as { egress: { enabled: boolean; builtinHosts: string[]; customHosts: string[] } }).egress;
  assert.equal(initialState.enabled, false, "出站白名单默认关闭");
  assert.ok(initialState.builtinHosts.includes("api.openai.com") && initialState.builtinHosts.includes("github.com"));
  assert.deepEqual(initialState.customHosts, []);

  const anon = await app.inject({ method: "GET", url: "/api/settings/egress" });
  assert.equal(anon.statusCode, 401);
  const memberWrite = await app.inject({ method: "PATCH", url: "/api/admin/settings/egress", payload: { enabled: true }, headers: { cookie: member.cookie, origin: APP } });
  assert.equal(memberWrite.statusCode, 403);

  const admin = await newSession(app);
  await db.execute(sql`update users set role = 'admin' where id = ${admin.userId}`);

  for (const bad of ["https://api.openai.com", "host:8443", "*.example.com", "localhost", "999.1.1.1", "10.0.0.0/33"]) {
    const res = await app.inject({ method: "PATCH", url: "/api/admin/settings/egress", payload: { hosts: [bad] }, headers: { cookie: admin.cookie, origin: APP } });
    assert.equal(res.statusCode, 400, `${bad}: ${res.body}`);
    assert.equal((res.json() as { error: string }).error, "invalid_egress_host");
  }
  const dup = await app.inject({ method: "PATCH", url: "/api/admin/settings/egress", payload: { hosts: ["a.example.com", "A.example.com."] }, headers: { cookie: admin.cookie, origin: APP } });
  assert.equal(dup.statusCode, 400, "规范化后重名应拒绝");

  const saved = await app.inject({
    method: "PATCH", url: "/api/admin/settings/egress",
    payload: { enabled: true, hosts: ["Models.Internal.Example.com", "10.0.0.0/8"] },
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual((saved.json() as { egress: { enabled: boolean; customHosts: string[] } }).egress.customHosts, ["models.internal.example.com", "10.0.0.0/8"], "规范化大小写与末尾点");

  // 保存即把 synced_at 置空，worker 空闲 tick 据此立即应用
  const signal = await db.execute(sql`select synced_at from egress_allowlist_state where id = 1`);
  assert.equal(signal.rows.length, 1);
  assert.equal(signal.rows[0]!.synced_at, null);

  const readBack = await app.inject({ method: "GET", url: "/api/settings/egress", headers: { cookie: member.cookie } });
  const after = (readBack.json() as { egress: { enabled: boolean; customHosts: string[]; syncedAt: string | null } }).egress;
  assert.equal(after.enabled, true);
  assert.equal(after.syncedAt, null, "尚未同步时前端据此显示「等待应用」");

  // 只改开关不丢域名列表
  const toggleOff = await app.inject({ method: "PATCH", url: "/api/admin/settings/egress", payload: { enabled: false }, headers: { cookie: admin.cookie, origin: APP } });
  assert.deepEqual((toggleOff.json() as { egress: { enabled: boolean; customHosts: string[] } }).egress.customHosts, ["models.internal.example.com", "10.0.0.0/8"]);

  // 还原，避免影响其它用例
  await db.execute(sql`update platform_settings set egress_allowlist_enabled = false, egress_allowlist = '[]'::jsonb where id = 1`);
});
