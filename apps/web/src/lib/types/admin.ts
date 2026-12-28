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

export interface SystemResources {
  collectedAt: string;
  uptimeSec: number;
  cpu: {
    cores: number;
    usagePercent: number | null;
    loadAvg: [number, number, number];
  };
  memory: {
    totalBytes: number;
    usedBytes: number;
    availableBytes: number;
    usagePercent: number | null;
    swapTotalBytes: number;
    swapUsedBytes: number;
    swapUsagePercent: number | null;
  };
  disk: {
    totalBytes: number;
    usedBytes: number;
    availableBytes: number;
    usagePercent: number | null;
  } | null;
}
