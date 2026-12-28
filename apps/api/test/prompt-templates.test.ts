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
import { promptTemplates, } from "@phalanx/db/schema";
import { db, } from "../src/db";
import { app, APP, newSession, createProject, } from "./harness";


test("API smoke：项目提示词模板 CRUD、权限与重名约束", async () => {
  const s = await newSession(app);
  const projectId = await createProject(app, s);
  const created = await app.inject({
    method: "POST", url: `/api/projects/${projectId}/prompt-templates`,
    payload: { name: "零售方案", prompt: "基于材料制作连锁零售客户方案演示" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(created.statusCode, 201, created.body);
  const template = (created.json() as { template: { id: string; name: string } }).template;

  const duplicate = await app.inject({
    method: "POST", url: `/api/projects/${projectId}/prompt-templates`,
    payload: { name: "零售方案", prompt: "另一个版本" }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(duplicate.statusCode, 409);
  assert.equal((duplicate.json() as { error: string }).error, "template_name_exists");

  const viewer = await newSession(app);
  await db.insert(promptTemplates).values({ projectId, name: "第二个模板", prompt: "内容", createdBy: s.userId });
  await db.execute(sql`insert into project_members (project_id, user_id, role) values (${projectId}, ${viewer.userId}, 'viewer')`);
  const viewerRead = await app.inject({ method: "GET", url: `/api/projects/${projectId}/prompt-templates`, headers: { cookie: viewer.cookie } });
  assert.equal(viewerRead.statusCode, 200);
  assert.equal((viewerRead.json() as { templates: unknown[] }).templates.length, 2);
  const viewerWrite = await app.inject({
    method: "POST", url: `/api/projects/${projectId}/prompt-templates`, payload: { name: "越权", prompt: "x" },
    headers: { cookie: viewer.cookie, origin: APP },
  });
  assert.equal(viewerWrite.statusCode, 403);

  const patched = await app.inject({
    method: "PATCH", url: `/api/projects/${projectId}/prompt-templates/${template.id}`,
    payload: { name: "零售方案 v2", prompt: "更新后的提示词" }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(patched.statusCode, 200, patched.body);
  const removed = await app.inject({
    method: "DELETE", url: `/api/projects/${projectId}/prompt-templates/${template.id}`, headers: { cookie: s.cookie },
  });
  assert.equal(removed.statusCode, 200);
});
