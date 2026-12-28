import type { DependencyRequest, RunFile, RunSessionEntry, RunStatus, SessionStats } from "@phalanx/shared";
export type { SessionStats } from "@phalanx/shared";

export type ProjectRole = "owner" | "editor" | "viewer";
/** admin 对任意项目拥有全部权限，但不是项目成员角色 */
export type ProjectAccessRole = ProjectRole | "admin";

export interface Project {
  id: string;
  ownerId: string;
  name: string;
  goal: string | null;
  status: "active" | "archived";
  currentPreviewRunId: string | null;
  archivedAt: string | null;
  memoryEnabled?: boolean;
  createdAt: string;
  updatedAt: string;
}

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

export interface PromptTemplate {
  id: string;
  projectId: string;
  name: string;
  prompt: string;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectSkillFile {
  /** 技能目录内的相对路径（不含根目录 SKILL.md） */
  path: string;
  sizeBytes: number;
}

export interface ProjectSkill {
  id: string;
  /** frontmatter 里的 name（唯一，也是 /workspace/skills/<name>/ 的目录名） */
  name: string;
  description: string;
  sourceUrl?: string | null;
  sourceCommit?: string | null;
  sourcePath?: string | null;
  sourceCliVersion?: string | null;
  /** 技能目录文件总数（含根目录 SKILL.md） */
  fileCount: number;
  uploadedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectSkillDetail extends ProjectSkill {
  /** SKILL.md 全文（仅单个技能详情接口返回；列表不回传正文） */
  content: string;
  /** 除 SKILL.md 外的附带文件清单（仅路径与大小，不含内容） */
  files: ProjectSkillFile[];
}


export interface SkillImportCandidate {
  name: string;
  description: string;
  path: string;
}

export interface SkillImportJob {
  id: string;
  kind: "discover" | "install";
  scope: "platform" | "project";
  projectId: string | null;
  sourceUrl: string;
  skillName: string | null;
  status: "queued" | "running" | "succeeded" | "failed";
  result?: {
    skills?: SkillImportCandidate[];
    skillId?: string;
    name?: string;
    description?: string;
    sourceCommit?: string | null;
  } | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface ProjectMemory {
  id: string;
  projectId: string;
  content: string;
  source: "manual" | "agent";
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectMemorySuggestion {
  id: string;
  projectId: string;
  runId: string | null;
  content: string;
  reason: string | null;
  status: "pending" | "accepted" | "rejected";
  createdAt: string;
}

export interface PersonalMemory {
  id: string;
  userId: string;
  content: string;
  /** private = 只在自己的项目使用；shared = 用于所有项目（可能被团队成员看到） */
  scope: "private" | "shared";
  createdAt: string;
  updatedAt: string;
}

export interface ProjectWithRole extends Project {
  /** 当前用户在该项目中的有效角色（GET /api/projects 附带） */
  role: ProjectAccessRole;
  /** 含所有者的参与人数（GET /api/projects 附带） */
  memberCount: number;
}

export interface ProjectMember {
  userId: string;
  name: string;
  email: string;
  image?: string | null;
  role: ProjectRole;
  invitedBy: string | null;
  createdAt: string;
}

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  image: string | null;
  bio: string;
  role: string;
  status: string;
  /** 顶栏天气：成员选定的唯一城市；未设置时三项均为 null */
  weatherCity: string | null;
  weatherLat: number | null;
  weatherLon: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface DailyUsage {
  date: string;
  tokens: number;
  costUsd: number;
}

export interface UserStats {
  range: { from: string; to: string; timezone: string };
  year: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    totalTokens: number;
    costUsd: number;
  };
  /** 近一年逐日 Token 与估算费用（从 range.from 到 range.to 升序，无消耗日补 0，固定 365 项） */
  daily: DailyUsage[];
  /** 近一年单日 Token 消耗最高的一天；没有消耗时为 null */
  dailyPeak: { date: string; tokens: number } | null;
  streak: { current: number; todayActive: boolean; lastActiveDate: string | null };
  totalActiveDays: number;
}

export interface UserProfilePayload {
  profile: UserProfile;
  stats: UserStats;
}

export type { CityCandidate, WeatherSnapshot } from "@phalanx/shared";

/** 平台级天气服务配置（管理员可读；私钥只回「是否已配置」，永不回传原文或密文） */
export interface WeatherServiceState {
  enabled: boolean;
  apiHost: string;
  keyId: string;
  issuer: string;
  projectId: string;
  hasPrivateKey: boolean;
  ready: boolean;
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

export interface ProjectShare {
  id: string;
  projectId: string;
  runId: string;
  url: string;
  hasPassword: boolean;
  expiresAt: string;
  revokedAt: string | null;
  visitCount: number;
  lastVisitedAt: string | null;
  createdAt: string;
  status: "active" | "expired" | "revoked";
}

export interface ShareVisitDay {
  day: string;
  visits: number;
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
