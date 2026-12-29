import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { createdAt, updatedAt } from "./helpers";
import { providerCredentials, users } from "./auth";

// 项目、会话、Run、目标与运行产物；这些表之间存在闭环引用，保持在同一模块。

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
    /** 运行产物已过期清理的时间；Run 元数据与最终回复仍保留 */
    artifactsExpiredAt: timestamp("artifacts_expired_at", { withTimezone: true }),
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
