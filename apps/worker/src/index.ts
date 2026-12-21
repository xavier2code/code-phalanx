import { claimNextRun, cleanupAfterRestart } from "./claim";
import { convertOnePendingMaterial } from "./convert";
import { pool } from "./db";
import { env } from "./env";
import { executeRun } from "./executor";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let running = 0;
let stopping = false;

async function tick(): Promise<boolean> {
  if (await convertOnePendingMaterial()) return true;

  if (running < env.WORKER_CONCURRENCY) {
    const run = await claimNextRun(env.WORKER_ID);
    if (run) {
      running += 1;
      console.log(`[worker] claimed run ${run.id} (project ${run.projectId})`);
      void executeRun(run)
        .catch((err) => console.error(`[worker] executeRun ${run.id} crashed:`, err))
        .finally(() => {
          running -= 1;
        });
      return true;
    }
  }
  return false;
}

async function main(): Promise<void> {
  const cleaned = await cleanupAfterRestart();
  console.log(
    `[worker] started id=${env.WORKER_ID} concurrency=${env.WORKER_CONCURRENCY}` +
      ` staleRuns=${cleaned.staleRuns} staleMaterials=${cleaned.staleMaterials}` +
      ` agentDirsRemoved=${cleaned.agentDirs} containersRemoved=${cleaned.containers}`,
  );

  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[worker] ${signal} received, waiting for ${running} active run(s)...`);
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  while (!stopping) {
    try {
      const didWork = await tick();
      if (!didWork) await sleep(1500);
    } catch (err) {
      console.error("[worker] loop error:", err);
      await sleep(3000);
    }
  }

  while (running > 0) await sleep(500);
  await pool.end();
  console.log("[worker] stopped");
}

main().catch((err) => {
  console.error("[worker] fatal:", err);
  process.exit(1);
});
