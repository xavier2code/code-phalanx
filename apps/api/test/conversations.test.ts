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
import { projectConversations, providerCredentials, runs, sessionOperations } from "@phalanx/db/schema";
import { encryptSecret } from "@phalanx/shared/crypto";
import { claimNextRun, claimNextSessionOperation } from "../../worker/src/claim";
import { RunSessionTracker, sessionIdForRunStart } from "../../worker/src/run-session";
import type { PiRpc } from "../../worker/src/rpc";
import type { RunRow } from "../../worker/src/workspace";
import { db, } from "../src/db";
import { app, APP, newSession, createProject, insertConversation, insertRun, } from "./harness";


test("API smoke：我的会话——用户隔离、会话级多次派生、重命名与软删除", async () => {
  const s = await newSession(app);
  const projectId = await createProject(app, s);
  const conversationId = await insertConversation(s, projectId, "来源会话");
  const sourceSessionId = randomUUID();
  await db.update(projectConversations)
    .set({ agentSessionId: sourceSessionId, currentEntryId: "entry-source" })
    .where(sql`${projectConversations.id} = ${conversationId}`);
  const runId = await insertRun(s, projectId, "查看运行详情", "succeeded", conversationId);

  const derive = async (sourceId = conversationId, cookie = s.cookie) => app.inject({
    method: "POST", url: `/api/conversations/${sourceId}/derive`, payload: {},
    headers: { cookie, origin: APP },
  });
  const first = await derive();
  const second = await derive();
  assert.equal(first.statusCode, 201, first.body);
  assert.equal(second.statusCode, 201, second.body);
  const firstConversation = (first.json() as { conversation: {
    id: string;
    derivedFromConversationId: string;
    derivedFromSessionId: string;
    derivedFromEntryId: string;
    agentSessionId: string | null;
  } }).conversation;
  const secondConversation = (second.json() as { conversation: { id: string } }).conversation;
  assert.equal(firstConversation.derivedFromConversationId, conversationId);
  assert.equal(firstConversation.derivedFromSessionId, sourceSessionId);
  assert.equal(firstConversation.derivedFromEntryId, "entry-source");
  assert.equal(firstConversation.agentSessionId, null, "派生 Session 在首次 Worker clone 时才初始化");

  // 来源之后续跑或 reset，不得改写已经固定的派生快照。
  await db.update(projectConversations)
    .set({ agentSessionId: randomUUID(), currentEntryId: "entry-new" })
    .where(sql`${projectConversations.id} = ${conversationId}`);
  const [firstSnapshot] = await db.select({
    sessionId: projectConversations.derivedFromSessionId,
    entryId: projectConversations.derivedFromEntryId,
  }).from(projectConversations).where(sql`${projectConversations.id} = ${firstConversation.id}`);
  assert.deepEqual(firstSnapshot, { sessionId: sourceSessionId, entryId: "entry-source" });

  const emptyConversationId = await insertConversation(s, projectId, "空会话");
  assert.equal((await derive(emptyConversationId)).statusCode, 409);
  const activeRunId = await insertRun(s, projectId, "进行中的任务", "queued", conversationId);
  assert.equal((await derive()).statusCode, 409);
  await db.update(runs).set({ status: "canceled" }).where(sql`${runs.id} = ${activeRunId}`);
  const [operation] = await db.insert(sessionOperations).values({
    projectId, conversationId, userId: s.userId, kind: "reset",
  }).returning({ id: sessionOperations.id });
  assert.equal((await derive()).statusCode, 409);
  await db.update(sessionOperations).set({ status: "failed" }).where(sql`${sessionOperations.id} = ${operation!.id}`);

  const removedOldRoute = await app.inject({
    method: "POST", url: `/api/runs/${runId}/derive`, payload: {}, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(removedOldRoute.statusCode, 404);

  const renamed = await app.inject({
    method: "PATCH", url: `/api/conversations/${firstConversation.id}`, payload: { name: "方案 B" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(renamed.statusCode, 200, renamed.body);
  assert.equal((renamed.json() as { conversation: { name: string } }).conversation.name, "方案 B");

  const listed = await app.inject({ method: "GET", url: `/api/projects/${projectId}/conversations`, headers: { cookie: s.cookie } });
  const owned = (listed.json() as { conversations: Array<{ id: string; name: string; derivedFromConversationId: string | null }> }).conversations;
  assert.equal(owned.filter((item) => item.derivedFromConversationId === conversationId).length, 2);
  assert.ok(owned.some((item) => item.id === firstConversation.id && item.name === "方案 B"));

  const other = await newSession(app);
  await db.execute(sql`insert into project_members (project_id, user_id, role) values (${projectId}, ${other.userId}, 'editor')`);
  const otherList = await app.inject({ method: "GET", url: `/api/projects/${projectId}/conversations`, headers: { cookie: other.cookie } });
  assert.deepEqual((otherList.json() as { conversations: unknown[] }).conversations, []);
  const otherDetails = await app.inject({ method: "GET", url: `/api/runs/${runId}/details`, headers: { cookie: other.cookie } });
  assert.equal(otherDetails.statusCode, 404);
  assert.equal((await derive(conversationId, other.cookie)).statusCode, 404);

  const removed = await app.inject({ method: "DELETE", url: `/api/conversations/${secondConversation.id}`, headers: { cookie: s.cookie } });
  assert.equal(removed.statusCode, 200, removed.body);
  const afterDelete = await app.inject({ method: "GET", url: `/api/projects/${projectId}/conversations`, headers: { cookie: s.cookie } });
  const remaining = (afterDelete.json() as { conversations: Array<{ id: string }> }).conversations;
  assert.ok(!remaining.some((item) => item.id === secondConversation.id));
  assert.ok(remaining.some((item) => item.id === firstConversation.id), "删除一个派生会话不影响其他派生会话");
});


test("Worker 会话派生：固定来源快照，普通会话不 clone，失败不初始化", async () => {
  const s = await newSession(app);
  const projectId = await createProject(app, s);
  const sourceId = await insertConversation(s, projectId, "Worker 来源会话");
  const sourceSessionId = randomUUID();
  await db.update(projectConversations)
    .set({ agentSessionId: sourceSessionId, currentEntryId: "entry-fixed" })
    .where(sql`${projectConversations.id} = ${sourceId}`);

  const deriveTarget = async () => {
    const response = await app.inject({
      method: "POST", url: `/api/conversations/${sourceId}/derive`, payload: {},
      headers: { cookie: s.cookie, origin: APP },
    });
    assert.equal(response.statusCode, 201, response.body);
    return (response.json() as { conversation: { id: string } }).conversation.id;
  };
  const targetId = await deriveTarget();
  const failedTargetId = await deriveTarget();
  const targetRunId = await insertRun(s, projectId, "派生首次任务", "failed", targetId);
  const failedTargetRunId = await insertRun(s, projectId, "clone 失败任务", "failed", failedTargetId);
  const makeRun = (id: string, conversationId: string): RunRow => ({
    id, projectId, userId: s.userId, conversationId, prompt: "测试派生初始化", materialIds: [],
    agentSessionId: null, executionSeq: 0, resumeDependencyRequestId: null, initialOutputHash: null,
    provider: "custom", model: "smoke-model", thinkingLevel: null, credentialId: null,
  });
  const targetRun = makeRun(targetRunId, targetId);
  assert.equal(await sessionIdForRunStart(targetRun), sourceSessionId);

  // 派生后来源 reset 并软删除，目标仍必须使用点击派生时保存的 Session / Entry。
  await db.update(projectConversations)
    .set({ agentSessionId: randomUUID(), currentEntryId: "entry-after-reset", deletedAt: new Date() })
    .where(sql`${projectConversations.id} = ${sourceId}`);
  assert.equal(await sessionIdForRunStart(targetRun), sourceSessionId);

  const clonedSessionId = randomUUID();
  const navigated: string[] = [];
  let cloneCount = 0;
  const rpc = {
    navigateTree: async (entryId: string) => { navigated.push(entryId); },
    clone: async () => { cloneCount += 1; return { success: true }; },
    getSessionStats: async () => ({ success: true, data: { sessionId: clonedSessionId } }),
    getEntries: async () => ({ entries: [], leafId: "entry-fixed" }),
  } as unknown as PiRpc;
  await new RunSessionTracker(targetRun, rpc).initialize();
  assert.deepEqual(navigated, ["entry-fixed"]);
  assert.equal(cloneCount, 1);
  assert.equal(targetRun.agentSessionId, clonedSessionId);
  const [initialized] = await db.select({
    sessionId: projectConversations.agentSessionId,
    entryId: projectConversations.currentEntryId,
  }).from(projectConversations).where(sql`${projectConversations.id} = ${targetId}`);
  assert.deepEqual(initialized, { sessionId: clonedSessionId, entryId: "entry-fixed" });
  const [initializedRun] = await db.select({ sessionId: runs.agentSessionId })
    .from(runs).where(sql`${runs.id} = ${targetRunId}`);
  assert.equal(initializedRun?.sessionId, clonedSessionId);

  const failedRpc = {
    navigateTree: async () => {},
    clone: async () => ({ success: false, error: "clone failed" }),
  } as unknown as PiRpc;
  await assert.rejects(
    () => new RunSessionTracker(makeRun(failedTargetRunId, failedTargetId), failedRpc).initialize(),
    /clone failed/,
  );
  const [failedTarget] = await db.select({
    sessionId: projectConversations.agentSessionId,
    entryId: projectConversations.currentEntryId,
  }).from(projectConversations).where(sql`${projectConversations.id} = ${failedTargetId}`);
  assert.deepEqual(failedTarget, { sessionId: null, entryId: null });

  const normalId = await insertConversation(s, projectId, "普通会话");
  await db.update(projectConversations).set({ currentEntryId: "entry-normal" })
    .where(sql`${projectConversations.id} = ${normalId}`);
  const normalRunId = await insertRun(s, projectId, "普通任务", "failed", normalId);
  const [normalConversation] = await db.select({ sessionId: projectConversations.agentSessionId })
    .from(projectConversations).where(sql`${projectConversations.id} = ${normalId}`);
  let normalCloneCalled = false;
  const normalRpc = {
    navigateTree: async () => {},
    clone: async () => { normalCloneCalled = true; return { success: true }; },
    getEntries: async () => ({ entries: [], leafId: "entry-normal" }),
  } as unknown as PiRpc;
  const normalRun = { ...makeRun(normalRunId, normalId), agentSessionId: normalConversation!.sessionId };
  await new RunSessionTracker(normalRun, normalRpc).initialize();
  assert.equal(normalCloneCalled, false);
});


test("API smoke：会话操作入队、默认 Key 快照、阻止生成与状态查询", async () => {
  const s = await newSession(app);
  const projectId = await createProject(app, s);
  const conversationId = await insertConversation(s, projectId);
  // 没有默认 Key 时不能整理：压缩需要真实模型生成摘要
  const noKey = await app.inject({
    method: "POST", url: `/api/conversations/${conversationId}/session/compact`, payload: {}, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(noKey.statusCode, 400);

  await db.insert(providerCredentials).values({
    userId: s.userId, provider: "custom", baseUrl: "https://models.invalid", apiKind: "openai-completions",
    apiKeyEnc: encryptSecret("fake-session-key", "0".repeat(64)), keyLast4: "-key",
    defaultModel: "session-test-model", isDefault: true,
  });
  const compact = await app.inject({
    method: "POST", url: `/api/conversations/${conversationId}/session/compact`,
    payload: { customInstructions: "保留页面结构" }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(compact.statusCode, 201, compact.body);
  const operation = (compact.json() as { operation: { id: string; provider: string; model: string } }).operation;
  assert.equal(operation.provider, "custom");
  assert.equal(operation.model, "session-test-model");

  const second = await app.inject({
    method: "POST", url: `/api/conversations/${conversationId}/session/reset`, payload: {}, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(second.statusCode, 409);
  assert.equal((second.json() as { error: string }).error, "session_operation_active");

  const generate = await app.inject({
    method: "POST", url: `/api/conversations/${conversationId}/runs`, payload: { prompt: "会话操作期间不应生成" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(generate.statusCode, 409);
  assert.equal((generate.json() as { error: string }).error, "session_operation_active");

  const stats = { sessionId: crypto.randomUUID(), userMessages: 2, assistantMessages: 2, toolCalls: 3, totalMessages: 4,
    tokens: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, total: 120 }, cost: 0.01,
    contextUsage: { tokens: 80, contextWindow: 128000, percent: 0.1 } };
  await db.execute(sql`update project_conversations set session_stats = ${JSON.stringify(stats)}::jsonb, session_stats_updated_at = now() where id = ${conversationId}`);
  const read = await app.inject({ method: "GET", url: `/api/conversations/${conversationId}/session`, headers: { cookie: s.cookie } });
  assert.equal(read.statusCode, 200, read.body);
  const body = read.json() as { session: { stats: { totalMessages: number }; operations: Array<{ id: string; status: string }> } };
  assert.equal(body.session.stats.totalMessages, 4);
  assert.equal(body.session.operations[0]?.id, operation.id);
  assert.equal(body.session.operations[0]?.status, "queued");
  // 不遗留 queued 操作，避免影响下一个全局 FIFO 队列契约用例
  await db.execute(sql`update session_operations set status = 'succeeded', finished_at = now() where id = ${operation.id}`);
});


test("队列契约：生成与 session 操作同时排队不死锁，执行中严格互斥", async () => {
  // claim 是全局 FIFO：先把其它冒烟用例故意留下的 queued 数据终结，隔离本用例
  await db.execute(sql`update runs set status = 'canceled', finished_at = now() where status in ('queued', 'preparing', 'running', 'publishing')`);
  await db.execute(sql`update session_operations set status = 'failed', finished_at = now() where status in ('queued', 'running')`);
  const s = await newSession(app);
  const projectId = await createProject(app, s);
  const queueConversationId = await insertConversation(s, projectId);
  const firstRun = await insertRun(s, projectId, "先排队的生成", "queued", queueConversationId);
  const [op] = await db.insert(sessionOperations).values({ projectId, conversationId: queueConversationId, userId: s.userId, kind: "compact" }).returning({ id: sessionOperations.id });

  // 会话操作等待已排队生成；生成不被 queued 操作反向卡住
  assert.equal(await claimNextSessionOperation(), null);
  const claimedRun = await claimNextRun("smoke-worker");
  assert.equal(claimedRun?.id, firstRun);
  assert.equal(await claimNextSessionOperation(), null, "生成执行中不能整理同一会话");

  await db.execute(sql`update runs set status = 'succeeded', finished_at = now() where id = ${firstRun}`);
  const claimedOp = await claimNextSessionOperation();
  assert.equal(claimedOp?.id, op!.id);

  const secondRun = await insertRun(s, projectId, "会话操作执行中的生成", "queued", queueConversationId);
  assert.equal(await claimNextRun("smoke-worker"), null, "session 操作执行中不能抢占同项目生成");
  await db.execute(sql`update session_operations set status = 'succeeded', finished_at = now() where id = ${op!.id}`);
  assert.equal((await claimNextRun("smoke-worker"))?.id, secondRun);
  await db.execute(sql`update runs set status = 'succeeded', finished_at = now() where id = ${secondRun}`);
});


test("API smoke：手动会话整理的 token / 费用并入管理页用量统计", async () => {
  const s = await newSession(app);
  await db.execute(sql`update users set role = 'admin' where id = ${s.userId}`);
  const projectId = await createProject(app, s);
  const conversationId = await insertConversation(s, projectId);
  await db.insert(sessionOperations).values({
    projectId, conversationId, userId: s.userId, kind: "compact", status: "succeeded",
    inputTokens: 1000, outputTokens: 200, cacheReadTokens: 30, cacheWriteTokens: 40,
    costUsd: "0.250000", finishedAt: new Date(),
  });
  const res = await app.inject({ method: "GET", url: "/api/admin/usage?days=1", headers: { cookie: s.cookie } });
  assert.equal(res.statusCode, 200, res.body);
  const usage = res.json() as {
    summary: { totalTokens: number; costUsd: number };
    byUser: Array<{ userId: string; runs: number; inputTokens: number; outputTokens: number; costUsd: number }>;
    byDay: Array<{ costUsd: number }>;
  };
  const row = usage.byUser.find((r) => r.userId === s.userId);
  assert.equal(row?.runs, 0, "会话操作不计作生成次数");
  assert.equal(row?.inputTokens, 1000);
  assert.equal(row?.outputTokens, 200);
  assert.equal(row?.costUsd, 0.25);
  assert.ok(usage.summary.totalTokens >= 1270);
  assert.ok(usage.summary.costUsd >= 0.25);
  assert.ok(usage.byDay.some((d) => d.costUsd >= 0.25));
});
