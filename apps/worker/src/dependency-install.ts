import { cp, mkdir, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { packageLockSourceIssues, parseDependencyRequestInput } from "@phalanx/shared";
import { pool } from "./db";
import { dependencyInstallDir, siteDir } from "./paths";
import { runDependencyContainer } from "./sandbox";
import { assertSiteGateAt } from "./site-gate";
import { chownRecursive } from "./workspace";
import {
  emitDependencyRequest,
  loadDependencyRequest,
  type DependencyRequestRow,
} from "./dependency-requests";
import type { RunRecorder } from "./events";

function errorDetail(error: unknown): string {
  const e = error as { message?: string; stderr?: string };
  return (e.stderr || e.message || String(error)).slice(-1800);
}

async function updateRequest(id: string, status: DependencyRequestRow["status"], recorder: RunRecorder, error: string | null = null): Promise<DependencyRequestRow> {
  await pool.query(
    `UPDATE dependency_requests
        SET status = $2, error = $3,
            started_at = CASE WHEN $2 = 'installing' THEN now() ELSE started_at END,
            finished_at = CASE WHEN $2 IN ('succeeded','failed','denied') THEN now() ELSE finished_at END,
            updated_at = now()
      WHERE id = $1`,
    [id, status, error],
  );
  const updated = await loadDependencyRequest(id);
  if (!updated) throw new Error("依赖申请不存在");
  await emitDependencyRequest(recorder, updated);
  return updated;
}

export function dependencyResultPrompt(request: DependencyRequestRow): string {
  const spec = `${request.name}@${request.version}`;
  if (request.status === "succeeded") {
    return `平台已在隔离容器中完成 ${spec} 安装，暂存构建与站点门禁均通过，依赖已接管到 /workspace/site。请继续使用该依赖完成当前任务，并在结束前执行 npm run build。`;
  }
  if (request.status === "denied") {
    return `平台未允许安装 ${spec}。请改用项目已有依赖或浏览器原生 API 完成当前任务，不要重复申请同一个包。`;
  }
  return `平台未能安装 ${spec}，正式项目依赖未改变。原因：${request.error ?? "未知错误"}。请修复相关问题，或改用已有依赖完成当前任务，不要反复申请同一个包。`;
}

/** 安装成功后目录级交换；失败时保留或恢复原 site。 */
async function promoteStaging(root: string, staging: string, target: string): Promise<void> {
  const backup = path.join(root, "site-backup");
  let backedUp = false;
  try {
    await rename(target, backup);
    backedUp = true;
    await rename(staging, target);
  } catch (error) {
    if (backedUp) await rename(backup, target).catch(() => {});
    throw error;
  }
}

export async function installDependencyRequest(request: DependencyRequestRow, recorder: RunRecorder): Promise<DependencyRequestRow> {
  parseDependencyRequestInput(request);
  let current = await updateRequest(request.id, "installing", recorder);
  const root = dependencyInstallDir(request.id);
  const staging = path.join(root, "site");
  const cache = path.join(root, "cache");
  const target = siteDir(request.project_id);
  try {
    await rm(root, { recursive: true, force: true });
    await mkdir(cache, { recursive: true });
    await cp(target, staging, {
      recursive: true,
      filter: (source) => !["node_modules", "dist", ".git"].includes(path.basename(source)),
    });
    await chownRecursive(root);
    const spec = `${request.name}@${request.version}`;
    await runDependencyContainer({
      containerName: `phalanx-dependency-${request.id}-lock`,
      stagingSiteDir: staging,
      cacheDir: cache,
      network: "registry",
      command: ["npm", "install", "--package-lock-only", "--ignore-scripts", "--save-exact", spec, "--registry=https://registry.npmjs.org"],
    });
    const lock = JSON.parse(await readFile(path.join(staging, "package-lock.json"), "utf8"));
    const sourceIssues = packageLockSourceIssues(lock);
    if (sourceIssues.length > 0) throw new Error(`lockfile 来源校验失败：${sourceIssues.join("；")}`);
    await runDependencyContainer({
      containerName: `phalanx-dependency-${request.id}-ci`,
      stagingSiteDir: staging,
      cacheDir: cache,
      network: "registry",
      command: ["npm", "ci", "--ignore-scripts", "--registry=https://registry.npmjs.org"],
    });
    await runDependencyContainer({
      containerName: `phalanx-dependency-${request.id}-build`,
      stagingSiteDir: staging,
      cacheDir: cache,
      network: "none",
      command: ["npm", "run", "build"],
    });
    await assertSiteGateAt(staging);
    await promoteStaging(root, staging, target);
    current = await updateRequest(request.id, "succeeded", recorder);
    return current;
  } catch (error) {
    current = await updateRequest(request.id, "failed", recorder, errorDetail(error)).catch(() => current);
    return current;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
