import assert from "node:assert/strict";
import { access, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { previewShares, projects, runEvents, runFiles, runSessionEntries, runs } from "@phalanx/db/schema";
import { cleanupRunRetentionOnce } from "../../worker/src/run-retention";
import { previewsDir, runStorageDir } from "../../worker/src/paths";
import { db } from "../src/db";
import { app, createProject, insertRun, newSession } from "./harness";

async function exists(target: string): Promise<boolean> {
  try { await access(target); return true; } catch { return false; }
}

test("运行历史保留：30 天清理过程明细，90 天清理普通产物，当前预览与有效分享豁免", async () => {
  const session = await newSession(app);
  const projectId = await createProject(app, session);
  const plain = await insertRun(session, projectId, "普通旧运行", "succeeded");
  const current = await insertRun(session, projectId, "当前预览运行", "succeeded");
  const shared = await insertRun(session, projectId, "有效分享运行", "succeeded");
  const recent = await insertRun(session, projectId, "最近运行", "succeeded");
  const old = new Date(Date.now() - 100 * 86400_000);
  await db.update(runs).set({ createdAt: old }).where(inArray(runs.id, [plain, current, shared]));
  await db.update(projects).set({ currentPreviewRunId: current }).where(eq(projects.id, projectId));
  await db.insert(previewShares).values({
    projectId,
    runId: shared,
    tokenHash: `retention-${plain}`,
    tokenEnc: Buffer.from("not-a-real-share-token"),
    expiresAt: new Date(Date.now() + 86400_000),
  });

  for (const runId of [plain, current, shared, recent]) {
    await mkdir(runStorageDir(projectId, runId), { recursive: true });
    await writeFile(path.join(runStorageDir(projectId, runId), "source.zip"), "zip");
    const preview = path.join(previewsDir, projectId, runId);
    await mkdir(preview, { recursive: true });
    await writeFile(path.join(preview, "index.html"), "ok");
    await db.insert(runFiles).values({ runId, category: "source", path: "src/App.tsx", sizeBytes: 4 });
  }
  await db.insert(runEvents).values([
    { runId: plain, seq: 1, kind: "text_delta", payload: { delta: "旧过程" }, createdAt: new Date(Date.now() - 40 * 86400_000) },
    { runId: plain, seq: 2, kind: "message", payload: { content: [] }, createdAt: new Date(Date.now() - 40 * 86400_000) },
    { runId: recent, seq: 1, kind: "text_delta", payload: { delta: "新过程" } },
  ]);
  await db.insert(runSessionEntries).values([
    { runId: plain, entryId: "old", entryType: "message", createdAt: new Date(Date.now() - 40 * 86400_000) },
    { runId: recent, entryId: "new", entryType: "message" },
  ]);

  const result = await cleanupRunRetentionOnce();
  assert.equal(result.runs >= 1, true, "至少应清理普通旧运行；测试库里其他过期 Run 也可能被同批处理");
  assert.equal(result.detailEvents >= 1, true);
  assert.equal(result.sessionEntries >= 1, true);

  assert.equal((await db.select().from(runFiles).where(eq(runFiles.runId, plain))).length, 0);
  for (const runId of [current, shared, recent]) {
    assert.equal((await db.select().from(runFiles).where(eq(runFiles.runId, runId))).length, 1, `${runId} 的文件元数据应保留`);
  }
  assert.equal(await exists(runStorageDir(projectId, plain)), false);
  assert.equal(await exists(path.join(previewsDir, projectId, plain)), false);
  for (const runId of [current, shared, recent]) {
    assert.equal(await exists(runStorageDir(projectId, runId)), true, `${runId} 的存储应保留`);
  }

  const plainRun = (await db.select().from(runs).where(eq(runs.id, plain)))[0]!;
  assert.ok(plainRun.artifactsExpiredAt, "已清理的 Run 需要标记，避免每天重复处理");
  for (const runId of [current, shared, recent]) {
    assert.equal((await db.select().from(runs).where(eq(runs.id, runId)))[0]!.artifactsExpiredAt, null);
  }

  const remainingPlainEvents = await db.select().from(runEvents).where(eq(runEvents.runId, plain)).orderBy(runEvents.seq);
  assert.deepEqual(remainingPlainEvents.map((event) => event.kind), ["message"], "最终回复必须保留，过程 delta 才删除");
  assert.equal((await db.select().from(runEvents).where(eq(runEvents.runId, recent)))[0]!.kind, "text_delta");
  assert.equal((await db.select().from(runSessionEntries).where(eq(runSessionEntries.runId, plain))).length, 0);
  assert.equal((await db.select().from(runSessionEntries).where(eq(runSessionEntries.runId, recent))).length, 1);
});
