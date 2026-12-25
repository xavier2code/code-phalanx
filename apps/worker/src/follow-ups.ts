/** 追问建议落库：配对 suggest_follow_ups 的 tool_execution_start / end，执行成功才写，且以最后一次成功调用为准。 */
import { pool } from "./db";
import { sanitizeFollowUpItems } from "./follow-up-suggestions";

export class FollowUpToolTracker {
  private calls = new Map<string, unknown>();

  async handle(runId: string, record: Record<string, any>): Promise<void> {
    if (record.toolName !== "suggest_follow_ups") return;
    const id = typeof record.toolCallId === "string" ? record.toolCallId : "";
    if (!id) return;
    if (record.type === "tool_execution_start") {
      this.calls.set(id, record.args ?? {});
      return;
    }
    if (record.type === "tool_execution_end") {
      const args = this.calls.get(id);
      this.calls.delete(id);
      if (!args || record.isError) return;
      const items = sanitizeFollowUpItems(args);
      if (items.length === 0) return;
      // 门禁失败回灌后 Agent 会在最终回复后再调一次：整组替换，只保留最后成功的那一组
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("DELETE FROM run_follow_up_suggestions WHERE run_id = $1", [runId]);
        for (const item of items) {
          await client.query(
            "INSERT INTO run_follow_up_suggestions (run_id, tool_call_id, idx, text) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
            [runId, id, item.idx, item.text],
          );
        }
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    }
  }
}
