import { eq } from "drizzle-orm";
import { platformSettings } from "@phalanx/db/schema";
import { db } from "../db";
import { env } from "../env";

/**
 * 读平台并发设置。行不存在时按 env 默认返回（不建行：写人才建行，读路径无副作用）。
 * 登录用户都可读——排队提示要显示「当前并发 N」，所以不能只给管理员。
 */
export async function readConcurrency(): Promise<number> {
  const [row] = await db
    .select({ concurrency: platformSettings.concurrency })
    .from(platformSettings)
    .where(eq(platformSettings.id, 1));
  // 行不存在 = 管理员从未改过：用 .env 的 WORKER_CONCURRENCY（api 容器与 worker 共用 .env）
  return row?.concurrency ?? env.WORKER_CONCURRENCY;
}
