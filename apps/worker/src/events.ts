import type pg from "pg";
import { RUN_EVENT_NOTIFY_CHANNEL } from "@phalanx/shared";
import type {
  CompactionPayload,
  RunEventKind,
  StagePayload,
  TextDeltaPayload,
  ThinkingDeltaPayload,
  ToolActivityPayload,
} from "@phalanx/shared";
import { dlpRedact } from "../../../runner/resources/extensions/dlp-rules";

type DeltaKind = "text_delta" | "thinking_delta";

export class RunRecorder {
  private seq = 0;
  /** 高频增量按 kind + Turn + 消息 + 内容块合并，既减少行数也避免跨轮次串联。 */
  private pendingDelta: {
    kind: DeltaKind;
    key: string;
    meta: Record<string, unknown>;
    parts: string[];
  } | null = null;
  private deltaTimer: NodeJS.Timeout | null = null;
  private deltaFlushChain: Promise<void> = Promise.resolve();

  constructor(
    private pool: pg.Pool,
    private runId: string,
  ) {}

  async init(): Promise<void> {
    const { rows } = await this.pool.query<{ seq: number }>(
      "SELECT COALESCE(MAX(seq), 0)::int AS seq FROM run_events WHERE run_id = $1",
      [this.runId],
    );
    this.seq = rows[0]?.seq ?? 0;
  }

  /** text_delta / thinking_delta 在 100ms 窗口内合并；Turn、消息或内容块切换时先 flush。 */
  async append(kind: RunEventKind, payload: Record<string, unknown>): Promise<void> {
    if (kind === "text_delta" || kind === "thinking_delta") {
      const delta = (payload as { delta?: unknown }).delta;
      if (typeof delta === "string" && delta.length > 0) {
        const meta: Record<string, unknown> = {};
        for (const key of ["turnSeq", "messageSeq", "contentIndex"] as const) {
          if (typeof payload[key] === "number") meta[key] = payload[key];
        }
        const groupKey = `${kind}:${String(meta.turnSeq ?? "")}:${String(meta.messageSeq ?? "")}:${String(meta.contentIndex ?? "")}`;
        if (this.pendingDelta && this.pendingDelta.key !== groupKey) {
          await this.flushDelta();
        }
        const pending = this.pendingDelta ?? { kind, key: groupKey, meta, parts: [] };
        this.pendingDelta = pending;
        pending.parts.push(delta);
        if (!this.deltaTimer) {
          this.deltaTimer = setTimeout(() => {
            this.deltaTimer = null;
            void this.flushDelta().catch((err) => console.error(`[worker] ${kind} flush failed:`, err));
          }, 100);
        }
      }
      return;
    }
    await this.flushDelta();
    this.seq += 1;
    await this.pool.query(
      `WITH inserted AS (
         INSERT INTO run_events (run_id, seq, kind, payload) VALUES ($1, $2, $3, $4)
         RETURNING run_id
       ) SELECT pg_notify('${RUN_EVENT_NOTIFY_CHANNEL}', (SELECT run_id::text FROM inserted))`,
      [this.runId, this.seq, kind, JSON.stringify(payload)],
    );
  }

  private async flushDelta(): Promise<void> {
    if (this.deltaTimer) {
      clearTimeout(this.deltaTimer);
      this.deltaTimer = null;
    }
    const pending = this.pendingDelta;
    this.pendingDelta = null;
    if (pending && pending.parts.length > 0) {
      const delta = pending.parts.join("");
      this.deltaFlushChain = this.deltaFlushChain.then(async () => {
        this.seq += 1;
        await this.pool.query(
          `WITH inserted AS (
             INSERT INTO run_events (run_id, seq, kind, payload) VALUES ($1, $2, $3, $4)
             RETURNING run_id
           ) SELECT pg_notify('${RUN_EVENT_NOTIFY_CHANNEL}', (SELECT run_id::text FROM inserted))`,
          [this.runId, this.seq, pending.kind, JSON.stringify({ ...pending.meta, delta })],
        );
      });
    }
    await this.deltaFlushChain;
  }
}

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  turnCount: number;
  toolCallCount: number;
}

type StageKey = StagePayload["stage"];

const STAGES: Record<StageKey, StagePayload> = {
  analyze: { stage: "analyze", label: "分析材料与需求" },
  code: { stage: "code", label: "编写页面" },
  verify: { stage: "verify", label: "构建校验" },
  publish: { stage: "publish", label: "整理产物" },
};

const TOOL_LABELS: Record<string, string> = {
  bash: "运行命令",
  read: "读取文件",
  write: "写入文件",
  edit: "修改文件",
  grep: "搜索内容",
  find: "查找文件",
  ls: "查看目录",
  suggest_project_memory: "提交建议记忆",
  suggest_follow_ups: "整理追问建议",
  suggest_skill: "提交技能建议",
};

function describeTool(tool: string): string {
  return TOOL_LABELS[tool] ?? `调用工具 ${tool}`;
}

const TOOL_DETAIL_LIMIT = 160;

function strField(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value.trim() : "";
}

/** 只挑关键参数，write 的正文等大字段不进事件流 */
function rawToolDetail(tool: string, args: unknown): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const a = args as Record<string, unknown>;
  switch (tool) {
    case "bash":
      return strField(a, "command") || undefined;
    case "read":
    case "write":
    case "edit":
    case "ls":
      return strField(a, "path") || undefined;
    case "grep":
    case "find": {
      const parts = [strField(a, "pattern"), strField(a, "path")].filter(Boolean);
      return parts.length > 0 ? parts.join(" · ") : undefined;
    }
    default: {
      const json = JSON.stringify(a);
      return json && json !== "{}" ? json : undefined;
    }
  }
}

/** 关键参数的单行摘要：折空白 → DLP 脱敏 → 截断（先脱敏再截断，避免把密钥形态截成半截） */
function describeToolDetail(tool: string, args: unknown): string | undefined {
  const raw = rawToolDetail(tool, args);
  if (!raw) return undefined;
  const text = dlpRedact(raw.replace(/\s+/g, " ").trim()).text;
  if (!text) return undefined;
  return text.length > TOOL_DETAIL_LIMIT ? `${text.slice(0, TOOL_DETAIL_LIMIT - 1).trimEnd()}…` : text;
}

interface SanitizedValue {
  value: unknown;
  truncated: boolean;
}

/** RPC 已是无环 JSON；再做一层递归 DLP、深度/数量/长度限制，防止详细日志无限膨胀。 */
export function sanitizeDetailed(value: unknown, maxChars: number): SanitizedValue {
  let truncated = false;
  const walk = (input: unknown, depth: number): unknown => {
    if (typeof input === "string") {
      const safe = dlpRedact(input).text;
      const limit = Math.min(12_000, maxChars);
      if (safe.length > limit) {
        truncated = true;
        return `${safe.slice(0, Math.max(0, limit - 1))}…`;
      }
      return safe;
    }
    if (input === null || typeof input === "number" || typeof input === "boolean") return input;
    if (depth >= 6) {
      truncated = true;
      return "[嵌套过深]";
    }
    if (Array.isArray(input)) {
      if (input.length > 40) truncated = true;
      return input.slice(0, 40).map((item) => walk(item, depth + 1));
    }
    if (typeof input === "object") {
      const entries = Object.entries(input as Record<string, unknown>);
      if (entries.length > 50) truncated = true;
      return Object.fromEntries(entries.slice(0, 50).map(([key, val]) => [key, walk(val, depth + 1)]));
    }
    return String(input ?? "");
  };
  const safe = walk(value, 0);
  const json = JSON.stringify(safe) ?? "null";
  if (json.length <= maxChars) return { value: safe, truncated };
  return {
    value: { truncatedText: `${json.slice(0, Math.max(0, maxChars - 1))}…` },
    truncated: true,
  };
}

function safeToolInput(args: unknown): SanitizedValue | null {
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  if (Object.keys(args as Record<string, unknown>).length === 0) return null;
  return sanitizeDetailed(args, 24_000);
}

function deriveStage(tool: string, args: unknown): StageKey | null {
  const raw = JSON.stringify(args ?? {});
  if ((tool === "write" || tool === "edit") && raw.includes("site")) return "code";
  if (tool === "bash") {
    const command = String((args as { command?: string } | undefined)?.command ?? "");
    if (/npm run build|vite build|\btsc\b/.test(command)) return "verify";
  }
  if (tool === "read" || tool === "ls") return "analyze";
  return null;
}

const COMPACTION_REASONS = ["manual", "threshold", "overflow"] as const;
type CompactionReason = (typeof COMPACTION_REASONS)[number];

function parseCompactionReason(value: unknown): CompactionReason | undefined {
  return (COMPACTION_REASONS as readonly unknown[]).includes(value)
    ? (value as CompactionReason)
    : undefined;
}

/** 把 Pi 的原始事件归一化成面向非技术用户的事件流，并累计用量 */
export class PiEventNormalizer {
  readonly usage: UsageTotals = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    turnCount: 0,
    toolCallCount: 0,
  };
  settled: { aborted: boolean } | null = null;
  onSettled?: (info: { aborted: boolean }) => void;
  private currentStage: StageKey | null = null;
  private turnSeq = 0;
  private messageSeq = 0;
  private currentTurnToolIds: string[] = [];
  private toolUpdateAt = new Map<string, number>();

  /**
   * 最后一条 assistant 消息的 stopReason（stop | toolUse | length | error | aborted）。
   * provider 失败时 pi 自动重试耗尽后仍会 agent_settled{aborted:false}，
   * 只看 aborted 会把「模型调用失败」当成「生成完成」去发布空模板——必须看这里。
   * null = 本次运行没有任何模型响应。
   */
  lastStopReason: string | null = null;
  /** stopReason === "error" 时 pi 给出的 provider 错误文本 */
  lastErrorMessage: string | null = null;

  constructor(private recorder: RunRecorder) {}

  private addUsage(u: unknown): void {
    if (!u || typeof u !== "object") return;
    const { input, output, cacheRead, cacheWrite, cost } = u as {
      input?: unknown;
      output?: unknown;
      cacheRead?: unknown;
      cacheWrite?: unknown;
      cost?: { total?: unknown };
    };
    if (typeof input === "number") this.usage.inputTokens += input;
    if (typeof output === "number") this.usage.outputTokens += output;
    if (typeof cacheRead === "number") this.usage.cacheReadTokens += cacheRead;
    if (typeof cacheWrite === "number") this.usage.cacheWriteTokens += cacheWrite;
    if (typeof cost?.total === "number") this.usage.costUsd += cost.total;
  }

  async handle(record: Record<string, any>): Promise<void> {
    switch (record.type) {
      case "turn_start": {
        this.turnSeq += 1;
        this.currentTurnToolIds = [];
        await this.recorder.append("turn", { state: "start", turnSeq: this.turnSeq });
        break;
      }
      case "message_start": {
        if (record.message?.role === "assistant") this.messageSeq += 1;
        break;
      }
      case "message_update": {
        const ev = record.assistantMessageEvent;
        if (typeof ev?.delta !== "string" || ev.delta.length === 0) break;
        const meta = {
          ...(this.turnSeq > 0 ? { turnSeq: this.turnSeq } : {}),
          ...(this.messageSeq > 0 ? { messageSeq: this.messageSeq } : {}),
          ...(typeof ev.contentIndex === "number" ? { contentIndex: ev.contentIndex } : {}),
        };
        if (ev.type === "text_delta") {
          await this.recorder.append("text_delta", { delta: ev.delta, ...meta } satisfies TextDeltaPayload);
        } else if (ev.type === "thinking_delta") {
          await this.recorder.append("thinking_delta", { delta: ev.delta, ...meta } satisfies ThinkingDeltaPayload);
        }
        break;
      }
      case "tool_execution_start": {
        this.usage.toolCallCount += 1;
        const tool = String(record.toolName ?? "tool");
        const toolCallId = typeof record.toolCallId === "string" ? record.toolCallId : undefined;
        if (toolCallId) this.currentTurnToolIds.push(toolCallId);
        const detail = describeToolDetail(tool, record.args);
        const input = safeToolInput(record.args);
        await this.recorder.append("tool_activity", {
          tool,
          label: describeTool(tool),
          state: "start",
          ...(toolCallId ? { toolCallId } : {}),
          ...(this.turnSeq > 0 ? { turnSeq: this.turnSeq } : {}),
          ...(detail ? { detail } : {}),
          ...(input ? { input: input.value as Record<string, unknown>, inputTruncated: input.truncated } : {}),
        } satisfies ToolActivityPayload);
        const stage = deriveStage(tool, record.args);
        if (stage && stage !== this.currentStage) {
          this.currentStage = stage;
          await this.recorder.append("stage", { ...STAGES[stage] });
        }
        break;
      }
      case "tool_execution_update": {
        const toolCallId = typeof record.toolCallId === "string" ? record.toolCallId : undefined;
        const now = Date.now();
        if (toolCallId && now - (this.toolUpdateAt.get(toolCallId) ?? 0) < 100) break;
        if (toolCallId) this.toolUpdateAt.set(toolCallId, now);
        const output = sanitizeDetailed(record.partialResult, 24_000);
        await this.recorder.append("tool_activity", {
          tool: String(record.toolName ?? "tool"),
          label: describeTool(String(record.toolName ?? "tool")),
          state: "update",
          ...(toolCallId ? { toolCallId } : {}),
          ...(this.turnSeq > 0 ? { turnSeq: this.turnSeq } : {}),
          output: output.value,
          outputTruncated: output.truncated,
        } satisfies ToolActivityPayload);
        break;
      }
      case "tool_execution_end": {
        const toolCallId = typeof record.toolCallId === "string" ? record.toolCallId : undefined;
        if (toolCallId) this.toolUpdateAt.delete(toolCallId);
        const output = sanitizeDetailed(record.result, 32_000);
        await this.recorder.append("tool_activity", {
          tool: String(record.toolName ?? "tool"),
          label: record.isError ? "上一步失败，正在换方式重试" : describeTool(String(record.toolName ?? "tool")),
          state: "end",
          ...(toolCallId ? { toolCallId } : {}),
          ...(this.turnSeq > 0 ? { turnSeq: this.turnSeq } : {}),
          isError: Boolean(record.isError),
          ...(typeof record.durationMs === "number" ? { durationMs: record.durationMs } : {}),
          output: output.value,
          outputTruncated: output.truncated,
        } satisfies ToolActivityPayload);
        break;
      }
      case "message_end": {
        const msg = record.message;
        if (msg?.role === "assistant") {
          // 取「最后一条」：失败后的自动重试若成功，会被后续正常的 message_end 覆盖
          this.lastStopReason = typeof msg.stopReason === "string" ? msg.stopReason : null;
          this.lastErrorMessage = typeof msg.errorMessage === "string" ? msg.errorMessage : null;
          this.addUsage(msg.usage);
          if (this.turnSeq > 0) {
            if (this.messageSeq === 0) this.messageSeq = 1;
            const content = Array.isArray(msg.content)
              ? msg.content.slice(0, 30).map((block: unknown) => sanitizeDetailed(block, 12_000).value)
              : [];
            await this.recorder.append("message", {
              turnSeq: this.turnSeq,
              messageSeq: this.messageSeq,
              role: "assistant",
              ...(typeof msg.stopReason === "string" ? { stopReason: msg.stopReason } : {}),
              content,
            });
          }
        }
        break;
      }
      case "compaction_start": {
        const reason = parseCompactionReason(record.reason);
        await this.recorder.append("compaction", {
          state: "start",
          ...(reason ? { reason } : {}),
        } satisfies CompactionPayload);
        break;
      }
      case "compaction_end": {
        const result = record.result as
          | { tokensBefore?: unknown; estimatedTokensAfter?: unknown; usage?: unknown }
          | undefined;
        // 压缩摘要是一次独立的总结调用，不经过 assistant 的 message_end，
        // usage 只挂在 compaction_end.result.usage 上，必须在这里补记
        this.addUsage(result?.usage);
        const reason = parseCompactionReason(record.reason);
        await this.recorder.append("compaction", {
          state: "end",
          ...(reason ? { reason } : {}),
          aborted: Boolean(record.aborted),
          willRetry: Boolean(record.willRetry),
          ...(typeof result?.tokensBefore === "number" ? { tokensBefore: result.tokensBefore } : {}),
          ...(typeof result?.estimatedTokensAfter === "number"
            ? { estimatedTokensAfter: result.estimatedTokensAfter }
            : {}),
          ...(typeof record.errorMessage === "string" && record.errorMessage
            ? { errorMessage: record.errorMessage }
            : {}),
        } satisfies CompactionPayload);
        break;
      }
      case "turn_end": {
        this.usage.turnCount += 1;
        if (this.turnSeq > 0) {
          await this.recorder.append("turn", {
            state: "end",
            turnSeq: this.turnSeq,
            toolCallIds: [...this.currentTurnToolIds],
          });
        }
        break;
      }
      case "agent_settled": {
        const aborted = Boolean(record.aborted);
        this.settled = { aborted };
        await this.recorder.append("status", { status: aborted ? "aborted" : "settled" });
        this.onSettled?.({ aborted });
        break;
      }
      default:
        break;
    }
  }
}
