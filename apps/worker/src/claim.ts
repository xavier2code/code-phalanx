import { pool } from "./db";
import type { RunRow } from "./workspace";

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

export async function claimNextRun(workerId: string): Promise<RunRow | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `UPDATE runs
          SET status = 'preparing', worker_id = $1, locked_at = now(), started_at = now(), updated_at = now()
        WHERE id = (
          SELECT id FROM runs WHERE status = 'queued' ORDER BY created_at
          FOR UPDATE SKIP LOCKED LIMIT 1
        ) AND status = 'queued'
        RETURNING id, project_id, user_id, prompt, material_ids, agent_session_id,
                  provider, model, thinking_level, credential_id`,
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
      provider: row.provider,
      model: row.model,
      thinkingLevel: row.thinking_level,
      credentialId: row.credential_id,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
