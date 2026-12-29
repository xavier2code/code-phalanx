import assert from "node:assert/strict";
import { test } from "node:test";
import { inArray } from "drizzle-orm";
import { runs } from "@phalanx/db/schema";
import { db } from "../src/db";
import { app, createProject, insertRun, newSession } from "./harness";

test("API smoke：活跃任务 ETA 使用单次窗口排名，同时间戳下排队位置仍稳定", async () => {
  const session = await newSession(app);
  const projectIds = [
    await createProject(app, session),
    await createProject(app, session),
    await createProject(app, session),
  ];
  const ids = [
    await insertRun(session, projectIds[0]!, "排队 A", "queued"),
    await insertRun(session, projectIds[1]!, "排队 B", "queued"),
    await insertRun(session, projectIds[2]!, "排队 C", "queued"),
  ];
  // 同一 createdAt 是旧实现最容易算错的情况；用 id 作为稳定次序
  await db.update(runs).set({ createdAt: new Date("2026-01-01T00:00:00Z") }).where(inArray(runs.id, ids));

  const res = await app.inject({ method: "GET", url: "/api/runs/active", headers: { cookie: session.cookie } });
  assert.equal(res.statusCode, 200, res.body);
  const positions = new Map(
    (res.json() as { runs: Array<{ id: string; queuePosition: number | null }> }).runs.map((run) => [run.id, run.queuePosition]),
  );
  const firstPositions = ids.map((id) => positions.get(id));
  const again = await app.inject({ method: "GET", url: "/api/runs/active", headers: { cookie: session.cookie } });
  const secondPositions = new Map(
    (again.json() as { runs: Array<{ id: string; queuePosition: number | null }> }).runs.map((run) => [run.id, run.queuePosition]),
  );
  assert.deepEqual([...firstPositions].sort(), [1, 2, 3], "应得到连续且不重复的排队位置");
  assert.deepEqual(ids.map((id) => secondPositions.get(id)), firstPositions, "同一时间戳下重复查询的顺序必须稳定");
});
