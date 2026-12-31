import { execFile } from "node:child_process";
import type { Dirent } from "node:fs";
import { access, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { pool } from "./db";
import { cleanupOrphanArtifacts } from "./housekeeping";
import { workspacesDir, skillImportsDir, dependencyInstallsDir } from "./paths";
import type { RunRow } from "./workspace";

const execFileAsync = promisify(execFile);

export interface RestartCleanup {
  staleRuns: number;
  staleOperations: number;
  staleSkillImports: number;
  staleMaterials: number;
  staleDependencyRequests: number;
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
 * - 没有 DB 行的产物（previews / runs / 材料 md / uploads / workspaces）→ 删除（housekeeping.ts）
 */
export async function cleanupAfterRestart(): Promise<RestartCleanup> {
  const staleRuns = await resetStaleRuns();
  const staleOperations = await resetStaleSessionOperations();
  const staleSkillImports = await resetStaleSkillImports();
  const staleMaterials = await resetStaleMaterials();
  const staleDependencyRequests = await resetStaleDependencyRequests();
  await rm(dependencyInstallsDir, { recursive: true, force: true });
  const agentDirs = await removeStaleAgentDirs();
  const containers = await removeStaleContainers();
  const artifacts = await cleanupOrphanArtifacts();
  return { staleRuns, staleOperations, staleSkillImports, staleMaterials, staleDependencyRequests, agentDirs, containers, artifacts: artifacts._counts };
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
  // 单 worker 部署：启动时把上次进程遗留的未结束运行标记失败；用户已请求取消的运行保持取消语义。
  // 以后多 worker 时改为只清理 worker_id = 自己 的记录。
  const { rowCount } = await pool.query(
    `UPDATE runs
        SET status = CASE WHEN cancel_requested_at IS NOT NULL THEN 'canceled' ELSE 'failed' END,
            error_code = CASE WHEN cancel_requested_at IS NOT NULL THEN 'canceled' ELSE 'worker_restarted' END,
            error_message = CASE WHEN cancel_requested_at IS NOT NULL THEN '用户取消了运行' ELSE 'worker 重启导致任务中断' END,
            finished_at = now(), updated_at = now()
      WHERE status IN ('preparing', 'running', 'publishing', 'waiting_approval')`,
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

async function resetStaleDependencyRequests(): Promise<number> {
  const { rowCount } = await pool.query(
    `UPDATE dependency_requests dr
        SET status = CASE WHEN r.status = 'canceled' THEN 'denied' ELSE 'failed' END,
            decision = CASE WHEN r.status = 'canceled' THEN 'deny' ELSE dr.decision END,
            error = CASE WHEN r.status = 'canceled' THEN '用户取消了运行' ELSE 'worker 重启导致依赖安装中断' END,
            finished_at = now(), updated_at = now()
       FROM runs r
      WHERE r.id = dr.run_id
        AND (
          dr.status = 'installing'
          OR (dr.status IN ('pending_repository_approval', 'pending_approval', 'resolving', 'approved')
              AND r.status IN ('failed', 'canceled'))
        )`,
  );
  await pool.query(
    "UPDATE dependency_requests SET staging_ready = false, updated_at = now() WHERE status IN ('pending_approval','approved')",
  );
  await pool.query(
    `UPDATE dependency_repository_tests
        SET status = 'failed', error = 'worker 重启导致仓库测试中断', finished_at = now()
      WHERE status IN ('queued','running')`,
  );
  return rowCount ?? 0;
}

async function removeStaleAgentDirs(): Promise<number> {
  let removed = 0;
  let entries: Dirent[];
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
      ["ps", "-aq", "--filter", "name=^phalanx-"],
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
  conversationId: string;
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
                AND r.status IN ('queued', 'preparing', 'running', 'publishing', 'waiting_approval')
           )
         ORDER BY o.created_at
         FOR UPDATE SKIP LOCKED LIMIT 1
       ) AND status = 'queued'
     RETURNING id, project_id, user_id, conversation_id, kind, credential_id, provider, model, thinking_level, custom_instructions`,
  );
  const row = rows[0];
  return row
    ? {
        id: row.id,
        projectId: row.project_id,
        userId: row.user_id,
        conversationId: row.conversation_id,
        kind: row.kind,
        credentialId: row.credential_id,
        provider: row.provider,
        model: row.model,
        thinkingLevel: row.thinking_level,
        customInstructions: row.custom_instructions,
      }
    : null;
}

export async function claimNextRun(workerId: string): Promise<RunRow | null> {
  const { rows } = await pool.query(
    `UPDATE runs
        SET status = 'preparing', worker_id = $1, locked_at = now(),
            started_at = COALESCE(started_at, now()), execution_seq = execution_seq + 1, updated_at = now()
      WHERE id = (
        SELECT id FROM runs WHERE status = 'queued'
          AND NOT EXISTS (
            SELECT 1 FROM session_operations o
             WHERE o.project_id = runs.project_id AND o.status = 'running'
          )
        ORDER BY created_at
        FOR UPDATE SKIP LOCKED LIMIT 1
      ) AND status = 'queued'
      RETURNING id, project_id, user_id, conversation_id, prompt, material_ids, agent_session_id,
                start_entry_id, end_entry_id, execution_seq, resume_dependency_request_id,
                initial_output_hash, provider, model, thinking_level, credential_id`,
    [workerId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    projectId: row.project_id,
    userId: row.user_id,
    conversationId: row.conversation_id,
    prompt: row.prompt,
    materialIds: row.material_ids ?? [],
    agentSessionId: row.agent_session_id,
    startEntryId: row.start_entry_id ?? null,
    endEntryId: row.end_entry_id ?? null,
    executionSeq: Number(row.execution_seq ?? 1),
    resumeDependencyRequestId: row.resume_dependency_request_id ?? null,
    initialOutputHash: row.initial_output_hash ?? null,
    provider: row.provider,
    model: row.model,
    thinkingLevel: row.thinking_level,
    credentialId: row.credential_id,
  };
}
