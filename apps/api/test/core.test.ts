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
import type { SystemResources } from "../src/lib/system-resources";
import { app, APP, newSession, createProject, insertRun, insertCompactionEvent, listRuns, } from "./harness";


test("API smoke：健康检查 → 邀请注册 → 登录 → 建项目 → 查 runs（含 compacted 子查询）", async () => {

  // 0. 健康检查
  const health = await app.inject({ method: "GET", url: "/api/health" });
  assert.equal(health.statusCode, 200);
  assert.deepEqual(health.json(), { ok: true });

  // 1. 注册 + 登录
  const s = await newSession(app);
  assert.ok(s.cookie && s.userId);

  // 2. 鉴权：不带 cookie 不得访问受保护路由
  const anon = await app.inject({ method: "GET", url: "/api/projects" });
  assert.equal(anon.statusCode, 401, `未登录应 401, got ${anon.statusCode}`);

  // 3. 建项目
  const projectId = await createProject(app, s);

  // 4. 查 runs —— 这条查询就是 2026-12-21 线上 500 的那条（含 compacted 子查询）。
  //    事故根因：sql 模板里 ${runs.id} 渲染成裸 "id"，在子查询里被解析为
  //    run_events.id（bigint）→ uuid = bigint。这条用例把修复钉死。
  assert.deepEqual(await listRuns(app, s, projectId), []);

  // 4b. 存在未中止的 compaction end 事件 → compacted=true（走真实 SQL）
  const compactedRun = await insertRun(s, projectId, "整理过历史的运行", "succeeded");
  await insertCompactionEvent(compactedRun, 1, { state: "start", reason: "threshold" });
  await insertCompactionEvent(compactedRun, 2, {
    state: "end",
    reason: "threshold",
    aborted: false,
    tokensBefore: 120000,
    estimatedTokensAfter: 30000,
  });
  // 4c. 被中止的压缩不算
  const abortedRun = await insertRun(s, projectId, "被中止的运行", "canceled");
  await insertCompactionEvent(abortedRun, 1, { state: "end", aborted: true });
  // 4d. 完全没压缩过
  const plainRun = await insertRun(s, projectId, "普通运行", "succeeded");

  const byId = new Map((await listRuns(app, s, projectId)).map((r) => [r.id, r.compacted]));
  assert.equal(byId.get(compactedRun), true, "未中止的 compaction end → compacted=true");
  assert.equal(byId.get(abortedRun), false, "aborted=true 的 compaction 不应标记为整理过历史");
  assert.equal(byId.get(plainRun), false, "没有 compaction 事件 → compacted=false");

  // 5. 其它核心 GET 路由都要 200
  for (const path of [
    `/api/projects/${projectId}/materials`,
    `/api/projects/${projectId}/conversations`,
    "/api/settings/providers",
    "/api/settings/credentials",
    "/api/projects",
  ]) {
    const r = await app.inject({ method: "GET", url: path, headers: { cookie: s.cookie } });
    assert.equal(r.statusCode, 200, `GET ${path} → ${r.statusCode}: ${r.body}`);
  }

  // 6. 模型列表：假 Key 打不通供应商，内置目录兜底应 200，且不得回显 Key
  const models = await app.inject({
    method: "POST",
    url: "/api/settings/models",
    payload: { provider: "minimax-cn", apiKey: "sk-fake-key-0000000000" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(models.statusCode, 200, `models ${models.statusCode}: ${models.body}`);
  const mj = models.json() as { models: string[]; source: string };
  assert.ok(mj.models.length > 0 && mj.source === "catalog", `应回退内置目录: ${JSON.stringify(mj)}`);
  assert.ok(!models.body.includes("sk-fake-key"), "响应不得回显 API Key");
});


test("API smoke：member 访问管理接口被拒绝（403 forbidden）", async () => {
  const s = await newSession(app);
  assert.equal(s.role, "member", "非首个注册用户应为 member");
  for (const path of [
    "/api/admin/invites",
    "/api/admin/users",
    "/api/admin/usage?days=7",
    "/api/admin/resources",
  ]) {
    const r = await app.inject({ method: "GET", url: path, headers: { cookie: s.cookie } });
    assert.equal(r.statusCode, 403, `member GET ${path} → ${r.statusCode}`);
    assert.equal((r.json() as { error: string }).error, "forbidden");
  }
});


test("API smoke：/api/runs/active 只返回可见项目的活跃运行", async () => {
  const s = await newSession(app);
  const projectId = await createProject(app, s);
  const queued = await insertRun(s, projectId, "排队中的运行", "queued");
  await insertRun(s, projectId, "已结束的运行", "succeeded");

  const res = await app.inject({
    method: "GET",
    url: "/api/runs/active",
    headers: { cookie: s.cookie },
  });
  assert.equal(res.statusCode, 200, `active ${res.statusCode}: ${res.body}`);
  const body = res.json() as {
    running: number;
    queued: number;
    runs: Array<{ id: string; projectId: string; isMine: boolean; status: string }>;
  };
  const mine = body.runs.filter((r) => r.projectId === projectId);
  assert.deepEqual(
    mine.map((r) => r.id),
    [queued],
    "只应出现 queued 的那条；终态运行不进活跃列表",
  );
  assert.equal(mine[0]!.isMine, true);
  assert.equal(mine[0]!.status, "queued");
  assert.ok(body.queued >= 1 && body.running >= 0);

  // 非成员（含另一个普通用户）看不到别人的活跃任务
  const other = await newSession(app);
  const otherRes = await app.inject({
    method: "GET",
    url: "/api/runs/active",
    headers: { cookie: other.cookie },
  });
  assert.equal(otherRes.statusCode, 200, `other active ${otherRes.statusCode}: ${otherRes.body}`);
  const otherBody = otherRes.json() as { runs: Array<{ projectId: string }> };
  assert.ok(
    !otherBody.runs.some((r) => r.projectId === projectId),
    "非成员不应看到别人的活跃任务",
  );

  // 未登录不得访问
  const anon = await app.inject({ method: "GET", url: "/api/runs/active" });
  assert.equal(anon.statusCode, 401);
});


test("API smoke：并发设置——成员只读、管理员可改、越界 400、立即生效于 /runs/active", async () => {
  // 成员：可读（排队提示要显示并发数），不可写
  const member = await newSession(app);
  const read1 = await app.inject({
    method: "GET",
    url: "/api/settings/platform",
    headers: { cookie: member.cookie },
  });
  assert.equal(read1.statusCode, 200, `read ${read1.statusCode}: ${read1.body}`);
  const initial = (read1.json() as { settings: { concurrency: number; min: number; max: number; runTimeoutEnabled: boolean; runMaxTokensEnabled: boolean } }).settings;
  assert.equal(typeof initial.concurrency, "number");
  assert.equal(initial.runTimeoutEnabled, false, "生成超时默认不启用");
  assert.equal(initial.runMaxTokensEnabled, false, "Token 上限默认不启用");
  assert.equal(initial.min, 1);
  assert.equal(initial.max, 8);

  const memberWrite = await app.inject({
    method: "PATCH",
    url: "/api/admin/settings",
    payload: { concurrency: 3 },
    headers: { cookie: member.cookie, origin: APP },
  });
  assert.equal(memberWrite.statusCode, 403, `member PATCH 应 403, got ${memberWrite.statusCode}`);

  // 管理员：改 / 读回 / 越界拒绝
  const admin = await newSession(app);
  await db.execute(sql`update users set role = 'admin' where id = ${admin.userId}`);
  for (const bad of [0, 9, 1.5]) {
    const r = await app.inject({
      method: "PATCH",
      url: "/api/admin/settings",
      payload: { concurrency: bad },
      headers: { cookie: admin.cookie, origin: APP },
    });
    assert.equal(r.statusCode, 400, `concurrency=${bad} 应 400, got ${r.statusCode}`);
  }
  const ok = await app.inject({
    method: "PATCH",
    url: "/api/admin/settings",
    payload: { concurrency: 3 },
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(ok.statusCode, 200, `PATCH ${ok.statusCode}: ${ok.body}`);
  assert.equal((ok.json() as { settings: { concurrency: number } }).settings.concurrency, 3);

  const read2 = await app.inject({
    method: "GET",
    url: "/api/settings/platform",
    headers: { cookie: member.cookie },
  });
  assert.equal((read2.json() as { settings: { concurrency: number } }).settings.concurrency, 3, "改完立即读回");

  const active = await app.inject({
    method: "GET",
    url: "/api/runs/active",
    headers: { cookie: member.cookie },
  });
  assert.equal((active.json() as { concurrency: number }).concurrency, 3, "/runs/active 应带最新并发数");

  const limits = await app.inject({
    method: "PATCH", url: "/api/admin/settings",
    payload: { runTimeoutEnabled: true, runTimeoutSec: 1200, runMaxTokensEnabled: true, runMaxTokens: 5000000 },
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(limits.statusCode, 200, limits.body);
  const limitSettings = (limits.json() as { settings: { runTimeoutEnabled: boolean; runTimeoutSec: number; runMaxTokensEnabled: boolean; runMaxTokens: number; concurrency: number } }).settings;
  assert.equal(limitSettings.runTimeoutEnabled, true);
  assert.equal(limitSettings.runTimeoutSec, 1200);
  assert.equal(limitSettings.runMaxTokensEnabled, true);
  assert.equal(limitSettings.runMaxTokens, 5000000);
  assert.equal(limitSettings.concurrency, 3, "只改限制不得重置并发数");
  for (const payload of [{ runTimeoutSec: 10 }, { runMaxTokens: 100 }]) {
    const invalid = await app.inject({ method: "PATCH", url: "/api/admin/settings", payload, headers: { cookie: admin.cookie, origin: APP } });
    assert.equal(invalid.statusCode, 400);
  }

  // 还原：避免影响其它用例（本文件共享一个 app 与库）
  await db.execute(sql`delete from platform_settings where id = 1`);
});


test("API smoke：服务器资源仅管理员可读，返回 CPU / 内存 / 磁盘 / 负载 / 运行时间", async () => {
  const member = await newSession(app);
  const denied = await app.inject({
    method: "GET",
    url: "/api/admin/resources",
    headers: { cookie: member.cookie },
  });
  assert.equal(denied.statusCode, 403, `member GET resources → ${denied.statusCode}`);
  assert.equal((denied.json() as { error: string }).error, "forbidden");

  const anon = await app.inject({ method: "GET", url: "/api/admin/resources" });
  assert.equal(anon.statusCode, 401);

  const admin = await newSession(app);
  await db.execute(sql`update users set role = 'admin' where id = ${admin.userId}`);
  const res = await app.inject({
    method: "GET",
    url: "/api/admin/resources",
    headers: { cookie: admin.cookie },
  });
  assert.equal(res.statusCode, 200, `resources ${res.statusCode}: ${res.body}`);
  assert.match(String(res.headers["cache-control"] ?? ""), /no-store/);
  const r = (res.json() as { resources: SystemResources }).resources;
  assert.ok(!Number.isNaN(Date.parse(r.collectedAt)), "collectedAt 应为 ISO 时间");
  assert.ok(r.cpu.cores > 0);
  assert.ok(
    r.cpu.usagePercent === null || (r.cpu.usagePercent >= 0 && r.cpu.usagePercent <= 100),
    `cpu.usagePercent 越界: ${r.cpu.usagePercent}`,
  );
  assert.equal(r.cpu.loadAvg.length, 3);
  assert.ok(r.memory.totalBytes > 0);
  assert.ok(r.memory.usedBytes >= 0 && r.memory.usedBytes <= r.memory.totalBytes);
  assert.ok(
    r.memory.usagePercent === null || (r.memory.usagePercent >= 0 && r.memory.usagePercent <= 100),
    `memory.usagePercent 越界: ${r.memory.usagePercent}`,
  );
  assert.ok(r.uptimeSec >= 0);
  if (r.disk) {
    assert.ok(r.disk.totalBytes > 0);
    assert.ok(
      r.disk.usagePercent !== null && r.disk.usagePercent >= 0 && r.disk.usagePercent <= 100,
      `disk.usagePercent 越界: ${r.disk.usagePercent}`,
    );
  }
  assert.ok(!res.body.includes("DATA_DIR"), "响应不暴露内部路径");
});
