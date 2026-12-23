import { pool } from "./db";
import { dlpScan } from "../../../runner/resources/extensions/dlp-rules";
import type { ProjectMemoryState } from "./memory-prompt";

export async function loadProjectMemoryState(projectId: string): Promise<ProjectMemoryState> {
  const { rows: project } = await pool.query<{ memory_enabled: boolean }>("SELECT memory_enabled FROM projects WHERE id = $1", [projectId]);
  const { rows } = await pool.query<{ id: string; content: string }>(
    "SELECT id, content FROM project_memories WHERE project_id = $1 ORDER BY created_at, id LIMIT 50",
    [projectId],
  );
  return { enabled: project[0]?.memory_enabled ?? true, entries: rows };
}

export async function captureProjectMemorySuggestion(
  projectId: string,
  runId: string,
  toolCallId: string,
  args: { content?: unknown; reason?: unknown },
): Promise<void> {
  if (typeof args.content !== "string" || !args.content.trim() || args.content.length > 2000) return;
  if (args.reason != null && (typeof args.reason !== "string" || args.reason.length > 500)) return;
  const content = args.content.trim();
  const reason = typeof args.reason === "string" ? args.reason.trim() : "";
  if (dlpScan(content, "high").length > 0 || dlpScan(reason, "high").length > 0) return;
  // 关闭项目记忆时不更新；唯一索引防止重试 / 回放重复插入
  await pool.query(
    `INSERT INTO project_memory_suggestions (project_id, run_id, tool_call_id, content, reason)
     SELECT p.id, $2, $3, $4, $5 FROM projects p WHERE p.id = $1 AND p.memory_enabled
     ON CONFLICT DO NOTHING`,
    [projectId, runId, toolCallId, content, reason || null],
  );
}

/** 配对工具 start/end：只有执行成功才落待确认建议。 */
export class ProjectMemoryToolTracker {
  private calls = new Map<string, { content?: unknown; reason?: unknown }>();

  async handle(projectId: string, runId: string, record: Record<string, any>): Promise<void> {
    if (record.toolName !== "suggest_project_memory") return;
    const id = typeof record.toolCallId === "string" ? record.toolCallId : "";
    if (!id) return;
    if (record.type === "tool_execution_start") {
      this.calls.set(id, (record.args ?? {}) as { content?: unknown; reason?: unknown });
      return;
    }
    if (record.type === "tool_execution_end") {
      const args = this.calls.get(id);
      this.calls.delete(id);
      if (args && !record.isError) await captureProjectMemorySuggestion(projectId, runId, id, args);
    }
  }
}
