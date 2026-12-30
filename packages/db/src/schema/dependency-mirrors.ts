import { boolean, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { createdAt, updatedAt } from "./helpers";

// 平台级依赖下载地址映射：仅替换实际下载根地址，不改白名单规则。

export const dependencyMirrors = pgTable(
  "dependency_mirrors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    sourceUrl: text("source_url").notNull(),
    mirrorUrl: text("mirror_url").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    note: text("note"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("dependency_mirrors_source_url_unique").on(t.sourceUrl)],
);
