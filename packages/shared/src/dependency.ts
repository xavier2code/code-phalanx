export const OFFICIAL_NPM_REGISTRY = "https://registry.npmjs.org";
export const MAX_DEPENDENCY_REASON_CHARS = 500;

export const DEPENDENCY_ECOSYSTEMS = ["npm", "maven", "gradle", "go"] as const;
export const DEPENDENCY_TRUST_MODES = ["source_only", "allow_all", "namespace_only"] as const;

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

export function parseDirectDependency(ecosystem: string, value: unknown, reason: string): DependencyRequestInput {
  const input = (value ?? {}) as Record<string, unknown>;
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const version = typeof input.version === "string" ? input.version.trim() : "";
  if (ecosystem === "npm") return parseDependencyRequestInput({ name, version, reason });
  const validName = ecosystem === "go"
    ? /^[A-Za-z0-9][A-Za-z0-9._~/-]*$/.test(name) && !name.includes("..") && !name.includes("://")
    : /^[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+$/.test(name);
  const validVersion = ecosystem === "go"
    ? /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)
    : /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(version) && !/[\[\](),*+]/.test(version);
  if (!validName || !validVersion) throw new Error(`${ecosystem} 依赖坐标或精确版本无效：${name}@${version}`);
  return { name, version, reason };
}

export function parseDependencyChangeInput(value: unknown): { ecosystem: (typeof DEPENDENCY_ECOSYSTEMS)[number]; dependencies: DependencyRequestInput[]; reason: string } {
  const input = (value ?? {}) as Record<string, unknown>;
  const ecosystem = DEPENDENCY_ECOSYSTEMS.includes(input.ecosystem as any) ? input.ecosystem as (typeof DEPENDENCY_ECOSYSTEMS)[number] : "npm";
  const rawDependencies = Array.isArray(input.dependencies) ? input.dependencies : [{ name: input.name, version: input.version, reason: input.reason }];
  if (rawDependencies.length < 1 || rawDependencies.length > 10) throw new Error("每次依赖变更集必须包含 1~10 个直接依赖");
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  const dependencies = rawDependencies.map((entry) => parseDirectDependency(ecosystem, entry, reason));
  if (!reason || reason.length > MAX_DEPENDENCY_REASON_CHARS) throw new Error("依赖用途不能为空或过长");
  return { ecosystem, dependencies, reason };
}

export function normalizeDependencyRepositoryUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("仓库地址必须是 HTTPS，且不能包含凭据、查询参数或片段");
  }
  return url.href.replace(/\/+$/, "");
}

export function dependencyMatchesNamespace(ecosystem: string, dependencyName: string, rule: string): boolean {
  const normalized = rule.trim().toLowerCase();
  if (!normalized) return false;
  const name = dependencyName.toLowerCase();
  if (ecosystem === "npm") return name === normalized || name.startsWith(normalized.endsWith("/") ? normalized : `${normalized}/`);
  if (ecosystem === "maven" || ecosystem === "gradle") return name === normalized || name.startsWith(`${normalized}:`) || name.startsWith(`${normalized}.`);
  if (ecosystem === "go") return name === normalized || name.startsWith(normalized.endsWith("/") ? normalized : `${normalized}/`);
  return false;
}

export function ipv4InCidr(ip: string, cidr: string): boolean {
  const toInt = (value: string) => value.split(".").reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
  const [network, prefixText] = cidr.split("/");
  const prefix = Number(prefixText ?? "32");
  if (!network || !/^\d+\.\d+\.\d+\.\d+$/.test(network) || !Number.isInteger(prefix) || prefix < 0 || prefix > 32 || !/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (toInt(ip) & mask) === (toInt(network) & mask);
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
