import type { RunFile, RunSessionEntry } from "@phalanx/shared";

export interface Project {
  id: string;
  ownerId: string;
  name: string;
  goal: string | null;
  status: "active" | "archived";
  agentSessionId: string;
  currentVersionId: string | null;
  workspaceVersionId: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DlpHit {
  id: string;
  label: string;
  severity: "high" | "medium";
  count: number;
}

export interface Material {
  id: string;
  filename: string;
  ext: string;
  sizeBytes: string | number;
  status: "pending" | "converting" | "ready" | "failed";
  error: string | null;
  /** 转换时检测并脱敏的疑似密钥；null = 未命中 */
  dlpHits: DlpHit[] | null;
  createdAt: string;
}

export interface Run {
  id: string;
  projectId: string;
  status: string;
  prompt: string;
  provider: string;
  model: string;
  errorCode: string | null;
  errorMessage: string | null;
  versionId: string | null;
  parentRunId: string | null;
  parentEntryId: string | null;
  startEntryId: string | null;
  endEntryId: string | null;
  baseVersionId: string | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: string;
  durationMs: number | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface Version {
  id: string;
  projectId: string;
  runId: string | null;
  parentVersionId: string | null;
  versionNo: number;
  prompt: string;
  previewKey: string;
  sourceKey: string;
  fileCount: number;
  totalBytes: number;
  createdAt: string;
}

export interface RunDetails {
  run: Run;
  entries: RunSessionEntry[];
  files: RunFile[];
  finalResponse: string | null;
}

export interface Credential {
  id: string;
  provider: string;
  label: string;
  baseUrl: string | null;
  apiKind: string | null;
  keyLast4: string;
  defaultModel: string | null;
  thinkingLevel: string | null;
  isDefault: boolean;
  lastTestStatus: string | null;
  lastTestError: string | null;
  lastTestedAt: string | null;
  createdAt: string;
}

export interface Invite {
  id: string;
  code: string;
  email: string | null;
  note: string | null;
  expiresAt: string;
  usedBy: string | null;
  usedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  registerUrl: string;
}

export interface AdminUser {
  id: string;
  name: string;
  email: string;
  role: string;
  status: string;
  createdAt: string;
}

export interface UsageSummary {
  runs: number;
  succeeded: number;
  failed: number;
  canceled: number;
  timedOut: number;
  active: number;
  finished: number;
  successRate: number | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  costUsd: number;
  avgDurationMs: number | null;
}

export interface UsageUserRow {
  userId: string;
  name: string;
  email: string;
  runs: number;
  succeeded: number;
  failed: number;
  canceled: number;
  timedOut: number;
  successRate: number | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  lastRunAt: string | null;
}

export interface UsageDayRow {
  date: string;
  runs: number;
  succeeded: number;
  failed: number;
  canceled: number;
  timedOut: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface AdminUsage {
  range: { days: number; from: string; to: string; timezone: string };
  summary: UsageSummary;
  byUser: UsageUserRow[];
  byDay: UsageDayRow[];
}
