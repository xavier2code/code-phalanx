import { createHash } from "node:crypto";
import { dependencyMatchesNamespace } from "@phalanx/shared";
import { pool } from "./db";
import type { DependencyRequestRow } from "./dependency-requests";
import type { RunRecorder } from "./events";

export interface DependencyRepositoryRow {
  id: string;
  ecosystem: "npm" | "maven" | "gradle" | "go";
  name: string;
  base_url: string;
  repository_kind: string;
  trust_mode: "source_only" | "allow_all" | "namespace_only";
  namespace_rules: string[];
  artifact_hosts: string[];
  network_cidrs: string[];
  allow_snapshots: boolean;
  enabled: boolean;
  note: string | null;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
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
}

export interface DependencyAdapterContext {
  request: DependencyRequestRow;
  repositories: DependencyRepositoryRow[];
  credentials: Map<string, RepositoryCredential>;
  staging: string;
  cache: string;
  recorder: RunRecorder;
}

export interface DependencyAdapter {
  ecosystem: DependencyRepositoryRow["ecosystem"];
  resolve(context: DependencyAdapterContext): Promise<DependencyResolution>;
  install(context: DependencyAdapterContext): Promise<DependencyResolution>;
}

export async function loadProjectRepositories(projectId: string, ecosystem: string): Promise<DependencyRepositoryRow[]> {
  const { rows } = await pool.query<DependencyRepositoryRow>(
    `SELECT r.* FROM dependency_repositories r
     JOIN project_dependency_repositories pr ON pr.repository_id = r.id
     WHERE pr.project_id = $1 AND r.ecosystem = $2 AND r.enabled
     ORDER BY pr.created_at, r.created_at`,
    [projectId, ecosystem],
  );
  return rows.map((row) => ({
    ...row,
    namespace_rules: Array.isArray(row.namespace_rules) ? row.namespace_rules : [],
    artifact_hosts: Array.isArray(row.artifact_hosts) ? row.artifact_hosts : [],
    network_cidrs: Array.isArray(row.network_cidrs) ? row.network_cidrs : [],
  }));
}

export function repositorySupportsDependency(repository: DependencyRepositoryRow, name: string): boolean {
  if (repository.trust_mode !== "namespace_only") return true;
  return repository.namespace_rules.some((rule) => dependencyMatchesNamespace(repository.ecosystem, name, rule));
}

export function selectRepositories(repositories: DependencyRepositoryRow[], dependencies: Array<{ name: string }>): DependencyRepositoryRow[] {
  const selected = new Map<string, DependencyRepositoryRow>();
  for (const dependency of dependencies) {
    const repository = repositories.find((candidate) => repositorySupportsDependency(candidate, dependency.name));
    if (!repository) throw new Error(`没有已绑定且允许 ${dependency.name} 的依赖仓库`);
    selected.set(repository.id, repository);
  }
  return [...selected.values()];
}

export async function requiresApproval(request: DependencyRequestRow, repositories: DependencyRepositoryRow[], riskFlags = request.risk_flags): Promise<boolean> {
  if (riskFlags.length > 0) return true;
  if (request.ecosystem === "npm" && request.dependencies.length > 0) {
    let allExcepted = true;
    for (const dependency of request.dependencies) {
      const { rows } = await pool.query(
        "SELECT id FROM dependency_whitelist WHERE name = $1 AND version = $2 AND enabled",
        [dependency.name, dependency.version],
      );
      if (!rows[0]) allExcepted = false;
    }
    if (allExcepted) return false;
  }
  return repositories.some((repository) => repository.trust_mode === "source_only");
}

export function hashText(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function serializeRepository(repository: DependencyRepositoryRow) {
  return {
    id: repository.id,
    ecosystem: repository.ecosystem,
    name: repository.name,
    baseUrl: repository.base_url,
    repositoryKind: repository.repository_kind,
    trustMode: repository.trust_mode,
    namespaceRules: repository.namespace_rules,
    artifactHosts: repository.artifact_hosts,
    networkCidrs: repository.network_cidrs,
    allowSnapshots: repository.allow_snapshots,
  };
}
