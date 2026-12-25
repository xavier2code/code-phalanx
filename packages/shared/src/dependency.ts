export const OFFICIAL_NPM_REGISTRY = "https://registry.npmjs.org";
export const MAX_DEPENDENCY_REASON_CHARS = 500;

const NPM_PACKAGE_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const EXACT_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export interface DependencyRequestInput {
  name: string;
  version: string;
  reason: string;
}

export function parseDependencyRequestInput(value: unknown): DependencyRequestInput {
  const input = (value ?? {}) as Record<string, unknown>;
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const version = typeof input.version === "string" ? input.version.trim() : "";
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!name || name.length > 214 || !NPM_PACKAGE_RE.test(name)) {
    throw new Error("包名必须是有效的 npm 包名，不能包含 URL、路径或命令参数");
  }
  if (!EXACT_VERSION_RE.test(version)) {
    throw new Error("依赖版本必须是精确的 x.y.z 版本，不支持范围、latest 或标签");
  }
  if (!reason || reason.length > MAX_DEPENDENCY_REASON_CHARS) {
    throw new Error(`依赖用途不能为空且不能超过 ${MAX_DEPENDENCY_REASON_CHARS} 字`);
  }
  return { name, version, reason };
}

export function isOfficialNpmRegistryUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "registry.npmjs.org" && !url.port && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** 校验 package-lock 下载来源；防止 Agent 或 registry 配置把安装导向其他主机。 */
export function packageLockSourceIssues(value: unknown): string[] {
  const lock = value as { packages?: Record<string, Record<string, unknown>> } | null;
  if (!lock || typeof lock !== "object" || !lock.packages || typeof lock.packages !== "object") {
    return ["package-lock.json 缺少有效的 packages 清单"];
  }
  const issues: string[] = [];
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path || !entry || typeof entry !== "object") continue;
    if (entry.link === true) {
      issues.push(`${path} 使用了本地链接依赖`);
      continue;
    }
    if (entry.inBundle === true || entry.bundled === true) continue;
    const resolved = entry.resolved;
    const integrity = entry.integrity;
    if (typeof resolved !== "string" || !isOfficialNpmRegistryUrl(resolved)) {
      issues.push(`${path} 的下载地址不是 npm 官方 registry`);
    }
    if (typeof integrity !== "string" || !integrity.startsWith("sha")) {
      issues.push(`${path} 缺少有效的 integrity 校验`);
    }
  }
  return issues.slice(0, 20);
}
