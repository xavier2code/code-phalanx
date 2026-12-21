import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { pool } from "./db";
import { env } from "./env";
import { materialsMdDir, storageDir } from "./paths";

const execFileAsync = promisify(execFile);

interface PendingMaterial {
  id: string;
  projectId: string;
  storageKey: string;
}

async function claimPendingMaterial(): Promise<PendingMaterial | null> {
  const { rows } = await pool.query(
    `UPDATE materials
       SET status = 'converting', updated_at = now()
     WHERE id = (
       SELECT id FROM materials WHERE status = 'pending' ORDER BY created_at
       FOR UPDATE SKIP LOCKED LIMIT 1
     ) AND status = 'pending'
     RETURNING id, project_id, storage_key`,
  );
  const row = rows[0];
  if (!row) return null;
  return { id: row.id, projectId: row.project_id, storageKey: row.storage_key };
}

async function markitdown(filenameWithPath: string, mountDir: string): Promise<string> {
  // 在一次性容器里解析不可信文档：断网、只读根、限额
  const { stdout } = await execFileAsync(
    "docker",
    [
      "run",
      "--rm",
      "--network",
      "none",
      "--read-only",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--pids-limit",
      "256",
      "--memory",
      "768m",
      "-e",
      "HOME=/tmp",
      "--tmpfs",
      "/tmp:rw,size=256m,mode=1777",
      "-v",
      `${mountDir}:/in:ro`,
      env.RUNNER_IMAGE,
      "markitdown",
      `/in/${filenameWithPath}`,
    ],
    { timeout: 2 * 60 * 1000, maxBuffer: 32 * 1024 * 1024 },
  );
  return String(stdout);
}

export async function convertOnePendingMaterial(): Promise<boolean> {
  const material = await claimPendingMaterial();
  if (!material) return false;

  try {
    const mountDir = path.join(storageDir, path.dirname(material.storageKey));
    const filename = path.basename(material.storageKey);
    const markdown = await markitdown(filename, mountDir);

    const outPath = path.join(materialsMdDir, material.projectId, `${material.id}.md`);
    await mkdir(path.dirname(outPath), { recursive: true });
    await writeFile(outPath, markdown, "utf8");

    await pool.query(
      "UPDATE materials SET status = 'ready', md_key = $2, error = NULL, updated_at = now() WHERE id = $1",
      [material.id, `materials/${material.projectId}/${material.id}.md`],
    );
  } catch (err) {
    const message =
      (err as { stderr?: string; message?: string }).stderr ||
      (err as Error).message ||
      "convert failed";
    await pool.query(
      "UPDATE materials SET status = 'failed', error = $2, updated_at = now() WHERE id = $1",
      [material.id, message.slice(0, 500)],
    );
  }
  return true;
}
