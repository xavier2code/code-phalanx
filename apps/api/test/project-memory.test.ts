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
import { captureProjectMemorySuggestion } from "../../worker/src/memory";
import { db, } from "../src/db";
import { app, APP, newSession, createProject, insertRun, } from "./harness";


test("API smoke：项目记忆与 Agent 建议——确认后生效、关闭后不读取不更新", async () => {
  const s = await newSession(app);
  const projectId = await createProject(app, s);
  const created = await app.inject({
    method: "POST", url: `/api/projects/${projectId}/memory`, payload: { content: "所有业务日期使用北京时间。" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(created.statusCode, 201, created.body);

  const runId = await insertRun(s, projectId, "沉淀长期规则", "succeeded");
  await captureProjectMemorySuggestion(projectId, runId, "tool-memory-1", { content: "不要修改现有权限模型。", reason: "团队已确认。" });
  await captureProjectMemorySuggestion(projectId, runId, "tool-memory-1", { content: "不要修改现有权限模型。", reason: "重复事件" });
  const pendingRead = await app.inject({ method: "GET", url: `/api/projects/${projectId}/memory`, headers: { cookie: s.cookie } });
  const pending = (pendingRead.json() as { memory: { suggestions: Array<{ id: string; content: string; status: string }> } }).memory.suggestions.filter((x) => x.status === "pending");
  assert.equal(pending.length, 1, "同一工具事件重复回放只保存一次");

  const accepted = await app.inject({
    method: "POST", url: `/api/projects/${projectId}/memory/suggestions/${pending[0]!.id}/accept`,
    payload: { content: "未经团队确认，不要修改现有权限模型。" }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(accepted.statusCode, 200, accepted.body);
  assert.equal((accepted.json() as { memory: { source: string; content: string } }).memory.source, "agent");
  assert.equal((accepted.json() as { memory: { content: string } }).memory.content, "未经团队确认，不要修改现有权限模型。");

  await captureProjectMemorySuggestion(projectId, runId, "tool-memory-2", { content: "可以删除的建议。" });
  const beforeReject = await app.inject({ method: "GET", url: `/api/projects/${projectId}/memory`, headers: { cookie: s.cookie } });
  const second = (beforeReject.json() as { memory: { suggestions: Array<{ id: string; status: string }> } }).memory.suggestions.find((x) => x.status === "pending");
  const rejected = await app.inject({ method: "POST", url: `/api/projects/${projectId}/memory/suggestions/${second!.id}/reject`, payload: {}, headers: { cookie: s.cookie, origin: APP } });
  assert.equal(rejected.statusCode, 200, rejected.body);

  const viewer = await newSession(app);
  await db.execute(sql`insert into project_members (project_id, user_id, role) values (${projectId}, ${viewer.userId}, 'viewer')`);
  const viewerRead = await app.inject({ method: "GET", url: `/api/projects/${projectId}/memory`, headers: { cookie: viewer.cookie } });
  assert.equal(viewerRead.statusCode, 200);
  const viewerWrite = await app.inject({ method: "POST", url: `/api/projects/${projectId}/memory`, payload: { content: "越权" }, headers: { cookie: viewer.cookie, origin: APP } });
  assert.equal(viewerWrite.statusCode, 403);

  const disabled = await app.inject({ method: "PATCH", url: `/api/projects/${projectId}/memory`, payload: { enabled: false }, headers: { cookie: s.cookie, origin: APP } });
  assert.equal(disabled.statusCode, 200, disabled.body);
  const disabledWrite = await app.inject({ method: "POST", url: `/api/projects/${projectId}/memory`, payload: { content: "关闭后不应更新" }, headers: { cookie: s.cookie, origin: APP } });
  assert.equal(disabledWrite.statusCode, 409);
  assert.equal((disabledWrite.json() as { error: string }).error, "memory_disabled");
  await captureProjectMemorySuggestion(projectId, runId, "tool-memory-disabled", { content: "关闭后的 Agent 建议不应落库" });
  const disabledRows = await db.execute(sql`select count(*)::int as n from project_memory_suggestions where tool_call_id = 'tool-memory-disabled'`);
  assert.equal(disabledRows.rows[0]!.n, 0);

  const secret = await app.inject({ method: "POST", url: `/api/projects/${projectId}/memory`, payload: { content: "key: sk-abcdefghijklmnopqrstuvwxyz0123456789" }, headers: { cookie: s.cookie, origin: APP } });
  assert.equal(secret.statusCode, 409, "关闭状态优先返回 memory_disabled，不处理任何更新");
});
