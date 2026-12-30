import { resolveDependencyMirrorMapping, type DependencyMirrorPlan } from "@phalanx/shared";
import { pool } from "./db";
import { type DependencyNetworkTarget, checkDependencyMirrorNetwork } from "./dependency-egress";

interface DependencyMirrorRow {
  id: string;
  name: string;
  source_url: string;
  mirror_url: string;
  enabled: boolean;
  note: string | null;
}

export interface ResolvedDependencyMirror {
  workingUrl: string;
  plan: DependencyMirrorPlan;
  networkTarget?: DependencyNetworkTarget;
}

export async function loadDependencyMirrors(): Promise<DependencyMirrorRow[]> {
  const { rows } = await pool.query<DependencyMirrorRow>(
    "SELECT id, name, source_url, mirror_url, enabled, note FROM dependency_mirrors WHERE enabled ORDER BY created_at, id",
  );
  return rows;
}

/** 只做地址根映射与网络目标预检；白名单规则仍按 Agent 提交的官方地址独立生效。 */
export async function resolveDependencyMirror(
  workingUrl: string,
  options?: {
    load?: () => Promise<DependencyMirrorRow[]>;
    checkNetwork?: (mirrorUrl: string) => Promise<string | null>;
  },
): Promise<ResolvedDependencyMirror> {
  const rows = await (options?.load ?? loadDependencyMirrors)();
  const selection = resolveDependencyMirrorMapping(
    workingUrl,
    rows.map((row) => ({ sourceUrl: row.source_url, mirrorUrl: row.mirror_url, enabled: row.enabled })),
  );
  if (!selection.plan.used) return selection;
  const networkError = await (options?.checkNetwork ?? checkDependencyMirrorNetwork)(selection.workingUrl);
  if (networkError) {
    return {
      workingUrl,
      plan: { ...selection.plan, used: false, fallbackReason: `镜像网络不可用：${networkError}` },
    };
  }
  const url = new URL(selection.workingUrl);
  return {
    ...selection,
    networkTarget: { host: url.hostname, port: url.port ? Number(url.port) : 443 },
  };
}
