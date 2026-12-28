import { sql } from "drizzle-orm";
import {
  boolean,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { bytea, updatedAt } from "./helpers";
import { users } from "./auth";

// 平台设置与出站白名单状态。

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

export const egressAllowlistState = pgTable("egress_allowlist_state", {
  id: smallint("id").primaryKey().default(1),
  hosts: jsonb("hosts").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  ips: jsonb("ips").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  syncedAt: timestamp("synced_at", { withTimezone: true }),
  lastError: text("last_error"),
});
