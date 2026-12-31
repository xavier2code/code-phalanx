import { createHash } from "node:crypto";
import {
  type DependencyDirectInput,
  type DependencyMirrorPlan,
  findDependencyRepositoryRule,
  findLongestDependencyUrlRule,
  reverseDependencyUrlByMirror,
} from "@phalanx/shared";
import { pool } from "./db";
import type { DependencyNetworkTarget } from "./dependency-egress";
import type { DependencyRequestRow } from "./dependency-requests";
import type { RunRecorder } from "./events";

export interface DependencyRepositoryRow {
  id: string;
  ecosystem: "npm" | "maven" | "gradle" | "go";
  name: string;
  /** 系统级白名单 URL 前缀，不是独立的项目仓库端点。 */
  url: string;
  repository_kind: "remote" | "internal_private";
  trust_mode: "allow_all" | "namespace_only";
  namespace_rules: string[];
  artifact_hosts: string[];
  network_cidrs: string[];
  allow_snapshots: boolean;
  enabled: boolean;
  note: string | null;
  created_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface RepositoryCredential {
  repositoryId: string;
  authType: "basic" | "bearer";
  username: string | null;
  secret: string;
  caBundle: string | null;
}

export interface DependencyResolution {
  artifacts: Array<Record<string, unknown>>;
  riskFlags: string[];
  lockDiff: Record<string, unknown>;
  manifestText?: string;
  lockText?: string;
  /** 实际解析使用的镜像计划（下载失败回退官方时会覆盖为 used=false + fallbackReason）。 */
  mirror?: DependencyMirrorPlan;
}

export interface DependencyAdapterContext {
  request: DependencyRequestRow;
  repositories: DependencyRepositoryRow[];
  /** 实际构件可用的系统 / 一次性 URL 规则，可能多于直接依赖的仓库配置。 */
  downloadRepositories: DependencyRepositoryRow[];
  /** 仅人工审批通过且存在安装脚本风险时，安装阶段才允许执行依赖脚本。 */
  allowInstallScripts: boolean;
  credentials: Map<string, RepositoryCredential>;
  /** Maven / Gradle 解析与安装实际使用的工作地址（映射成功时为镜像地址，否则为官方地址）。 */
  effectiveWorkingUrl?: string;
  mirrorPlan?: DependencyMirrorPlan;
  /** 映射成功时额外放行的镜像网络目标；不依赖镜像白名单规则。 */
  extraNetworkTargets?: DependencyNetworkTarget[];
  /** 运行被用户取消时触发，用于及时终止正在执行的依赖容器。 */
  signal?: AbortSignal;
  staging: string;
  cache: string;
  recorder: RunRecorder;
}

export interface DependencyAdapter {
  ecosystem: DependencyRepositoryRow["ecosystem"];
  resolve(context: DependencyAdapterContext): Promise<DependencyResolution>;
  install(context: DependencyAdapterContext): Promise<DependencyResolution>;
}

/** 白名单是系统级全局规则，所有项目共享；项目只保存依赖基线。 */
export async function loadDependencyRepositories(ecosystem: string): Promise<DependencyRepositoryRow[]> {
  const { rows } = await pool.query<DependencyRepositoryRow>(
    "SELECT * FROM dependency_repositories WHERE ecosystem = $1 AND enabled ORDER BY created_at, id",
    [ecosystem],
  );
  return rows.map(normalizeRepositoryRow);
}

export function normalizeRepositoryRow(row: DependencyRepositoryRow): DependencyRepositoryRow {
  return {
    ...row,
    namespace_rules: Array.isArray(row.namespace_rules) ? row.namespace_rules : [],
    artifact_hosts: Array.isArray(row.artifact_hosts) ? row.artifact_hosts : [],
    network_cidrs: Array.isArray(row.network_cidrs) ? row.network_cidrs : [],
  };
}

export function deserializeRepository(value: Record<string, any>): DependencyRepositoryRow {
  return normalizeRepositoryRow({
    id: String(value.id),
    ecosystem: value.ecosystem,
    name: String(value.name),
    url: String(value.url),
    repository_kind: value.repositoryKind,
    trust_mode: value.trustMode,
    namespace_rules: value.namespaceRules ?? [],
    artifact_hosts: value.artifactHosts ?? [],
    network_cidrs: value.networkCidrs ?? [],
    allow_snapshots: value.allowSnapshots === true,
    enabled: value.enabled !== false,
    note: value.note ?? null,
    created_by: value.createdBy ?? null,
    created_at: value.createdAt ?? new Date(0),
    updated_at: value.updatedAt ?? new Date(0),
  });
}

export function artifactDownloadUrl(artifact: Record<string, any>): string | null {
  for (const key of ["resolved", "downloadUrl", "url"]) {
    if (typeof artifact[key] === "string") return artifact[key];
  }
  return null;
}

/** 构件 URL 逐个重新匹配系统规则；范围外 URL 只返回给审批层，不生成全局权限。 */
export function matchResolutionArtifacts(
  artifacts: Array<Record<string, any>>,
  available: DependencyRepositoryRow[],
  mirror?: Pick<DependencyMirrorPlan, "sourceUrl" | "mirrorUrl"> | null,
): { repositories: DependencyRepositoryRow[]; outOfScopeUrls: string[] } {
  const matched = new Map<string, DependencyRepositoryRow>();
  const outOfScopeUrls: string[] = [];
  for (const artifact of artifacts) {
    const actualUrl = artifactDownloadUrl(artifact);
    if (!actualUrl) continue;
    // 映射只替换实际下载根地址；白名单仍按逻辑官方 URL 审计，不要求镜像地址再建规则。
    const auditUrl =
      mirror?.sourceUrl && mirror.mirrorUrl
        ? (reverseDependencyUrlByMirror(actualUrl, mirror.sourceUrl, mirror.mirrorUrl) ?? actualUrl)
        : actualUrl;
    const rule = findLongestDependencyUrlRule(available.map(serializeRepository), auditUrl);
    if (rule) {
      const repository = available.find((candidate) => candidate.id === rule.id);
      if (repository) matched.set(repository.id, repository);
    } else outOfScopeUrls.push(auditUrl);
  }
  return { repositories: [...matched.values()], outOfScopeUrls: [...new Set(outOfScopeUrls)] };
}

export function exactOneTimeArtifactRule(
  url: string,
  ecosystem: DependencyRepositoryRow["ecosystem"],
  now = new Date(),
): DependencyRepositoryRow {
  return normalizeRepositoryRow({
    id: `one-time-artifact:${createHash("sha256").update(url).digest("hex").slice(0, 24)}`,
    ecosystem,
    name: "本次批准的精确构件 URL",
    url,
    repository_kind: "remote",
    trust_mode: "allow_all",
    namespace_rules: [],
    artifact_hosts: [],
    network_cidrs: [],
    allow_snapshots: false,
    enabled: true,
    note: "仅当前依赖申请使用，不进入系统白名单",
    created_by: null,
    created_at: now,
    updated_at: now,
  });
}

export function repositorySupportsDependency(
  repository: DependencyRepositoryRow,
  dependency: DependencyDirectInput,
): boolean {
  return findDependencyRepositoryRule([serializeRepository(repository)], dependency, repository.ecosystem) !== null;
}

export function selectRepositories(
  repositories: DependencyRepositoryRow[],
  dependencies: DependencyDirectInput[],
  oneTimeRepositories: DependencyRepositoryRow[] = [],
): DependencyRepositoryRow[] {
  const available = [...repositories, ...oneTimeRepositories];
  const selected = new Map<string, DependencyRepositoryRow>();
  for (const dependency of dependencies) {
    const repository = available
      .map((candidate) => ({
        candidate,
        match: findDependencyRepositoryRule([serializeRepository(candidate)], dependency, candidate.ecosystem),
      }))
      .filter((entry) => entry.match)
      .sort(
        (a, b) =>
          new URL(b.candidate.url).pathname.length - new URL(a.candidate.url).pathname.length ||
          a.candidate.url.localeCompare(b.candidate.url),
      )[0]?.candidate;
    if (!repository) throw new Error(`没有系统白名单规则允许 ${dependency.name} 的依赖级 URL 或完整下载 URL`);
    selected.set(repository.id, repository);
  }
  return [...selected.values()];
}

export async function requiresApproval(
  _request: DependencyRequestRow,
  _repositories: DependencyRepositoryRow[],
  riskFlags: string[],
): Promise<boolean> {
  return riskFlags.length > 0;
}

export function installScriptsApproved(
  request: Pick<DependencyRequestRow, "decision" | "risk_flags">,
): boolean {
  const approved = request.decision === "allow" || request.decision === "allow_whitelist";
  return approved && request.risk_flags.includes("install_scripts");
}

export function hashText(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function serializeRepository(repository: DependencyRepositoryRow) {
  return {
    id: repository.id,
    ecosystem: repository.ecosystem,
    name: repository.name,
    url: repository.url,
    repositoryKind: repository.repository_kind,
    trustMode: repository.trust_mode,
    namespaceRules: repository.namespace_rules,
    artifactHosts: repository.artifact_hosts,
    networkCidrs: repository.network_cidrs,
    allowSnapshots: repository.allow_snapshots,
  };
}
