/** 按本次 ChangeSet 的仓库目标生成最小出站规则；支持显式私有 CIDR，默认只允许公网 HTTPS。 */
import { execFile } from "node:child_process";
import { resolve4 } from "node:dns/promises";
import { promisify } from "node:util";
import { ipv4InCidr } from "@phalanx/shared";
import { DEPENDENCY_INSTALL_CONTAINER_SUBNET } from "./egress-constants";
import { isForbiddenTarget, resolveEgressHosts } from "./egress-rules";

const execFileAsync = promisify(execFile);
const CHAIN = "PHALANX_DEP_INSTALL";
const JUMP_COMMENT = "phalanx-dependency-install";

export interface DependencyNetworkTarget {
  host: string;
  port?: number;
  privateCidrs?: string[];
}

export interface ResolvedDependencyTarget extends DependencyNetworkTarget {
  ip: string;
  ips: string[];
}

async function iptables(args: string[]): Promise<void> {
  await execFileAsync("iptables", args, { timeout: 15_000 });
}

async function removeJump(): Promise<void> {
  const { stdout } = await execFileAsync("iptables", ["-S", "DOCKER-USER"], { timeout: 15_000 }).catch(() => ({ stdout: "" }));
  for (const line of stdout.split("\n")) {
    if (line.includes(`-j ${CHAIN}`)) await iptables(["-D", "DOCKER-USER", ...line.replace(/^-A DOCKER-USER\s+/, "").split(/\s+/)]).catch(() => {});
  }
}

async function resolveTarget(target: DependencyNetworkTarget): Promise<ResolvedDependencyTarget> {
  let ips: string[];
  if (target.privateCidrs && target.privateCidrs.length > 0) {
    const addresses = await resolve4(target.host).catch((error) => { throw new Error(`${target.host} 私有仓库 DNS 解析失败：${(error as Error).message}`); });
    ips = [...new Set(addresses)].filter((ip) => !isForbiddenTarget(ip) && target.privateCidrs!.some((cidr) => ipv4InCidr(ip, cidr)));
    if (ips.length !== new Set(addresses).size) throw new Error(`${target.host} 解析结果包含未批准的内网或保留地址`);
  } else {
    const result = await resolveEgressHosts([{ host: target.host, kind: "domain", source: "builtin" }]);
    if (result.errors.length > 0) throw new Error(result.errors.join("；"));
    ips = result.ips;
  }
  if (ips.length === 0) throw new Error(`${target.host} 没有符合仓库策略的可用 IP`);
  return { ...target, ip: ips[0]!, ips };
}

/** 每次执行前刷新，解析失败 fail closed；容器通过 hosts 固定，无需自行查询 DNS。 */
export async function ensureDependencyInstallEgress(targets: DependencyNetworkTarget[]): Promise<ResolvedDependencyTarget[]> {
  const resolved = await Promise.all(targets.map(resolveTarget));
  await removeJump();
  await iptables(["-N", CHAIN]).catch(async () => { await iptables(["-F", CHAIN]); });
  await iptables(["-F", CHAIN]);
  for (const target of resolved) {
    for (const ip of target.ips) {
      await iptables(["-A", CHAIN, "-s", DEPENDENCY_INSTALL_CONTAINER_SUBNET, "-d", ip, "-p", "tcp", "--dport", String(target.port ?? 443), "-j", "ACCEPT"]);
    }
  }
  await iptables(["-A", CHAIN, "-s", DEPENDENCY_INSTALL_CONTAINER_SUBNET, "-j", "REJECT", "--reject-with", "icmp-port-unreachable"]);
  await iptables(["-I", "DOCKER-USER", "1", "-m", "comment", "--comment", JUMP_COMMENT, "-j", CHAIN]);
  return resolved;
}
