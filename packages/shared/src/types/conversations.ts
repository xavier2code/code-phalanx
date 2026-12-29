import type { RunStatus } from "../runs";
import type { RunUsage } from "./events";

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
  /** 会话总 Run 数；runs 只带最近一页 */
  runCount?: number;
  /** 是否还有未包含在 runs 里的更早运行 */
  hasMoreRuns?: boolean;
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
