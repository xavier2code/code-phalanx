import type { DependencyRequest, RunFile, RunSessionEntry, RunStatus, SessionStats } from "@phalanx/shared";

export interface SessionOperation {
  id: string;
  conversationId: string;
  kind: "compact" | "reset";
  status: "queued" | "running" | "succeeded" | "failed";
  result?: { stats?: SessionStats } | null;
  error: string | null;
  costUsd: string;
  createdAt: string;
  finishedAt: string | null;
}

export interface Run {
  id: string;
  projectId: string;
  conversationId: string;
  agentSessionId: string | null;
  status: RunStatus;
  prompt: string;
  /** 本次运行勾选的材料；「修改需求」回填创作区用 */
  materialIds?: string[];
  provider: string;
  model: string;
  errorCode: string | null;
  errorMessage: string | null;
  startEntryId: string | null;
  endEntryId: string | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: string;
  durationMs: number | null;
  /** 本轮运行发生过上下文压缩（早期内容被整理成摘要） */
  compacted?: boolean;
  /** 发起人姓名（GET /api/projects/:id/runs 附带） */
  userName?: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface RunDetails {
  run: Run;
  entries: RunSessionEntry[];
  files: RunFile[];
  dependencyRequests: DependencyRequest[];
  finalResponse: string | null;
  /** 成功 Run 的追问建议；其他状态的 Run 为空数组 */
  suggestions: Array<{ idx: number; text: string }>;
}
