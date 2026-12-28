import { sql } from "drizzle-orm";
import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { bytea, createdAt, updatedAt } from "./helpers";
import { users } from "./auth";
import { projects, runs } from "./workbench";

// 项目 / 平台技能、技能建议与仓库导入。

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
