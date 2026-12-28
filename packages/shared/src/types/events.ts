import type { RunEventKind } from "../runs";

export interface StagePayload {
  stage: "analyze" | "code" | "verify" | "publish";
  label: string;
}

export interface ToolActivityPayload {
  tool: string;
  label: string;
  state: "start" | "update" | "end";
  toolCallId?: string;
  turnSeq?: number;
  isError?: boolean;
  durationMs?: number;
  /** 关键参数的单行摘要（已截断、已脱敏），如 bash 命令、文件路径、搜索模式 */
  detail?: string;
  /** 详细视图使用的安全参数/结果；大字段已脱敏并截断 */
  input?: Record<string, unknown>;
  output?: unknown;
  inputTruncated?: boolean;
  outputTruncated?: boolean;
}

export interface TextDeltaPayload {
  delta: string;
  turnSeq?: number;
  messageSeq?: number;
  contentIndex?: number;
}

export interface ThinkingDeltaPayload extends TextDeltaPayload {}

export interface TurnPayload {
  state: "start" | "end";
  turnSeq: number;
  toolCallIds?: string[];
}

export interface MessagePayload {
  turnSeq: number;
  messageSeq: number;
  role: "assistant";
  stopReason?: string;
  content: unknown[];
}

export interface CompactionPayload {
  state: "start" | "end";
  reason?: "manual" | "threshold" | "overflow";
  aborted?: boolean;
  willRetry?: boolean;
  tokensBefore?: number;
  estimatedTokensAfter?: number;
  errorMessage?: string;
}

export interface ErrorPayload {
  code: string;
  message: string;
}

export interface UsagePayload {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
}

export interface RunEventDto {
  seq: number;
  kind: RunEventKind;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface RunUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  turnCount: number;
  toolCallCount: number;
}
