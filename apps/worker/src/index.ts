import { claimNextRun, claimNextSessionOperation, cleanupAfterRestart, type RestartCleanup } from "./claim";
import { convertOnePendingMaterial } from "./convert";
import { executeNextRepositoryTest } from "./dependency-repository-test";
import { pool } from "./db";
import { env } from "./env";
import { executeRun } from "./executor";
import { executeSessionOperation } from "./session";
import { maybeCleanupRunRetention } from "./run-retention";
import { claimNextSkillImport, executeSkillImport } from "./skill-import";
import { expireStaleSkillSuggestions } from "./skill-evolution";
import { readWorkerRuntimeSettings, type WorkerRuntimeSettings } from "./platform-settings";
import { egressNeedsSync, syncEgressRules } from "./egress-sync";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let running = 0;
let stopping = false;
let concurrency = env.WORKER_CONCURRENCY;
let runtimeSettings: WorkerRuntimeSettings = {
  concurrency: env.WORKER_CONCURRENCY,
  runTimeoutEnabled: false,
  runTimeoutSec: env.RUN_TIMEOUT_SEC,
  runMaxTokensEnabled: false,
  runMaxTokens: env.RUN_MAX_TOKENS,
};
let concurrencyCheckedAt = 0;

/**
 * 管理员在管理页改并发（platform_settings）后无需重启 worker：
 * 这里最多每 2s 读一次 DB，读失败就沿用上一次的值（设置表不可用不该停掉调度）。
 */
async function currentRuntimeSettings(): Promise<WorkerRuntimeSettings> {
  if (Date.now() - concurrencyCheckedAt < 2000) return runtimeSettings;
  concurrencyCheckedAt = Date.now();
  try {
    const next = await readWorkerRuntimeSettings();
    if (next) {
      runtimeSettings = next;
      if (next.concurrency !== concurrency) console.log(`[worker] concurrency ${concurrency} → ${next.concurrency}`);
      concurrency = next.concurrency;
    }
  } catch (err) {
    console.warn("[worker] read platform settings failed, keeping previous values", (err as Error).message);
  }
  return runtimeSettings;
}

async function tick(): Promise<boolean> {
  if (await convertOnePendingMaterial()) return true;
  if (await executeNextRepositoryTest()) return true;

  const settings = await currentRuntimeSettings();
  if (running < settings.concurrency) {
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
      void executeRun(run, settings)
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
    // 空闲时同步出站白名单（内部限频；API 刚保存过设置时立即生效）
    await syncEgressRules(await egressNeedsSync());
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
  // 启动时把过期 pending 技能建议落成 expired（30 天未采纳自动过期）
  const expiredSkillSuggestions = await expireStaleSkillSuggestions();
  // 启动时强制同步一次：worker 重启后 iptables 规则可能已丢失，需按数据库里的开关恢复
  await syncEgressRules(true);
  console.log(
    `[worker] started id=${env.WORKER_ID} concurrency=${concurrency} (initial, from env)` +
      ` staleRuns=${cleaned.staleRuns} staleOperations=${cleaned.staleOperations} staleSkillImports=${cleaned.staleSkillImports} staleMaterials=${cleaned.staleMaterials} staleDependencyRequests=${cleaned.staleDependencyRequests}` +
      ` agentDirsRemoved=${cleaned.agentDirs} containersRemoved=${cleaned.containers}` +
      (expiredSkillSuggestions > 0 ? ` expiredSkillSuggestions=${expiredSkillSuggestions}` : "") +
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
      if (!didWork) {
        maybeCleanupRunRetention();
        await sleep(1500);
      }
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
