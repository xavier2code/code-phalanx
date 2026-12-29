/** 运行历史保留执行器：每日批处理；与启动时的孤儿产物清理分开。
 * 过程明细 30 天，未分享且非当前的运行产物 90 天；Run 元数据与最终回复不删除。
 */
import { rm } from "node:fs/promises";
import path from "node:path";
import { TERMINAL_RUN_STATUSES } from "@phalanx/shared";
import { pool } from "./db";
import { previewsDir, runStorageDir } from "./paths";
import {
  DETAIL_EVENT_KINDS,
  RETENTION_BATCH_SIZE,
  RETENTION_INTERVAL_MS,
  RETENTION_RETRY_MS,
  RETENTION_RUN_BATCH_SIZE,
  RUN_ARTIFACT_RETENTION_DAYS,
  RUN_DETAIL_EVENT_RETENTION_DAYS,
  RUN_SESSION_ENTRY_RETENTION_DAYS,
  SHARE_RETENTION_GRACE_DAYS,
} from "./run-retention-policy";

export interface RetentionResult {
  detailEvents: number;
  sessionEntries: number;
  runs: number;
}

export async function cleanupRunRetentionOnce(): Promise<RetentionResult> {
  const detailEvents = await pool.query(
    `DELETE FROM run_events WHERE id IN (
       SELECT id FROM run_events
        WHERE created_at < now() - $1 * interval '1 day'
          AND kind = ANY($2::text[])
        ORDER BY id LIMIT $3
     )`,
    [RUN_DETAIL_EVENT_RETENTION_DAYS, [...DETAIL_EVENT_KINDS], RETENTION_BATCH_SIZE],
  );
  const sessionEntries = await pool.query(
    `DELETE FROM run_session_entries WHERE (run_id, entry_id) IN (
       SELECT run_id, entry_id FROM run_session_entries
        WHERE created_at < now() - $1 * interval '1 day'
        ORDER BY created_at, run_id, entry_id LIMIT $2
     )`,
    [RUN_SESSION_ENTRY_RETENTION_DAYS, RETENTION_BATCH_SIZE],
  );

  const { rows: candidates } = await pool.query<{ id: string; project_id: string }>(
    `SELECT r.id, r.project_id
       FROM runs r
       JOIN projects p ON p.id = r.project_id
      WHERE r.created_at < now() - $1 * interval '1 day'
        AND r.status = ANY($4::text[])
        AND r.artifacts_expired_at IS NULL
        AND p.current_preview_run_id IS DISTINCT FROM r.id
        AND NOT EXISTS (
          SELECT 1 FROM preview_shares s
           WHERE s.run_id = r.id
             AND s.revoked_at IS NULL
             AND s.expires_at + $2 * interval '1 day' > now()
        )
      ORDER BY r.created_at, r.id
      LIMIT $3`,
    [RUN_ARTIFACT_RETENTION_DAYS, SHARE_RETENTION_GRACE_DAYS, RETENTION_RUN_BATCH_SIZE, [...TERMINAL_RUN_STATUSES]],
  );

  let cleanedRuns = 0;
  for (const run of candidates) {
    // 文件先删，数据库标记后写：中途失败会在下一轮重试，不会留下已标记但未清理的状态
    await rm(runStorageDir(run.project_id, run.id), { recursive: true, force: true });
    await rm(path.join(previewsDir, run.project_id, run.id), { recursive: true, force: true });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM run_files WHERE run_id = $1", [run.id]);
      await client.query("UPDATE runs SET artifacts_expired_at = now() WHERE id = $1", [run.id]);
      await client.query("COMMIT");
      cleanedRuns += 1;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }
  return { detailEvents: detailEvents.rowCount ?? 0, sessionEntries: sessionEntries.rowCount ?? 0, runs: cleanedRuns };
}

let lastStartedAt = 0;
let inFlight: Promise<void> | null = null;

/** 在 worker 空闲循环里调用；每天一次，失败 10 分钟后重试。 */
export function maybeCleanupRunRetention(): void {
  if (inFlight) return;
  const now = Date.now();
  if (now - lastStartedAt < RETENTION_INTERVAL_MS) return;
  lastStartedAt = now;
  inFlight = cleanupRunRetentionOnce()
    .then((result) => {
      console.log(`[worker] run retention: detailEvents=${result.detailEvents} sessionEntries=${result.sessionEntries} runs=${result.runs}`);
    })
    .catch((err) => {
      console.error("[worker] run retention failed:", err);
      lastStartedAt = Date.now() - RETENTION_INTERVAL_MS + RETENTION_RETRY_MS;
    })
    .finally(() => {
      inFlight = null;
    });
}
