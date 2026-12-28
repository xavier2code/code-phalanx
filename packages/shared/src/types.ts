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

export type DependencyRequestStatus =
  | "pending_approval"
  | "resolving"
  | "approved"
  | "denied"
  | "installing"
  | "succeeded"
  | "failed";

export type DependencyDecision = "deny" | "allow" | "allow_whitelist";

export type DependencyEcosystem = "npm" | "maven" | "gradle" | "go";
export type DependencyTrustMode = "source_only" | "allow_all" | "namespace_only";

export interface DependencyRepository {
  id: string;
  ecosystem: DependencyEcosystem;
  name: string;
  baseUrl: string;
  repositoryKind: string;
  trustMode: DependencyTrustMode;
  namespaceRules: string[];
  artifactHosts: string[];
  networkCidrs: string[];
  allowSnapshots: boolean;
  enabled: boolean;
  note: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  credential?: { authType: "basic" | "bearer"; username: string | null; hasCaBundle: boolean } | null;
}

export interface DependencyRequest {
  id: string;
  projectId: string;
  conversationId: string;
  runId: string;
  toolCallId: string;
  name: string;
  version: string;
  ecosystem: DependencyEcosystem;
  dependencies: Array<{ name: string; version: string }>;
  repositories: Array<Record<string, unknown>>;
  resolvedArtifacts: Array<Record<string, unknown>>;
  riskFlags: string[];
  lockDiff: Record<string, unknown>;
  stagingReady: boolean;
  reason: string;
  status: DependencyRequestStatus;
  decision: DependencyDecision | null;
  decidedBy: string | null;
  decidedAt: string | null;
  whitelistAdded: boolean;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DependencyWhitelistEntry {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  note: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RunSummary {
  id: string;
  projectId: string;
  conversationId: string;
  status: RunStatus;
  prompt: string;
  provider: string;
  model: string;
  errorCode: string | null;
  errorMessage: string | null;
  startEntryId?: string | null;
  endEntryId?: string | null;
  usage: RunUsage;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface ConversationRun {
  id: string;
  projectId: string;
  conversationId: string;
  status: RunStatus;
  prompt: string;
  model: string;
  errorMessage: string | null;
  durationMs: number | null;
  endEntryId: string | null;
  compacted?: boolean;
  createdAt: string;
}

export interface SessionStats {
  sessionId: string | null;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  totalMessages: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  cost: number;
  contextUsage: { tokens: number | null; contextWindow: number | null; percent: number | null } | null;
  lastCompaction?: { tokensBefore: number; estimatedTokensAfter: number };
  contextEstimated?: boolean;
}

export interface ProjectConversation {
  id: string;
  projectId: string;
  userId: string;
  name: string;
  agentSessionId: string | null;
  currentEntryId: string | null;
  derivedFromConversationId: string | null;
  derivedFromSessionId: string | null;
  derivedFromEntryId: string | null;
  sessionStats: SessionStats | null;
  sessionStatsUpdatedAt: string | null;
  createdAt: string;
  updatedAt: string;
  runs: ConversationRun[];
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

export interface RunSessionEntry {
  runId: string;
  entryId: string;
  parentEntryId: string | null;
  entryType: string;
  role: string | null;
  entryTimestamp: string;
  payload: Record<string, unknown>;
}

export function previewPath(projectId: string, runId: string): string {
  return `/p/${projectId}/${runId}/`;
}
