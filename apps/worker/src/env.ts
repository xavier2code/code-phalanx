import os from "node:os";
import path from "node:path";
import { z } from "zod";

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  DATA_DIR: z.string().default("/srv/code-phalanx/data"),
  CREDENTIALS_ENC_KEY: z.string().regex(/^[0-9a-f]{64}$/),
  RUNNER_IMAGE: z.string().default("phalanx/pi-runner:local"),
  MAVEN_RUNNER_IMAGE: z.string().default("maven:3.9-eclipse-temurin-21"),
  GRADLE_RUNNER_IMAGE: z.string().default("gradle:8-jdk21"),
  GO_RUNNER_IMAGE: z.string().default("golang:1.24"),
  RUNNER_ASSETS_DIR: z.string().optional(),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(1),
  RUN_TIMEOUT_SEC: z.coerce.number().int().positive().default(900),
  RUN_MAX_COST_USD: z.coerce.number().nonnegative().default(5),
  // 自定义端点的 cost 可能为 0，费用熔断对它无效；token 与轮次是独立于单价的硬闸
  RUN_MAX_TOKENS: z.coerce.number().int().positive().default(3_000_000),
  RUN_MAX_TURNS: z.coerce.number().int().positive().default(200),
  RUN_MEMORY_MB: z.coerce.number().int().positive().default(2560),
  RUN_CPUS: z.coerce.number().positive().default(1.5),
  WORKER_ID: z.string().optional(),
});

const parsed = schema.parse(process.env);

const defaultAssetsDir = path.resolve(import.meta.dirname, "../../../runner");

export const env = {
  ...parsed,
  RUNNER_ASSETS_DIR: parsed.RUNNER_ASSETS_DIR ?? defaultAssetsDir,
  WORKER_ID: parsed.WORKER_ID ?? `${os.hostname()}-${process.pid}`,
};
