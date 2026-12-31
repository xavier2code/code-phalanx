import type { DependencyMirrorPlan } from "@phalanx/shared";
import { chown, cp, mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { pool } from "./db";
import { RUNNER_GID, RUNNER_UID } from "./hardening";
import { loadRepositoryCredentials, repositoryWorkingUrl } from "./dependency-adapter-utils";
import type { DependencyNetworkTarget } from "./dependency-egress";
import { resolveDependencyMirror } from "./dependency-mirrors";
import { getDependencyAdapter } from "./dependency-adapters";
import {
  deserializeRepository,
  hashText,
  installScriptsApproved,
  loadDependencyRepositories,
  matchResolutionArtifacts,
  requiresApproval,
  selectRepositories,
  serializeRepository,
} from "./dependency-repositories";
import { type DependencyRequestRow, emitDependencyRequest, loadDependencyRequest } from "./dependency-requests";
import type { RunRecorder } from "./events";
import { dependencyCacheDir, dependencyInstallDir, siteDir } from "./paths";
import { chownRecursive } from "./workspace";

function errorDetail(error: unknown): string {
  const e = error as { message?: string; stderr?: string };
  if (typeof e.stderr === "string" && e.stderr.trim()) return e.stderr.trim().slice(-1800);
  const message = e.message || String(error);
  const detail = message.includes("\n") ? message.slice(message.indexOf("\n") + 1).trim() : message;
  return detail.slice(-1800);
}

function throwIfCanceled(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error("用户取消了运行");
  (error as Error & { code?: string }).code = "canceled";
  throw error;
}

async function updateRequest(
  id: string,
  status: DependencyRequestRow["status"],
  recorder: RunRecorder,
  error: string | null = null,
): Promise<DependencyRequestRow> {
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
  const specs =
    request.dependencies.map((dependency) => `${dependency.name}@${dependency.version}`).join(", ") ||
    `${request.name}@${request.version}`;
  if (request.status === "succeeded")
    return `平台已在隔离容器中完成 ${request.ecosystem} 依赖包变更（${specs}）安装，构建与验证通过，项目依赖基线已更新。请继续完成当前任务并执行项目构建。`;
  if (request.status === "denied")
    return `平台未允许 ${request.ecosystem} 依赖包变更（${specs}）。请改用项目已有依赖或原生能力完成当前任务，不要重复申请同一批依赖。`;
  return `平台未能完成 ${request.ecosystem} 依赖包变更（${specs}），正式项目依赖未改变。原因：${request.error ?? "未知错误"}。请修复或改用已有依赖，不要反复申请同一批依赖。`;
}

async function prepareStaging(request: DependencyRequestRow) {
  const root = dependencyInstallDir(request.id);
  const staging = path.join(root, "site");
  await rm(root, { recursive: true, force: true });
  await cp(siteDir(request.project_id), staging, {
    recursive: true,
    filter: (source) => !["node_modules", "dist", ".git", ".gradle", "target"].includes(path.basename(source)),
  });
  await chownRecursive(root);
  return { root, staging };
}

async function contextFor(request: DependencyRequestRow, recorder: RunRecorder, signal?: AbortSignal) {
  const global = await loadDependencyRepositories(request.ecosystem);
  const snapshots = request.repositories.map(deserializeRepository);
  const oneTime = request.one_time_repositories.map(deserializeRepository);
  const available = [...new Map([...global, ...snapshots].map((repository) => [repository.id, repository])).values()];
  const directIds = Array.isArray(request.lock_diff.directRepositoryIds)
    ? request.lock_diff.directRepositoryIds.filter((id): id is string => typeof id === "string")
    : [];
  const repositories =
    directIds.length > 0
      ? snapshots.filter((repository) => directIds.includes(repository.id))
      : selectRepositories(available, request.dependencies, oneTime);
  const downloadRepositories =
    directIds.length > 0
      ? [...new Map([...snapshots, ...oneTime].map((repository) => [repository.id, repository])).values()]
      : repositories;
  const credentials = await loadRepositoryCredentials(downloadRepositories);
  let mirrorPlan: DependencyMirrorPlan | undefined;
  let effectiveWorkingUrl: string | undefined;
  const extraNetworkTargets: DependencyNetworkTarget[] = [];
  if (request.ecosystem === "maven" || request.ecosystem === "gradle") {
    if (repositories.length !== 1) {
      mirrorPlan = {
        used: false,
        sourceUrl: null,
        mirrorUrl: null,
        fallbackReason: "当前依赖未匹配单一仓库，跳过镜像映射",
      };
    } else {
      try {
        const officialWorkingUrl = repositoryWorkingUrl(repositories[0]!, request);
        const mirror = await resolveDependencyMirror(officialWorkingUrl);
        if (mirror.plan.used && repositories.some((repository) => credentials.has(repository.id))) {
          mirrorPlan = {
            ...mirror.plan,
            used: false,
            fallbackReason: "仓库配置了凭据，镜像映射仅支持匿名镜像",
          };
        } else {
          mirrorPlan = mirror.plan;
          if (mirror.plan.used) {
            effectiveWorkingUrl = mirror.workingUrl;
            if (mirror.networkTarget) extraNetworkTargets.push(mirror.networkTarget);
          }
        }
      } catch (error) {
        mirrorPlan = {
          used: false,
          sourceUrl: null,
          mirrorUrl: null,
          fallbackReason: `镜像选择失败：${(error as Error).message}`,
        };
      }
    }
  }
  const root = dependencyInstallDir(request.id);
  const cache = dependencyCacheDir(request.project_id, request.ecosystem);
  await mkdir(cache, { recursive: true });
  await chown(cache, RUNNER_UID, RUNNER_GID);
  return {
    request,
    repositories,
    downloadRepositories,
    allowInstallScripts: installScriptsApproved(request),
    credentials,
    effectiveWorkingUrl,
    mirrorPlan,
    extraNetworkTargets,
    signal,
    root,
    staging: path.join(root, "site"),
    cache,
    recorder,
  };
}

/** 在暂存区解析直接 / 传递依赖；存在风险或范围外构件时进入人工审批。 */
export async function resolveDependencyRequest(
  request: DependencyRequestRow,
  recorder: RunRecorder,
  signal?: AbortSignal,
): Promise<DependencyRequestRow> {
  if (signal?.aborted) return updateRequest(request.id, "denied", recorder, "用户取消了运行");
  const current = await updateRequest(request.id, "resolving", recorder);
  const { root } = await prepareStaging(request);
  try {
    const context = await contextFor(current, recorder, signal);
    throwIfCanceled(signal);
    const adapter = getDependencyAdapter(request.ecosystem);
    const resolution = await adapter.resolve(context);
    throwIfCanceled(signal);
    const global = await loadDependencyRepositories(request.ecosystem);
    const available = [
      ...new Map(
        [...global, ...context.downloadRepositories].map((repository) => [repository.id, repository]),
      ).values(),
    ];
    const mirrorPlan = resolution.mirror ?? context.mirrorPlan;
    const artifactMatches = matchResolutionArtifacts(
      resolution.artifacts,
      available,
      mirrorPlan?.used ? mirrorPlan : undefined,
    );
    const repositories = [
      ...new Map(
        [...context.repositories, ...artifactMatches.repositories].map((repository) => [repository.id, repository]),
      ).values(),
    ];
    const riskFlags = [
      ...new Set([
        ...resolution.riskFlags,
        ...(artifactMatches.outOfScopeUrls.length > 0 ? ["out_of_scope_artifacts"] : []),
      ]),
    ];
    const approval = await requiresApproval(current, repositories, riskFlags);
    await pool.query(
      `UPDATE dependency_requests
          SET status = $2, repositories = $3::jsonb, resolved_artifacts = $4::jsonb,
              risk_flags = $5::jsonb, lock_diff = $6::jsonb, staging_ready = true, updated_at = now()
        WHERE id = $1`,
      [
        request.id,
        approval ? "pending_approval" : "approved",
        JSON.stringify(repositories.map(serializeRepository)),
        JSON.stringify(resolution.artifacts),
        JSON.stringify(riskFlags),
        JSON.stringify({
          ...resolution.lockDiff,
          directRepositoryIds: context.repositories.map((repository) => repository.id),
          outOfScopeUrls: artifactMatches.outOfScopeUrls,
          ...(mirrorPlan ? { mirror: mirrorPlan } : {}),
        }),
      ],
    );
    const updated = await loadDependencyRequest(request.id);
    if (!updated) throw new Error("依赖申请不存在");
    await emitDependencyRequest(recorder, updated);
    return updated;
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    if (signal?.aborted) return updateRequest(request.id, "denied", recorder, "用户取消了运行");
    return updateRequest(request.id, "failed", recorder, errorDetail(error));
  }
}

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

async function saveBaseline(request: DependencyRequestRow, manifestText?: string, lockText?: string): Promise<void> {
  await pool.query(
    `INSERT INTO project_dependency_baselines
       (project_id, ecosystem, manifest_text, lock_text, manifest_sha256, lock_sha256, source_request_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (project_id, ecosystem) DO UPDATE SET
       manifest_text = EXCLUDED.manifest_text, lock_text = EXCLUDED.lock_text,
       manifest_sha256 = EXCLUDED.manifest_sha256, lock_sha256 = EXCLUDED.lock_sha256,
       source_request_id = EXCLUDED.source_request_id, updated_at = now()`,
    [
      request.project_id,
      request.ecosystem,
      manifestText ?? null,
      lockText ?? null,
      manifestText ? hashText(manifestText) : null,
      lockText ? hashText(lockText) : null,
      request.id,
    ],
  );
}

export async function installDependencyRequest(
  request: DependencyRequestRow,
  recorder: RunRecorder,
  signal?: AbortSignal,
): Promise<DependencyRequestRow> {
  if (request.status === "denied" || request.status === "pending_repository_approval") return request;
  if (signal?.aborted) return updateRequest(request.id, "denied", recorder, "用户取消了运行");
  let current = request;
  if (!current.staging_ready) {
    current = await resolveDependencyRequest(current, recorder, signal);
    if (current.status === "failed" || current.status === "pending_approval" || current.status === "denied")
      return current;
  }
  throwIfCanceled(signal);
  current = await updateRequest(current.id, "installing", recorder);
  const root = dependencyInstallDir(request.id);
  const target = siteDir(request.project_id);
  let promoted = false;
  try {
    const context = await contextFor(current, recorder, signal);
    throwIfCanceled(signal);
    const adapter = getDependencyAdapter(request.ecosystem);
    const resolution = await adapter.install(context);
    throwIfCanceled(signal);
    await promoteStaging(root, context.staging, target);
    promoted = true;
    throwIfCanceled(signal);
    await saveBaseline(request, resolution.manifestText, resolution.lockText);
    current = await updateRequest(request.id, "succeeded", recorder);
    return current;
  } catch (error) {
    if (promoted) {
      await rm(target, { recursive: true, force: true }).catch(() => {});
      await rename(path.join(root, "site-backup"), target).catch(() => {});
    }
    if (signal?.aborted) return updateRequest(request.id, "denied", recorder, "用户取消了运行");
    return updateRequest(request.id, "failed", recorder, errorDetail(error));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export async function discardDependencyRequest(request: DependencyRequestRow): Promise<void> {
  await rm(dependencyInstallDir(request.id), { recursive: true, force: true });
}
