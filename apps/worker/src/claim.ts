import { execFile } from "node:child_process";
import { access, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { pool } from "./db";
import { cleanupOrphanArtifacts } from "./housekeeping";
import { workspacesDir, skillImportsDir } from "./paths";
import type { RunRow } from "./workspace";

const execFileAsync = promisify(execFile);

export interface RestartCleanup {
  staleRuns: number;
  staleOperations: number;
  staleSkillImports: number;
  staleMaterials: number;
  agentDirs: number;
  containers: number;
  /** 孤儿产物（没有 DB 行的文件）删除数，按类型 */
  artifacts: Record<string, number>;
}

/**
 * worker 启动时清理上次进程被杀/崩溃后的残留：
 * - runs / materials 的中间态 → 标失败（单 worker 部署，启动时不可能有本进程的在途任务）
 * - 残留的 .pi-run/agent 目录 → 删除（里面有解密后的模型 Key，不能留盘）
 * - 残留的 phalanx-run-* 容器 → 强删（pi 容器不随 worker 退出）
 * - 没有 DB 行的产物（previews / versions / 材料 md / uploads / workspaces）→ 删除（housekeeping.ts）
 */
export async function cleanupAfterRestart(): Promise<RestartCleanup> {
  const staleRuns = await resetStaleRuns();
  const staleOperations = await resetStaleSessionOperations();
  const staleSkillImports = await resetStaleSkillImports();
  const staleMaterials = await resetStaleMaterials();
  const agentDirs = await removeStaleAgentDirs();
  const containers = await removeStaleContainers();
  const artifacts = await cleanupOrphanArtifacts();
  return { staleRuns, staleOperations, staleSkillImports, staleMaterials, agentDirs, containers, artifacts: artifacts._counts };
}

async function resetStaleSessionOperations(): Promise<number> {
  const { rowCount } = await pool.query(
    `UPDATE session_operations
        SET status = 'failed', error = 'worker 重启导致会话操作中断', finished_at = now(), updated_at = now()
      WHERE status IN ('queued', 'running')`,
  );
  return rowCount ?? 0;
}

export async function resetStaleRuns(): Promise<number> {
  // 单 worker 部署：启动时把上次进程遗留的未结束运行标记失败。
  // 以后多 worker 时改为只清理 worker_id = 自己 的记录。
  const { rowCount } = await pool.query(
    `UPDATE runs
        SET status = 'failed', error_code = 'worker_restarted',
            error_message = 'worker 重启导致任务中断', finished_at = now(), updated_at = now()
      WHERE status IN ('preparing', 'running', 'publishing')`,
  );
  return rowCount ?? 0;
}

async function resetStaleSkillImports(): Promise<number> {
  const { rowCount } = await pool.query(
    `UPDATE skill_imports SET status = 'failed', error = 'worker 重启导致仓库导入中断', finished_at = now(), updated_at = now()
      WHERE status = 'running'`,
  );
  await rm(skillImportsDir, { recursive: true, force: true });
  return rowCount ?? 0;
}

async function resetStaleMaterials(): Promise<number> {
  // markitdown 转换中途 worker 死掉，材料会永远卡在 converting
  const { rowCount } = await pool.query(
    `UPDATE materials
        SET status = 'failed', error = 'worker 重启导致转换中断，请重新上传', updated_at = now()
      WHERE status = 'converting'`,
  );
  return rowCount ?? 0;
}

async function removeStaleAgentDirs(): Promise<number> {
  let removed = 0;
  let entries;
  try {
    entries = await readdir(workspacesDir, { withFileTypes: true });
  } catch {
    return 0; // workspaces 目录还不存在
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(workspacesDir, entry.name, ".pi-run");
    try {
      await access(dir);
    } catch {
      continue;
    }
    await rm(dir, { recursive: true, force: true });
    removed += 1;
  }
  return removed;
}

async function removeStaleContainers(): Promise<number> {
  try {
    const { stdout } = await execFileAsync(
      "docker",
      ["ps", "-aq", "--filter", "name=^phalanx-run-"],
      { timeout: 15_000 },
    );
    const ids = String(stdout)
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    if (ids.length === 0) return 0;
    await execFileAsync("docker", ["rm", "-f", ...ids], { timeout: 30_000 });
    return ids.length;
  } catch (err) {
    console.warn("[worker] stale container cleanup skipped:", (err as Error).message);
    return 0;
  }
}

export interface SessionOperationRow {
  id: string;
  projectId: string;
  userId: string;
  kind: "compact" | "reset";
  credentialId: string | null;
  provider: string | null;
  model: string | null;
  thinkingLevel: string | null;
  customInstructions: string | null;
}

/** 会话操作只在项目没有活跃 run 时抢占；run 抢占侧也会反向排除活跃操作 */
export async function claimNextSessionOperation(): Promise<SessionOperationRow | null> {
  const { rows } = await pool.query(
    `UPDATE session_operations
        SET status = 'running', started_at = now(), updated_at = now()
      WHERE id = (
        SELECT o.id FROM session_operations o
         WHERE o.status = 'queued'
           AND NOT EXISTS (
             SELECT 1 FROM runs r
              WHERE r.project_id = o.project_id
                AND r.status IN ('queued', 'preparing', 'running', 'publishing')
           )
         ORDER BY o.created_at
         FOR UPDATE SKIP LOCKED LIMIT 1
       ) AND status = 'queued'
     RETURNING id, project_id, user_id, kind, credential_id, provider, model, thinking_level, custom_instructions`,
  );
  const row = rows[0];
  return row
    ? {
        id: row.id,
        projectId: row.project_id,
        userId: row.user_id,
        kind: row.kind,
        credentialId: row.credential_id,
        provider: row.provider,
        model: row.model,
        thinkingLevel: row.thinking_level,
        customInstructions: row.custom_instructions,
      }
    : null;
}

/** 续写抢占：取出同一 Run 的下一条消息，parentRunId / parentEntryId 原样继承，绝不创建子分支。 */
export async function claimNextRunMessage(workerId: string): Promise<RunRow | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `WITH next_message AS (
         SELECT id, run_id, prompt, material_ids, credential_id
           FROM run_messages
          WHERE status = 'queued'
            AND NOT EXISTS (
              SELECT 1 FROM session_operations o
               WHERE o.project_id = run_messages.run_id AND o.status = 'running'
            )
          ORDER BY seq
          FOR UPDATE SKIP LOCKED LIMIT 1
       ), claimed_run AS (
         UPDATE runs
            SET status = 'preparing', worker_id = $1, locked_at = now(),
                started_at = COALESCE(started_at, now()), updated_at = now()
          WHERE id = (SELECT run_id FROM next_message)
         RETURNING id, project_id, user_id, prompt, material_ids, agent_session_id,
                   parent_run_id, parent_entry_id, start_entry_id, end_entry_id, base_version_id,
                   provider, model, thinking_level, credential_id, kind, restore_from_version_id
       ), claimed_message AS (
         UPDATE run_messages
            SET status = 'preparing', started_at = now(), updated_at = now()
          WHERE id = (SELECT id FROM next_message)
         RETURNING id
       )
       SELECT claimed_run.*, next_message.id AS message_id,
              next_message.prompt AS message_prompt,
              next_message.material_ids AS message_material_ids,
              next_message.credential_id AS message_credential_id
         FROM claimed_run, next_message, claimed_message`,
      [workerId],
    );
    await client.query("COMMIT");
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      projectId: row.project_id,
      userId: row.user_id,
      prompt: row.message_prompt ?? row.prompt,
      materialIds: row.message_material_ids ?? row.material_ids ?? [],
      agentSessionId: row.agent_session_id,
      parentRunId: row.parent_run_id ?? null,
      parentEntryId: row.parent_entry_id ?? null,
      startEntryId: row.start_entry_id ?? null,
      endEntryId: row.end_entry_id ?? null,
      baseVersionId: row.base_version_id ?? null,
      provider: row.provider,
      model: row.model,
      thinkingLevel: row.thinking_level,
      credentialId: row.message_credential_id ?? row.credential_id,
      kind: row.kind ?? "generate",
      restoreFromVersionId: row.restore_from_version_id ?? null,
      messageId: row.message_id,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function claimNextRun(workerId: string): Promise<RunRow | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `UPDATE runs
          SET status = 'preparing', worker_id = $1, locked_at = now(), started_at = now(), updated_at = now()
        WHERE id = (
          SELECT id FROM runs WHERE status = 'queued'
            AND NOT EXISTS (
              SELECT 1 FROM session_operations o
               WHERE o.project_id = runs.project_id AND o.status = 'running'
            )
          ORDER BY created_at
          FOR UPDATE SKIP LOCKED LIMIT 1
        ) AND status = 'queued'
        RETURNING id, project_id, user_id, prompt, material_ids, agent_session_id,
                  parent_run_id, parent_entry_id, start_entry_id, end_entry_id, base_version_id,
                  provider, model, thinking_level, credential_id, kind, restore_from_version_id`,
      [workerId],
    );
    await client.query("COMMIT");
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      projectId: row.project_id,
      userId: row.user_id,
      prompt: row.prompt,
      materialIds: row.material_ids ?? [],
      agentSessionId: row.agent_session_id,
      parentRunId: row.parent_run_id ?? null,
      parentEntryId: row.parent_entry_id ?? null,
      startEntryId: row.start_entry_id ?? null,
      endEntryId: row.end_entry_id ?? null,
      baseVersionId: row.base_version_id ?? null,
      provider: row.provider,
      model: row.model,
      thinkingLevel: row.thinking_level,
      credentialId: row.credential_id,
      kind: row.kind ?? "generate",
      restoreFromVersionId: row.restore_from_version_id ?? null,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
