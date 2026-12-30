export const OFFICIAL_NPM_REGISTRY = "https://registry.npmjs.org";
export const MAX_DEPENDENCY_REASON_CHARS = 500;

export const DEPENDENCY_ECOSYSTEMS = ["npm", "maven", "gradle", "go"] as const;
export const DEPENDENCY_TRUST_MODES = ["allow_all", "namespace_only"] as const;
export const DEPENDENCY_REPOSITORY_KINDS = ["remote", "internal_private"] as const;

const NPM_PACKAGE_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const EXACT_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const VERSION_PATH_RE = /(?:^|\/)v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?(?:\/|$)/;

export interface DependencyRequestInput {
  name: string;
  version: string;
  reason: string;
}

export interface DependencyDirectInput extends DependencyRequestInput {
  /** 无版本的依赖级 URL，也是候选系统白名单范围。 */
  dependencyUrl: string;
  /** 当前精确版本实际下载使用的完整 URL。 */
  downloadUrl: string;
}

export type DependencyEcosystem = (typeof DEPENDENCY_ECOSYSTEMS)[number];
export type DependencyRepositoryKind = (typeof DEPENDENCY_REPOSITORY_KINDS)[number];
export type DependencyTrustMode = (typeof DEPENDENCY_TRUST_MODES)[number];

export interface DependencyRepositoryCandidate {
  name: string;
  repositoryKind: DependencyRepositoryKind;
  trustMode: DependencyTrustMode;
  namespaceRules: string[];
  artifactHosts: string[];
  networkCidrs: string[];
  allowSnapshots: boolean;
  note?: string;
}

export interface DependencyRuleLike {
  url: string;
  trustMode: string;
  namespaceRules: string[];
  enabled?: boolean;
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

function normalizeHttpsUrl(value: unknown, label: string): URL {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label}不能为空`);
  if (/[%]2f|[%]5c|[%]2e/i.test(value) || value.includes("\\")) {
    throw new Error(`${label}不能包含编码分隔符、编码点号或反斜杠`);
  }
  const url = new URL(value.trim());
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error(`${label}必须是 HTTPS，且不能包含凭据、查询参数或片段`);
  }
  return url;
}

export function normalizeDependencyRepositoryUrl(value: string): string {
  const url = normalizeHttpsUrl(value, "白名单地址");
  const pathname = url.pathname.replace(/\/+$/, "");
  if (!pathname) throw new Error("白名单地址必须包含生态化的依赖路径，不能只填写仓库根地址");
  url.pathname = pathname;
  return url.href;
}

export function normalizeDependencyDownloadUrl(value: string): string {
  return normalizeHttpsUrl(value, "完整下载地址").href;
}

export function normalizeDependencyMirrorUrl(value: string, label = "镜像地址"): string {
  const url = normalizeHttpsUrl(value, label);
  const pathname = url.pathname.replace(/\/+$/, "");
  url.pathname = pathname || "/";
  return url.href.replace(/\/+$/, "");
}

export interface DependencyMirrorMappingLike {
  sourceUrl: string;
  mirrorUrl: string;
  enabled?: boolean;
}

export interface DependencyMirrorPlan {
  used: boolean;
  sourceUrl: string | null;
  mirrorUrl: string | null;
  fallbackReason: string | null;
}

function rewriteDependencyUrlOrigin(
  value: string,
  fromUrl: string,
  toUrl: string,
  fromLabel: string,
  toLabel: string,
): string | null {
  try {
    const actual = normalizeHttpsUrl(value, "依赖地址");
    const from = normalizeHttpsUrl(fromUrl, fromLabel);
    const to = normalizeHttpsUrl(toUrl, toLabel);
    if (actual.protocol !== from.protocol || actual.hostname !== from.hostname || actual.port !== from.port) return null;
    const fromPrefix = from.pathname.replace(/\/+$/, "");
    const actualPath = actual.pathname;
    if (fromPrefix && actualPath !== fromPrefix && !actualPath.startsWith(`${fromPrefix}/`)) return null;
    const remainder = fromPrefix ? actualPath.slice(fromPrefix.length) : actualPath;
    const toPrefix = to.pathname.replace(/\/+$/, "");
    const nextPath = `${toPrefix}${remainder}` || "/";
    actual.protocol = to.protocol;
    actual.hostname = to.hostname;
    actual.port = to.port;
    actual.pathname = nextPath.replace(/\/{2,}/g, "/");
    return actual.href;
  } catch {
    return null;
  }
}

/** 将官方根地址下的 URL 按根地址映射到镜像地址，保留后续路径。 */
export function mapDependencyUrlByMirror(value: string, sourceUrl: string, mirrorUrl: string): string | null {
  return rewriteDependencyUrlOrigin(value, sourceUrl, mirrorUrl, "映射源地址", "镜像地址");
}

/** 将实际镜像 URL 反向映射回逻辑官方 URL，用于白名单审计。 */
export function reverseDependencyUrlByMirror(value: string, sourceUrl: string, mirrorUrl: string): string | null {
  return rewriteDependencyUrlOrigin(value, mirrorUrl, sourceUrl, "镜像地址", "映射源地址");
}

/** 按启用映射中最长源地址前缀解析工作地址；不匹配或未配置时返回官方地址和 fallback 原因。 */
export function resolveDependencyMirrorMapping(
  workingUrl: string,
  mirrors: DependencyMirrorMappingLike[],
): { workingUrl: string; plan: DependencyMirrorPlan } {
  const enabled = mirrors.flatMap((mirror) => {
    if (mirror.enabled === false) return [];
    try {
      return [
        {
          sourceUrl: normalizeDependencyMirrorUrl(mirror.sourceUrl, "映射源地址"),
          mirrorUrl: normalizeDependencyMirrorUrl(mirror.mirrorUrl, "镜像地址"),
        },
      ];
    } catch {
      return [];
    }
  });
  if (enabled.length === 0) {
    return {
      workingUrl,
      plan: { used: false, sourceUrl: null, mirrorUrl: null, fallbackReason: "未配置启用的镜像映射" },
    };
  }
  const matched = enabled
    .map((mirror) => ({ mirror, mapped: mapDependencyUrlByMirror(workingUrl, mirror.sourceUrl, mirror.mirrorUrl) }))
    .filter((item): item is { mirror: { sourceUrl: string; mirrorUrl: string }; mapped: string } => item.mapped !== null)
    .sort((a, b) => new URL(b.mirror.sourceUrl).pathname.length - new URL(a.mirror.sourceUrl).pathname.length)[0];
  if (!matched) {
    return {
      workingUrl,
      plan: { used: false, sourceUrl: null, mirrorUrl: null, fallbackReason: "当前根地址没有匹配的镜像映射" },
    };
  }
  return {
    workingUrl: matched.mapped,
    plan: {
      used: true,
      sourceUrl: matched.mirror.sourceUrl,
      mirrorUrl: matched.mirror.mirrorUrl,
      fallbackReason: null,
    },
  };
}

/** URL 前缀按 path segment 匹配，/axis/ 不会误中 /axis2/。 */
export function dependencyUrlMatches(url: string, ruleUrl: string): boolean {
  try {
    const actual = normalizeHttpsUrl(url, "下载地址");
    const rule = normalizeHttpsUrl(ruleUrl, "白名单地址");
    if (actual.protocol !== rule.protocol || actual.hostname !== rule.hostname || actual.port !== rule.port)
      return false;
    const prefix = rule.pathname.replace(/\/+$/, "");
    if (!prefix) return true;
    return actual.pathname === prefix || actual.pathname.startsWith(`${prefix}/`);
  } catch {
    return false;
  }
}

function validateEcoDependencyUrls(
  ecosystem: string,
  name: string,
  version: string,
  dependencyUrl: string,
  downloadUrl: string,
): void {
  const scope = new URL(dependencyUrl);
  const full = new URL(downloadUrl);
  const scopePath = scope.pathname;
  const fullPath = full.pathname;
  if (ecosystem === "npm") {
    const scopeName = name.startsWith("@") ? name.split("/")[0]! : name;
    if (!scopePath.endsWith(`/${name}`) && !scopePath.endsWith(`/${scopeName}`)) {
      throw new Error("npm 依赖级 URL 必须以包名或 @scope 结尾，且不能包含版本或 tarball 路径");
    }
    if (scopePath.includes("/-/") || scopePath.endsWith(".tgz"))
      throw new Error("npm 白名单地址不能包含 tarball 下载路径");
    if (!fullPath.includes(`/${name}/-/`) || !fullPath.endsWith(`-${version}.tgz`)) {
      throw new Error("npm 完整下载地址必须是该包当前精确版本的 tgz 地址");
    }
    return;
  }
  if (ecosystem === "maven" || ecosystem === "gradle") {
    const [group, artifact] = name.split(":");
    const groupPath = group!.replace(/\./g, "/");
    if (!scopePath.endsWith(`/${groupPath}`) && !scopePath.endsWith(`/${groupPath}/${artifact}`)) {
      throw new Error("Maven / Gradle 依赖级 URL 必须以 group 或 group/artifact 路径结尾");
    }
    if (VERSION_PATH_RE.test(scopePath) || /\.(?:pom|jar|module)$/i.test(scopePath)) {
      throw new Error("Maven / Gradle 白名单地址不能包含版本目录或构件文件");
    }
    if (!fullPath.includes(`/${groupPath}/${artifact}/${version}/`) || !/\.(?:pom|jar|module)$/i.test(fullPath)) {
      throw new Error("Maven / Gradle 完整下载地址必须对应当前 group:artifact:version 的 POM、JAR 或 module 文件");
    }
    return;
  }
  if (ecosystem === "go") {
    const modulePath = goModulePathForUrl(name);
    const moduleSegments = modulePath.split("/");
    const firstModuleSegment = moduleSegments[0]!;
    const moduleIndex = fullPath.indexOf(`/${modulePath}/@v/${version}`);
    const scopeIndex = scopePath.indexOf(`/${firstModuleSegment}`);
    if (scopeIndex < 0 || !modulePath.startsWith(scopePath.slice(scopeIndex + 1))) {
      throw new Error("Go 依赖级 URL 必须是 module path 或其组织前缀，且不能包含版本");
    }
    if (scopePath.includes("/@v/") || /\.(?:zip|mod|info)$/i.test(scopePath) || moduleIndex < 0) {
      throw new Error("Go 完整下载地址必须对应当前 module@version，白名单地址不能包含 @v 或资源文件");
    }
  }
}

export function validateDependencyRuleUrl(ecosystem: string, value: string): string {
  const normalized = normalizeDependencyRepositoryUrl(ecosystem === "npm" ? value.replace(/%2f/gi, "/") : value);
  const path = new URL(normalized).pathname;
  if (ecosystem === "npm" && (path.includes("/-/") || path.endsWith(".tgz") || VERSION_PATH_RE.test(path))) {
    throw new Error("npm 白名单地址不能包含版本或 tarball 路径");
  }
  if (
    (ecosystem === "maven" || ecosystem === "gradle") &&
    (VERSION_PATH_RE.test(path) || /\.(?:pom|jar|module)$/i.test(path))
  ) {
    throw new Error("Maven / Gradle 白名单地址不能包含版本目录或构件文件");
  }
  if (ecosystem === "go" && (path.includes("/@v/") || /\.(?:zip|mod|info)$/i.test(path))) {
    throw new Error("Go 白名单地址不能包含 @v 或具体版本资源");
  }
  return normalized;
}

export function goModulePathForUrl(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => `!${letter.toLowerCase()}`);
}

export function parseDirectDependency(ecosystem: string, value: unknown, reason: string): DependencyDirectInput {
  const input = (value ?? {}) as Record<string, unknown>;
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const version = typeof input.version === "string" ? input.version.trim() : "";
  if (ecosystem === "npm") parseDependencyRequestInput({ name, version, reason });
  const validName =
    ecosystem === "go"
      ? /^[A-Za-z0-9][A-Za-z0-9._~/-]*$/.test(name) && !name.includes("..") && !name.includes("://")
      : ecosystem === "npm"
        ? NPM_PACKAGE_RE.test(name)
        : /^[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+$/.test(name);
  const validVersion =
    ecosystem === "go"
      ? /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)
      : ecosystem === "npm"
        ? EXACT_VERSION_RE.test(version)
        : /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(version) && !/[[\](),*+]/.test(version);
  if (!validName || !validVersion) throw new Error(`${ecosystem} 依赖坐标或精确版本无效：${name}@${version}`);
  const dependencyUrl = validateDependencyRuleUrl(
    ecosystem,
    typeof input.dependencyUrl === "string" ? input.dependencyUrl : "",
  );
  const downloadUrl = normalizeDependencyDownloadUrl(typeof input.downloadUrl === "string" ? input.downloadUrl : "");
  if (!dependencyUrlMatches(downloadUrl, dependencyUrl)) throw new Error("完整下载地址必须位于依赖级 URL 范围内");
  validateEcoDependencyUrls(ecosystem, name, version, dependencyUrl, downloadUrl);
  return { name, version, reason, dependencyUrl, downloadUrl };
}

function stringArray(value: unknown, label: string): string[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > 50 ||
    value.some((entry) => typeof entry !== "string" || !entry.trim() || entry.length > 255)
  ) {
    throw new Error(`${label}格式无效`);
  }
  return [...new Set((value as string[]).map((entry) => entry.trim()))];
}

export function parseDependencyRepositoryCandidate(value: unknown): DependencyRepositoryCandidate {
  const input = (value ?? {}) as Record<string, unknown>;
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const repositoryKind = DEPENDENCY_REPOSITORY_KINDS.includes(input.repositoryKind as any)
    ? (input.repositoryKind as DependencyRepositoryKind)
    : null;
  const trustMode = DEPENDENCY_TRUST_MODES.includes(input.trustMode as any)
    ? (input.trustMode as DependencyTrustMode)
    : null;
  const namespaceRules = stringArray(input.namespaceRules, "Namespace 规则");
  const artifactHosts = stringArray(input.artifactHosts, "artifact hosts");
  const networkCidrs = stringArray(input.networkCidrs, "内网 CIDR");
  if (!name || name.length > 100) throw new Error("候选仓库名称不能为空且不能超过 100 字");
  if (!repositoryKind || !trustMode) throw new Error("候选仓库必须明确远端 / 内部私有类型和信任模式");
  if (repositoryKind === "internal_private" && networkCidrs.length === 0)
    throw new Error("内部私有仓库必须提供内网 CIDR；仅加入白名单时可由管理员补充");
  return {
    name,
    repositoryKind,
    trustMode,
    namespaceRules,
    artifactHosts,
    networkCidrs,
    allowSnapshots: input.allowSnapshots === true,
    note: typeof input.note === "string" && input.note.trim() ? input.note.trim().slice(0, 500) : undefined,
  };
}

export function parseDependencyChangeInput(value: unknown): {
  ecosystem: DependencyEcosystem;
  dependencies: DependencyDirectInput[];
  repository: DependencyRepositoryCandidate;
  reason: string;
} {
  const input = (value ?? {}) as Record<string, unknown>;
  const ecosystem = DEPENDENCY_ECOSYSTEMS.includes(input.ecosystem as any)
    ? (input.ecosystem as DependencyEcosystem)
    : "npm";
  const rawDependencies = Array.isArray(input.dependencies) ? input.dependencies : [];
  if (rawDependencies.length < 1 || rawDependencies.length > 10)
    throw new Error("每次依赖变更集必须包含 1~10 个直接依赖");
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  const dependencies = rawDependencies.map((entry) => parseDirectDependency(ecosystem, entry, reason));
  if (!reason || reason.length > MAX_DEPENDENCY_REASON_CHARS) throw new Error("依赖用途不能为空或过长");
  return { ecosystem, dependencies, repository: parseDependencyRepositoryCandidate(input.repository), reason };
}

/** 对实际下载 URL 只做系统规则最长前缀匹配；namespace 约束由依赖级匹配另行叠加。 */
export function findLongestDependencyUrlRule<T extends { url: string; enabled?: boolean }>(
  rules: T[],
  url: string,
): T | null {
  const candidates = rules.filter((rule) => rule.enabled !== false && dependencyUrlMatches(url, rule.url));
  candidates.sort(
    (a, b) => new URL(b.url).pathname.length - new URL(a.url).pathname.length || a.url.localeCompare(b.url),
  );
  return candidates[0] ?? null;
}

/** 同一依赖同时用依赖级 URL 与当前完整 URL 匹配；最长、最具体的系统规则优先。 */
export function findDependencyRepositoryRule<T extends DependencyRuleLike>(
  rules: T[],
  dependency: Pick<DependencyDirectInput, "name" | "dependencyUrl" | "downloadUrl">,
  ecosystem: string,
): T | null {
  const candidates = rules.filter(
    (rule) =>
      rule.enabled !== false &&
      dependencyUrlMatches(dependency.dependencyUrl, rule.url) &&
      dependencyUrlMatches(dependency.downloadUrl, rule.url) &&
      (rule.trustMode !== "namespace_only" ||
        rule.namespaceRules.some((namespace) => dependencyMatchesNamespace(ecosystem, dependency.name, namespace))),
  );
  candidates.sort(
    (a, b) => new URL(b.url).pathname.length - new URL(a.url).pathname.length || a.url.localeCompare(b.url),
  );
  return candidates[0] ?? null;
}

export function dependencyMatchesNamespace(ecosystem: string, dependencyName: string, rule: string): boolean {
  const normalized = rule.trim().toLowerCase();
  if (!normalized) return false;
  const name = dependencyName.toLowerCase();
  if (ecosystem === "npm")
    return name === normalized || name.startsWith(normalized.endsWith("/") ? normalized : `${normalized}/`);
  if (ecosystem === "maven" || ecosystem === "gradle")
    return name === normalized || name.startsWith(`${normalized}:`) || name.startsWith(`${normalized}.`);
  if (ecosystem === "go")
    return name === normalized || name.startsWith(normalized.endsWith("/") ? normalized : `${normalized}/`);
  return false;
}

/** 仅供包管理器适配器内部推导工作地址；不作为用户配置或白名单字段。 */
export function packageManagerWorkingUrl(
  dependency: Pick<DependencyDirectInput, "name" | "version" | "downloadUrl">,
  ecosystem: string,
): string {
  const url = new URL(dependency.downloadUrl);
  let marker: string;
  if (ecosystem === "npm") marker = `/${dependency.name}/-/`;
  else if (ecosystem === "maven" || ecosystem === "gradle") {
    const [group, artifact] = dependency.name.split(":");
    marker = `/${group!.replace(/\./g, "/")}/${artifact}/${dependency.version}/`;
  } else if (ecosystem === "go") marker = `/${goModulePathForUrl(dependency.name)}/@v/`;
  else throw new Error("不支持的依赖生态");
  const index = url.pathname.indexOf(marker);
  if (index < 0) throw new Error("完整下载地址无法对应当前依赖坐标");
  url.pathname = url.pathname.slice(0, index) || "/";
  return url.href.replace(/\/+$/, "");
}

export function ipv4InCidr(ip: string, cidr: string): boolean {
  const toInt = (value: string) => value.split(".").reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
  const [network, prefixText] = cidr.split("/");
  const prefix = Number(prefixText ?? "32");
  if (
    !network ||
    !/^\d+\.\d+\.\d+\.\d+$/.test(network) ||
    !Number.isInteger(prefix) ||
    prefix < 0 ||
    prefix > 32 ||
    !/^\d+\.\d+\.\d+\.\d+$/.test(ip)
  )
    return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (toInt(ip) & mask) === (toInt(network) & mask);
}

export function isOfficialNpmRegistryUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" && url.hostname === "registry.npmjs.org" && !url.port && !url.username && !url.password
    );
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
