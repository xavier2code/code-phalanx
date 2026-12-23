import { pool } from "./db";

export interface WorkerRuntimeSettings {
  concurrency: number;
  runTimeoutEnabled: boolean;
  runTimeoutSec: number;
  runMaxTokensEnabled: boolean;
  runMaxTokens: number;
}

export async function readWorkerRuntimeSettings(): Promise<WorkerRuntimeSettings | null> {
  const { rows } = await pool.query<WorkerRuntimeSettings>(
    `SELECT concurrency,
            run_timeout_enabled AS "runTimeoutEnabled", run_timeout_sec AS "runTimeoutSec",
            run_max_tokens_enabled AS "runMaxTokensEnabled", run_max_tokens AS "runMaxTokens"
       FROM platform_settings WHERE id = 1`,
  );
  return rows[0] ?? null;
}
