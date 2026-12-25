/** 目标推进：Run 成功结束后检查目标状态，决定是否在同一会话下创建下一个 Run。
 * 不引入新队列；目标推进只是「自动在该会话下创建下一个 Run」，复用 runs_one_active_per_project 互斥。
 */
import { pool } from "./db";
import { decideGoalNextAction, type GoalState, type GoalReport } from "../../../runner/resources/extensions/goal-rules";
import { budgetExceededDetail } from "./run-limits";
import { env } from "./env";

export interface GoalRow {
  id: string;
  projectId: string;
  conversationId: string;
  title: string;
  description: string;
  maxRounds: number | null;
  status: string;
  currentRound: number;
  createdBy: string | null;
  createdAt: Date;
  finishedAt: Date | null;
  lastError: string | null;
}

/** 从 Run 关联的目标读取状态 */
export async function loadGoalForRun(runId: string): Promise<GoalRow | null> {
  const { rows } = await pool.query<GoalRow>(
    `SELECT g.* FROM goals g JOIN runs r ON r.goal_id = g.id WHERE r.id = $1`,
    [runId],
  );
  return rows[0] ?? null;
}

/** 读取该目标已推进的 Run 数（用于累计上限） */
export async function countGoalRuns(goalId: string): Promise<number> {
  const { rows } = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM runs WHERE goal_id = $1`,
    [goalId],
  );
  return parseInt(rows[0]?.count ?? "0", 10);
}

/** 读取 Agent 最近一次 report_goal_status 的调用结果 */
export async function readLatestGoalReport(runId: string): Promise<GoalReport | null> {
  const { rows } = await pool.query<{ payload: any }>(
    `SELECT payload FROM run_events WHERE run_id = $1 AND kind = 'tool' AND payload->>'tool' = 'report_goal_status' ORDER BY seq DESC LIMIT 1`,
    [runId],
  );
  if (!rows[0]) return null;
  const payload = rows[0].payload;
  return {
    status: payload?.args?.status ?? "in_progress",
    summary: payload?.args?.summary ?? "",
  };
}

/** Run 成功结束后调用：决定目标下一步，必要时创建下一个 Run。 */
export async function advanceGoalIfNeeded(runId: string): Promise<void> {
  const goal = await loadGoalForRun(runId);
  if (!goal || goal.status !== "active") return;

  const report = await readLatestGoalReport(runId);
  const totalRuns = await countGoalRuns(goal.id);
  const goalState: GoalState = {
    id: goal.id,
    conversationId: goal.conversationId,
    title: goal.title,
    description: goal.description,
    maxRounds: goal.maxRounds,
    currentRound: goal.currentRound + 1,
    status: goal.status as GoalState["status"],
    totalRuns,
    startedAt: goal.createdAt,
  };

  const action = decideGoalNextAction(goalState, report, false);

  switch (action.kind) {
    case "done":
      await pool.query("UPDATE goals SET status = 'done', finished_at = now(), last_error = NULL WHERE id = $1", [goal.id]);
      console.log(`[worker] goal ${goal.id} done: ${action.reason}`);
      return;
    case "blocked":
      await pool.query("UPDATE goals SET status = 'blocked', finished_at = now(), last_error = $2 WHERE id = $1", [goal.id, action.reason]);
      console.log(`[worker] goal ${goal.id} blocked: ${action.reason}`);
      return;
    case "paused":
      console.log(`[worker] goal ${goal.id} paused by user`);
      return;
    case "usage_limited":
      await pool.query("UPDATE goals SET status = 'usage_limited', finished_at = now(), last_error = $2 WHERE id = $1", [goal.id, action.reason]);
      console.log(`[worker] goal ${goal.id} usage limited: ${action.reason}`);
      return;
    case "rounds_exhausted":
      await pool.query("UPDATE goals SET status = 'rounds_exhausted', finished_at = now(), last_error = $2 WHERE id = $1", [goal.id, action.reason]);
      console.log(`[worker] goal ${goal.id} rounds exhausted: ${action.reason}`);
      return;
    case "continue":
      await createNextGoalRun(goal, action.nextPrompt);
      return;
  }
}

/** 在目标所属会话下创建下一个 Run（与用户手动发送走同一条插入逻辑）。 */
async function createNextGoalRun(goal: GoalRow, prompt: string): Promise<void> {
  const [conversation] = await pool.query<{ id: string; projectId: string; agentSessionId: string; userId: string }>(
    `SELECT id, project_id AS "projectId", agent_session_id AS "agentSessionId", user_id AS "userId" FROM project_conversations WHERE id = $1`,
    [goal.conversationId],
  ).then((r) => r.rows);
  if (!conversation) {
    await pool.query("UPDATE goals SET status = 'blocked', finished_at = now(), last_error = '会话不存在' WHERE id = $1", [goal.id]);
    return;
  }

  // 用目标创建者的默认 Key
  const credential = goal.createdBy
    ? (await pool.query(
        `SELECT * FROM provider_credentials WHERE user_id = $1 ORDER BY is_default DESC LIMIT 1`,
        [goal.createdBy],
      )).rows[0]
    : null;
  if (!credential) {
    await pool.query("UPDATE goals SET status = 'blocked', finished_at = now(), last_error = '目标创建者没有配置模型 Key' WHERE id = $1", [goal.id]);
    return;
  }

  // 检查项目是否已有活跃 Run（runs_one_active_per_project 会兜底，但先检查给可读原因）
  const { rows: active } = await pool.query<{ id: string }>(
    `SELECT id FROM runs WHERE project_id = $1 AND status IN ('queued','preparing','running','publishing') LIMIT 1`,
    [goal.projectId],
  );
  if (active.length > 0) {
    console.log(`[worker] goal ${goal.id}: project has active run, will retry next tick`);
    return;
  }

  const [run] = await pool.query(
    `INSERT INTO runs (project_id, user_id, conversation_id, agent_session_id, prompt, material_ids, provider, model, thinking_level, credential_id, goal_id)
     VALUES ($1, $2, $3, $4, $5, '{}', $6, $7, $8, $9, $10)
     RETURNING id`,
    [
      goal.projectId,
      conversation.userId,
      conversation.id,
      conversation.agentSessionId,
      prompt,
      credential.provider,
      credential.defaultModel,
      credential.thinkingLevel,
      credential.id,
      goal.id,
    ],
  ).then((r) => r.rows);

  await pool.query("UPDATE goals SET current_round = current_round + 1, updated_at = now() WHERE id = $1", [goal.id]);
  await pool.query("UPDATE project_conversations SET updated_at = now() WHERE id = $1", [goal.conversationId]);
  console.log(`[worker] goal ${goal.id} round ${goal.currentRound + 1}: created run ${run!.id}`);
}
