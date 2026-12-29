import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { projectConversations } from "@phalanx/db/schema";
import { db } from "../src/db";
import { app, createProject, insertConversation, insertRun, newSession } from "./harness";

test("API smoke：会话分页、每会话最近 20 次 Run 与旧 Run 深链补带", async () => {
  const session = await newSession(app);
  const projectId = await createProject(app, session);
  const conversationId = await insertConversation(session, projectId, "长会话");
  const runIds: string[] = [];
  for (let i = 0; i < 25; i++) {
    runIds.push(await insertRun(session, projectId, `第 ${i + 1} 次运行`, "succeeded", conversationId));
  }

  const first = await app.inject({
    method: "GET",
    url: `/api/projects/${projectId}/conversations`,
    headers: { cookie: session.cookie },
  });
  assert.equal(first.statusCode, 200, first.body);
  const firstConversation = (first.json() as { conversations: Array<{ id: string; runCount: number; hasMoreRuns: boolean; runs: Array<{ id: string }> }> }).conversations[0]!;
  assert.equal(firstConversation.runCount, 25);
  assert.equal(firstConversation.runs.length, 20);
  assert.equal(firstConversation.hasMoreRuns, true);
  assert.equal(firstConversation.runs[0]!.id, runIds[5], "应跳过最旧的 5 次，只保留最近 20 次");
  assert.equal(firstConversation.runs.at(-1)!.id, runIds.at(-1));

  // 深链到最旧的 Run：即使不在最近 20 次也补上
  const deep = await app.inject({
    method: "GET",
    url: `/api/projects/${projectId}/conversations?includeConversation=${conversationId}&includeRun=${runIds[0]}`,
    headers: { cookie: session.cookie },
  });
  assert.equal(deep.statusCode, 200, deep.body);
  const deepConversation = (deep.json() as { conversations: Array<{ runs: Array<{ id: string }>; hasMoreRuns: boolean }> }).conversations[0]!;
  assert.equal(deepConversation.runs.some((run) => run.id === runIds[0]), true);
  assert.equal(deepConversation.hasMoreRuns, true);

  // 会话本身分页：limit=2 时还有更多，limit=3 时到底
  const second = await insertConversation(session, projectId, "Beta");
  const third = await insertConversation(session, projectId, "Gamma");
  await db.update(projectConversations).set({ updatedAt: new Date("2026-01-02T00:00:00Z") }).where(eq(projectConversations.id, second));
  await db.update(projectConversations).set({ updatedAt: new Date("2026-01-03T00:00:00Z") }).where(eq(projectConversations.id, third));
  const page = await app.inject({
    method: "GET",
    url: `/api/projects/${projectId}/conversations?limit=2`,
    headers: { cookie: session.cookie },
  });
  const pageBody = page.json() as { conversations: unknown[]; pagination: { total: number; hasMore: boolean } };
  assert.equal(pageBody.conversations.length, 2);
  assert.equal(pageBody.pagination.total, 3);
  assert.equal(pageBody.pagination.hasMore, true);
  const all = await app.inject({
    method: "GET",
    url: `/api/projects/${projectId}/conversations?limit=3`,
    headers: { cookie: session.cookie },
  });
  assert.equal((all.json() as { pagination: { hasMore: boolean } }).pagination.hasMore, false);

  // 搜索在服务端进行，不受当前页限制
  const filtered = await app.inject({
    method: "GET",
    url: `/api/projects/${projectId}/conversations?q=Beta&limit=1`,
    headers: { cookie: session.cookie },
  });
  const filteredBody = filtered.json() as { conversations: Array<{ name: string }>; pagination: { total: number } };
  assert.equal(filteredBody.pagination.total, 1);
  assert.deepEqual(filteredBody.conversations.map((conversation) => conversation.name), ["Beta"]);
});
