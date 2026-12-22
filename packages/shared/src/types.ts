import type { RunEventKind, RunStatus } from "./runs";

export interface StagePayload {
  stage: "analyze" | "code" | "verify" | "publish";
  label: string;
}

export interface ToolActivityPayload {
  tool: string;
  label: string;
  state: "start" | "end";
  isError?: boolean;
  /** 关键参数的单行摘要（已截断、已脱敏），如 bash 命令、文件路径、搜索模式 */
  detail?: string;
}

export interface TextDeltaPayload {
  delta: string;
}

export interface ThinkingDeltaPayload {
  delta: string;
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

export interface RunSummary {
  id: string;
  projectId: string;
  status: RunStatus;
  prompt: string;
  provider: string;
  model: string;
  errorCode: string | null;
  errorMessage: string | null;
  versionId: string | null;
  usage: RunUsage;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export function previewPath(projectId: string, versionId: string): string {
  return `/p/${projectId}/${versionId}/`;
}
