export const RUN_STATUSES = [
  "queued",
  "preparing",
  "running",
  "publishing",
  "waiting_approval",
  "succeeded",
  "failed",
  "canceled",
  "timed_out",
] as const;

export type RunStatus = (typeof RUN_STATUSES)[number];

export const RUN_EVENT_NOTIFY_CHANNEL = "phalanx_run_events";

export const ACTIVE_RUN_STATUSES: readonly RunStatus[] = [
  "queued",
  "preparing",
  "running",
  "publishing",
  "waiting_approval",
];

export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = [
  "succeeded",
  "failed",
  "canceled",
  "timed_out",
];

export function isTerminalRunStatus(status: string): boolean {
  return (TERMINAL_RUN_STATUSES as readonly string[]).includes(status);
}

export const RUN_EVENT_KINDS = [
  "status",
  "stage",
  "text_delta",
  "thinking_delta",
  "turn",
  "message",
  "tool_activity",
  "compaction",
  "files",
  "error",
  "usage",
  "dependency",
] as const;

export type RunEventKind = (typeof RUN_EVENT_KINDS)[number];

export const THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export const LIMITS = {
  maxUploadBytes: 20 * 1024 * 1024,
  maxMaterialsPerProject: 10,
  maxActiveSharesPerProject: 50,
  maxTemplatesPerProject: 50,
  maxPromptChars: 4000,
  maxSessionInstructionChars: 500,
  maxNameChars: 80,
  maxGoalChars: 500,
  maxSkillsPerProject: 10,
  maxPlatformSkills: 20,
  maxSkillBytes: 64 * 1024,
  maxSkillFileBytes: 2 * 1024 * 1024,
  maxSkillBundleBytes: 5 * 1024 * 1024,
  maxSkillArchiveBytes: 6 * 1024 * 1024,
  maxSkillFiles: 50,
  allowedExts: ["docx", "md", "pdf"] as const,
  inviteTtlDays: 7,
  /** 提示词优化：每人每日上限（北京时间自然日，与用量统计同一口径） */
  maxPromptOptimizePerDay: 20,
} as const;
