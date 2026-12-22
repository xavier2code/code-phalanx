import type pg from "pg";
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
  /** 高频增量合并缓冲：同一 kind 在 100ms 窗口内合成一条事件，减少 run_events 行数 */
  private pendingDelta: { kind: DeltaKind; parts: string[] } | null = null;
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

  /**
   * text_delta / thinking_delta 在 100ms 窗口内按 kind 合并（借鉴 Mobius CommitThrottle）；
   * 切换 kind 或遇到其他事件时先 flush，保证 run_events 的顺序与真实发生顺序一致。
   */
  async append(kind: RunEventKind, payload: Record<string, unknown>): Promise<void> {
    if (kind === "text_delta" || kind === "thinking_delta") {
      const delta = (payload as { delta?: unknown }).delta;
      if (typeof delta === "string" && delta.length > 0) {
        if (this.pendingDelta && this.pendingDelta.kind !== kind) {
          await this.flushDelta();
        }
        const pending = this.pendingDelta ?? (this.pendingDelta = { kind, parts: [] });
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
      "INSERT INTO run_events (run_id, seq, kind, payload) VALUES ($1, $2, $3, $4)",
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
          "INSERT INTO run_events (run_id, seq, kind, payload) VALUES ($1, $2, $3, $4)",
          [this.runId, this.seq, pending.kind, JSON.stringify({ delta })],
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
      case "message_update": {
        const ev = record.assistantMessageEvent;
        if (typeof ev?.delta !== "string" || ev.delta.length === 0) break;
        if (ev.type === "text_delta") {
          await this.recorder.append("text_delta", { delta: ev.delta } satisfies TextDeltaPayload);
        } else if (ev.type === "thinking_delta") {
          await this.recorder.append("thinking_delta", { delta: ev.delta } satisfies ThinkingDeltaPayload);
        }
        break;
      }
      case "tool_execution_start": {
        this.usage.toolCallCount += 1;
        const tool = String(record.toolName ?? "tool");
        const detail = describeToolDetail(tool, record.args);
        await this.recorder.append("tool_activity", {
          tool,
          label: describeTool(tool),
          state: "start",
          ...(detail ? { detail } : {}),
        } satisfies ToolActivityPayload);
        const stage = deriveStage(tool, record.args);
        if (stage && stage !== this.currentStage) {
          this.currentStage = stage;
          await this.recorder.append("stage", { ...STAGES[stage] });
        }
        break;
      }
      case "tool_execution_end": {
        if (record.isError) {
          await this.recorder.append("tool_activity", {
            tool: String(record.toolName ?? "tool"),
            label: "上一步失败，正在换方式重试",
            state: "end",
            isError: true,
          });
        }
        break;
      }
      case "message_end": {
        const msg = record.message;
        if (msg?.role === "assistant") {
          // 取「最后一条」：失败后的自动重试若成功，会被后续正常的 message_end 覆盖
          this.lastStopReason = typeof msg.stopReason === "string" ? msg.stopReason : null;
          this.lastErrorMessage = typeof msg.errorMessage === "string" ? msg.errorMessage : null;
          this.addUsage(msg.usage);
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
