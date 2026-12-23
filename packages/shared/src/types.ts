import type { RunEventKind, RunStatus } from "./runs";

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
  parentRunId?: string | null;
  parentEntryId?: string | null;
  startEntryId?: string | null;
  endEntryId?: string | null;
  baseVersionId?: string | null;
  usage: RunUsage;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface RunTreeNode {
  id: string;
  projectId: string;
  parentRunId: string | null;
  parentEntryId: string | null;
  startEntryId: string | null;
  endEntryId: string | null;
  baseVersionId: string | null;
  versionId: string | null;
  status: RunStatus;
  prompt: string;
  model: string;
  errorMessage: string | null;
  durationMs: number | null;
  createdAt: string;
  legacy: boolean;
  canContinue: boolean;
}

export interface VersionTreeNode {
  id: string;
  projectId: string;
  runId: string | null;
  parentVersionId: string | null;
  versionNo: number;
  prompt: string | null;
  fileCount: number | null;
  createdAt: string;
  legacy: boolean;
  canContinue: boolean;
}

export interface ProjectTree {
  runs: RunTreeNode[];
  versions: VersionTreeNode[];
  currentVersionId: string | null;
  workspaceVersionId: string | null;
}

export type RunFileCategory = "source" | "artifact" | "input" | "build";
export type RunFileChange = "added" | "modified" | "deleted" | "unchanged";
export type RunFilePreviewKind =
  | "code"
  | "markdown"
  | "json"
  | "image"
  | "pdf"
  | "html"
  | "audio"
  | "video"
  | "office"
  | "binary";

export interface RunFile {
  id: string;
  runId: string;
  versionId: string | null;
  category: RunFileCategory;
  path: string;
  changeType: RunFileChange;
  materialId: string | null;
  mime: string | null;
  sizeBytes: number;
  sha256: string | null;
  previewKind: RunFilePreviewKind;
  available: boolean;
  beforeAvailable: boolean;
  convertedAvailable: boolean;
  metadata: Record<string, unknown>;
}

export interface RunMessage {
  id: string;
  runId: string;
  seq: number;
  prompt: string;
  materialIds: string[];
  credentialId: string | null;
  status: string;
  versionId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: string;
  turnCount: number;
  toolCallCount: number;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RunSessionEntry {
  runId: string;
  entryId: string;
  parentEntryId: string | null;
  entryType: string;
  role: string | null;
  entryTimestamp: string;
  payload: Record<string, unknown>;
}

export function previewPath(projectId: string, versionId: string): string {
  return `/p/${projectId}/${versionId}/`;
}
