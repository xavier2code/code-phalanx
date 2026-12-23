/**
 * 出站白名单的纯逻辑：域名规范化、内置允许项、解析结果合并。
 * 浏览器与 Node 共用，不 import 任何 Node / 浏览器 API（dns 解析在 worker 侧单独做）。
 */

export interface EgressHost {
  host: string;
  /** 用户填的是单个 IP 还是网段（CIDR） */
  kind: "domain" | "ip" | "cidr";
  source: "builtin" | "admin" | "provider";
}

/** 内置模型供应商域名：各家 API 的主机名 */
export const BUILTIN_PROVIDER_HOSTS = [
  "api.anthropic.com",
  "api.openai.com",
  "generativelanguage.googleapis.com",
  "api.deepseek.com",
  "openrouter.ai",
  "api.z.ai",
  "open.bigmodel.cn",
  "api.minimax.io",
  "api.minimaxi.com",
  "api.moonshot.cn",
  "api.moonshot.com",
  "dashscope.aliyuncs.com",
  "api.qwen.ai",
] as const;

/** 仓库技能安装与依赖下载 */
export const BUILTIN_INFRA_HOSTS = [
  "github.com",
  "raw.githubusercontent.com",
  "codeload.github.com",
  "api.github.com",
  "objects.githubusercontent.com",
  "registry.npmjs.org",
  "registry.npmmirror.com",
  "pypi.org",
  "files.pythonhosted.org",
  "mirrors.tencentyun.com",
] as const;

const HOSTNAME_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.?$/i;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV6_RE = /^[0-9a-f:]+$/i;

function isIpv4(value: string): 0 | 4 | 6 {
  const m = IPV4_RE.exec(value);
  if (!m) return IPV6_RE.test(value) && value.includes(":") ? 6 : 0;
  return m.slice(1).every((octet) => Number(octet) <= 255) ? 4 : 0;
}

/**
 * 规范化用户 / 内置输入。拒绝 URL、端口、路径、通配符和本地回环，
 * 避免把 "https://host:8443/x" 或 "*.example.com" 当成主机名。
 * 只接受 IPv4 / IPv4 网段 / 域名：当前容器网络是纯 IPv4，IPv6 地址放进去也没有规则能匹配。
 */
export function normalizeEgressHost(raw: string): Omit<EgressHost, "source"> | null {
  const value = raw.trim().toLowerCase().replace(/\.+$/, "");
  if (!value || value.length > 253) return null;
  if (value.includes("://") || /[\s]/.test(value)) return null;
  if (value === "localhost" || value.endsWith(".localhost") || value.endsWith(".local")) return null;
  const cidr = /^([0-9.]+)\/(\d{1,3})$/.exec(value);
  if (cidr) {
    const prefix = Number(cidr[2]);
    if (isIpv4(cidr[1]!) !== 4 || prefix > 32) return null;
    return { host: value, kind: "cidr" };
  }
  // 到这里不应再有 / 或 :，否则是路径或端口
  if (/[\/:]/.test(value)) return null;
  if (isIpv4(value) === 4) return { host: value, kind: "ip" };
  // 全数字加点但不是合法 IPv4（如 999.1.1.1）：不是有效主机名，也不是可用地址
  if (/^[0-9.]+$/.test(value)) return null;
  if (!HOSTNAME_RE.test(value) || value.includes("*")) return null;
  return { host: value, kind: "domain" };
}

export function buildEgressHosts(customHosts: string[], providerBaseUrls: string[]): EgressHost[] {
  const byHost = new Map<string, EgressHost>();
  const add = (raw: string, source: EgressHost["source"]) => {
    const normalized = normalizeEgressHost(raw);
    if (!normalized || byHost.has(normalized.host)) return;
    byHost.set(normalized.host, { ...normalized, source });
  };
  for (const host of BUILTIN_PROVIDER_HOSTS) add(host, "builtin");
  for (const host of BUILTIN_INFRA_HOSTS) add(host, "builtin");
  for (const host of customHosts) add(host, "admin");
  // 自定义供应商的 Base URL 主机名必须可达，否则开启白名单后该 Key 立即失效
  for (const url of providerBaseUrls) {
    try {
      add(new URL(url).hostname, "provider");
    } catch {
      // 非法 Base URL 已在保存凭据时拦截，这里忽略
    }
  }
  return [...byHost.values()].sort((a, b) => a.host.localeCompare(b.host));
}

/** 是否私有 / 本地 / 保留地址 */
export function isPrivateOrLocalIp(ip: string): boolean {
  if (ip === "::1" || ip.startsWith("fe80:") || ip.startsWith("fc") || ip.startsWith("fd")) return true;
  const v4 = ip.split(".").map(Number);
  if (v4.length !== 4 || v4.some((n) => Number.isNaN(n))) return true;
  const [a, b] = v4 as [number, number, number, number];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
}

/**
 * 合并解析结果。按「保持现有规则」策略：只要有一项解析失败就整体沿用上次成功的 IP 集合，
 * 避免 DNS 抖动时把正在使用的模型 API 从规则里移除；全部成功才用新结果（移除已下线的 IP）。
 */
export function mergeResolvedIps(previous: string[], next: string[], errors: string[]): string[] {
  if (errors.length > 0 && previous.length > 0) return previous;
  return next;
}
