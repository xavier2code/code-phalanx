import { pool } from "./db";
import { sanitizeDetailed } from "./events";
import type { PiRpc, PiSessionEntry } from "./rpc";
import type { RunRow } from "./workspace";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : { value };
}

/** 只保存 UI 所需的安全投影，不把 system 提示、压缩摘要或原始会话 JSONL 暴露给 API。 */
export function projectSessionEntry(entry: PiSessionEntry): {
  role: string | null;
  payload: Record<string, unknown>;
} {
  if (entry.type === "message") {
    const message = (entry.message ?? {}) as { role?: unknown; content?: unknown };
    const role = typeof message.role === "string" ? message.role : null;
    if (role === "system") return { role, payload: {} };
    const safe = sanitizeDetailed(
      { role, content: message.content ?? [] },
      12_000,
    ).value;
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
    return {
      role: null,
      payload: { customType, data: sanitizeDetailed(entry.data ?? {}, 4_000).value },
    };
  }
  if (entry.type === "model_change" || entry.type === "thinking_level_change" || entry.type === "label") {
    return { role: null, payload: asRecord(sanitizeDetailed(entry, 2_000).value) };
  }
  return { role: null, payload: {} };
}

async function findParentRun(
  projectId: string,
  leafId: string | null,
  entries: PiSessionEntry[],
): Promise<string | null> {
  if (!leafId) return null;
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const path: string[] = [];
  const seen = new Set<string>();
  let current: string | null = leafId;
  while (current && !seen.has(current)) {
    seen.add(current);
    path.push(current);
    current = byId.get(current)?.parentId ?? null;
  }
  if (path.length === 0) return null;
  const { rows } = await pool.query<{ entry_id: string; run_id: string }>(
    `SELECT se.entry_id, se.run_id
       FROM run_session_entries se
       JOIN runs r ON r.id = se.run_id
      WHERE r.project_id = $1 AND se.entry_id = ANY($2::text[])`,
    [projectId, path],
  );
  const owners = new Map(rows.map((row) => [row.entry_id, row.run_id]));
  for (const id of path) {
    const owner = owners.get(id);
    if (owner) return owner;
  }
  return null;
}

/** 维护一次平台 Run 的 Pi 追加游标；leaf 用于血缘，最后一项用于增量读取，两者语义不同。 */
export class RunSessionTracker {
  private cursor: string | undefined;
  private leafId: string | null = null;

  constructor(
    private run: RunRow,
    private rpc: PiRpc,
  ) {}

  async initialize(): Promise<void> {
    const continuing = Boolean(this.run.messageId);
    if (!continuing && this.run.baseVersionId && this.run.parentEntryId) {
      await this.rpc.navigateTree(this.run.parentEntryId);
    }
    const baseline = await this.rpc.getEntries();
    this.cursor = baseline.entries.at(-1)?.id;
    this.leafId = baseline.leafId;
    if (!continuing && this.run.parentEntryId && baseline.leafId !== this.run.parentEntryId) {
      throw Object.assign(new Error("Pi 会话树未恢复到指定节点"), { code: "tree_navigation_failed" });
    }
    const parentRunId =
      this.run.parentRunId ??
      (await findParentRun(this.run.projectId, baseline.leafId, baseline.entries));
    if (!continuing) {
      this.run.parentEntryId = baseline.leafId;
      this.run.parentRunId = parentRunId;
      await pool.query(
        "UPDATE runs SET parent_entry_id = $2, parent_run_id = $3, updated_at = now() WHERE id = $1",
        [this.run.id, baseline.leafId, parentRunId],
      );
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
          [
            this.run.id,
            entry.id,
            entry.parentId,
            entry.type,
            projected.role,
            timestamp,
            JSON.stringify(projected.payload),
          ],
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
  }

  get currentLeafId(): string | null {
    return this.leafId;
  }
}
