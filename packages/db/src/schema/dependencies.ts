import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { bytea, createdAt, updatedAt } from "./helpers";
import { users } from "./auth";
import { projects, projectConversations, runs } from "./workbench";

// 依赖申请、仓库、凭据与测试。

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
