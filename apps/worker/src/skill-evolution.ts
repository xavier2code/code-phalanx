/** Skill 自进化建议落库：配对 suggest_skill 的 tool_execution_start / end，执行成功才写。
 * 开关关闭时不记录（对照 memory_enabled 的规则 28）；30 天未采纳自动过期。
 */
import { pool } from "./db";
import { isValidSkillName } from "@phalanx/shared";
import { normalizeSkillSuggestion } from "../../../runner/resources/extensions/skill-suggestion-rules";
import { dlpScan } from "../../../runner/resources/extensions/dlp-rules";

export async function captureSkillSuggestion(
  projectId: string,
  runId: string,
  toolCallId: string,
  args: unknown,
): Promise<void> {
  const input = normalizeSkillSuggestion(args);
  if (!input) return;
  if (!isValidSkillName(input.name)) return;
  if (dlpScan(input.draft, "high").length > 0 || dlpScan(input.description, "high").length > 0 || dlpScan(input.reason, "high").length > 0) return;
  // 关闭项目技能自进化时不记录；唯一索引防止重试 / 回放重复插入
  await pool.query(
    `INSERT INTO skill_suggestions (project_id, run_id, tool_call_id, name, description, reason, draft)
     SELECT p.id, $2, $3, $4, $5, $6, $7 FROM projects p WHERE p.id = $1 AND p.skill_evolution_enabled
     ON CONFLICT DO NOTHING`,
    [projectId, runId, toolCallId, input.name, input.description, input.reason, input.draft],
  );
}

/** 配对工具 start/end：只有执行成功才落建议。 */
export class SkillSuggestionToolTracker {
  private calls = new Map<string, unknown>();

  async handle(projectId: string, runId: string, record: Record<string, any>): Promise<void> {
    if (record.toolName !== "suggest_skill") return;
    const id = typeof record.toolCallId === "string" ? record.toolCallId : "";
    if (!id) return;
    if (record.type === "tool_execution_start") {
      this.calls.set(id, record.args ?? {});
      return;
    }
    if (record.type === "tool_execution_end") {
      const args = this.calls.get(id);
      this.calls.delete(id);
      if (args && !record.isError) await captureSkillSuggestion(projectId, runId, id, args);
    }
  }
}

/** worker 启动时把过期 pending 建议落成 expired（照 housekeeping.ts 只在启动时做，不加运行时周期任务）。 */
export async function expireStaleSkillSuggestions(): Promise<number> {
  const { rowCount } = await pool.query(
    "UPDATE skill_suggestions SET status = 'expired' WHERE status = 'pending' AND expires_at <= now()",
  );
  return rowCount ?? 0;
}
