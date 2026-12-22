import { claimNextRun, claimNextSessionOperation, cleanupAfterRestart, type RestartCleanup } from "./claim";
import { convertOnePendingMaterial } from "./convert";
import { pool } from "./db";
import { env } from "./env";
import { executeRun } from "./executor";
import { executeSessionOperation } from "./session";
import { claimNextSkillImport, executeSkillImport } from "./skill-import";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let running = 0;
let stopping = false;
let concurrency = env.WORKER_CONCURRENCY;
let concurrencyCheckedAt = 0;

/**
 * 管理员在管理页改并发（platform_settings）后无需重启 worker：
 * 这里最多每 2s 读一次 DB，读失败就沿用上一次的值（设置表不可用不该停掉调度）。
 */
async function currentConcurrency(): Promise<number> {
  if (Date.now() - concurrencyCheckedAt < 2000) return concurrency;
  concurrencyCheckedAt = Date.now();
  try {
    const { rows } = await pool.query<{ concurrency: number }>(
      "SELECT concurrency FROM platform_settings WHERE id = 1",
    );
    const next = rows[0]?.concurrency;
    if (typeof next === "number" && next >= 1) {
      if (next !== concurrency) console.log(`[worker] concurrency ${concurrency} → ${next}`);
      concurrency = next;
    }
  } catch (err) {
    console.warn("[worker] read concurrency failed, keeping", concurrency, (err as Error).message);
  }
  return concurrency;
}

async function tick(): Promise<boolean> {
  if (await convertOnePendingMaterial()) return true;

  if (running < (await currentConcurrency())) {
    const operation = await claimNextSessionOperation();
    if (operation) {
      running += 1;
      console.log(`[worker] claimed session ${operation.kind} ${operation.id} (project ${operation.projectId})`);
      void executeSessionOperation(operation)
        .catch((err) => console.error(`[worker] session operation ${operation.id} crashed:`, err))
        .finally(() => {
          running -= 1;
        });
      return true;
    }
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
    const skillImport = await claimNextSkillImport();
    if (skillImport) {
      running += 1;
      console.log(`[worker] claimed skill ${skillImport.kind} ${skillImport.id}`);
      void executeSkillImport(skillImport)
        .catch((err) => console.error(`[worker] skill import ${skillImport.id} crashed:`, err))
        .finally(() => {
          running -= 1;
        });
      return true;
    }
  }
  return false;
}

async function main(): Promise<void> {
  // 启动清理依赖 api 先跑完迁移；compose 已让 worker 等 api 健康，这里再兜一层重试，
  // 避免任何短暂不可用（迁移未完成 / 数据库重启）直接退出靠 restart 拉起
  let cleaned: RestartCleanup | null = null;
  for (let attempt = 1; attempt <= 10; attempt++) {
    try {
      cleaned = await cleanupAfterRestart();
      break;
    } catch (err) {
      console.error(`[worker] startup cleanup failed (attempt ${attempt}/10):`, (err as Error).message);
      await sleep(3000);
    }
  }
  if (!cleaned) {
    console.error("[worker] fatal: startup cleanup kept failing");
    process.exit(1);
  }
  const artifacts = Object.values(cleaned.artifacts).reduce((a, b) => a + b, 0);
  console.log(
    `[worker] started id=${env.WORKER_ID} concurrency=${concurrency} (initial, from env)` +
      ` staleRuns=${cleaned.staleRuns} staleOperations=${cleaned.staleOperations} staleSkillImports=${cleaned.staleSkillImports} staleMaterials=${cleaned.staleMaterials}` +
      ` agentDirsRemoved=${cleaned.agentDirs} containersRemoved=${cleaned.containers}` +
      (artifacts > 0 ? ` orphanArtifactsRemoved=${JSON.stringify(cleaned.artifacts)}` : ""),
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
