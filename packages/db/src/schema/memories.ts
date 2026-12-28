import { sql } from "drizzle-orm";
import {
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, updatedAt } from "./helpers";
import { users } from "./auth";
import { projects, runs } from "./workbench";

// 个人 / 项目记忆、记忆建议与提示词优化记录。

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
