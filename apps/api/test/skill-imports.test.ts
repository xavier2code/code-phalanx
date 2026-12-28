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
import { app, APP, newSession, createProject, } from "./harness";


test("API smoke：仓库技能导入——来源校验、权限、发现 / 安装队列与任务可见性", async () => {
  const admin = await newSession(app);
  await db.execute(sql`update users set role = 'admin' where id = ${admin.userId}`);
  const member = await newSession(app);

  const memberPlatform = await app.inject({
    method: "POST", url: "/api/skills/imports/discover",
    payload: { scope: "platform", sourceUrl: "vercel-labs/skills" },
    headers: { cookie: member.cookie, origin: APP },
  });
  assert.equal(memberPlatform.statusCode, 403);

  for (const bad of ["file:///tmp/skills", "git@github.com:vercel-labs/skills.git", "https://github.com/vercel/skills?access_token=secret", "https://evil.example/skills"]) {
    const res = await app.inject({
      method: "POST", url: "/api/skills/imports/discover",
      payload: { scope: "platform", sourceUrl: bad }, headers: { cookie: admin.cookie, origin: APP },
    });
    assert.equal(res.statusCode, 400, `${bad}: ${res.body}`);
    assert.equal((res.json() as { error: string }).error, "invalid_skill_source");
  }

  const discovered = await app.inject({
    method: "POST", url: "/api/skills/imports/discover",
    payload: { scope: "platform", sourceUrl: "vercel-labs/skills" }, headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(discovered.statusCode, 202, discovered.body);
  const discoveryJob = (discovered.json() as { import: { id: string; kind: string; sourceUrl: string; status: string } }).import;
  assert.equal(discoveryJob.kind, "discover");
  assert.equal(discoveryJob.status, "queued");
  assert.equal(discoveryJob.sourceUrl, "https://github.com/vercel-labs/skills");

  const installed = await app.inject({
    method: "POST", url: "/api/skills/imports",
    payload: { scope: "platform", sourceUrl: "https://github.com/vercel-labs/skills", skillName: "find-skills" },
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(installed.statusCode, 202, installed.body);
  const installJob = (installed.json() as { import: { id: string; kind: string; skillName: string } }).import;
  assert.equal(installJob.kind, "install");
  assert.equal(installJob.skillName, "find-skills");

  const read = await app.inject({ method: "GET", url: `/api/skills/imports/${discoveryJob.id}`, headers: { cookie: member.cookie } });
  assert.equal(read.statusCode, 200, read.body);

  const projectId = await createProject(app, member);
  const projectImport = await app.inject({
    method: "POST", url: "/api/skills/imports",
    payload: { scope: "project", projectId, sourceUrl: "vercel-labs/skills", skillName: "find-skills" },
    headers: { cookie: member.cookie, origin: APP },
  });
  assert.equal(projectImport.statusCode, 202, projectImport.body);
  const outsider = await newSession(app);
  const hidden = await app.inject({ method: "GET", url: `/api/skills/imports/${(projectImport.json() as any).import.id}`, headers: { cookie: outsider.cookie } });
  assert.equal(hidden.statusCode, 404, "非项目成员不得读取项目导入任务");
});
