import type pg from "pg";
import type { RunEventKind, StagePayload } from "@phalanx/shared";

export class RunRecorder {
  private seq = 0;
  /** text_delta 合并缓冲：高频 delta 在 100ms 窗口内合成一条事件，减少 run_events 行数 */
  private textBuffer: string[] = [];
  private textTimer: NodeJS.Timeout | null = null;
  private textFlushChain: Promise<void> = Promise.resolve();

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
   * text_delta 在 100ms 窗口内合并（借鉴 Mobius CommitThrottle）；其他事件先来先 flush，
   * 保证 run_events 的顺序与真实发生顺序一致。
   */
  async append(kind: RunEventKind, payload: Record<string, unknown>): Promise<void> {
    if (kind === "text_delta") {
      const delta = (payload as { delta?: unknown }).delta;
      if (typeof delta === "string" && delta.length > 0) {
        this.textBuffer.push(delta);
        if (!this.textTimer) {
          this.textTimer = setTimeout(() => {
            this.textTimer = null;
            void this.flushText().catch((err) => console.error("[worker] text_delta flush failed:", err));
          }, 100);
        }
      }
      return;
    }
    await this.flushText();
    this.seq += 1;
    await this.pool.query(
      "INSERT INTO run_events (run_id, seq, kind, payload) VALUES ($1, $2, $3, $4)",
      [this.runId, this.seq, kind, JSON.stringify(payload)],
    );
  }

  private async flushText(): Promise<void> {
    this.textFlushChain = this.textFlushChain.then(async () => {
      if (this.textBuffer.length === 0) return;
      const delta = this.textBuffer.join("");
      this.textBuffer = [];
      this.seq += 1;
      await this.pool.query(
        "INSERT INTO run_events (run_id, seq, kind, payload) VALUES ($1, $2, $3, $4)",
        [this.runId, this.seq, "text_delta", JSON.stringify({ delta })],
      );
    });
    await this.textFlushChain;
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

  async handle(record: Record<string, any>): Promise<void> {
    switch (record.type) {
      case "message_update": {
        const ev = record.assistantMessageEvent;
        if (ev?.type === "text_delta" && typeof ev.delta === "string" && ev.delta.length > 0) {
          await this.recorder.append("text_delta", { delta: ev.delta });
        }
        break;
      }
      case "tool_execution_start": {
        this.usage.toolCallCount += 1;
        const tool = String(record.toolName ?? "tool");
        await this.recorder.append("tool_activity", {
          tool,
          label: describeTool(tool),
          state: "start",
        });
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
          const u = msg.usage;
          if (u) {
            this.usage.inputTokens += u.input ?? 0;
            this.usage.outputTokens += u.output ?? 0;
            this.usage.cacheReadTokens += u.cacheRead ?? 0;
            this.usage.cacheWriteTokens += u.cacheWrite ?? 0;
            this.usage.costUsd += u.cost?.total ?? 0;
          }
        }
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
