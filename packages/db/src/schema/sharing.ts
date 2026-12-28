
import {
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  date,
  uuid,
} from "drizzle-orm/pg-core";
import { bytea, createdAt, updatedAt } from "./helpers";
import { users } from "./auth";
import { projects, runs } from "./workbench";

// 分享链接与访问统计。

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
