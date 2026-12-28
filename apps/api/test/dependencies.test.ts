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
import { dependencyRequests, runs, } from "@phalanx/db/schema";
import { db, } from "../src/db";
import { app, APP, newSession, createProject, insertConversation, insertRun, } from "./harness";


test("API smoke：依赖人工审批——允许、拒绝、Run 恢复与例外接口移除", async () => {
  const s = await newSession(app);
  await db.execute(sql`update users set role = 'admin' where id = ${s.userId}`);
  const projectId = await createProject(app, s);
  const conversationId = await insertConversation(s, projectId);
  const runId = await insertRun(s, projectId, "申请依赖", "waiting_approval", conversationId);
  const [request] = await db.insert(dependencyRequests).values({
    projectId, conversationId, runId, toolCallId: "call-admin", name: "lodash-es", version: "4.17.21", reason: "数据分组",
  }).returning();
  await db.update(runs).set({ resumeDependencyRequestId: request!.id }).where(sql`${runs.id} = ${runId}`);
  const allowed = await app.inject({
    method: "POST", url: `/api/dependency-requests/${request!.id}/decision`, payload: { decision: "allow" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(allowed.statusCode, 200, allowed.body);
  assert.equal((allowed.json() as { request: { status: string } }).request.status, "approved");
  const resumed = await app.inject({ method: "GET", url: `/api/runs/${runId}`, headers: { cookie: s.cookie } });
  assert.equal((resumed.json() as { run: { status: string; resumeDependencyRequestId: string } }).run.status, "queued");
  await app.inject({ method: "POST", url: `/api/runs/${runId}/cancel`, payload: {}, headers: { cookie: s.cookie, origin: APP } });

  const deniedRun = await insertRun(s, projectId, "拒绝依赖", "waiting_approval", conversationId);
  const [deniedRequest] = await db.insert(dependencyRequests).values({
    projectId, conversationId, runId: deniedRun, toolCallId: "call-deny", name: "moment", version: "2.30.1", reason: "日期处理",
  }).returning();
  const denied = await app.inject({
    method: "POST", url: `/api/dependency-requests/${deniedRequest!.id}/decision`, payload: { decision: "deny" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(denied.statusCode, 200, denied.body);
  assert.equal((denied.json() as { request: { status: string } }).request.status, "denied");
  await app.inject({ method: "POST", url: `/api/runs/${deniedRun}/cancel`, payload: {}, headers: { cookie: s.cookie, origin: APP } });

  const other = await newSession(app);
  await db.execute(sql`update users set role = 'member' where id = ${other.userId}`);
  const otherProject = await createProject(app, other);
  const otherConversation = await insertConversation(other, otherProject);
  const otherRun = await insertRun(other, otherProject, "非管理员申请", "waiting_approval", otherConversation);
  const [otherRequest] = await db.insert(dependencyRequests).values({
    projectId: otherProject, conversationId: otherConversation, runId: otherRun, toolCallId: "call-other", name: "dayjs", version: "1.11.13", reason: "日期格式化",
  }).returning();
  const legacyDecision = await app.inject({
    method: "POST", url: `/api/dependency-requests/${otherRequest!.id}/decision`, payload: { decision: "allow_whitelist" },
    headers: { cookie: other.cookie, origin: APP },
  });
  assert.equal(legacyDecision.statusCode, 400);
  const once = await app.inject({
    method: "POST", url: `/api/dependency-requests/${otherRequest!.id}/decision`, payload: { decision: "allow" },
    headers: { cookie: other.cookie, origin: APP },
  });
  assert.equal(once.statusCode, 200, once.body);
  await app.inject({ method: "POST", url: `/api/runs/${otherRun}/cancel`, payload: {}, headers: { cookie: other.cookie, origin: APP } });

  const removedEndpoint = await app.inject({
    method: "POST", url: "/api/admin/dependency-whitelist", payload: { name: "left-pad", version: "1.3.0" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(removedEndpoint.statusCode, 404);
});


test("API smoke：多生态依赖仓库——严格公开模式、私有凭据、项目绑定与 Worker 测试", async () => {
  const s = await newSession(app);
  await db.execute(sql`update users set role = 'admin' where id = ${s.userId}`);
  const projectId = await createProject(app, s);
  const strict = await app.inject({
    method: "POST", url: "/api/admin/dependency-repositories",
    payload: { ecosystem: "npm", name: "不严格公开源", baseUrl: "https://registry.example.org", repositoryKind: "public", trustMode: "allow_all" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(strict.statusCode, 400, strict.body);

  const created = await app.inject({
    method: "POST", url: "/api/admin/dependency-repositories",
    payload: { ecosystem: "maven", name: "公司 Nexus", baseUrl: "https://nexus.company.example/repository/maven-group/", repositoryKind: "private", trustMode: "source_only", networkCidrs: ["10.20.0.0/16"], namespaceRules: [] },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(created.statusCode, 201, created.body);
  const repository = (created.json() as { repository: { id: string; baseUrl: string } }).repository;
  assert.equal(repository.baseUrl, "https://nexus.company.example/repository/maven-group");
  const credential = await app.inject({
    method: "PUT", url: `/api/admin/dependency-repositories/${repository.id}/credentials`,
    payload: { authType: "basic", username: "builder", secret: "private-repository-secret", caBundle: "-----BEGIN CERTIFICATE-----\ntest\n-----END CERTIFICATE-----" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(credential.statusCode, 200, credential.body);
  assert.ok(!credential.body.includes("private-repository-secret"));

  const bound = await app.inject({
    method: "PUT", url: `/api/projects/${projectId}/dependency-repositories`, payload: { repositoryIds: [repository.id] },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(bound.statusCode, 200, bound.body);
  const bindings = await app.inject({ method: "GET", url: `/api/projects/${projectId}/dependency-repositories`, headers: { cookie: s.cookie } });
  assert.equal((bindings.json() as { repositories: Array<{ id: string; bound: boolean }> }).repositories.find((item) => item.id === repository.id)?.bound, true);

  const queued = await app.inject({ method: "POST", url: `/api/admin/dependency-repositories/${repository.id}/test`, payload: {}, headers: { cookie: s.cookie, origin: APP } });
  assert.equal(queued.statusCode, 202, queued.body);
  const task = (queued.json() as { test: { id: string } }).test;
  const status = await app.inject({ method: "GET", url: `/api/admin/dependency-repository-tests/${task.id}`, headers: { cookie: s.cookie } });
  assert.equal((status.json() as { test: { status: string } }).test.status, "queued");
  const removed = await app.inject({ method: "DELETE", url: `/api/admin/dependency-repositories/${repository.id}`, headers: { cookie: s.cookie } });
  assert.equal(removed.statusCode, 200, removed.body);
});
