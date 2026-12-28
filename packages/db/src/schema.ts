import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  date,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer }>({
  dataType() {
    return "bytea";
  },
});

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

// ---------------------------------------------------------------------------
// 认证表：better-auth 核心 schema（snake_case 列名 + drizzle adapter usePlural）
// ---------------------------------------------------------------------------
export const users = pgTable("users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  bio: text("bio").notNull().default(""),
  /** 全局个人记忆默认关闭；由用户在个人中心显式开启 */
  personalMemoryEnabled: boolean("personal_memory_enabled").notNull().default(false),
  /** 提示词优化默认关闭；开启后创作区可一键优化提示词（会产生费用，使用该人的默认 Key） */
  promptOptimizeEnabled: boolean("prompt_optimize_enabled").notNull().default(false),
  role: text("role").notNull().default("member"),
  status: text("status").notNull().default("active"),
  /** 顶栏天气：成员在个人中心选定的唯一城市；未设置时三列均为 null */
  weatherCity: text("weather_city"),
  weatherLat: doublePrecision("weather_lat"),
  weatherLon: doublePrecision("weather_lon"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// 头像二进制独立存表，不随 session / 用户列表查询带出；users.image 保存带版本号的地址
export const userAvatars = pgTable("user_avatars", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  mimeType: text("mime_type").notNull(),
  data: bytea("data").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("sessions_user_id_idx").on(t.userId)],
);

export const accounts = pgTable(
  "accounts",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("accounts_user_id_idx").on(t.userId)],
);

export const verifications = pgTable("verifications", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
// 业务表
// ---------------------------------------------------------------------------
export const invites = pgTable("invites", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").notNull().unique(),
  email: text("email"),
  note: text("note"),
  // 首个管理员通过命令行引导邀请创建时为空
  createdBy: text("created_by").references(() => users.id),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedBy: text("used_by").references(() => users.id),
  usedAt: timestamp("used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: createdAt(),
});

export const providerCredentials = pgTable(
  "provider_credentials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    label: text("label").notNull().default(""),
    baseUrl: text("base_url"),
    apiKind: text("api_kind"),
    apiKeyEnc: bytea("api_key_enc").notNull(),
    keyLast4: text("key_last4").notNull(),
    defaultModel: text("default_model"),
    thinkingLevel: text("thinking_level"),
    isDefault: boolean("is_default").notNull().default(false),
    lastTestStatus: text("last_test_status"),
    lastTestError: text("last_test_error"),
    lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("provider_credentials_user_idx").on(t.userId),
    uniqueIndex("provider_credentials_one_default")
      .on(t.userId)
      .where(sql`${t.isDefault}`),
  ],
);

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    goal: text("goal"),
    status: text("status").notNull().default("active"),
    /** 当前项目预览对应的 Run；循环外键在 SQL 迁移里建立。 */
    currentPreviewRunId: uuid("current_preview_run_id"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    memoryEnabled: boolean("memory_enabled").notNull().default(true),
    /** Skill 自进化建议默认关闭；开启后 Agent 可在 Run 收尾时提交技能建议 */
    skillEvolutionEnabled: boolean("skill_evolution_enabled").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("projects_owner_idx").on(t.ownerId, t.updatedAt)],
);

export const projectMembers = pgTable(
  "project_members",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    invitedBy: text("invited_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.userId] }),
    index("project_members_user_idx").on(t.userId, t.createdAt),
  ],
);

export const materials = pgTable(
  "materials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    uploadedBy: text("uploaded_by")
      .notNull()
      .references(() => users.id),
    filename: text("filename").notNull(),
    ext: text("ext").notNull(),
    mime: text("mime"),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull(),
    mdKey: text("md_key"),
    status: text("status").notNull().default("pending"),
    error: text("error"),
    /** DLP 命中明细 [{id,label,severity,count}]；转换时已脱敏，原件不动 */
    dlpHits: jsonb("dlp_hits").$type<Array<{ id: string; label: string; severity: string; count: number }>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("materials_project_idx").on(t.projectId, t.createdAt),
    index("materials_pending_idx")
      .on(t.status)
      .where(sql`status IN ('pending', 'converting')`),
  ],
);

export const projectConversations = pgTable(
  "project_conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** 派生会话在首次 clone 前为空；普通会话创建时即分配。 */
    agentSessionId: uuid("agent_session_id"),
    currentEntryId: text("current_entry_id"),
    /** 来源关系只用于定位；Session / Entry 是点击派生时固定的初始化快照。 */
    derivedFromConversationId: uuid("derived_from_conversation_id").references(
      (): AnyPgColumn => projectConversations.id,
      { onDelete: "set null" },
    ),
    derivedFromSessionId: uuid("derived_from_session_id"),
    derivedFromEntryId: text("derived_from_entry_id"),
    sessionStats: jsonb("session_stats"),
    sessionStatsUpdatedAt: timestamp("session_stats_updated_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("project_conversations_user_idx").on(t.projectId, t.userId, t.updatedAt),
    index("project_conversations_derived_idx").on(t.derivedFromConversationId, t.createdAt),
  ],
);

export const runs = pgTable(
  "runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => projectConversations.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("queued"),
    prompt: text("prompt").notNull(),
    materialIds: uuid("material_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** 派生会话首次 clone 前为空，Worker 初始化后写回。 */
    agentSessionId: uuid("agent_session_id"),
    startEntryId: text("start_entry_id"),
    endEntryId: text("end_entry_id"),
    executionSeq: integer("execution_seq").notNull().default(0),
    /** 审批后需要恢复的依赖申请；循环外键在 SQL 迁移里建立。 */
    resumeDependencyRequestId: uuid("resume_dependency_request_id"),
    /** 首次执行前的产物指纹，跨审批等待与恢复保持不变。 */
    initialOutputHash: text("initial_output_hash"),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    thinkingLevel: text("thinking_level"),
    credentialId: uuid("credential_id").references(() => providerCredentials.id, {
      onDelete: "set null",
    }),
    /** 目标驱动执行：这个 Run 属于哪个目标 */
    goalId: uuid("goal_id").references(() => goals.id, { onDelete: "set null" }),
    workerId: text("worker_id"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    containerId: text("container_id"),
    cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    durationMs: integer("duration_ms"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
    turnCount: integer("turn_count").notNull().default(0),
    toolCallCount: integer("tool_call_count").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // 每个项目同一时刻只允许一个未结束的运行
    uniqueIndex("runs_one_active_per_project")
      .on(t.projectId)
      .where(sql`status IN ('queued', 'preparing', 'running', 'publishing', 'waiting_approval')`),
    index("runs_claim_idx")
      .on(t.status, t.createdAt)
      .where(sql`status = 'queued'`),
    index("runs_project_idx").on(t.projectId, t.createdAt),
    index("runs_user_idx").on(t.userId, t.createdAt),
    index("runs_conversation_idx").on(t.conversationId, t.createdAt),
  ],
);

export const runExecutionUsage = pgTable(
  "run_execution_usage",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    executionSeq: integer("execution_seq").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
    turnCount: integer("turn_count").notNull().default(0),
    toolCallCount: integer("tool_call_count").notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.executionSeq] })],
);

export const dependencyWhitelist = pgTable(
  "dependency_whitelist",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    version: text("version").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    note: text("note"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("dependency_whitelist_name_version").on(t.name, t.version)],
);

export const dependencyRequests = pgTable(
  "dependency_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => projectConversations.id, { onDelete: "cascade" }),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    toolCallId: text("tool_call_id").notNull(),
    name: text("name").notNull(),
    version: text("version").notNull(),
    ecosystem: text("ecosystem").notNull().default("npm"),
    dependencies: jsonb("dependencies").$type<Array<{ name: string; version: string }>>().notNull().default(sql`'[]'::jsonb`),
    repositories: jsonb("repositories").$type<Array<Record<string, unknown>>>().notNull().default(sql`'[]'::jsonb`),
    resolvedArtifacts: jsonb("resolved_artifacts").$type<Array<Record<string, unknown>>>().notNull().default(sql`'[]'::jsonb`),
    riskFlags: jsonb("risk_flags").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    lockDiff: jsonb("lock_diff").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    stagingReady: boolean("staging_ready").notNull().default(false),
    reason: text("reason").notNull(),
    status: text("status").notNull().default("pending_approval"),
    decision: text("decision"),
    decidedBy: text("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    whitelistAdded: boolean("whitelist_added").notNull().default(false),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("dependency_requests_run_tool").on(t.runId, t.toolCallId),
    index("dependency_requests_project_idx").on(t.projectId, t.createdAt),
    index("dependency_requests_status_idx").on(t.status, t.createdAt),
  ],
);

export const dependencyRepositories = pgTable(
  "dependency_repositories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ecosystem: text("ecosystem").notNull(),
    name: text("name").notNull(),
    baseUrl: text("base_url").notNull(),
    repositoryKind: text("repository_kind").notNull().default("public"),
    trustMode: text("trust_mode").notNull().default("source_only"),
    namespaceRules: jsonb("namespace_rules").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    artifactHosts: jsonb("artifact_hosts").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    networkCidrs: jsonb("network_cidrs").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    allowSnapshots: boolean("allow_snapshots").notNull().default(false),
    enabled: boolean("enabled").notNull().default(true),
    note: text("note"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("dependency_repositories_ecosystem_url").on(t.ecosystem, t.baseUrl)],
);

export const dependencyRepositoryCredentials = pgTable("dependency_repository_credentials", {
  repositoryId: uuid("repository_id").primaryKey().references(() => dependencyRepositories.id, { onDelete: "cascade" }),
  authType: text("auth_type").notNull(),
  username: text("username"),
  secretEnc: bytea("secret_enc").notNull(),
  caBundleEnc: bytea("ca_bundle_enc"),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const dependencyRepositoryTests = pgTable(
  "dependency_repository_tests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    repositoryId: uuid("repository_id").notNull().references(() => dependencyRepositories.id, { onDelete: "cascade" }),
    requestedBy: text("requested_by").references(() => users.id, { onDelete: "set null" }),
    status: text("status").notNull().default("queued"),
    error: text("error"),
    createdAt: createdAt(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("dependency_repository_tests_claim_idx").on(t.status, t.createdAt)],
);

export const projectDependencyRepositories = pgTable(
  "project_dependency_repositories",
  {
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    repositoryId: uuid("repository_id").notNull().references(() => dependencyRepositories.id, { onDelete: "cascade" }),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.repositoryId] })],
);

export const projectDependencyBaselines = pgTable(
  "project_dependency_baselines",
  {
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    ecosystem: text("ecosystem").notNull(),
    manifestText: text("manifest_text"),
    lockText: text("lock_text"),
    manifestSha256: text("manifest_sha256"),
    lockSha256: text("lock_sha256"),
    sourceRequestId: uuid("source_request_id").references(() => dependencyRequests.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.ecosystem] })],
);

export const runEvents = pgTable(
  "run_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    kind: text("kind").notNull(),
    payload: jsonb("payload").notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("run_events_run_seq").on(t.runId, t.seq)],
);

export const runSessionEntries = pgTable(
  "run_session_entries",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    entryId: text("entry_id").notNull(),
    parentEntryId: text("parent_entry_id"),
    entryType: text("entry_type").notNull(),
    role: text("role"),
    entryTimestamp: timestamp("entry_timestamp", { withTimezone: true }).notNull().defaultNow(),
    payload: jsonb("payload").notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.entryId] }),
    index("run_session_entries_entry_idx").on(t.entryId),
    index("run_session_entries_parent_idx").on(t.parentEntryId),
  ],
);

export const runFiles = pgTable(
  "run_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    category: text("category").notNull(),
    path: text("path").notNull(),
    changeType: text("change_type").notNull().default("unchanged"),
    storageKey: text("storage_key"),
    beforeStorageKey: text("before_storage_key"),
    materialId: uuid("material_id").references(() => materials.id, { onDelete: "set null" }),
    mime: text("mime"),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull().default(0),
    sha256: text("sha256"),
    previewKind: text("preview_kind").notNull().default("none"),
    metadata: jsonb("metadata").notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
  },
  (t) => [
    index("run_files_run_category_idx").on(t.runId, t.category, t.path),
    index("run_files_material_idx").on(t.materialId),
  ],
);

// ---------------------------------------------------------------------------
// 平台设置：单行（id = 1），管理员在管理页调整，worker 调度前读取
// ---------------------------------------------------------------------------
/** 并发数允许的范围；与迁移里的 CHECK、API 的校验、worker 的兜底保持一致 */
export const CONCURRENCY_MIN = 1;
export const CONCURRENCY_MAX = 8;

export const platformSettings = pgTable("platform_settings", {
  id: integer("id").primaryKey().default(1),
  concurrency: integer("concurrency").notNull().default(1),
  runTimeoutEnabled: boolean("run_timeout_enabled").notNull().default(false),
  runTimeoutSec: integer("run_timeout_sec").notNull().default(900),
  runMaxTokensEnabled: boolean("run_max_tokens_enabled").notNull().default(false),
  runMaxTokens: integer("run_max_tokens").notNull().default(3_000_000),
  egressAllowlistEnabled: boolean("egress_allowlist_enabled").notNull().default(false),
  /** 管理员维护的额外允许域名；供应商 / GitHub / npm / pypi 内置在代码里，不写库 */
  egressAllowlist: jsonb("egress_allowlist").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  /** 顶栏天气服务：默认关闭；凭据私钥只存密文，任何接口都不回传 */
  weatherEnabled: boolean("weather_enabled").notNull().default(false),
  weatherApiHost: text("weather_api_host"),
  weatherKeyId: text("weather_key_id"),
  weatherIssuer: text("weather_issuer"),
  weatherProjectId: text("weather_project_id"),
  weatherPrivateKeyEnc: bytea("weather_private_key_enc"),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
// 对外分享：随机 token 的 SHA-256 用于请求时索引，AES-GCM 密文用于再次复制链接
// ---------------------------------------------------------------------------
export const previewShares = pgTable(
  "preview_shares",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    tokenEnc: bytea("token_enc").notNull(),
    passwordHash: text("password_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /** 连续密码错误次数；5 次锁 10 分钟，防 4 位数字被在线穷举 */
    failedAttempts: integer("failed_attempts").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    visitCount: integer("visit_count").notNull().default(0),
    lastVisitedAt: timestamp("last_visited_at", { withTimezone: true }),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("preview_shares_project_idx").on(t.projectId, t.createdAt),
    index("preview_shares_run_idx").on(t.runId),
  ],
);

/** 按北京时间自然日聚合的访问次数；不保存 IP / UA */
export const previewShareVisits = pgTable(
  "preview_share_visits",
  {
    shareId: uuid("share_id")
      .notNull()
      .references(() => previewShares.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    visits: integer("visits").notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.shareId, t.day] })],
);

// ---------------------------------------------------------------------------
// 提示词模板与会话管理
// ---------------------------------------------------------------------------
export const promptTemplates = pgTable(
  "prompt_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    prompt: text("prompt").notNull(),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("prompt_templates_project_name").on(t.projectId, t.name),
    index("prompt_templates_project_idx").on(t.projectId, t.createdAt),
  ],
);

// 项目自定义 skill：worker 每轮写成 /workspace/skills/<name>/SKILL.md，pi 用 --skill 整目录加载
export const projectSkills = pgTable(
  "project_skills",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull(),
    content: text("content").notNull(),
    sourceUrl: text("source_url"),
    sourceCommit: text("source_commit"),
    sourcePath: text("source_path"),
    sourceCliVersion: text("source_cli_version"),
    uploadedBy: text("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("project_skills_project_name").on(t.projectId, t.name),
    index("project_skills_project_idx").on(t.projectId, t.createdAt),
  ],
);

// 技能的附带文件（脚本、参考文档、素材等）；SKILL.md 正文仍存 project_skills.content
export const projectSkillFiles = pgTable(
  "project_skill_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    skillId: uuid("skill_id")
      .notNull()
      .references(() => projectSkills.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    data: bytea("data").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("project_skill_files_skill_path").on(t.skillId, t.path)],
);

// 平台级 skill（管理员维护，对所有项目生效）：worker 每轮写成 /workspace/platform-skills/<name>/，
// pi 用 --skill 整目录加载（优先级：平台 > 项目，重名时先加载者胜；无内置技能）
export const platformSkills = pgTable(
  "platform_skills",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    content: text("content").notNull(),
    sourceUrl: text("source_url"),
    sourceCommit: text("source_commit"),
    sourcePath: text("source_path"),
    sourceCliVersion: text("source_cli_version"),
    uploadedBy: text("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("platform_skills_name").on(t.name)],
);

// 平台技能的附带文件；SKILL.md 正文仍存 platform_skills.content
export const platformSkillFiles = pgTable(
  "platform_skill_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    skillId: uuid("skill_id")
      .notNull()
      .references(() => platformSkills.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    data: bytea("data").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("platform_skill_files_skill_path").on(t.skillId, t.path)],
);

/**
 * 全局个人记忆：跨项目的个人偏好与习惯，只属于本人。
 * scope 决定能否进入共享项目：private 只在自己是 owner 的项目使用；
 * shared 是用户明确选择「可用于所有项目」，会进入其他成员可见的运行记录。
 */
export const personalMemories = pgTable(
  "personal_memories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    scope: text("scope").notNull().default("private"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("personal_memories_user_idx").on(t.userId, t.createdAt)],
);

export const projectMemories = pgTable(
  "project_memories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    source: text("source").notNull().default("manual"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("project_memories_project_idx").on(t.projectId, t.createdAt)],
);

export const projectMemorySuggestions = pgTable(
  "project_memory_suggestions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    toolCallId: text("tool_call_id"),
    content: text("content").notNull(),
    reason: text("reason"),
    status: text("status").notNull().default("pending"),
    memoryId: uuid("memory_id").references(() => projectMemories.id, { onDelete: "set null" }),
    resolvedBy: text("resolved_by").references(() => users.id, { onDelete: "set null" }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("project_memory_suggestions_tool_unique").on(t.runId, t.toolCallId).where(sql`${t.toolCallId} IS NOT NULL`),
    index("project_memory_suggestions_project_idx").on(t.projectId, t.status, t.createdAt),
  ],
);

/** 追问建议：Agent 经 suggest_follow_ups 工具在 Run 收尾时提交；一个 Run 只保留最后一次成功调用的那组。 */
/** 追问建议：Agent 经 suggest_follow_ups 工具在 Run 收尾时提交；一个 Run 只保留最后一次成功调用的那组。 */
export const runFollowUpSuggestions = pgTable(
  "run_follow_up_suggestions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id").notNull().references(() => runs.id, { onDelete: "cascade" }),
    toolCallId: text("tool_call_id").notNull(),
    idx: integer("idx").notNull(),
    text: text("text").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("run_follow_up_suggestions_unique").on(t.runId, t.toolCallId, t.idx),
    index("run_follow_up_suggestions_run_idx").on(t.runId, t.idx),
  ],
);

/** 提示词优化记录：原文与结果都落库（先过 DLP，含高危密钥的请求直接 400 不落库） */
export const promptOptimizations = pgTable("prompt_optimizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
  sourcePrompt: text("source_prompt").notNull(),
  optimizedPrompt: text("optimized_prompt").notNull(),
  model: text("model").notNull(),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
  createdAt: createdAt(),
}, (t) => [
  index("prompt_optimizations_user_day_idx").on(t.userId, t.createdAt),
]);

/** Skill 自进化建议：Agent 经 suggest_skill 工具提交；30 天未采纳自动过期。 */
export const skillSuggestions = pgTable(
  "skill_suggestions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    toolCallId: text("tool_call_id").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    reason: text("reason").notNull(),
    draft: text("draft").notNull(),
    status: text("status").notNull().default("pending"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull().default(sql`(now() + interval '30 days')`),
  },
  (t) => [
    uniqueIndex("skill_suggestions_tool_unique").on(t.runId, t.toolCallId),
    index("skill_suggestions_project_idx").on(t.projectId, t.status, t.createdAt),
  ],
);

/** 目标驱动执行：目标归属于某个会话，各轮推进复用该会话的 Pi Session。 */
export const goals = pgTable(
  "goals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id").notNull().references(() => projectConversations.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description").notNull(),
    maxRounds: integer("max_rounds"),
    status: text("status").notNull().default("active"),
    currentRound: integer("current_round").notNull().default(0),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    lastError: text("last_error"),
  },
  (t) => [
    index("goals_project_idx").on(t.projectId, t.status, t.createdAt),
    index("goals_conversation_idx").on(t.conversationId, t.status),
  ],
);

export const egressAllowlistState = pgTable("egress_allowlist_state", {
  id: smallint("id").primaryKey().default(1),
  hosts: jsonb("hosts").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  ips: jsonb("ips").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  syncedAt: timestamp("synced_at", { withTimezone: true }),
  lastError: text("last_error"),
});

export const skillImports = pgTable(
  "skill_imports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    scope: text("scope").notNull(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    requestedBy: text("requested_by")
      .notNull()
      .references(() => users.id),
    sourceUrl: text("source_url").notNull(),
    skillName: text("skill_name"),
    status: text("status").notNull().default("queued"),
    result: jsonb("result"),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("skill_imports_claim_idx").on(t.status, t.createdAt).where(sql`status = 'queued'`),
    index("skill_imports_requester_idx").on(t.requestedBy, t.createdAt),
  ],
);

export const sessionOperations = pgTable(
  "session_operations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => projectConversations.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    status: text("status").notNull().default("queued"),
    credentialId: uuid("credential_id").references(() => providerCredentials.id, {
      onDelete: "set null",
    }),
    provider: text("provider"),
    model: text("model"),
    thinkingLevel: text("thinking_level"),
    customInstructions: text("custom_instructions"),
    result: jsonb("result"),
    error: text("error"),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("session_operations_one_active_per_project")
      .on(t.projectId)
      .where(sql`status IN ('queued', 'running')`),
    index("session_operations_claim_idx")
      .on(t.status, t.createdAt)
      .where(sql`status = 'queued'`),
    index("session_operations_project_idx").on(t.projectId, t.createdAt),
    index("session_operations_conversation_idx").on(t.conversationId, t.createdAt),
  ],
);
