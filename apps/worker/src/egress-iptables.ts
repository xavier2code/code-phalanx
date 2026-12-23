/**
 * 把解析出的 IP 集合同步到宿主机 iptables 的 DOCKER-USER 链。
 *
 * 规则只匹配 Pi / skillImport 容器的固定 IP 段（172.18.250.0/24、172.18.251.0/24），
 * 平台自身的 api / worker / postgres / caddy 不受影响。
 * 顺序固定：放行 DNS → 放行目标 IP 的 TCP → REJECT 其余。
 * 用一条专用链 PHALANX_EGRESS 承载，更新 = 整体重建，避免残留旧规则。
 */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { PI_CONTAINER_SUBNET, SKILL_IMPORT_CONTAINER_SUBNET } from "./egress-constants";
const execFileAsync = promisify(execFile);

const CHAIN = "PHALANX_EGRESS";
const JUMP_COMMENT = "phalanx-egress";

async function iptables(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("iptables", args, { timeout: 15_000, maxBuffer: 1024 * 1024 });
  return stdout;
}

async function ip6tables(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("ip6tables", args, { timeout: 15_000, maxBuffer: 1024 * 1024 });
  return stdout;
}

async function chainExists(): Promise<boolean> {
  try {
    await iptables(["-S", CHAIN]);
    return true;
  } catch {
    return false;
  }
}

/**
 * IPv6 防御。compose 网络当前 enable_ipv6=false，容器拿不到 v6 地址，所以现在没有可被绕过的路径；
 * 但 ip6tables 的 FORWARD 默认 ACCEPT，一旦将来有人打开 IPv6 而忘了扩展白名单，v4 规则会被整体绕过。
 * 因此启用白名单时在 ip6tables 的 DOCKER-USER 顶部拒绝**全部** v6 转发：
 * 平台自身没有 v6 出站需求（api / worker 不需要访问外网 v6），而 Pi 容器一旦拿到 v6 地址
 * 会直接断网而不是绕过白名单——这是一个会大声失败的保险，不是静默的洞。
 */
async function syncIpv6Guard(enabled: boolean): Promise<void> {
  const mark = "phalanx-egress-v6";
  try {
    const existing = await ip6tables(["-S", "DOCKER-USER"]).catch(() => "");
    const has = existing.includes(mark);
    if (enabled && !has) {
      await ip6tables(["-I", "DOCKER-USER", "1", "-m", "comment", "--comment", mark, "-j", "REJECT", "--reject-with", "icmp6-port-unreachable"]);
    } else if (!enabled && has) {
      for (const line of existing.split("\n")) {
        if (line.includes(mark)) await ip6tables(["-D", "DOCKER-USER", ...line.replace(/^-A DOCKER-USER\s+/, "").split(/\s+/)]);
      }
    }
  } catch {
    // 没有 ip6tables 或权限不足时忽略：v6 当前未启用，不影响 v4 白名单生效
  }
}

/**
 * 读取宿主机当前使用的 DNS 解析器（Docker 会把它透传给容器）。
 * 只接受 IPv4 字面量；127.0.0.0/8 的本地 stub（如 systemd-resolved）不能直接给容器用，
 * 这种情况返回空数组并由调用方报错，而不是猜一个地址。
 */
export async function detectDnsServers(resolvConf = "/etc/resolv.conf"): Promise<string[]> {
  try {
    const text = await readFile(resolvConf, "utf8");
    const servers = text
      .split("\n")
      .map((line) => /^nameserver\s+(\S+)/.exec(line.trim())?.[1])
      .filter((ip): ip is string => typeof ip === "string" && /^\d+\.\d+\.\d+\.\d+$/.test(ip))
      .filter((ip) => !ip.startsWith("127."));
    return [...new Set(servers)];
  } catch {
    return [];
  }
}

/** 当前生效的 (开关, IP 列表) 指纹；链不存在或未挂载时返回 null */
async function currentFingerprint(): Promise<string | null> {
  if (!(await chainExists())) return null;
  const jump = await iptables(["-S", "DOCKER-USER"]);
  const active = jump.split("\n").some((line) => line.includes(`-j ${CHAIN}`));
  if (!active) return null;
  const rules = await iptables(["-S", CHAIN]);
  // 只从 Pi 子网的规则提取，避免同一 IP 出现两次；CIDR 与单个 IP 都保留原样
  const ips = rules
    .split("\n")
    .filter((line) => line.includes(`-s ${PI_CONTAINER_SUBNET}`) && line.includes("--dport 443"))
    .map((line) => /-d (\S+)/.exec(line)?.[1] ?? "")
    .filter((ip): ip is string => ip.length > 0);
  return `on|${[...new Set(ips)].sort().join(",")}`;
}

function buildFingerprint(enabled: boolean, ips: string[]): string {
  return `${enabled ? "on" : "off"}|${[...ips].sort().join(",")}`;
}

async function flushJump(): Promise<void> {
  // 移除 DOCKER-USER 中指向本链的 jump（可能没有）
  try {
    const jump = await iptables(["-S", "DOCKER-USER"]);
    for (const line of jump.split("\n")) {
      if (line.includes(`-j ${CHAIN}`)) {
        await iptables(["-D", "DOCKER-USER", ...line.replace(/^-A DOCKER-USER\s+/, "").split(/\s+/)]);
      }
    }
  } catch {
    // DOCKER-USER 不存在时无需清理
  }
}

/**
 * 应用规则。enabled=false 时完全移除本链与 jump，恢复「都可以访问」。
 * dnsServers 为空时拒绝启用：没有 DNS 就解析不了模型 API，等于把平台打挂。
 * 返回 changed 与实际规则数，供调度日志与冒烟断言。
 */
export async function applyEgressRules(
  enabled: boolean,
  ips: string[],
  dnsServers: string[],
): Promise<{ changed: boolean; ruleCount: number }> {
  if (enabled && dnsServers.length === 0) {
    throw new Error("无法识别宿主机 DNS 解析器，拒绝启用出站白名单（否则容器无法解析任何域名）");
  }
  const target = buildFingerprint(enabled, ips);
  const current = await currentFingerprint();
  if (current === target) return { changed: false, ruleCount: 0 };
  const sorted = [...ips].sort();

  await flushJump();
  if (await chainExists()) await iptables(["-F", CHAIN]).catch(() => {});
  if (await chainExists()) await iptables(["-X", CHAIN]).catch(() => {});
  if (!enabled) {
    await syncIpv6Guard(false);
    return { changed: true, ruleCount: 0 };
  }

  await iptables(["-N", CHAIN]);
  let ruleCount = 0;
  const add = async (args: string[]) => {
    await iptables(["-A", CHAIN, ...args]);
    ruleCount += 1;
  };
  for (const subnet of [PI_CONTAINER_SUBNET, SKILL_IMPORT_CONTAINER_SUBNET]) {
    for (const dns of dnsServers) {
      await add(["-s", subnet, "-d", dns, "-p", "udp", "--dport", "53", "-j", "ACCEPT"]);
    }
    for (const ip of sorted) {
      await add(["-s", subnet, "-d", ip, "-p", "tcp", "--dport", "443", "-j", "ACCEPT"]);
    }
    await add(["-s", subnet, "-j", "REJECT", "--reject-with", "icmp-port-unreachable"]);
  }
  await iptables(["-I", "DOCKER-USER", "1", "-m", "comment", "--comment", JUMP_COMMENT, "-j", CHAIN]);
  await syncIpv6Guard(true);
  return { changed: true, ruleCount };
}
