import { pool } from "./db";
import { sanitizeDetailed } from "./events";
import type { PiRpc, PiSessionEntry } from "./rpc";
import type { RunRow } from "./workspace";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : { value };
}

/** 只保存 UI 所需的安全投影，不暴露 system 提示、压缩摘要或原始 JSONL。 */
export function projectSessionEntry(entry: PiSessionEntry): {
  role: string | null;
  payload: Record<string, unknown>;
} {
  if (entry.type === "message") {
    const message = (entry.message ?? {}) as { role?: unknown; content?: unknown };
    const role = typeof message.role === "string" ? message.role : null;
    if (role === "system") return { role, payload: {} };
    const safe = sanitizeDetailed({ role, content: message.content ?? [] }, 12_000).value;
    return { role, payload: { message: safe } };
  }
  if (entry.type === "compaction") {
    return {
      role: null,
      payload: {
        ...(typeof entry.firstKeptEntryId === "string" ? { firstKeptEntryId: entry.firstKeptEntryId } : {}),
        ...(typeof entry.tokensBefore === "number" ? { tokensBefore: entry.tokensBefore } : {}),
      },
    };
  }
  if (entry.type === "branch_summary") {
    return { role: null, payload: { ...(typeof entry.fromId === "string" ? { fromId: entry.fromId } : {}) } };
  }
  if (entry.type === "custom") {
    const customType = typeof entry.customType === "string" ? entry.customType : "custom";
    if (customType !== "phalanx.audit") return { role: null, payload: { customType } };
    return { role: null, payload: { customType, data: sanitizeDetailed(entry.data ?? {}, 4_000).value } };
  }
  if (["model_change", "thinking_level_change", "label"].includes(entry.type)) {
    return { role: null, payload: asRecord(sanitizeDetailed(entry, 2_000).value) };
  }
  return { role: null, payload: {} };
}

interface ConversationState {
  agentSessionId: string | null;
  currentEntryId: string | null;
  derivedFromRunId: string | null;
  derivedFromEntryId: string | null;
  sourceAgentSessionId: string | null;
}

async function loadConversationState(run: RunRow): Promise<ConversationState> {
  const { rows } = await pool.query<{
    agent_session_id: string | null;
    current_entry_id: string | null;
    derived_from_run_id: string | null;
    derived_from_entry_id: string | null;
    source_agent_session_id: string | null;
  }>(
    `SELECT c.agent_session_id, c.current_entry_id,
            c.derived_from_run_id, c.derived_from_entry_id,
            source.agent_session_id AS source_agent_session_id
       FROM project_conversations c
       LEFT JOIN runs source ON source.id = c.derived_from_run_id
      WHERE c.id = $1 AND c.project_id = $2 AND c.user_id = $3 AND c.deleted_at IS NULL`,
    [run.conversationId, run.projectId, run.userId],
  );
  const row = rows[0];
  if (!row) throw Object.assign(new Error("会话不存在或已删除"), { code: "conversation_not_found" });
  return {
    agentSessionId: row.agent_session_id,
    currentEntryId: row.current_entry_id,
    derivedFromRunId: row.derived_from_run_id,
    derivedFromEntryId: row.derived_from_entry_id,
    sourceAgentSessionId: row.source_agent_session_id,
  };
}

/** 派生首次运行先打开来源 Session，clone 后同一个 Pi 进程会切到新 Session。 */
export async function sessionIdForRunStart(run: RunRow): Promise<string> {
  const state = await loadConversationState(run);
  const sessionId = state.agentSessionId ?? state.sourceAgentSessionId;
  if (!sessionId) {
    throw Object.assign(new Error("会话尚未初始化，且缺少可派生的来源上下文"), { code: "session_unavailable" });
  }
  return sessionId;
}

/** 维护一次 Run 的 Pi 追加游标，并把最新 leaf 写回所属会话。 */
export class RunSessionTracker {
  private cursor: string | undefined;
  private leafId: string | null = null;

  constructor(private run: RunRow, private rpc: PiRpc) {}

  async initialize(): Promise<void> {
    const state = await loadConversationState(this.run);
    let expectedLeaf = state.currentEntryId;

    if (!state.agentSessionId) {
      if (!state.derivedFromRunId || !state.derivedFromEntryId) {
        throw Object.assign(new Error("派生会话缺少来源运行或上下文节点"), { code: "derivation_unavailable" });
      }
      await this.rpc.navigateTree(state.derivedFromEntryId);
      const cloned = await this.rpc.clone();
      if (!cloned.success) throw Object.assign(new Error(cloned.error ?? "Pi 派生会话失败"), { code: "session_clone_failed" });
      if ((cloned.data as { cancelled?: unknown } | undefined)?.cancelled) {
        throw Object.assign(new Error("Pi 取消了会话派生"), { code: "session_clone_failed" });
      }
      const statsResponse = await this.rpc.getSessionStats();
      const sessionId = (statsResponse.data as { sessionId?: unknown } | undefined)?.sessionId;
      if (!statsResponse.success || typeof sessionId !== "string" || !UUID_RE.test(sessionId)) {
        throw Object.assign(new Error("Pi 未返回有效的派生会话 ID"), { code: "session_clone_failed" });
      }
      this.run.agentSessionId = sessionId;
      expectedLeaf = state.derivedFromEntryId;
      await pool.query(
        `UPDATE project_conversations
            SET agent_session_id = $2, current_entry_id = $3, updated_at = now()
          WHERE id = $1`,
        [this.run.conversationId, sessionId, expectedLeaf],
      );
      await pool.query("UPDATE runs SET agent_session_id = $2, updated_at = now() WHERE id = $1", [this.run.id, sessionId]);
    } else if (expectedLeaf) {
      await this.rpc.navigateTree(expectedLeaf);
    }

    const baseline = await this.rpc.getEntries();
    this.cursor = baseline.entries.at(-1)?.id;
    this.leafId = baseline.leafId;
    if (expectedLeaf && baseline.leafId !== expectedLeaf) {
      throw Object.assign(new Error("Pi 会话树未恢复到指定节点"), { code: "tree_navigation_failed" });
    }
  }

  async sync(): Promise<void> {
    const page = await this.rpc.getEntries(this.cursor);
    if (page.entries.length > 0) {
      for (const entry of page.entries) {
        const projected = projectSessionEntry(entry);
        const parsed = typeof entry.timestamp === "string" ? new Date(entry.timestamp) : null;
        const timestamp = parsed && Number.isFinite(parsed.getTime()) ? parsed : new Date();
        await pool.query(
          `INSERT INTO run_session_entries
             (run_id, entry_id, parent_entry_id, entry_type, role, entry_timestamp, payload)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (run_id, entry_id) DO NOTHING`,
          [this.run.id, entry.id, entry.parentId, entry.type, projected.role, timestamp, JSON.stringify(projected.payload)],
        );
      }
      this.cursor = page.entries.at(-1)?.id ?? this.cursor;
      if (!this.run.startEntryId) {
        const firstUser = page.entries.find((entry) => {
          const message = entry.message as { role?: unknown } | undefined;
          return entry.type === "message" && message?.role === "user";
        });
        this.run.startEntryId = firstUser?.id ?? page.entries[0]!.id;
      }
    }
    this.leafId = page.leafId;
    this.run.endEntryId = page.leafId;
    await pool.query(
      `UPDATE runs
          SET start_entry_id = COALESCE(start_entry_id, $2), end_entry_id = $3, updated_at = now()
        WHERE id = $1`,
      [this.run.id, this.run.startEntryId, page.leafId],
    );
    await pool.query(
      `UPDATE project_conversations
          SET current_entry_id = $2, updated_at = now()
        WHERE id = $1 AND deleted_at IS NULL`,
      [this.run.conversationId, page.leafId],
    );
  }

  get currentLeafId(): string | null {
    return this.leafId;
  }
}
