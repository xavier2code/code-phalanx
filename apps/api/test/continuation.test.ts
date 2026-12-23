import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { runMigrations } from "@phalanx/db/migrate";
import { encryptSecret } from "@phalanx/shared/crypto";
import { buildApp } from "../src/app";
import { pool as apiPool } from "../src/db";
import { pool as workerPool } from "../../worker/src/db";
import { claimNextRunMessage } from "../../worker/src/claim";

let app: Awaited<ReturnType<typeof buildApp>>;
let projectId: string;
let runId: string;
let testEmail: string;
let cookie: string;

before(async () => {
  await runMigrations(process.env.DATABASE_URL!);
  app = await buildApp();
  const inviteCode = `continuation-${randomUUID()}`;
  await apiPool.query("INSERT INTO invites (code, expires_at) VALUES ($1, now() + interval '1 day')", [inviteCode]);
  testEmail = `continuation-${randomUUID()}@example.com`;
  const register = await app.inject({
    method: "POST",
    url: "/api/register",
    payload: { name: "续写测试", email: testEmail, password: "continuation-pass", inviteCode },
  });
  assert.equal(register.statusCode, 201);
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    payload: { email: testEmail, password: "continuation-pass" },
  });
  cookie = String(login.headers["set-cookie"] ?? "");
  const user = (await apiPool.query("SELECT id FROM users WHERE email LIKE 'continuation-%@example.com' ORDER BY created_at DESC LIMIT 1")).rows[0];
  assert.ok(user);
  await apiPool.query(
    `INSERT INTO provider_credentials
      (user_id, provider, api_key_enc, key_last4, default_model, is_default)
     VALUES ($1, 'fake', $2, 'fake', 'fake-1', true)`,
    [user.id, encryptSecret("continuation-fake", process.env.CREDENTIALS_ENC_KEY!)],
  );
  projectId = randomUUID();
  runId = randomUUID();
  await apiPool.query(
    "INSERT INTO projects (id, owner_id, name, agent_session_id) VALUES ($1, $2, '续写项目', $3)",
    [projectId, user.id, randomUUID()],
  );
  await apiPool.query(
    `INSERT INTO runs (id, project_id, user_id, prompt, agent_session_id, provider, model, status, end_entry_id)
     VALUES ($1, $2, $3, '初始任务', $4, 'fake', 'fake-1', 'succeeded', 'parent-leaf')`,
    [runId, projectId, user.id, randomUUID()],
  );
});

after(async () => {
  await app.close();
  await apiPool.end();
  await workerPool.end();
});

test("续写复用同一 Run，消息序号与版本基线连续，不新增子 Run", async () => {
  const parentBefore = (await apiPool.query("SELECT parent_run_id FROM runs WHERE id = $1", [runId])).rows[0].parent_run_id;
  const first = await app.inject({
    method: "POST",
    url: `/api/runs/${runId}/messages`,
    headers: { cookie },
    payload: { prompt: "继续当前路径" },
  });
  assert.equal(first.statusCode, 201);
  const firstBody = first.json();
  assert.equal(firstBody.run.id, runId);
  assert.equal(firstBody.message.runId, runId);
  assert.equal(firstBody.message.seq, 1);
  const afterFirst = (await apiPool.query("SELECT parent_run_id, base_version_id, status FROM runs WHERE id = $1", [runId])).rows[0];
  assert.equal(afterFirst.parent_run_id, parentBefore);
  assert.equal(afterFirst.status, "queued");

  const claimed = await claimNextRunMessage("continuation-test");
  assert.ok(claimed);
  assert.equal(claimed.id, runId);
  assert.equal(claimed.prompt, "继续当前路径");
  assert.equal(claimed.parentRunId, parentBefore);
  assert.ok(claimed.messageId);
  await apiPool.query("UPDATE run_messages SET status = 'succeeded', finished_at = now() WHERE run_id = $1", [runId]);
  await apiPool.query("UPDATE runs SET status = 'succeeded' WHERE id = $1", [runId]);
  const versionId = randomUUID();
  await apiPool.query(
    "INSERT INTO versions (id, project_id, run_id, version_no, source_key, preview_key) VALUES ($1, $2, $3, 1, 'fake', 'fake')",
    [versionId, projectId, runId],
  );
  await apiPool.query("UPDATE runs SET version_id = $2 WHERE id = $1", [runId, versionId]);
  const second = await app.inject({
    method: "POST",
    url: `/api/runs/${runId}/messages`,
    headers: { cookie },
    payload: { prompt: "沿同一路径继续" },
  });
  assert.equal(second.statusCode, 201);
  assert.equal(second.json().message.seq, 2);
  assert.equal((await apiPool.query("SELECT count(*)::int AS n FROM runs WHERE id = $1", [runId])).rows[0].n, 1);
  const afterSecond = (await apiPool.query("SELECT base_version_id FROM runs WHERE id = $1", [runId])).rows[0];
  assert.equal(afterSecond.base_version_id, versionId);
  const claimedSecond = await claimNextRunMessage("continuation-test");
  assert.ok(claimedSecond);
  assert.equal(claimedSecond.prompt, "沿同一路径继续");
  assert.equal(claimedSecond.parentRunId, parentBefore);
});
