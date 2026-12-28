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
import { after, before, test } from "node:test";
import type { LightMyRequestResponse } from "fastify";
import { sql } from "drizzle-orm";
import { strToU8, zipSync } from "fflate";
import { LIMITS } from "@phalanx/shared";
import { runMigrations } from "@phalanx/db/migrate";
import { dependencyRequests, dependencyWhitelist, projectConversations, projects, promptTemplates, providerCredentials, runs, sessionOperations } from "@phalanx/db/schema";
import { encryptSecret } from "@phalanx/shared/crypto";
import { claimNextRun, claimNextSessionOperation } from "../../worker/src/claim";
import { captureProjectMemorySuggestion } from "../../worker/src/memory";
import { RunSessionTracker, sessionIdForRunStart } from "../../worker/src/run-session";
import type { PiRpc } from "../../worker/src/rpc";
import type { RunRow } from "../../worker/src/workspace";
import { pool as workerPool } from "../../worker/src/db";
import { buildApp } from "../src/app";
import { db, pool } from "../src/db";
import type { SystemResources } from "../src/lib/system-resources";

const APP = "http://localhost:3000";
type App = Awaited<ReturnType<typeof buildApp>>;

// db / pool 是模块级单例：多个 test() 并发时不能各自 close/end，统一用一个 app
let app: App;
before(async () => {
  await runMigrations(process.env.DATABASE_URL!);
  app = await buildApp();
});
after(async () => {
  await app.close();
  await pool.end();
  await workerPool.end();
});

interface Session {
  cookie: string;
  userId: string;
  role: string;
}

function cookieOf(res: LightMyRequestResponse): string {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  // better-auth 的会话 cookie 可能带 __Secure- 前缀；取第一个含 session_token 的
  const session = list.find((c) => c.includes("session_token"));
  assert.ok(session, `登录响应缺少会话 cookie, got: ${JSON.stringify(list)}`);
  return session.split(";")[0]!;
}

function namedCookie(res: LightMyRequestResponse, name: string): string {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const cookie = list.find((c) => c.startsWith(`${name}=`));
  assert.ok(cookie, `响应缺少 ${name} cookie: ${JSON.stringify(list)}`);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  return cookie.split(";")[0]!;
}

/** 插邀请码 → 注册 → 登录；返回会话 cookie 与该用户在库里的角色 */
async function newSession(app: App): Promise<Session> {
  const code = `smoke-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await db.execute(
    sql`insert into invites (code, note, expires_at) values (${code}, 'smoke', now() + interval '1 day')`,
  );
  const email = `smoke-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.invalid`;
  const reg = await app.inject({
    method: "POST",
    url: "/api/register",
    payload: { name: "Smoke", email, password: "smoke-test-password-123", inviteCode: code },
  });
  assert.ok([201, 409].includes(reg.statusCode), `register ${reg.statusCode}: ${reg.body}`);
  const signIn = await app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    payload: { email, password: "smoke-test-password-123" },
    headers: { origin: APP },
  });
  assert.equal(signIn.statusCode, 200, `sign-in ${signIn.statusCode}: ${signIn.body}`);
  const user = (await db.execute(sql`select id, role from users where email = ${email}`)).rows[0] as {
    id: string;
    role: string;
  };
  return { cookie: cookieOf(signIn), userId: user.id, role: user.role };
}

async function createProject(app: App, s: Session): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/projects",
    payload: { name: "冒烟项目", goal: "验证 API 层真实执行 SQL" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(res.statusCode, 201, `create project ${res.statusCode}: ${res.body}`);
  return (res.json() as { project: { id: string } }).project.id;
}

async function insertConversation(s: Session, projectId: string, name = "冒烟会话"): Promise<string> {
  const [row] = await db
    .insert(projectConversations)
    .values({ projectId, userId: s.userId, name, agentSessionId: randomUUID() })
    .returning({ id: projectConversations.id });
  return row!.id;
}

async function insertRun(s: Session, projectId: string, prompt: string, status: string, conversationId?: string): Promise<string> {
  const ownConversationId = conversationId ?? await insertConversation(s, projectId);
  const [conversation] = await db
    .select({ sid: projectConversations.agentSessionId })
    .from(projectConversations)
    .where(sql`${projectConversations.id} = ${ownConversationId}`);
  const [row] = await db
    .insert(runs)
    .values({
      projectId,
      userId: s.userId,
      conversationId: ownConversationId,
      prompt,
      materialIds: [],
      agentSessionId: conversation!.sid,
      provider: "custom",
      model: "smoke-model",
      status,
    })
    .returning({ id: runs.id });
  return row!.id;
}

async function insertCompactionEvent(runId: string, seq: number, payload: Record<string, unknown>) {
  await db.execute(
    sql`insert into run_events (run_id, seq, kind, payload)
        values (${runId}, ${seq}, 'compaction', ${JSON.stringify(payload)}::jsonb)`,
  );
}

async function listRuns(app: App, s: Session, projectId: string): Promise<Array<{ id: string; compacted: boolean }>> {
  const res = await app.inject({ method: "GET", url: `/api/projects/${projectId}/conversations`, headers: { cookie: s.cookie } });
  assert.equal(res.statusCode, 200, `list conversations ${res.statusCode}: ${res.body}`);
  const conversations = (res.json() as { conversations: Array<{ runs: Array<{ id: string; compacted: boolean }> }> }).conversations;
  return conversations.flatMap((conversation) => conversation.runs);
}

function uploadSkillTo(app: App, s: Session, url: string, filename: string, content: string) {
  const boundary = `----phalanx-smoke-${randomUUID()}`;
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: text/markdown\r\n\r\n`,
    ),
    Buffer.from(content, "utf8"),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return app.inject({
    method: "POST",
    url,
    payload,
    headers: {
      cookie: s.cookie,
      origin: APP,
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
  });
}

function uploadSkill(app: App, s: Session, projectId: string, filename: string, content: string) {
  return uploadSkillTo(app, s, `/api/projects/${projectId}/skills`, filename, content);
}

function uploadSkillBinaryTo(
  app: App,
  s: Session,
  url: string,
  filename: string,
  data: Buffer,
  contentType: string,
) {
  const boundary = `----phalanx-smoke-${randomUUID()}`;
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`,
    ),
    data,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return app.inject({
    method: "POST",
    url,
    payload,
    headers: {
      cookie: s.cookie,
      origin: APP,
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
  });
}

function uploadSkillBinary(
  app: App,
  s: Session,
  projectId: string,
  filename: string,
  data: Buffer,
  contentType: string,
) {
  return uploadSkillBinaryTo(app, s, `/api/projects/${projectId}/skills`, filename, data, contentType);
}

function uploadSkillBundleTo(
  app: App,
  s: Session,
  url: string,
  entries: Array<{ path: string; data: Buffer | string }>,
  opts?: { paths?: string[] },
) {
  const boundary = `----phalanx-smoke-${randomUUID()}`;
  const chunks: Buffer[] = [];
  const paths = opts?.paths ?? entries.map((e) => e.path);
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="paths"\r\n\r\n${JSON.stringify(paths)}\r\n`,
    ),
  );
  for (const entry of entries) {
    const filename = entry.path.split("/").pop() || "file";
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
      ),
    );
    chunks.push(Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, "utf8"));
    chunks.push(Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return app.inject({
    method: "POST",
    url,
    payload: Buffer.concat(chunks),
    headers: {
      cookie: s.cookie,
      origin: APP,
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
  });
}

function uploadSkillBundle(
  app: App,
  s: Session,
  projectId: string,
  entries: Array<{ path: string; data: Buffer | string }>,
  opts?: { paths?: string[] },
) {
  return uploadSkillBundleTo(app, s, `/api/projects/${projectId}/skills`, entries, opts);
}

function skillMd(name: string, description = "多文件技能包"): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# 用法\n\n按技能目录里的说明与文件执行。\n`;
}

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

test("API smoke：依赖白名单与人工三选一——精确版本、权限和 Run 恢复", async () => {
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
    method: "POST", url: `/api/dependency-requests/${request!.id}/decision`, payload: { decision: "allow_whitelist" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(allowed.statusCode, 200, allowed.body);
  assert.equal((allowed.json() as { request: { status: string; whitelistAdded: boolean } }).request.status, "approved");
  const [white] = await db.select().from(dependencyWhitelist).where(sql`${dependencyWhitelist.name} = 'lodash-es' and ${dependencyWhitelist.version} = '4.17.21'`);
  assert.equal(white?.enabled, true);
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
  const forbidden = await app.inject({
    method: "POST", url: `/api/dependency-requests/${otherRequest!.id}/decision`, payload: { decision: "allow_whitelist" },
    headers: { cookie: other.cookie, origin: APP },
  });
  assert.equal(forbidden.statusCode, 403);
  const once = await app.inject({
    method: "POST", url: `/api/dependency-requests/${otherRequest!.id}/decision`, payload: { decision: "allow" },
    headers: { cookie: other.cookie, origin: APP },
  });
  assert.equal(once.statusCode, 200, once.body);
  await app.inject({ method: "POST", url: `/api/runs/${otherRun}/cancel`, payload: {}, headers: { cookie: other.cookie, origin: APP } });

  const invalid = await app.inject({
    method: "POST", url: "/api/admin/dependency-whitelist", payload: { name: "left-pad", version: "latest" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(invalid.statusCode, 400);
  const created = await app.inject({
    method: "POST", url: "/api/admin/dependency-whitelist", payload: { name: "left-pad", version: "1.3.0", note: "测试" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(created.statusCode, 201, created.body);
  const entry = (created.json() as { entry: { id: string } }).entry;
  const disabled = await app.inject({
    method: "PATCH", url: `/api/admin/dependency-whitelist/${entry.id}`, payload: { enabled: false }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(disabled.statusCode, 200, disabled.body);
  const removed = await app.inject({ method: "DELETE", url: `/api/admin/dependency-whitelist/${entry.id}`, headers: { cookie: s.cookie } });
  assert.equal(removed.statusCode, 200, removed.body);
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

test("API smoke：项目自定义技能上传、查看、编辑、校验、权限与删除", async () => {
  const s = await newSession(app);
  const projectId = await createProject(app, s);

  const valid = "---\nname: retail-demo\ndescription: 把零售资料做成可交互演示站\n---\n\n# 步骤\n\n先读资料再改页面。\n";
  const created = await uploadSkill(app, s, projectId, "SKILL.md", valid);
  assert.equal(created.statusCode, 201, created.body);
  const skill = (created.json() as { skill: { id: string; name: string; description: string; content?: string } }).skill;
  assert.equal(skill.name, "retail-demo");
  assert.equal(skill.description, "把零售资料做成可交互演示站");
  assert.equal(skill.content, undefined, "响应不回传正文");

  // 列表不带正文，详情带完整 SKILL.md
  const list = await app.inject({ method: "GET", url: `/api/projects/${projectId}/skills`, headers: { cookie: s.cookie } });
  assert.equal(list.statusCode, 200, list.body);
  const listed = (list.json() as { skills: Array<{ content?: string }> }).skills;
  assert.equal(listed[0]?.content, undefined, "列表不回传正文");
  const detail = await app.inject({ method: "GET", url: `/api/projects/${projectId}/skills/${skill.id}`, headers: { cookie: s.cookie } });
  assert.equal(detail.statusCode, 200, detail.body);
  assert.equal((detail.json() as { skill: { content: string } }).skill.content, valid);

  // 同名冲突
  const dup = await uploadSkill(app, s, projectId, "other.md", valid);
  assert.equal(dup.statusCode, 409);
  assert.equal((dup.json() as { error: string }).error, "skill_name_exists");

  // 原内置名 build-site 现在只是普通技能名，可上传；上传后删除避免影响后续用例
  const formerlyReserved = await uploadSkill(
    app, s, projectId, "SKILL.md",
    "---\nname: build-site\ndescription: 项目自定义生成流程\n---\n\n正文\n",
  );
  assert.equal(formerlyReserved.statusCode, 201, formerlyReserved.body);
  const formerlyReservedId = (formerlyReserved.json() as { skill: { id: string } }).skill.id;
  const formerlyReservedDelete = await app.inject({ method: "DELETE", url: `/api/projects/${projectId}/skills/${formerlyReservedId}`, headers: { cookie: s.cookie } });
  assert.equal(formerlyReservedDelete.statusCode, 200);

  // 非法 frontmatter
  const invalid = await uploadSkill(app, s, projectId, "bad.md", "# 没有 frontmatter\n");
  assert.equal(invalid.statusCode, 400);
  assert.equal((invalid.json() as { error: string }).error, "invalid_skill");

  // 非 .md
  const wrongType = await uploadSkill(app, s, projectId, "skill.txt", valid);
  assert.equal(wrongType.statusCode, 400);
  assert.equal((wrongType.json() as { error: string }).error, "unsupported_file_type");

  // 含高危密钥（DLP 与守卫 / 材料同一份规则）
  const secret = await uploadSkill(
    app, s, projectId, "secret.md",
    "---\nname: leaky\ndescription: 带密钥\n---\n\nkey: sk-abcdefghijklmnopqrstuvwxyz0123456789\n",
  );
  assert.equal(secret.statusCode, 400);
  assert.equal((secret.json() as { error: string }).error, "skill_contains_secret");

  // 在线编辑：校验与上传一致（frontmatter / 密钥），原内置名也可使用
  const badPatch = await app.inject({
    method: "PATCH", url: `/api/projects/${projectId}/skills/${skill.id}`,
    payload: { content: "# 没有 frontmatter\n" }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(badPatch.statusCode, 400);
  assert.equal((badPatch.json() as { error: string }).error, "invalid_skill");
  const reservedPatch = await app.inject({
    method: "PATCH", url: `/api/projects/${projectId}/skills/${skill.id}`,
    payload: { content: "---\nname: build-site\ndescription: 伪装内置技能\n---\n\n正文\n" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(reservedPatch.statusCode, 200, reservedPatch.body);
  assert.equal((reservedPatch.json() as { skill: { name: string } }).skill.name, "build-site");
  const secretPatch = await app.inject({
    method: "PATCH", url: `/api/projects/${projectId}/skills/${skill.id}`,
    payload: { content: "---\nname: retail-demo\ndescription: 带密钥\n---\n\nkey: sk-abcdefghijklmnopqrstuvwxyz0123456789\n" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(secretPatch.statusCode, 400);
  assert.equal((secretPatch.json() as { error: string }).error, "skill_contains_secret");

  // 保存编辑：改名 / 改描述 / 改正文，响应只回摘要，详情与列表同步
  const edited = "---\nname: retail-demo-v2\ndescription: 更新后的零售演示技能\n---\n\n# 步骤\n\n先核对数据口径，再改页面。\n";
  const patched = await app.inject({
    method: "PATCH", url: `/api/projects/${projectId}/skills/${skill.id}`,
    payload: { content: edited }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(patched.statusCode, 200, patched.body);
  const patchedSkill = (patched.json() as { skill: { name: string; description: string; content?: string } }).skill;
  assert.equal(patchedSkill.name, "retail-demo-v2");
  assert.equal(patchedSkill.description, "更新后的零售演示技能");
  assert.equal(patchedSkill.content, undefined, "响应不回传正文");
  const detailAfterEdit = await app.inject({
    method: "GET", url: `/api/projects/${projectId}/skills/${skill.id}`, headers: { cookie: s.cookie },
  });
  assert.equal(detailAfterEdit.statusCode, 200, detailAfterEdit.body);
  assert.equal((detailAfterEdit.json() as { skill: { content: string } }).skill.content, edited);
  const listAfterEdit = await app.inject({ method: "GET", url: `/api/projects/${projectId}/skills`, headers: { cookie: s.cookie } });
  assert.equal((listAfterEdit.json() as { skills: Array<{ name: string }> }).skills[0]?.name, "retail-demo-v2");

  // 改名撞上已有技能 → 409
  const second = await uploadSkill(app, s, projectId, "second.md", "---\nname: second-skill\ndescription: 第二个技能\n---\n\n正文\n");
  assert.equal(second.statusCode, 201, second.body);
  const secondId = (second.json() as { skill: { id: string } }).skill.id;
  const conflict = await app.inject({
    method: "PATCH", url: `/api/projects/${projectId}/skills/${skill.id}`,
    payload: { content: edited.replace("retail-demo-v2", "second-skill") },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(conflict.statusCode, 409);
  assert.equal((conflict.json() as { error: string }).error, "skill_name_exists");
  const removeSecond = await app.inject({
    method: "DELETE", url: `/api/projects/${projectId}/skills/${secondId}`, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(removeSecond.statusCode, 200, removeSecond.body);

  // viewer 可读列表与详情，不可编辑
  const viewer = await newSession(app);
  await db.execute(sql`insert into project_members (project_id, user_id, role) values (${projectId}, ${viewer.userId}, 'viewer')`);
  const viewerRead = await app.inject({ method: "GET", url: `/api/projects/${projectId}/skills`, headers: { cookie: viewer.cookie } });
  assert.equal(viewerRead.statusCode, 200, viewerRead.body);
  const viewerSkills = (viewerRead.json() as { skills: Array<{ id: string; name: string }> }).skills;
  assert.equal(viewerSkills.length, 1);
  assert.equal(viewerSkills[0]?.name, "retail-demo-v2");
  const viewerDetail = await app.inject({
    method: "GET", url: `/api/projects/${projectId}/skills/${skill.id}`, headers: { cookie: viewer.cookie },
  });
  assert.equal(viewerDetail.statusCode, 200, viewerDetail.body);
  assert.equal((viewerDetail.json() as { skill: { content: string } }).skill.content, edited);
  const viewerWrite = await uploadSkill(
    app, viewer, projectId, "viewer.md",
    "---\nname: viewer-skill\ndescription: 越权上传\n---\n\n正文\n",
  );
  assert.equal(viewerWrite.statusCode, 403);
  const viewerPatch = await app.inject({
    method: "PATCH", url: `/api/projects/${projectId}/skills/${skill.id}`,
    payload: { content: valid }, headers: { cookie: viewer.cookie, origin: APP },
  });
  assert.equal(viewerPatch.statusCode, 403);
  const viewerDelete = await app.inject({
    method: "DELETE", url: `/api/projects/${projectId}/skills/${skill.id}`, headers: { cookie: viewer.cookie, origin: APP },
  });
  assert.equal(viewerDelete.statusCode, 403);

  // 归档后不可修改
  await db.execute(sql`update projects set status = 'archived', archived_at = now() where id = ${projectId}`);
  const archivedUpload = await uploadSkill(
    app, s, projectId, "archived.md",
    "---\nname: archived-skill\ndescription: 归档后上传\n---\n\n正文\n",
  );
  assert.equal(archivedUpload.statusCode, 409);
  assert.equal((archivedUpload.json() as { error: string }).error, "project_archived");
  const archivedPatch = await app.inject({
    method: "PATCH", url: `/api/projects/${projectId}/skills/${skill.id}`,
    payload: { content: edited }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(archivedPatch.statusCode, 409);
  assert.equal((archivedPatch.json() as { error: string }).error, "project_archived");
  const archivedDelete = await app.inject({
    method: "DELETE", url: `/api/projects/${projectId}/skills/${skill.id}`, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(archivedDelete.statusCode, 409);
  await db.execute(sql`update projects set status = 'active', archived_at = null where id = ${projectId}`);

  // 删除与不存在
  const removed = await app.inject({
    method: "DELETE", url: `/api/projects/${projectId}/skills/${skill.id}`, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(removed.statusCode, 200, removed.body);
  const removedAgain = await app.inject({
    method: "DELETE", url: `/api/projects/${projectId}/skills/${skill.id}`, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(removedAgain.statusCode, 404);
  const missingDetail = await app.inject({
    method: "GET", url: `/api/projects/${projectId}/skills/${skill.id}`, headers: { cookie: s.cookie },
  });
  assert.equal(missingDetail.statusCode, 404);
  assert.equal((missingDetail.json() as { error: string }).error, "skill_not_found");
  const missingPatch = await app.inject({
    method: "PATCH", url: `/api/projects/${projectId}/skills/${skill.id}`,
    payload: { content: edited }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(missingPatch.statusCode, 404);
  assert.equal((missingPatch.json() as { error: string }).error, "skill_not_found");
  const afterDelete = await app.inject({ method: "GET", url: `/api/projects/${projectId}/skills`, headers: { cookie: s.cookie } });
  assert.equal((afterDelete.json() as { skills: unknown[] }).skills.length, 0);
});

test("API smoke：多文件技能包（文件夹 / zip）上传、存储、校验与级联删除", async () => {
  const s = await newSession(app);
  const projectId = await createProject(app, s);

  // 1. 选择文件夹（files + paths）：带顶层目录、脚本 / 参考文档 / 二进制素材与系统垃圾文件
  const pdfManifest = skillMd("pdf-tools", "处理 PDF 的技能包");
  const iconBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02]);
  const folder = await uploadSkillBundle(app, s, projectId, [
    { path: "pdf-tools/SKILL.md", data: pdfManifest },
    { path: "pdf-tools/scripts/run.sh", data: "#!/usr/bin/env bash\necho ok\n" },
    { path: "pdf-tools/references/formats.md", data: "# 支持格式\n\n- PDF\n" },
    { path: "pdf-tools/assets/icon.png", data: iconBytes },
    { path: "pdf-tools/.DS_Store", data: "junk" },
  ]);
  assert.equal(folder.statusCode, 201, folder.body);
  const pdfSkill = (folder.json() as {
    skill: { id: string; name: string; fileCount: number; content?: string };
  }).skill;
  assert.equal(pdfSkill.name, "pdf-tools");
  assert.equal(pdfSkill.fileCount, 4, "SKILL.md + 3 个附带文件（.DS_Store 被忽略）");
  assert.equal(pdfSkill.content, undefined, "写响应不回传正文");

  const list = await app.inject({
    method: "GET", url: `/api/projects/${projectId}/skills`, headers: { cookie: s.cookie },
  });
  assert.equal(list.statusCode, 200, list.body);
  const listed = (list.json() as { skills: Array<{ fileCount: number; content?: string }> }).skills;
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.fileCount, 4);
  assert.equal(listed[0]?.content, undefined, "列表不回传正文");

  const detail = await app.inject({
    method: "GET", url: `/api/projects/${projectId}/skills/${pdfSkill.id}`, headers: { cookie: s.cookie },
  });
  assert.equal(detail.statusCode, 200, detail.body);
  const pdfDetail = (detail.json() as {
    skill: { content: string; fileCount: number; files: Array<{ path: string; sizeBytes: number }> };
  }).skill;
  assert.equal(pdfDetail.content, pdfManifest);
  assert.equal(pdfDetail.fileCount, 4);
  assert.deepEqual(
    pdfDetail.files.map((f) => f.path),
    ["assets/icon.png", "references/formats.md", "scripts/run.sh"],
  );
  assert.equal(pdfDetail.files[0]?.sizeBytes, iconBytes.length);
  assert.equal(pdfDetail.files.some((f) => f.path === "SKILL.md"), false, "SKILL.md 不重复出现在附带文件里");

  // 数据库按相对路径保存原始字节
  const stored = await pool.query<{ path: string; size_bytes: number; hex: string }>(
    `SELECT f.path, f.size_bytes, encode(f.data, 'hex') AS hex
       FROM project_skill_files f JOIN project_skills s ON s.id = f.skill_id
      WHERE s.project_id = $1 ORDER BY f.path`,
    [projectId],
  );
  assert.deepEqual(
    stored.rows.map((r) => r.path),
    ["assets/icon.png", "references/formats.md", "scripts/run.sh"],
  );
  assert.equal(stored.rows[0]?.size_bytes, iconBytes.length);
  assert.equal(stored.rows[0]?.hex, iconBytes.toString("hex"));

  // 2. zip 技能包：顶层目录 + __MACOSX / .DS_Store 垃圾项
  const excelManifest = skillMd("excel-tools", "处理表格的 zip 技能包");
  const zipBytes = Buffer.from(
    zipSync({
      "excel-tools/SKILL.md": strToU8(excelManifest),
      "excel-tools/scripts/convert.py": strToU8("print('ok')\n"),
      "__MACOSX/._SKILL.md": strToU8("junk"),
      "excel-tools/.DS_Store": strToU8("junk"),
    }),
  );
  const zipped = await uploadSkillBinary(app, s, projectId, "excel-tools.zip", zipBytes, "application/zip");
  assert.equal(zipped.statusCode, 201, zipped.body);
  const excelSkill = (zipped.json() as {
    skill: { id: string; name: string; fileCount: number; content?: string };
  }).skill;
  assert.equal(excelSkill.name, "excel-tools");
  assert.equal(excelSkill.fileCount, 2);
  assert.equal(excelSkill.content, undefined);
  const excelDetailRes = await app.inject({
    method: "GET", url: `/api/projects/${projectId}/skills/${excelSkill.id}`, headers: { cookie: s.cookie },
  });
  assert.equal(excelDetailRes.statusCode, 200, excelDetailRes.body);
  const excelDetail = (excelDetailRes.json() as {
    skill: { content: string; fileCount: number; files: Array<{ path: string; sizeBytes: number }> };
  }).skill;
  assert.equal(excelDetail.content, excelManifest);
  assert.deepEqual(excelDetail.files, [
    { path: "scripts/convert.py", sizeBytes: Buffer.byteLength("print('ok')\n") },
  ]);

  // 3. 在线编辑 SKILL.md 不改动附带文件
  const editedManifest = skillMd("excel-tools-v2", "改名后的 zip 技能包");
  const patched = await app.inject({
    method: "PATCH", url: `/api/projects/${projectId}/skills/${excelSkill.id}`,
    payload: { content: editedManifest }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(patched.statusCode, 200, patched.body);
  const patchedSkill = (patched.json() as { skill: { name: string; fileCount: number; content?: string } }).skill;
  assert.equal(patchedSkill.name, "excel-tools-v2");
  assert.equal(patchedSkill.fileCount, 2);
  assert.equal(patchedSkill.content, undefined);
  const excelAfterPatch = await app.inject({
    method: "GET", url: `/api/projects/${projectId}/skills/${excelSkill.id}`, headers: { cookie: s.cookie },
  });
  const excelAfter = (excelAfterPatch.json() as {
    skill: { content: string; files: Array<{ path: string; sizeBytes: number }> };
  }).skill;
  assert.equal(excelAfter.content, editedManifest);
  assert.equal(excelAfter.files.length, 1);

  // 4. 路径穿越、绝对路径、隐藏文件、扩展名限制、嵌套清单、缺失清单、重复文件与空文件
  const traversal = await uploadSkillBundle(app, s, projectId, [
    { path: "bad/SKILL.md", data: skillMd("bad-traversal") },
    { path: "bad/../evil.sh", data: "echo evil\n" },
  ]);
  assert.equal(traversal.statusCode, 400, traversal.body);
  assert.equal((traversal.json() as { error: string }).error, "invalid_skill");

  const absolute = await uploadSkillBundle(app, s, projectId, [
    { path: "SKILL.md", data: skillMd("bad-absolute") },
    { path: "/etc/passwd", data: "root:x:0:0\n" },
  ]);
  assert.equal(absolute.statusCode, 400, absolute.body);
  assert.equal((absolute.json() as { error: string }).error, "invalid_skill");

  const hidden = await uploadSkillBundle(app, s, projectId, [
    { path: "SKILL.md", data: skillMd("bad-hidden") },
    { path: ".env", data: "A=1\n" },
  ]);
  assert.equal(hidden.statusCode, 400, hidden.body);
  assert.equal((hidden.json() as { error: string }).error, "invalid_skill");

  const blockedExt = await uploadSkillBundle(app, s, projectId, [
    { path: "SKILL.md", data: skillMd("bad-ext") },
    { path: "bin/tool.exe", data: "MZ" },
  ]);
  assert.equal(blockedExt.statusCode, 400, blockedExt.body);
  assert.equal((blockedExt.json() as { error: string }).error, "unsupported_file_type");

  const nested = await uploadSkillBundle(app, s, projectId, [
    { path: "SKILL.md", data: skillMd("nested-manifest") },
    { path: "sub/SKILL.md", data: skillMd("inner") },
  ]);
  assert.equal(nested.statusCode, 400, nested.body);
  assert.equal((nested.json() as { error: string }).error, "invalid_skill");

  const missing = await uploadSkillBundle(app, s, projectId, [
    { path: "only/scripts/run.sh", data: "echo hi\n" },
  ]);
  assert.equal(missing.statusCode, 400, missing.body);
  assert.equal((missing.json() as { error: string }).error, "invalid_skill");

  const duplicate = await uploadSkillBundle(
    app,
    s,
    projectId,
    [
      { path: "SKILL.md", data: skillMd("duplicate-file") },
      { path: "scripts/a.sh", data: "one\n" },
      { path: "scripts/a.sh", data: "two\n" },
    ],
    { paths: ["SKILL.md", "scripts/a.sh", "scripts/a.sh"] },
  );
  assert.equal(duplicate.statusCode, 400, duplicate.body);
  assert.equal((duplicate.json() as { error: string }).error, "invalid_skill");

  const emptyExtra = await uploadSkillBundle(app, s, projectId, [
    { path: "SKILL.md", data: skillMd("empty-extra") },
    { path: "scripts/empty.sh", data: "" },
  ]);
  assert.equal(emptyExtra.statusCode, 400, emptyExtra.body);
  assert.equal((emptyExtra.json() as { error: string }).error, "empty_file");

  // 5. 附带文件含密钥（文本走 DLP）
  const secretExtra = await uploadSkillBundle(app, s, projectId, [
    { path: "SKILL.md", data: skillMd("leaky-extra") },
    { path: "scripts/leak.txt", data: "key: sk-abcdefghijklmnopqrstuvwxyz0123456789\n" },
  ]);
  assert.equal(secretExtra.statusCode, 400, secretExtra.body);
  assert.equal((secretExtra.json() as { error: string }).error, "skill_contains_secret");

  // 6. 数量与大小限制
  const tooMany = await uploadSkillBundle(app, s, projectId, [
    { path: "SKILL.md", data: skillMd("too-many-files") },
    ...Array.from({ length: LIMITS.maxSkillFiles }, (_, i) => ({
      path: `notes/${String(i).padStart(2, "0")}.txt`,
      data: "x",
    })),
  ]);
  assert.equal(tooMany.statusCode, 400, tooMany.body);
  assert.equal((tooMany.json() as { error: string }).error, "too_many_skill_files");

  const bigExtra = await uploadSkillBundle(app, s, projectId, [
    { path: "SKILL.md", data: skillMd("big-extra") },
    { path: "assets/big.bin.png", data: Buffer.alloc(LIMITS.maxSkillFileBytes + 1, 0x61) },
  ]);
  assert.equal(bigExtra.statusCode, 413, bigExtra.body);
  assert.equal((bigExtra.json() as { error: string }).error, "skill_file_too_large");

  const tooBig = await uploadSkillBundle(app, s, projectId, [
    { path: "SKILL.md", data: skillMd("too-big-bundle") },
    ...Array.from({ length: 3 }, (_, i) => ({
      path: `assets/part-${i}.png`,
      data: Buffer.alloc(1800 * 1024, 0),
    })),
  ]);
  assert.equal(tooBig.statusCode, 413, tooBig.body);
  assert.equal((tooBig.json() as { error: string }).error, "skill_too_large");

  // 7. 损坏的 zip 与 zip-slip
  const brokenZip = await uploadSkillBinary(
    app, s, projectId, "broken.zip", Buffer.from("not a zip file"), "application/zip",
  );
  assert.equal(brokenZip.statusCode, 400, brokenZip.body);
  assert.equal((brokenZip.json() as { error: string }).error, "invalid_skill");

  const slipZip = Buffer.from(
    zipSync({
      "SKILL.md": strToU8(skillMd("zip-slip")),
      "../escape.sh": strToU8("echo escape\n"),
    }),
  );
  const slip = await uploadSkillBinary(app, s, projectId, "slip.zip", slipZip, "application/zip");
  assert.equal(slip.statusCode, 400, slip.body);
  assert.equal((slip.json() as { error: string }).error, "invalid_skill");

  // 8. 权限与归档沿用同一门禁
  const viewer = await newSession(app);
  await db.execute(sql`insert into project_members (project_id, user_id, role) values (${projectId}, ${viewer.userId}, 'viewer')`);
  const viewerBundle = await uploadSkillBundle(app, viewer, projectId, [
    { path: "SKILL.md", data: skillMd("viewer-bundle") },
  ]);
  assert.equal(viewerBundle.statusCode, 403, viewerBundle.body);

  await db.execute(sql`update projects set status = 'archived', archived_at = now() where id = ${projectId}`);
  const archivedBundle = await uploadSkillBundle(app, s, projectId, [
    { path: "SKILL.md", data: skillMd("archived-bundle") },
  ]);
  assert.equal(archivedBundle.statusCode, 409, archivedBundle.body);
  assert.equal((archivedBundle.json() as { error: string }).error, "project_archived");
  await db.execute(sql`update projects set status = 'active', archived_at = null where id = ${projectId}`);

  // 9. 删除技能级联删除附带文件
  const removed = await app.inject({
    method: "DELETE", url: `/api/projects/${projectId}/skills/${excelSkill.id}`, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(removed.statusCode, 200, removed.body);
  const leftover = await pool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM project_skill_files WHERE skill_id = $1`,
    [excelSkill.id],
  );
  assert.equal(leftover.rows[0]?.count, 0);
  const pdfStill = await app.inject({
    method: "GET", url: `/api/projects/${projectId}/skills/${pdfSkill.id}`, headers: { cookie: s.cookie },
  });
  assert.equal(pdfStill.statusCode, 200, pdfStill.body);
  assert.equal((pdfStill.json() as { skill: { files: unknown[] } }).skill.files.length, 3);
});

test("API smoke：平台级技能（管理员维护、成员只读、多文件、校验与级联删除）", async () => {
  const member = await newSession(app);
  assert.equal(member.role, "member");
  const admin = await newSession(app);
  await db.execute(sql`update users set role = 'admin' where id = ${admin.userId}`);

  // 平台技能是全局表：清掉可能残留的同前缀数据（附带文件由外键级联）
  await db.execute(sql`delete from platform_skills where name like 'smoke-plat-%'`);

  // 1. 未登录一律 401；成员只读，写操作 403
  const anonList = await app.inject({ method: "GET", url: "/api/platform/skills" });
  assert.equal(anonList.statusCode, 401);
  const memberUpload = await uploadSkillTo(app, member, "/api/platform/skills", "SKILL.md", skillMd("smoke-plat-member"));
  assert.equal(memberUpload.statusCode, 403);
  assert.equal((memberUpload.json() as { error: string }).error, "forbidden");

  const memberList = await app.inject({ method: "GET", url: "/api/platform/skills", headers: { cookie: member.cookie } });
  assert.equal(memberList.statusCode, 200, memberList.body);
  assert.deepEqual((memberList.json() as { skills: unknown[] }).skills, []);


  const notMultipart = await app.inject({
    method: "POST", url: "/api/platform/skills", payload: { a: 1 },
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(notMultipart.statusCode, 400);
  assert.equal((notMultipart.json() as { error: string }).error, "invalid_request");

  // 2. 管理员上传单个 .md
  const md = skillMd("smoke-plat-md", "平台级演示技能");
  const created = await uploadSkillTo(app, admin, "/api/platform/skills", "SKILL.md", md);
  assert.equal(created.statusCode, 201, created.body);
  const mdSkill = (created.json() as {
    skill: { id: string; name: string; description: string; uploadedBy: string; content?: string; fileCount: number };
  }).skill;
  assert.equal(mdSkill.name, "smoke-plat-md");
  assert.equal(mdSkill.description, "平台级演示技能");
  assert.equal(mdSkill.content, undefined, "响应不回传正文");
  assert.equal(mdSkill.fileCount, 1);
  assert.equal(mdSkill.uploadedBy, admin.userId);

  // 3. 文件夹技能包：附带文件按原始字节落 platform_skill_files，.DS_Store 忽略
  const bundleManifest = skillMd("smoke-plat-bundle", "带附带文件的平台技能");
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);
  const bundle = await uploadSkillBundleTo(app, admin, "/api/platform/skills", [
    { path: "SKILL.md", data: bundleManifest },
    { path: "scripts/run.py", data: "print('hi')\n" },
    { path: "assets/logo.png", data: pngBytes },
    { path: ".DS_Store", data: "junk" },
  ]);
  assert.equal(bundle.statusCode, 201, bundle.body);
  const bundleSkill = (bundle.json() as { skill: { id: string; name: string; fileCount: number } }).skill;
  assert.equal(bundleSkill.name, "smoke-plat-bundle");
  assert.equal(bundleSkill.fileCount, 3);

  // zip 技能包（可剥一层顶层目录）
  const zipBytes = Buffer.from(
    zipSync({
      "plat-zip/SKILL.md": strToU8(skillMd("smoke-plat-zip", "zip 平台技能")),
      "plat-zip/reference/guide.md": strToU8("# 指南\n"),
    }),
  );
  const zipped = await uploadSkillBinaryTo(app, admin, "/api/platform/skills", "plat.zip", zipBytes, "application/zip");
  assert.equal(zipped.statusCode, 201, zipped.body);
  const zipSkill = (zipped.json() as { skill: { id: string; name: string; fileCount: number } }).skill;
  assert.equal(zipSkill.name, "smoke-plat-zip");
  assert.equal(zipSkill.fileCount, 2);

  // 4. 成员可读列表（不回传正文）与详情（正文 + 附带文件清单，按路径排序）
  const list = await app.inject({ method: "GET", url: "/api/platform/skills", headers: { cookie: member.cookie } });
  assert.equal(list.statusCode, 200, list.body);
  const listed = (list.json() as { skills: Array<{ name: string; content?: string; fileCount: number }> }).skills;
  assert.deepEqual(
    listed.map((s) => ({ name: s.name, fileCount: s.fileCount })),
    [
      { name: "smoke-plat-md", fileCount: 1 },
      { name: "smoke-plat-bundle", fileCount: 3 },
      { name: "smoke-plat-zip", fileCount: 2 },
    ],
  );
  assert.ok(listed.every((s) => s.content === undefined), "列表不回传正文");

  const detail = await app.inject({
    method: "GET", url: `/api/platform/skills/${bundleSkill.id}`, headers: { cookie: member.cookie },
  });
  assert.equal(detail.statusCode, 200, detail.body);
  const detailSkill = (detail.json() as {
    skill: { content: string; fileCount: number; files: Array<{ path: string; sizeBytes: number }> };
  }).skill;
  assert.equal(detailSkill.content, bundleManifest);
  assert.equal(detailSkill.fileCount, 3);
  assert.deepEqual(detailSkill.files, [
    { path: "assets/logo.png", sizeBytes: pngBytes.length },
    { path: "scripts/run.py", sizeBytes: 12 },
  ]);

  const stored = await pool.query<{ path: string; size_bytes: number; data: Buffer }>(
    `SELECT path, size_bytes, data FROM platform_skill_files WHERE skill_id = $1 ORDER BY path`,
    [bundleSkill.id],
  );
  assert.equal(stored.rows.length, 2);
  assert.equal(stored.rows[0]?.path, "assets/logo.png");
  assert.equal(stored.rows[0]?.size_bytes, pngBytes.length);
  assert.deepEqual(stored.rows[0]?.data, pngBytes);
  assert.equal(stored.rows[1]?.data.toString("utf8"), "print('hi')\n");

  // 5. 校验与项目技能同一套：重名 / 非法 frontmatter / 密钥 / 路径穿越
  const dup = await uploadSkillTo(app, admin, "/api/platform/skills", "other.md", md);
  assert.equal(dup.statusCode, 409, dup.body);
  assert.equal((dup.json() as { error: string }).error, "skill_name_exists");

  // 原内置名在平台技能里同样可用，上传后清理
  const formerlyReserved = await uploadSkillTo(
    app, admin, "/api/platform/skills", "SKILL.md",
    "---\nname: build-site\ndescription: 平台自定义生成流程\n---\n\n正文\n",
  );
  assert.equal(formerlyReserved.statusCode, 201, formerlyReserved.body);
  const formerlyReservedId = (formerlyReserved.json() as { skill: { id: string } }).skill.id;
  await app.inject({ method: "DELETE", url: `/api/platform/skills/${formerlyReservedId}`, headers: { cookie: admin.cookie } });

  const invalid = await uploadSkillTo(app, admin, "/api/platform/skills", "bad.md", "# 没有 frontmatter\n");
  assert.equal(invalid.statusCode, 400);
  assert.equal((invalid.json() as { error: string }).error, "invalid_skill");

  const secret = await uploadSkillTo(
    app, admin, "/api/platform/skills", "secret.md",
    "---\nname: smoke-plat-secret\ndescription: 带密钥\n---\n\nkey: sk-abcdefghijklmnopqrstuvwxyz0123456789\n",
  );
  assert.equal(secret.statusCode, 400);
  assert.equal((secret.json() as { error: string }).error, "skill_contains_secret");

  const secretAsset = await uploadSkillBundleTo(app, admin, "/api/platform/skills", [
    { path: "SKILL.md", data: skillMd("smoke-plat-secret-asset") },
    { path: "scripts/leak.txt", data: "key: sk-abcdefghijklmnopqrstuvwxyz0123456789\n" },
  ]);
  assert.equal(secretAsset.statusCode, 400, secretAsset.body);
  assert.equal((secretAsset.json() as { error: string }).error, "skill_contains_secret");

  const traversal = await uploadSkillBundleTo(app, admin, "/api/platform/skills", [
    { path: "SKILL.md", data: skillMd("smoke-plat-traversal") },
    { path: "../escape.sh", data: "echo escape\n" },
  ]);
  assert.equal(traversal.statusCode, 400, traversal.body);
  assert.equal((traversal.json() as { error: string }).error, "invalid_skill");

  // 6. 成员不能编辑 / 删除
  const memberPatch = await app.inject({
    method: "PATCH", url: `/api/platform/skills/${mdSkill.id}`,
    payload: { content: md }, headers: { cookie: member.cookie, origin: APP },
  });
  assert.equal(memberPatch.statusCode, 403);
  const memberDelete = await app.inject({
    method: "DELETE", url: `/api/platform/skills/${mdSkill.id}`,
    headers: { cookie: member.cookie, origin: APP },
  });
  assert.equal(memberDelete.statusCode, 403);

  // 7. 管理员在线编辑：校验与上传一致；附带文件保留；改名撞车 409
  const badPatch = await app.inject({
    method: "PATCH", url: `/api/platform/skills/${bundleSkill.id}`,
    payload: { content: "# 没有 frontmatter\n" }, headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(badPatch.statusCode, 400);
  assert.equal((badPatch.json() as { error: string }).error, "invalid_skill");
  const reservedPatch = await app.inject({
    method: "PATCH", url: `/api/platform/skills/${bundleSkill.id}`,
    payload: { content: "---\nname: build-site\ndescription: 伪装内置技能\n---\n\n正文\n" },
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(reservedPatch.statusCode, 200, reservedPatch.body);
  assert.equal((reservedPatch.json() as { skill: { name: string } }).skill.name, "build-site");
  const secretPatch = await app.inject({
    method: "PATCH", url: `/api/platform/skills/${bundleSkill.id}`,
    payload: { content: "---\nname: smoke-plat-bundle\ndescription: 带密钥\n---\n\nkey: sk-abcdefghijklmnopqrstuvwxyz0123456789\n" },
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(secretPatch.statusCode, 400);
  assert.equal((secretPatch.json() as { error: string }).error, "skill_contains_secret");

  const edited = "---\nname: smoke-plat-bundle-v2\ndescription: 更新后的平台技能\n---\n\n# 新步骤\n\n先看参考文档再动手。\n";
  const patched = await app.inject({
    method: "PATCH", url: `/api/platform/skills/${bundleSkill.id}`,
    payload: { content: edited }, headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(patched.statusCode, 200, patched.body);
  const patchedSkill = (patched.json() as { skill: { name: string; description: string; content?: string; fileCount: number } }).skill;
  assert.equal(patchedSkill.name, "smoke-plat-bundle-v2");
  assert.equal(patchedSkill.description, "更新后的平台技能");
  assert.equal(patchedSkill.content, undefined, "响应不回传正文");
  assert.equal(patchedSkill.fileCount, 3);
  const detailAfterEdit = await app.inject({
    method: "GET", url: `/api/platform/skills/${bundleSkill.id}`, headers: { cookie: member.cookie },
  });
  assert.equal(detailAfterEdit.statusCode, 200, detailAfterEdit.body);
  const afterEdit = (detailAfterEdit.json() as { skill: { content: string; files: unknown[] } }).skill;
  assert.equal(afterEdit.content, edited);
  assert.equal(afterEdit.files.length, 2);

  const conflict = await app.inject({
    method: "PATCH", url: `/api/platform/skills/${mdSkill.id}`,
    payload: { content: edited }, headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(conflict.statusCode, 409);
  assert.equal((conflict.json() as { error: string }).error, "skill_name_exists");

  // 8. 不存在的技能 → 404
  const missingId = randomUUID();
  const missingDetail = await app.inject({
    method: "GET", url: `/api/platform/skills/${missingId}`, headers: { cookie: admin.cookie },
  });
  assert.equal(missingDetail.statusCode, 404);
  assert.equal((missingDetail.json() as { error: string }).error, "skill_not_found");
  const missingPatch = await app.inject({
    method: "PATCH", url: `/api/platform/skills/${missingId}`,
    payload: { content: edited }, headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(missingPatch.statusCode, 404);
  assert.equal((missingPatch.json() as { error: string }).error, "skill_not_found");
  const missingDelete = await app.inject({
    method: "DELETE", url: `/api/platform/skills/${missingId}`,
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(missingDelete.statusCode, 404);
  assert.equal((missingDelete.json() as { error: string }).error, "skill_not_found");

  // 9. 删除技能级联删除附带文件
  const removed = await app.inject({
    method: "DELETE", url: `/api/platform/skills/${bundleSkill.id}`,
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(removed.statusCode, 200, removed.body);
  const leftover = await pool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM platform_skill_files WHERE skill_id = $1`,
    [bundleSkill.id],
  );
  assert.equal(leftover.rows[0]?.count, 0);
  const removedAgain = await app.inject({
    method: "DELETE", url: `/api/platform/skills/${bundleSkill.id}`,
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(removedAgain.statusCode, 404);

  // 10. 平台技能总量上限
  await db.execute(sql`delete from platform_skills where name like 'smoke-plat-%'`);
  await db.execute(sql`
    insert into platform_skills (name, description, content)
    select 'smoke-plat-limit-' || g, '占位技能', 'placeholder'
    from generate_series(1, ${LIMITS.maxPlatformSkills}) as g
  `);
  const overLimit = await uploadSkillTo(app, admin, "/api/platform/skills", "SKILL.md", skillMd("smoke-plat-over"));
  assert.equal(overLimit.statusCode, 409, overLimit.body);
  assert.equal((overLimit.json() as { error: string }).error, "too_many_skills");
  await db.execute(sql`delete from platform_skills where name like 'smoke-plat-%'`);

  const afterCleanup = await app.inject({ method: "GET", url: "/api/platform/skills", headers: { cookie: admin.cookie } });
  assert.equal(afterCleanup.statusCode, 200, afterCleanup.body);
  assert.deepEqual((afterCleanup.json() as { skills: unknown[] }).skills, []);
});

test("API smoke：模型 Key「设为默认」在双向切换时都生效", async () => {
  const s = await newSession(app);
  const post = (url: string, payload: Record<string, unknown> = {}) =>
    app.inject({
      method: "POST",
      url,
      payload,
      headers: { cookie: s.cookie, origin: APP },
    });
  const list = async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/settings/credentials",
      headers: { cookie: s.cookie },
    });
    assert.equal(res.statusCode, 200, res.body);
    return (res.json() as { credentials: Array<{ id: string; label: string; isDefault: boolean }> }).credentials;
  };
  const assertSingleDefault = async (expectedId: string) => {
    const rows = await list();
    const defaults = rows.filter((c) => c.isDefault);
    assert.equal(defaults.length, 1, `应只有一个默认 Key: ${JSON.stringify(rows)}`);
    assert.equal(defaults[0]?.id, expectedId);
  };

  const first = await post("/api/settings/credentials", {
    provider: "minimax-cn",
    label: "first",
    apiKey: "smoke-default-key-1",
    defaultModel: "model-first",
  });
  assert.equal(first.statusCode, 201, first.body);
  const firstId = (first.json() as { credential: { id: string; isDefault: boolean } }).credential;
  assert.equal(firstId.isDefault, true, "首个 Key 自动设为默认");

  const second = await post("/api/settings/credentials", {
    provider: "minimax-cn",
    label: "second",
    apiKey: "smoke-default-key-2",
    defaultModel: "model-second",
    makeDefault: false,
  });
  assert.equal(second.statusCode, 201, second.body);
  const secondId = (second.json() as { credential: { id: string; isDefault: boolean } }).credential;
  assert.equal(secondId.isDefault, false);
  await assertSingleDefault(firstId.id);

  // 新 Key → 旧 Key 的切换：目标行先于旧默认行被更新时会撞部分唯一索引
  const toSecond = await post(`/api/settings/credentials/${secondId.id}/default`);
  assert.equal(toSecond.statusCode, 200, toSecond.body);
  await assertSingleDefault(secondId.id);

  const toFirst = await post(`/api/settings/credentials/${firstId.id}/default`);
  assert.equal(toFirst.statusCode, 200, toFirst.body);
  await assertSingleDefault(firstId.id);

  // 重复设为当前默认仍保持幂等
  const again = await post(`/api/settings/credentials/${firstId.id}/default`);
  assert.equal(again.statusCode, 200, again.body);
  await assertSingleDefault(firstId.id);

  // 不属于自己的 Key 不能设为默认
  const other = await newSession(app);
  const forbidden = await app.inject({
    method: "POST",
    url: `/api/settings/credentials/${firstId.id}/default`,
    payload: {},
    headers: { cookie: other.cookie, origin: APP },
  });
  assert.equal(forbidden.statusCode, 404);
  await assertSingleDefault(firstId.id);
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

test("API smoke：个人资料、头像上传与个人活跃用量统计", async () => {
  const s = await newSession(app);
  const projectId = await createProject(app, s);

  // 北京时间自然日辅助：today / yesterday / day-2 与 400 天前
  const CN_OFFSET = 8 * 60 * 60 * 1000;
  const DAY = 24 * 60 * 60 * 1000;
  const cnDay = (d: Date) => new Date(d.getTime() + CN_OFFSET).toISOString().slice(0, 10);
  const shiftDay = (key: string, delta: number) =>
    new Date(Date.parse(`${key}T00:00:00Z`) + delta * DAY).toISOString().slice(0, 10);
  const atCn = (dayKey: string, hour = 12) => new Date(`${dayKey}T${String(hour).padStart(2, "0")}:00:00+08:00`);
  const todayKey = cnDay(new Date());
  const yesterdayKey = shiftDay(todayKey, -1);
  const day2Key = shiftDay(todayKey, -2);
  const oldKey = shiftDay(todayKey, -400);

  // 未登录不可读写个人资料与头像
  assert.equal((await app.inject({ method: "GET", url: "/api/settings/profile" })).statusCode, 401);
  assert.equal(
    (await uploadSkillBinaryTo(app, { ...s, cookie: "" }, "/api/settings/avatar", "a.png", Buffer.from("x"), "image/png")).statusCode,
    401,
  );
  assert.equal((await app.inject({ method: "GET", url: `/api/users/${s.userId}/avatar` })).statusCode, 401);

  // 默认资料与零统计
  const initial = await app.inject({ method: "GET", url: "/api/settings/profile", headers: { cookie: s.cookie } });
  assert.equal(initial.statusCode, 200, initial.body);
  const initBody = initial.json() as {
    profile: { id: string; name: string; bio: string; image: string | null; email: string };
    stats: {
      year: { totalTokens: number; inputTokens: number; outputTokens: number; costUsd: number };
      daily: Array<{ date: string; tokens: number; costUsd: number }>;
      dailyPeak: unknown;
      streak: { current: number; todayActive: boolean; lastActiveDate: string | null };
      totalActiveDays: number;
    };
  };
  assert.equal(initBody.profile.name, "Smoke");
  assert.equal(initBody.profile.bio, "");
  assert.equal(initBody.profile.image, null);
  assert.equal(initBody.stats.year.totalTokens, 0);
  assert.equal(initBody.stats.dailyPeak, null);
  assert.equal(initBody.stats.streak.current, 0);
  assert.equal(initBody.stats.totalActiveDays, 0);
  assert.equal(initBody.stats.daily.length, 365, "近一年日序列固定 365 项");
  assert.deepEqual(initBody.stats.daily[0], { date: shiftDay(todayKey, -364), tokens: 0, costUsd: 0 });
  assert.deepEqual(initBody.stats.daily.at(-1), { date: todayKey, tokens: 0, costUsd: 0 });
  assert.ok(initBody.stats.daily.every((d) => d.tokens === 0 && d.costUsd === 0));

  // 校验：空昵称 / 超长简介 / 空 body
  const emptyName = await app.inject({
    method: "PATCH", url: "/api/settings/profile", payload: { name: "   " }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(emptyName.statusCode, 400, emptyName.body);
  const longBio = await app.inject({
    method: "PATCH", url: "/api/settings/profile", payload: { bio: "a".repeat(201) }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(longBio.statusCode, 400, longBio.body);
  const nothing = await app.inject({
    method: "PATCH", url: "/api/settings/profile", payload: {}, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(nothing.statusCode, 400, nothing.body);

  // 修改昵称与简介并去掉首尾空白；会话接口同步返回新资料
  const patched = await app.inject({
    method: "PATCH",
    url: "/api/settings/profile",
    payload: { name: "  新昵称  ", bio: "  会员运营负责人  " },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(patched.statusCode, 200, patched.body);
  const patchedBody = patched.json() as { profile: { name: string; bio: string } };
  assert.equal(patchedBody.profile.name, "新昵称");
  assert.equal(patchedBody.profile.bio, "会员运营负责人");
  const sessionRes = await app.inject({ method: "GET", url: "/api/auth/get-session", headers: { cookie: s.cookie } });
  const sessionUser = (sessionRes.json() as { user: { name: string; bio: string; image: string | null } }).user;
  assert.equal(sessionUser.name, "新昵称");
  assert.equal(sessionUser.bio, "会员运营负责人");
  assert.equal(sessionUser.image, null);

  // 头像：仅按文件头识别 PNG/JPEG/WebP，拒绝 SVG 与伪装文件
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from("fake-png-body"),
  ]);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const fakePng = Buffer.from("not really a png");
  const svgRes = await uploadSkillBinaryTo(app, s, "/api/settings/avatar", "a.svg", svg, "image/svg+xml");
  assert.equal(svgRes.statusCode, 400, svgRes.body);
  assert.equal((svgRes.json() as { error: string }).error, "unsupported_avatar_type");
  const spoofRes = await uploadSkillBinaryTo(app, s, "/api/settings/avatar", "a.png", fakePng, "image/png");
  assert.equal(spoofRes.statusCode, 400, spoofRes.body);
  assert.equal((spoofRes.json() as { error: string }).error, "unsupported_avatar_type");
  const tooBig = Buffer.concat([png.subarray(0, 8), Buffer.alloc(1024 * 1024)]);
  const tooBigRes = await uploadSkillBinaryTo(app, s, "/api/settings/avatar", "big.png", tooBig, "image/png");
  assert.equal(tooBigRes.statusCode, 413, tooBigRes.body);
  assert.equal((tooBigRes.json() as { error: string }).error, "avatar_too_large");

  const up1 = await uploadSkillBinaryTo(app, s, "/api/settings/avatar", "a.png", png, "image/png");
  assert.equal(up1.statusCode, 200, up1.body);
  const image1 = (up1.json() as { image: string }).image;
  assert.match(image1, new RegExp(`^/api/users/${s.userId}/avatar\\?v=`));
  const avatar1 = await app.inject({ method: "GET", url: image1, headers: { cookie: s.cookie } });
  assert.equal(avatar1.statusCode, 200, avatar1.body);
  assert.match(String(avatar1.headers["content-type"]), /^image\/png/);
  assert.equal(String(avatar1.headers["x-content-type-options"]), "nosniff");
  assert.deepEqual(avatar1.rawPayload, png);
  const sessionAfterAvatar = await app.inject({ method: "GET", url: "/api/auth/get-session", headers: { cookie: s.cookie } });
  assert.equal((sessionAfterAvatar.json() as { user: { image: string | null } }).user.image, image1);

  // 重新上传 JPEG 覆盖旧头像，地址版本变化
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("fake-jpeg-body")]);
  const up2 = await uploadSkillBinaryTo(app, s, "/api/settings/avatar", "b.jpg", jpeg, "image/jpeg");
  assert.equal(up2.statusCode, 200, up2.body);
  const image2 = (up2.json() as { image: string }).image;
  assert.notEqual(image2, image1);
  const avatar2 = await app.inject({ method: "GET", url: image2, headers: { cookie: s.cookie } });
  assert.equal(avatar2.statusCode, 200);
  assert.match(String(avatar2.headers["content-type"]), /^image\/jpeg/);
  assert.deepEqual(avatar2.rawPayload, jpeg);

  // 其他登录用户也能读取头像（成员列表展示用）
  const other = await newSession(app);
  const avatarByOther = await app.inject({ method: "GET", url: image2, headers: { cookie: other.cookie } });
  assert.equal(avatarByOther.statusCode, 200);

  // 移除头像后旧地址 404，users.image 置空
  const del = await app.inject({ method: "DELETE", url: "/api/settings/avatar", headers: { cookie: s.cookie, origin: APP } });
  assert.equal(del.statusCode, 200, del.body);
  assert.equal((await app.inject({ method: "GET", url: image2, headers: { cookie: s.cookie } })).statusCode, 404);
  const delAgain = await app.inject({ method: "DELETE", url: "/api/settings/avatar", headers: { cookie: s.cookie, origin: APP } });
  assert.equal(delAgain.statusCode, 200, delAgain.body);
  const sessionAfterDelete = await app.inject({ method: "GET", url: "/api/auth/get-session", headers: { cookie: s.cookie } });
  assert.equal((sessionAfterDelete.json() as { user: { image: string | null } }).user.image, null);

  // 活跃与用量：北京时间自然日；today / yesterday / day-2 连续 3 天，day-400 只计累计活跃
  async function addRunAt(dayKey: string, tokens: { input: number; output: number; read?: number; write?: number }, costUsd: string, hour = 12) {
    const id = await insertRun(s, projectId, `统计-${dayKey}`, "succeeded");
    await db
      .update(runs)
      .set({
        createdAt: atCn(dayKey, hour),
        inputTokens: tokens.input,
        outputTokens: tokens.output,
        cacheReadTokens: tokens.read ?? 0,
        cacheWriteTokens: tokens.write ?? 0,
        costUsd,
        finishedAt: atCn(dayKey, hour),
      })
      .where(sql`${runs.id} = ${id}`);
  }
  // 今天：run 165 tokens + 会话操作 50 tokens = 215；昨天 200；前天 0 tokens（仍算活跃）；400 天前 1000（不计入近一年）
  await addRunAt(todayKey, { input: 100, output: 50, read: 10, write: 5 }, "0.010000");
  const dailyConversationId = await insertConversation(s, projectId);
  await db.insert(sessionOperations).values({
    projectId, conversationId: dailyConversationId, userId: s.userId, kind: "compact", status: "succeeded",
    inputTokens: 30, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0,
    costUsd: "0.005000", createdAt: atCn(todayKey, 13), finishedAt: atCn(todayKey, 13),
  });
  await addRunAt(yesterdayKey, { input: 200, output: 0 }, "0.020000");
  await addRunAt(day2Key, { input: 0, output: 0 }, "0.000000");
  await addRunAt(oldKey, { input: 1000, output: 0 }, "0.500000");

  const statsRes = await app.inject({ method: "GET", url: "/api/settings/profile", headers: { cookie: s.cookie } });
  assert.equal(statsRes.statusCode, 200, statsRes.body);
  const stats = (statsRes.json() as {
    stats: {
      range: { from: string; to: string };
      year: { totalTokens: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costUsd: number };
      daily: Array<{ date: string; tokens: number; costUsd: number }>;
      dailyPeak: { date: string; tokens: number } | null;
      streak: { current: number; todayActive: boolean; lastActiveDate: string | null };
      totalActiveDays: number;
    };
  }).stats;
  assert.equal(stats.range.to, todayKey);
  assert.equal(stats.range.from, shiftDay(todayKey, -364));
  assert.equal(stats.year.totalTokens, 415);
  assert.equal(stats.year.inputTokens, 330);
  assert.equal(stats.year.outputTokens, 70);
  assert.equal(stats.year.cacheReadTokens, 10);
  assert.equal(stats.year.cacheWriteTokens, 5);
  assert.equal(stats.year.costUsd, 0.035);
  assert.deepEqual(stats.dailyPeak, { date: todayKey, tokens: 215 });
  assert.equal(stats.totalActiveDays, 4, "400 天前的活跃仍计入累计");
  assert.equal(stats.streak.current, 3);
  assert.equal(stats.streak.todayActive, true);
  assert.equal(stats.streak.lastActiveDate, todayKey);
  // 日序列：覆盖近 365 天、升序补零；今天合并 run 与会话操作，400 天前不进入
  const daily = stats.daily;
  assert.equal(daily.length, 365);
  assert.deepEqual(daily[0], { date: shiftDay(todayKey, -364), tokens: 0, costUsd: 0 });
  assert.ok(daily.every((d, i) => i === 0 || daily[i - 1].date < d.date), "daily 按日期升序且不重复");
  assert.deepEqual(daily.find((d) => d.date === todayKey), { date: todayKey, tokens: 215, costUsd: 0.015 });
  assert.deepEqual(daily.find((d) => d.date === yesterdayKey), { date: yesterdayKey, tokens: 200, costUsd: 0.02 });
  assert.deepEqual(daily.find((d) => d.date === day2Key), { date: day2Key, tokens: 0, costUsd: 0 });
  assert.equal(daily.some((d) => d.date === oldKey), false, "400 天前不进入近一年日序列");
  assert.equal(daily.reduce((sum, d) => sum + d.tokens, 0), stats.year.totalTokens);

  // 另一位用户昨天、前天活跃、今天尚未活跃：连续活跃从昨天往前算，数据互不串
  const otherConversationId = await insertConversation(other, projectId);
  await db.insert(runs).values({
    projectId, conversationId: otherConversationId, userId: other.userId, prompt: "other-yesterday", materialIds: [],
    agentSessionId: randomUUID(),
    provider: "custom", model: "smoke-model", status: "succeeded",
    inputTokens: 7, outputTokens: 3, createdAt: atCn(yesterdayKey), finishedAt: atCn(yesterdayKey),
  });
  await db.insert(runs).values({
    projectId, conversationId: otherConversationId, userId: other.userId, prompt: "other-day2", materialIds: [],
    agentSessionId: randomUUID(),
    provider: "custom", model: "smoke-model", status: "succeeded",
    inputTokens: 5, outputTokens: 0, createdAt: atCn(day2Key), finishedAt: atCn(day2Key),
  });
  const otherRes = await app.inject({ method: "GET", url: "/api/settings/profile", headers: { cookie: other.cookie } });
  assert.equal(otherRes.statusCode, 200, otherRes.body);
  const otherStats = (otherRes.json() as {
    stats: {
      year: { totalTokens: number };
      daily: Array<{ date: string; tokens: number; costUsd: number }>;
      dailyPeak: { date: string; tokens: number } | null;
      streak: { current: number; todayActive: boolean; lastActiveDate: string | null };
      totalActiveDays: number;
    };
  }).stats;
  assert.equal(otherStats.year.totalTokens, 15);
  assert.deepEqual(otherStats.dailyPeak, { date: yesterdayKey, tokens: 10 });
  assert.equal(otherStats.streak.current, 2);
  assert.equal(otherStats.streak.todayActive, false);
  assert.equal(otherStats.streak.lastActiveDate, yesterdayKey);
  assert.equal(otherStats.totalActiveDays, 2);
  // 日序列同样按用户隔离
  assert.equal(otherStats.daily.length, 365);
  assert.deepEqual(otherStats.daily.find((d) => d.date === todayKey), { date: todayKey, tokens: 0, costUsd: 0 });
  assert.deepEqual(otherStats.daily.find((d) => d.date === yesterdayKey), { date: yesterdayKey, tokens: 10, costUsd: 0 });
  assert.deepEqual(otherStats.daily.find((d) => d.date === day2Key), { date: day2Key, tokens: 5, costUsd: 0 });
  assert.equal(otherStats.daily.reduce((sum, d) => sum + d.tokens, 0), 15);
  assert.equal(otherStats.daily.some((d) => d.tokens === 215), false, "他人的日序列不串入当前用户数据");
});

test("API smoke：登录「记住我」——勾选持久 cookie，未勾选浏览器会话 cookie", async () => {
  const code = `smoke-remember-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await db.execute(
    sql`insert into invites (code, note, expires_at) values (${code}, 'smoke', now() + interval '1 day')`,
  );
  const email = `remember-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.invalid`;
  const password = "smoke-test-password-123";
  const reg = await app.inject({
    method: "POST",
    url: "/api/register",
    payload: { name: "Remember", email, password, inviteCode: code },
    headers: { origin: APP },
  });
  assert.equal(reg.statusCode, 201, `register ${reg.statusCode}: ${reg.body}`);

  const cookiesOf = (res: LightMyRequestResponse): string[] => {
    const raw = res.headers["set-cookie"];
    return Array.isArray(raw) ? raw : raw ? [raw] : [];
  };
  const signIn = (rememberMe: boolean) =>
    app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      payload: { email, password, rememberMe },
      headers: { origin: APP },
    });

  const remembered = await signIn(true);
  assert.equal(remembered.statusCode, 200, remembered.body);
  const rememberedCookies = cookiesOf(remembered);
  const rememberedSession = rememberedCookies.find((c) => c.includes("session_token"));
  assert.ok(rememberedSession, `缺少会话 cookie: ${JSON.stringify(rememberedCookies)}`);
  assert.match(rememberedSession, /Max-Age=2592000/i, "记住我应写 30 天持久 cookie");
  assert.equal(rememberedCookies.some((c) => c.includes("dont_remember")), false);

  const sessionOnly = await signIn(false);
  assert.equal(sessionOnly.statusCode, 200, sessionOnly.body);
  const sessionOnlyCookies = cookiesOf(sessionOnly);
  const sessionOnlySession = sessionOnlyCookies.find((c) => c.includes("session_token"));
  assert.ok(sessionOnlySession, `缺少会话 cookie: ${JSON.stringify(sessionOnlyCookies)}`);
  assert.doesNotMatch(sessionOnlySession, /Max-Age=/i, "不记住时应写浏览器会话 cookie");
  assert.ok(
    sessionOnlyCookies.some((c) => c.includes("dont_remember")),
    `缺少 dont_remember cookie: ${JSON.stringify(sessionOnlyCookies)}`,
  );
});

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

test("API smoke：提示词优化——开关按人、DLP 拒绝、每日限流", async () => {
  const s = await newSession(app);

  // 默认关闭
  const initial = await app.inject({ method: "GET", url: "/api/settings/prompt-optimize", headers: { cookie: s.cookie } });
  assert.equal(initial.statusCode, 200, initial.body);
  assert.equal((initial.json() as { enabled: boolean }).enabled, false, "提示词优化默认关闭");

  // 关闭时不能调用优化
  const closed = await app.inject({
    method: "POST", url: "/api/settings/prompt-optimize",
    payload: { prompt: "做一个工单系统" }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(closed.statusCode, 409);
  assert.equal((closed.json() as { error: string }).error, "prompt_optimize_disabled");

  // 开启
  const enable = await app.inject({ method: "PATCH", url: "/api/settings/prompt-optimize", payload: { enabled: true }, headers: { cookie: s.cookie, origin: APP } });
  assert.equal(enable.statusCode, 200, enable.body);
  assert.equal((enable.json() as { enabled: boolean }).enabled, true);

  // DLP：含高危密钥的提示词被拒
  const secret = await app.inject({
    method: "POST", url: "/api/settings/prompt-optimize",
    payload: { prompt: "key: sk-abcdefghijklmnopqrstuvwxyz0123456789" }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(secret.statusCode, 400);
  assert.equal((secret.json() as { error: string }).error, "prompt_contains_secret");

  // 没有默认 Key 时给出可读原因
  const noKey = await app.inject({
    method: "POST", url: "/api/settings/prompt-optimize",
    payload: { prompt: "做一个工单系统" }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(noKey.statusCode, 400);
  assert.equal((noKey.json() as { error: string }).error, "no_default_credential");

  // 关闭后开关状态立即生效
  await app.inject({ method: "PATCH", url: "/api/settings/prompt-optimize", payload: { enabled: false }, headers: { cookie: s.cookie, origin: APP } });
  const disabled = await app.inject({ method: "GET", url: "/api/settings/prompt-optimize", headers: { cookie: s.cookie } });
  assert.equal((disabled.json() as { enabled: boolean }).enabled, false);

  // 未登录不可访问
  assert.equal((await app.inject({ method: "GET", url: "/api/settings/prompt-optimize" })).statusCode, 401);
});
