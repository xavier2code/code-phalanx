/** 目标驱动执行的纯函数与常量：状态机、推进判定、下一轮提示词模板。
 * 不 import 任何 Node / 浏览器 API；DLP 与轮次闸由调用方各自处理。
 */

export const GOAL_MAX_ROUNDS_DEFAULT: number | null = null; // 不限
export const GOAL_MAX_TOTAL_RUNS = 50; // 目标级累计上限（「不限」时唯一的安全网）
export const GOAL_MAX_DURATION_HOURS = 24;

export type GoalStatus = "active" | "paused" | "done" | "blocked" | "usage_limited" | "rounds_exhausted";
export type GoalReportStatus = "done" | "blocked" | "in_progress";

export interface GoalReport {
  status: GoalReportStatus;
  summary: string;
}

export interface GoalState {
  id: string;
  conversationId: string;
  title: string;
  description: string;
  maxRounds: number | null;
  currentRound: number;
  status: GoalStatus;
  totalRuns: number;
  startedAt: Date;
}

/** Agent 上报的原始入参规范化 */
export function normalizeGoalReport(input: unknown): GoalReport | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  const status = raw.status;
  if (status !== "done" && status !== "blocked" && status !== "in_progress") return null;
  const summary = typeof raw.summary === "string" ? raw.summary.trim() : "";
  if (!summary || summary.length > 2000) return null;
  return { status, summary };
}

/** 一轮 Run 结束后，目标接下来该做什么 */
export type GoalNextAction =
  | { kind: "done"; reason: string }
  | { kind: "blocked"; reason: string }
  | { kind: "paused"; reason: string }
  | { kind: "usage_limited"; reason: string }
  | { kind: "rounds_exhausted"; reason: string }
  | { kind: "continue"; nextPrompt: string };

export function decideGoalNextAction(goal: GoalState, report: GoalReport | null, budgetExceeded: boolean): GoalNextAction {
  // 手动暂停优先：用户点了暂停，即使 Agent 说 in_progress 也不再开新轮
  if (goal.status === "paused") return { kind: "paused", reason: "用户已暂停" };
  // Agent 自报完成 / 阻塞
  if (report?.status === "done") return { kind: "done", reason: report.summary };
  if (report?.status === "blocked") return { kind: "blocked", reason: report.summary };
  // 用量受限：单次运行闸或目标级累计上限
  if (budgetExceeded) return { kind: "usage_limited", reason: "单次运行用量受限" };
  if (goal.totalRuns >= GOAL_MAX_TOTAL_RUNS) return { kind: "usage_limited", reason: `目标累计 ${goal.totalRuns} 次运行，达到上限 ${GOAL_MAX_TOTAL_RUNS}` };
  const hours = (Date.now() - goal.startedAt.getTime()) / 3600_000;
  if (hours >= GOAL_MAX_DURATION_HOURS) return { kind: "usage_limited", reason: `目标已运行 ${Math.round(hours)} 小时，达到上限 ${GOAL_MAX_DURATION_HOURS} 小时` };
  // 最大轮数
  if (goal.maxRounds !== null && goal.currentRound >= goal.maxRounds) {
    return { kind: "rounds_exhausted", reason: `已达到最大轮数 ${goal.maxRounds}` };
  }
  // Agent 没上报状态：视为 in_progress，继续推进（每轮不必有产物变化）
  const lastSummary = report?.summary ?? "上一轮完成，继续推进";
  return { kind: "continue", nextPrompt: buildNextGoalPrompt(goal, lastSummary) };
}

/** 下一轮提示词：目标 + 上一轮摘要 + 继续推进指令 */
export function buildNextGoalPrompt(goal: GoalState, lastSummary: string): string {
  return `继续推进目标「${goal.title}」。

目标描述：
${goal.description}

上一轮进展（第 ${goal.currentRound} 轮）：
${lastSummary}

请继续推进这个目标。完成后用 report_goal_status 工具上报状态（done / blocked / in_progress）与一段简短摘要；如果尚未完成，说明下一步计划。`;
}
