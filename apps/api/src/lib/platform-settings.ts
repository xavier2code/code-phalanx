import { eq } from "drizzle-orm";
import { platformSettings } from "@phalanx/db/schema";
import { db } from "../db";
import { env } from "../env";

export interface PlatformRuntimeSettings {
  concurrency: number;
  runTimeoutEnabled: boolean;
  runTimeoutSec: number;
  runMaxTokensEnabled: boolean;
  runMaxTokens: number;
}

/** 行不存在 = 管理员从未配置；限制默认关闭，数值只作为管理员开启时的初始值。 */
export async function readPlatformSettings(): Promise<PlatformRuntimeSettings> {
  const [row] = await db
    .select({
      concurrency: platformSettings.concurrency,
      runTimeoutEnabled: platformSettings.runTimeoutEnabled,
      runTimeoutSec: platformSettings.runTimeoutSec,
      runMaxTokensEnabled: platformSettings.runMaxTokensEnabled,
      runMaxTokens: platformSettings.runMaxTokens,
    })
    .from(platformSettings)
    .where(eq(platformSettings.id, 1));
  return {
    concurrency: row?.concurrency ?? env.WORKER_CONCURRENCY,
    runTimeoutEnabled: row?.runTimeoutEnabled ?? false,
    runTimeoutSec: row?.runTimeoutSec ?? env.RUN_TIMEOUT_SEC,
    runMaxTokensEnabled: row?.runMaxTokensEnabled ?? false,
    runMaxTokens: row?.runMaxTokens ?? env.RUN_MAX_TOKENS,
  };
}

export async function readConcurrency(): Promise<number> {
  return (await readPlatformSettings()).concurrency;
}
