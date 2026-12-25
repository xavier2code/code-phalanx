/**
 * 为需要出网的一次性容器分配固定 IP，使 iptables 能只对它们应用出站白名单。
 * Docker 对已被占用的静态 IP 会直接拒绝启动，所以冲突时换下一个地址重试，
 * 而不是让任务失败。
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { COMPOSE_NETWORK, PI_IP_RANGE, SKILL_IMPORT_IP_RANGE, DEPENDENCY_INSTALL_IP_RANGE } from "./egress-constants";

const execFileAsync = promisify(execFile);

export type EgressIpPool = "pi" | "skillImport" | "dependencyInstall";

function toNumber(ip: string): number {
  return ip.split(".").reduce((acc, octet) => acc * 256 + Number(octet), 0);
}

function toIp(value: number): string {
  return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
}

export function ipRange(pool: EgressIpPool): [number, number] {
  const [start, end] = pool === "pi" ? PI_IP_RANGE : pool === "skillImport" ? SKILL_IMPORT_IP_RANGE : DEPENDENCY_INSTALL_IP_RANGE;
  return [toNumber(start), toNumber(end)];
}

/** 已被其他容器占用的 IP；查询失败时返回空集合，由 Docker 在启动时兜底 */
async function usedIps(): Promise<Set<string>> {
  try {
    const { stdout } = await execFileAsync(
      "docker",
      ["network", "inspect", COMPOSE_NETWORK, "--format", "{{range .Containers}}{{.IPv4Address}} {{end}}"],
      { timeout: 10_000 },
    );
    return new Set(stdout.split(/\s+/).map((s) => s.split("/")[0]).filter(Boolean));
  } catch {
    return new Set();
  }
}

export async function allocateEgressIp(pool: EgressIpPool): Promise<string> {
  const [start, end] = ipRange(pool);
  const used = await usedIps();
  for (let value = start; value <= end; value += 1) {
    const ip = toIp(value);
    if (!used.has(ip)) return ip;
  }
  throw new Error(`${pool} 容器 IP 池已耗尽（${toIp(start)}~${toIp(end)}），请稍后重试`);
}

/** docker run 参数：--network + --ip 必须成对出现，且不能用 --network none */
export function egressNetworkArgs(ip: string): string[] {
  return ["--network", COMPOSE_NETWORK, "--ip", ip];
}
