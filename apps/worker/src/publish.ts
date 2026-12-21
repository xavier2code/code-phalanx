import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { pool } from "./db";
import { previewsDir, siteDir, storageDir } from "./paths";
import { runOneShot } from "./sandbox";
import { assertSiteGate } from "./site-gate";
import type { RunRow } from "./workspace";

const execFileAsync = promisify(execFile);

/** 独立构建失败：可回灌给 agent 修复后再试 */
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

async function dirStats(dir: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  async function walk(current: string): Promise<void> {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        files += 1;
        bytes += (await stat(full)).size;
      }
    }
  }
  await walk(dir);
  return { files, bytes };
}

export async function publishVersion(
  run: RunRow,
): Promise<{ versionId: string; versionNo: number }> {
  const projectId = run.projectId;
  const site = siteDir(projectId);

  // 独立重建校验：不信任容器里 agent 自报的构建结果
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
    const e = err as { stderr?: string; message?: string };
    throw new SiteBuildError((e.stderr || e.message || "npm run build failed").slice(-4000));
  }

  // B2：构建后的质量门禁（无外链/网络请求、无路径路由、中文、有交互、模板契约）
  await assertSiteGate(projectId);

  const versionId = randomUUID();

  const previewTarget = path.join(previewsDir, projectId, versionId);
  await rm(previewTarget, { recursive: true, force: true });
  await mkdir(path.dirname(previewTarget), { recursive: true });
  await cp(path.join(site, "dist"), previewTarget, { recursive: true });

  const sourceRelKey = `versions/${projectId}/${versionId}/source.zip`;
  const sourceAbs = path.join(storageDir, sourceRelKey);
  await mkdir(path.dirname(sourceAbs), { recursive: true });
  await execFileAsync(
    "zip",
    ["-qr", sourceAbs, ".", "-x", "node_modules/*", "-x", "dist/*", "-x", ".pi-run/*"],
    { cwd: site, timeout: 60 * 1000 },
  );

  const stats = await dirStats(path.join(site, "dist"));

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT id FROM projects WHERE id = $1 FOR UPDATE", [projectId]);
    const { rows } = await client.query<{ next: number }>(
      "SELECT COALESCE(MAX(version_no), 0) + 1 AS next FROM versions WHERE project_id = $1",
      [projectId],
    );
    const versionNo = rows[0]!.next;

    await client.query(
      `INSERT INTO versions
         (id, project_id, run_id, version_no, prompt, preview_key, source_key, file_count, total_bytes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        versionId,
        projectId,
        run.id,
        versionNo,
        run.prompt,
        `${projectId}/${versionId}/`,
        sourceRelKey,
        stats.files,
        stats.bytes,
        run.userId,
      ],
    );
    await client.query(
      "UPDATE projects SET current_version_id = $2, updated_at = now() WHERE id = $1",
      [projectId, versionId],
    );
    await client.query("COMMIT");
    return { versionId, versionNo };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
