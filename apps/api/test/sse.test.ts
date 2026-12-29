import assert from "node:assert/strict";
import { get } from "node:http";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { runs } from "@phalanx/db/schema";
import { RunRecorder } from "../../worker/src/events";
import { pool as workerPool } from "../../worker/src/db";
import { db } from "../src/db";
import { app, createProject, insertRun, newSession } from "./harness";

async function waitFor(check: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error("等待 SSE 事件超时");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test("API smoke：SSE 经 LISTEN / NOTIFY 即时推送，保留 done 与补拉", async () => {
  const session = await newSession(app);
  const projectId = await createProject(app, session);
  const runId = await insertRun(session, projectId, "SSE 通知测试", "running");
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  assert.ok(address && typeof address === "object");
  const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
    const request = get({
      host: "127.0.0.1",
      port: address.port,
      path: `/api/runs/${runId}/events`,
      headers: { cookie: session.cookie },
    }, resolve);
    request.on("error", reject);
  });
  assert.equal(response.statusCode, 200);
  assert.match(response.headers["content-type"] ?? "", /text\/event-stream/);
  let received = "";
  response.on("data", (chunk) => { received += chunk.toString("utf8"); });
  try {
    // 给 LISTEN 连接一个建立窗口；之后不再依赖 5 秒兜底
    await new Promise((resolve) => setTimeout(resolve, 300));
    const recorder = new RunRecorder(workerPool, runId);
    await recorder.init();
    const startedAt = Date.now();
    await recorder.append("stage", { stage: "analyze", label: "通知测试" });
    await waitFor(() => received.includes("通知测试"), 2000);
    assert.equal(received.includes("event: stage"), true);
    assert.equal(Date.now() - startedAt < 2000, true, "通知应在兜底轮询前到达");

    await db.update(runs).set({ status: "succeeded" }).where(eq(runs.id, runId));
    await recorder.append("status", { status: "succeeded" });
    await waitFor(() => received.includes("event: done"), 2000);
    assert.equal(received.includes('"status":"succeeded"'), true);
  } finally {
    response.destroy();
  }
});
