/**
 * 出站白名单的 worker 侧逻辑：把域名解析成 IP。
 * 纯逻辑（规范化 / 内置列表 / 合并策略）在 @phalanx/shared/egress，供 API 与浏览器复用。
 */
import { resolve4 } from "node:dns/promises";
import { buildEgressHosts, isPrivateOrLocalIp, mergeResolvedIps, type EgressHost } from "@phalanx/shared";

export { buildEgressHosts, mergeResolvedIps };
export type { EgressHost };

/** 同步间隔：DNS TTL 通常 5 分钟，这里更快一些以跟上 CDN 变化 */
export const EGRESS_SYNC_INTERVAL_MS = 60_000;

/**
 * 即使管理员显式填写也不允许的目标：回环、云元数据（169.254.169.254）、链路本地、多播与广播。
 * 内网普通网段（10/8、172.16/12、192.168/16）允许，用于内部模型服务。
 */
export function isForbiddenTarget(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return a === 127 || a === 0 || (a === 169 && b === 254) || a >= 224;
}

/**
 * 把域名解析成 IPv4 地址。只接受公网地址：DNS 重绑定把白名单域名指到
 * 127.0.0.1 或 169.254.169.254 时不能让它变成访问内网的通行证。
 */
export async function resolveEgressHosts(hosts: EgressHost[]): Promise<{ ips: string[]; errors: string[] }> {
  const ips = new Set<string>();
  const errors: string[] = [];
  await Promise.all(
    hosts.map(async (entry) => {
      if (entry.kind !== "domain") {
        // 管理员可以显式放行内网网段，但云元数据 / 回环 / 链路本地永远是硬禁区
        const network = entry.kind === "cidr" ? entry.host.split("/")[0]! : entry.host;
        if (isForbiddenTarget(network)) {
          errors.push(`${entry.host}: 禁止放行回环、云元数据或链路本地地址`);
          return;
        }
        ips.add(entry.host);
        return;
      }
      try {
        const resolved = await resolve4(entry.host, { ttl: true });
        if (resolved.length === 0) {
          errors.push(`${entry.host}: 没有解析到 IPv4 地址`);
          return;
        }
        for (const { address } of resolved) if (!isPrivateOrLocalIp(address)) ips.add(address);
      } catch (err) {
        errors.push(`${entry.host}: ${(err as Error & { code?: string }).code ?? "解析失败"}`);
      }
    }),
  );
  return { ips: [...ips].sort(), errors };
}
