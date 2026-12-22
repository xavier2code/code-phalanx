import { access, cp, mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { pool } from "./db";
import {
  artifactsDir,
  runStorageDir,
  runTmpDir,
  siteDir,
  versionSourceSnapshotDir,
} from "./paths";
import { chownRecursive, type RunRow } from "./workspace";

async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

/** 只有带成功 Run 终点和新版源码快照的版本可以作为恢复源。 */
export async function restoreVersionWorkspace(run: RunRow): Promise<void> {
  if (!run.baseVersionId || !run.parentEntryId) {
    throw Object.assign(new Error("分支恢复缺少版本或会话节点"), { code: "invalid_branch_base" });
  }
  const { rows } = await pool.query<{
    run_id: string | null;
    end_entry_id: string | null;
    status: string;
  }>(
    `SELECT v.run_id, r.end_entry_id, r.status
       FROM versions v
       LEFT JOIN runs r ON r.id = v.run_id
      WHERE v.id = $1 AND v.project_id = $2`,
    [run.baseVersionId, run.projectId],
  );
  const base = rows[0];
  if (
    !base?.run_id ||
    base.status !== "succeeded" ||
    !base.end_entry_id ||
    base.end_entry_id !== run.parentEntryId
  ) {
    throw Object.assign(new Error("该版本缺少可恢复的成功运行终点"), { code: "branch_base_unavailable" });
  }

  const source = versionSourceSnapshotDir(run.projectId, run.baseVersionId);
  const artifactSource = path.join(runStorageDir(run.projectId, base.run_id), "artifacts");
  if (!(await exists(source))) {
    throw Object.assign(new Error("该旧版本没有可恢复的源码快照"), { code: "snapshot_missing" });
  }

  const stage = path.join(runTmpDir(run.projectId), `restore-${run.id}`);
  const nextSite = path.join(stage, "site");
  const nextArtifacts = path.join(stage, "artifacts");
  const previousSite = path.join(stage, "previous-site");
  const previousArtifacts = path.join(stage, "previous-artifacts");
  const currentSite = siteDir(run.projectId);
  const currentArtifacts = artifactsDir(run.projectId);
  await rm(stage, { recursive: true, force: true });
  await mkdir(stage, { recursive: true });
  await cp(source, nextSite, { recursive: true, errorOnExist: true, force: false });
  if (await exists(artifactSource)) {
    await cp(artifactSource, nextArtifacts, { recursive: true, errorOnExist: true, force: false });
  } else {
    await mkdir(nextArtifacts, { recursive: true });
  }
  await chownRecursive(nextSite);
  await chownRecursive(nextArtifacts);

  let siteInstalled = false;
  let artifactsInstalled = false;
  let hadSite = false;
  let hadArtifacts = false;
  let preserveStage = false;
  try {
    hadSite = await exists(currentSite);
    hadArtifacts = await exists(currentArtifacts);
    if (hadSite) await rename(currentSite, previousSite);
    if (hadArtifacts) await rename(currentArtifacts, previousArtifacts);

    // 先安装空依赖的新源码，再移动 node_modules：若安装失败，依赖仍在旧备份里。
    await rename(nextSite, currentSite);
    siteInstalled = true;
    const previousModules = path.join(previousSite, "node_modules");
    if (hadSite && (await exists(previousModules))) {
      await rename(previousModules, path.join(currentSite, "node_modules"));
    }
    await rename(nextArtifacts, currentArtifacts);
    artifactsInstalled = true;
  } catch (err) {
    const rollbackErrors: unknown[] = [];
    const attempt = async (operation: () => Promise<unknown>) => {
      try { await operation(); } catch (rollbackError) { rollbackErrors.push(rollbackError); }
    };
    const installedModules = path.join(currentSite, "node_modules");
    const previousModules = path.join(previousSite, "node_modules");
    if (siteInstalled && hadSite && (await exists(installedModules)) && !(await exists(previousModules))) {
      await attempt(() => rename(installedModules, previousModules));
    }
    if (siteInstalled) await attempt(() => rm(currentSite, { recursive: true, force: true }));
    if (artifactsInstalled) await attempt(() => rm(currentArtifacts, { recursive: true, force: true }));
    if (hadSite && (await exists(previousSite))) await attempt(() => rename(previousSite, currentSite));
    if (hadArtifacts && (await exists(previousArtifacts))) await attempt(() => rename(previousArtifacts, currentArtifacts));
    if (rollbackErrors.length > 0) {
      preserveStage = true; // 旧工作区仍可能只在备份里，绝不能清理。
      throw new AggregateError([err, ...rollbackErrors], `工作区恢复与回滚均失败，备份保留在 ${stage}`);
    }
    throw err;
  } finally {
    if (!preserveStage) await rm(stage, { recursive: true, force: true });
  }

  // 文件恢复成功后立即持久化实际源码基线；即使本轮失败，下一次默认续跑也沿正确分支。
  await pool.query(
    "UPDATE projects SET workspace_version_id = $2, updated_at = now() WHERE id = $1",
    [run.projectId, run.baseVersionId],
  );
}
