import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  customType,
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
  role: text("role").notNull().default("member"),
  status: text("status").notNull().default("active"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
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
    agentSessionId: uuid("agent_session_id").notNull().defaultRandom(),
    // 循环外键（projects.current_version_id → versions.id）建在 SQL 迁移里
    currentVersionId: uuid("current_version_id"),
    workspaceVersionId: uuid("workspace_version_id"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("projects_owner_idx").on(t.ownerId, t.updatedAt)],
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
    status: text("status").notNull().default("queued"),
    prompt: text("prompt").notNull(),
    materialIds: uuid("material_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    agentSessionId: uuid("agent_session_id").notNull(),
    parentRunId: uuid("parent_run_id").references((): AnyPgColumn => runs.id, {
      onDelete: "set null",
    }),
    parentEntryId: text("parent_entry_id"),
    startEntryId: text("start_entry_id"),
    endEntryId: text("end_entry_id"),
    baseVersionId: uuid("base_version_id"),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    thinkingLevel: text("thinking_level"),
    credentialId: uuid("credential_id").references(() => providerCredentials.id, {
      onDelete: "set null",
    }),
    versionId: uuid("version_id"),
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
      .where(sql`status IN ('queued', 'preparing', 'running', 'publishing')`),
    index("runs_claim_idx")
      .on(t.status, t.createdAt)
      .where(sql`status = 'queued'`),
    index("runs_project_idx").on(t.projectId, t.createdAt),
    index("runs_user_idx").on(t.userId, t.createdAt),
    index("runs_parent_idx").on(t.parentRunId, t.createdAt),
    index("runs_parent_entry_idx").on(t.parentEntryId),
  ],
);

export const versions = pgTable(
  "versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    runId: uuid("run_id"),
    parentVersionId: uuid("parent_version_id").references((): AnyPgColumn => versions.id, {
      onDelete: "set null",
    }),
    versionNo: integer("version_no").notNull(),
    prompt: text("prompt"),
    previewKey: text("preview_key").notNull(),
    sourceKey: text("source_key").notNull(),
    fileCount: integer("file_count"),
    totalBytes: bigint("total_bytes", { mode: "number" }),
    createdBy: text("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("versions_project_version_no").on(t.projectId, t.versionNo),
    index("versions_project_idx").on(t.projectId, t.createdAt),
    index("versions_parent_idx").on(t.parentVersionId, t.createdAt),
  ],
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
    versionId: uuid("version_id").references(() => versions.id, { onDelete: "set null" }),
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
    index("run_files_version_category_idx").on(t.versionId, t.category, t.path),
    index("run_files_material_idx").on(t.materialId),
  ],
);
