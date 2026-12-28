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
import { after, before, } from "node:test";
import type { LightMyRequestResponse } from "fastify";
import { sql } from "drizzle-orm";
import { runMigrations } from "@phalanx/db/migrate";
import { projectConversations, runs, } from "@phalanx/db/schema";
import { pool as workerPool } from "../../worker/src/db";
import { buildApp } from "../src/app";
import { db, pool } from "../src/db";

export const APP = "http://localhost:3000";
export type App = Awaited<ReturnType<typeof buildApp>>;

// db / pool 是模块级单例：多个 test() 并发时不能各自 close/end，统一用一个 app
export let app: App;
before(async () => {
  await runMigrations(process.env.DATABASE_URL!);
  app = await buildApp();
});
after(async () => {
  await app.close();
  await pool.end();
  await workerPool.end();
});

export interface Session {
  cookie: string;
  userId: string;
  role: string;
}

export function cookieOf(res: LightMyRequestResponse): string {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  // better-auth 的会话 cookie 可能带 __Secure- 前缀；取第一个含 session_token 的
  const session = list.find((c) => c.includes("session_token"));
  assert.ok(session, `登录响应缺少会话 cookie, got: ${JSON.stringify(list)}`);
  return session.split(";")[0]!;
}

export function namedCookie(res: LightMyRequestResponse, name: string): string {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const cookie = list.find((c) => c.startsWith(`${name}=`));
  assert.ok(cookie, `响应缺少 ${name} cookie: ${JSON.stringify(list)}`);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  return cookie.split(";")[0]!;
}

/** 插邀请码 → 注册 → 登录；返回会话 cookie 与该用户在库里的角色 */
export async function newSession(app: App): Promise<Session> {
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

export async function createProject(app: App, s: Session): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/projects",
    payload: { name: "冒烟项目", goal: "验证 API 层真实执行 SQL" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(res.statusCode, 201, `create project ${res.statusCode}: ${res.body}`);
  return (res.json() as { project: { id: string } }).project.id;
}

export async function insertConversation(s: Session, projectId: string, name = "冒烟会话"): Promise<string> {
  const [row] = await db
    .insert(projectConversations)
    .values({ projectId, userId: s.userId, name, agentSessionId: randomUUID() })
    .returning({ id: projectConversations.id });
  return row!.id;
}

export async function insertRun(s: Session, projectId: string, prompt: string, status: string, conversationId?: string): Promise<string> {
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

export async function insertCompactionEvent(runId: string, seq: number, payload: Record<string, unknown>) {
  await db.execute(
    sql`insert into run_events (run_id, seq, kind, payload)
        values (${runId}, ${seq}, 'compaction', ${JSON.stringify(payload)}::jsonb)`,
  );
}

export async function listRuns(app: App, s: Session, projectId: string): Promise<Array<{ id: string; compacted: boolean }>> {
  const res = await app.inject({ method: "GET", url: `/api/projects/${projectId}/conversations`, headers: { cookie: s.cookie } });
  assert.equal(res.statusCode, 200, `list conversations ${res.statusCode}: ${res.body}`);
  const conversations = (res.json() as { conversations: Array<{ runs: Array<{ id: string; compacted: boolean }> }> }).conversations;
  return conversations.flatMap((conversation) => conversation.runs);
}

export function uploadSkillTo(app: App, s: Session, url: string, filename: string, content: string) {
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

export function uploadSkill(app: App, s: Session, projectId: string, filename: string, content: string) {
  return uploadSkillTo(app, s, `/api/projects/${projectId}/skills`, filename, content);
}

export function uploadSkillBinaryTo(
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

export function uploadSkillBinary(
  app: App,
  s: Session,
  projectId: string,
  filename: string,
  data: Buffer,
  contentType: string,
) {
  return uploadSkillBinaryTo(app, s, `/api/projects/${projectId}/skills`, filename, data, contentType);
}

export function uploadSkillBundleTo(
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

export function uploadSkillBundle(
  app: App,
  s: Session,
  projectId: string,
  entries: Array<{ path: string; data: Buffer | string }>,
  opts?: { paths?: string[] },
) {
  return uploadSkillBundleTo(app, s, `/api/projects/${projectId}/skills`, entries, opts);
}

export function skillMd(name: string, description = "多文件技能包"): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# 用法\n\n按技能目录里的说明与文件执行。\n`;
}

