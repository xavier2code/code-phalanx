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


test("API smoke：个人记忆——默认关闭、本人隔离、shared 需确认、共享项目只注入 shared", async () => {
  const { loadPersonalMemoryState } = await import("../../worker/src/memory");
  const alice = await newSession(app);
  const bob = await newSession(app);

  // 默认关闭；关闭时不能维护
  const initial = await app.inject({ method: "GET", url: "/api/settings/memory", headers: { cookie: alice.cookie } });
  assert.equal(initial.statusCode, 200, initial.body);
  assert.equal((initial.json() as { memory: { enabled: boolean } }).memory.enabled, false, "个人记忆默认关闭");
  const closedWrite = await app.inject({ method: "POST", url: "/api/settings/memory", payload: { content: "x" }, headers: { cookie: alice.cookie, origin: APP } });
  assert.equal(closedWrite.statusCode, 409);
  assert.equal((closedWrite.json() as { error: string }).error, "personal_memory_disabled");

  const enable = await app.inject({ method: "PATCH", url: "/api/settings/memory", payload: { enabled: true }, headers: { cookie: alice.cookie, origin: APP } });
  assert.equal(enable.statusCode, 200, enable.body);

  // 设为 shared 必须显式确认：否则 428
  const unconfirmed = await app.inject({ method: "POST", url: "/api/settings/memory", payload: { content: "回答用简体中文", scope: "shared" }, headers: { cookie: alice.cookie, origin: APP } });
  assert.equal(unconfirmed.statusCode, 428, `shared 未确认应 428, got ${unconfirmed.statusCode}`);
  assert.equal((unconfirmed.json() as { error: string }).error, "share_confirmation_required");

  const privateMem = await app.inject({ method: "POST", url: "/api/settings/memory", payload: { content: "我不喜欢深色模式", scope: "private" }, headers: { cookie: alice.cookie, origin: APP } });
  assert.equal(privateMem.statusCode, 201, privateMem.body);
  const privateId = (privateMem.json() as { memory: { id: string } }).memory.id;
  const sharedMem = await app.inject({ method: "POST", url: "/api/settings/memory", payload: { content: "回答用简体中文", scope: "shared", confirmShared: true }, headers: { cookie: alice.cookie, origin: APP } });
  assert.equal(sharedMem.statusCode, 201, sharedMem.body);

  // private → shared 是一次新的暴露，编辑时同样要确认
  const promoteUnconfirmed = await app.inject({ method: "PATCH", url: `/api/settings/memory/${privateId}`, payload: { scope: "shared" }, headers: { cookie: alice.cookie, origin: APP } });
  assert.equal(promoteUnconfirmed.statusCode, 428);
  // 已是 shared 的条目改正文不需要再确认
  const editShared = await app.inject({ method: "PATCH", url: `/api/settings/memory/${(sharedMem.json() as { memory: { id: string } }).memory.id}`, payload: { content: "回答统一用简体中文" }, headers: { cookie: alice.cookie, origin: APP } });
  assert.equal(editShared.statusCode, 200, editShared.body);

  // 本人隔离：bob 看不到、改不了、删不掉 alice 的记忆
  const bobList = await app.inject({ method: "GET", url: "/api/settings/memory", headers: { cookie: bob.cookie } });
  assert.deepEqual((bobList.json() as { memory: { memories: unknown[] } }).memory.memories, []);
  for (const [method, url] of [["PATCH", `/api/settings/memory/${privateId}`], ["DELETE", `/api/settings/memory/${privateId}`]] as const) {
    const res = await app.inject({ method, url, payload: method === "PATCH" ? { content: "篡改" } : undefined, headers: { cookie: bob.cookie, origin: APP } });
    assert.equal(res.statusCode, 404, `${method} 别人的记忆应 404, got ${res.statusCode}`);
  }
  const aliceStillHas = await app.inject({ method: "GET", url: "/api/settings/memory", headers: { cookie: alice.cookie } });
  assert.equal((aliceStillHas.json() as { memory: { memories: unknown[] } }).memory.memories.length, 2, "bob 的操作不得影响 alice 的数据");

  // ---- 隐私边界：作用域过滤（这是本功能的核心断言）----
  const ownProject = await createProject(app, alice); // alice 是 owner
  const bobProject = await createProject(app, bob);   // bob 是 owner
  await db.execute(sql`insert into project_members (project_id, user_id, role) values (${bobProject}, ${alice.userId}, 'editor')`);

  const inOwn = await loadPersonalMemoryState(alice.userId, ownProject);
  assert.equal(inOwn.enabled, true);
  assert.deepEqual(inOwn.entries.map((e) => e.scope).sort(), ["private", "shared"], "自己的项目：private 与 shared 都可用");

  const inShared = await loadPersonalMemoryState(alice.userId, bobProject);
  assert.deepEqual(inShared.entries.map((e) => e.scope), ["shared"], "参与别人的项目：只注入 shared");
  assert.equal(inShared.entries.some((e) => e.content.includes("深色模式")), false, "private 条目绝不能进入其他成员可见的项目");

  // bob 自己没开启：在他的项目里对 bob 返回 disabled
  const bobState = await loadPersonalMemoryState(bob.userId, bobProject);
  assert.equal(bobState.enabled, false);
  assert.deepEqual(bobState.entries, []);

  // 关闭后：即使有条目也返回空
  await app.inject({ method: "PATCH", url: "/api/settings/memory", payload: { enabled: false }, headers: { cookie: alice.cookie, origin: APP } });
  const afterDisable = await loadPersonalMemoryState(alice.userId, ownProject);
  assert.equal(afterDisable.enabled, false);
  assert.deepEqual(afterDisable.entries, [], "关闭后不读取任何条目");

  // 关闭状态下仍可删除（清理旧数据）
  const del = await app.inject({ method: "DELETE", url: `/api/settings/memory/${privateId}`, headers: { cookie: alice.cookie } });
  assert.equal(del.statusCode, 200);

  // DLP：含高危密钥的记忆拒绝
  await app.inject({ method: "PATCH", url: "/api/settings/memory", payload: { enabled: true }, headers: { cookie: alice.cookie, origin: APP } });
  const secret = await app.inject({ method: "POST", url: "/api/settings/memory", payload: { content: "key: sk-abcdefghijklmnopqrstuvwxyz0123456789" }, headers: { cookie: alice.cookie, origin: APP } });
  assert.equal(secret.statusCode, 400);
  assert.equal((secret.json() as { error: string }).error, "memory_contains_secret");

  // 未登录不可访问
  assert.equal((await app.inject({ method: "GET", url: "/api/settings/memory" })).statusCode, 401);
});
