import { execFile } from "node:child_process";
import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { pool } from "./db";
import { persistRunFileSnapshots, type PendingRunFile } from "./file-snapshots";
import { previewsDir, siteDir, storageDir } from "./paths";
import { runOneShot } from "./sandbox";
import { assertSiteGate } from "./site-gate";
import type { RunRow } from "./workspace";

const execFileAsync = promisify(execFile);

/** 独立构建失败：可回灌给 agent 修复后再试。 */
export class SiteBuildError extends Error {
  readonly code = "build_failed";
  readonly retryable = true;
  readonly diagnostic: string;

  constructor(diagnostic: string) {
    super(`独立构建失败：${diagnostic.slice(-500)}`);
    this.name = "SiteBuildError";
    this.diagnostic = diagnostic;
  }
}

export function isRetryablePublishError(err: unknown): err is SiteBuildError | { code: string; diagnostic: string } {
  const code = (err as { code?: string } | null)?.code;
  return code === "build_failed" || code === "gate_failed";
}

/** 独立构建并更新项目当前预览；不创建版本号、版本树或历史恢复点。 */
export async function publishCurrentPreview(run: RunRow): Promise<{ runId: string; runFileCount: number }> {
  const projectId = run.projectId;
  const site = siteDir(projectId);
  try {
    await runOneShot({
      projectId,
      containerWorkdir: "/workspace/site",
      command: ["sh", "-lc", "npm run build"],
      user: "1000:1000",
      memoryMb: 1024,
      timeoutMs: 3 * 60 * 1000,
    });
  } catch (err) {
    const error = err as { stderr?: string; message?: string };
    throw new SiteBuildError((error.stderr || error.message || "npm run build failed").slice(-4000));
  }
  await assertSiteGate(projectId);

  const previewTarget = path.join(previewsDir, projectId, run.id);
  await rm(previewTarget, { recursive: true, force: true });
  await mkdir(path.dirname(previewTarget), { recursive: true });
  await cp(path.join(site, "dist"), previewTarget, { recursive: true });

  const sourceRelKey = `runs/${projectId}/${run.id}/source.zip`;
  const sourceAbs = path.join(storageDir, sourceRelKey);
  await mkdir(path.dirname(sourceAbs), { recursive: true });
  await execFileAsync(
    "zip",
    ["-qr", sourceAbs, ".", "-x", "node_modules/*", "dist/*", ".pi-run/*"],
    { cwd: site, timeout: 60 * 1000 },
  );

  let runFiles: PendingRunFile[];
  try {
    runFiles = await persistRunFileSnapshots(run, previewTarget);
  } catch (err) {
    throw Object.assign(new Error(`保存运行文件失败：${(err as Error).message}`), { code: "snapshot_failed" });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT id FROM projects WHERE id = $1 FOR UPDATE", [projectId]);
    for (const file of runFiles) {
      await client.query(
        `INSERT INTO run_files
           (run_id, category, path, change_type, storage_key, before_storage_key,
            material_id, mime, size_bytes, sha256, preview_kind, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          file.runId,
          file.category,
          file.path,
          file.changeType,
          file.storageKey,
          file.beforeStorageKey,
          file.materialId,
          file.mime,
          file.sizeBytes,
          file.sha256,
          file.previewKind,
          JSON.stringify(file.metadata),
        ],
      );
    }
    await client.query(
      `UPDATE projects
          SET current_preview_run_id = $2, updated_at = now()
        WHERE id = $1`,
      [projectId, run.id],
    );
    const finalized = await client.query(
      `UPDATE runs
          SET status = 'succeeded', error_code = NULL, error_message = NULL,
              finished_at = now(), updated_at = now(),
              duration_ms = (EXTRACT(EPOCH FROM (now() - COALESCE(started_at, now()))) * 1000)::int
        WHERE id = $1`,
      [run.id],
    );
    if (finalized.rowCount !== 1) throw new Error("成功运行状态落库失败");
    await client.query("COMMIT");
    return { runId: run.id, runFileCount: runFiles.length };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
