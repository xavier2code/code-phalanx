/** 依赖安装容器专用网络：无论全局 Pi 白名单开关如何，只允许 DNS 与 npm 官方 registry。 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DEPENDENCY_INSTALL_CONTAINER_SUBNET } from "./egress-constants";
import { detectDnsServers } from "./egress-iptables";
import { resolveEgressHosts } from "./egress-rules";

const execFileAsync = promisify(execFile);
const CHAIN = "PHALANX_DEP_INSTALL";
const JUMP_COMMENT = "phalanx-dependency-install";

async function iptables(args: string[]): Promise<void> {
  await execFileAsync("iptables", args, { timeout: 15_000 });
}

async function removeJump(): Promise<void> {
  const { stdout } = await execFileAsync("iptables", ["-S", "DOCKER-USER"], { timeout: 15_000 }).catch(() => ({ stdout: "" }));
  for (const line of stdout.split("\n")) {
    if (line.includes(`-j ${CHAIN}`)) {
      await iptables(["-D", "DOCKER-USER", ...line.replace(/^-A DOCKER-USER\s+/, "").split(/\s+/)]).catch(() => {});
    }
  }
}

/** 每次安装前刷新，解析失败必须 fail closed，不能退化为任意出网。 */
export async function ensureDependencyInstallEgress(): Promise<void> {
  const dnsServers = await detectDnsServers();
  if (dnsServers.length === 0) throw new Error("无法识别宿主机 DNS，拒绝启动依赖安装容器");
  const { ips, errors } = await resolveEgressHosts([{ host: "registry.npmjs.org", kind: "domain", source: "builtin" }]);
  if (ips.length === 0 || errors.length > 0) {
    throw new Error(`npm 官方 registry 解析失败：${errors.join("；") || "没有可用公网 IPv4"}`);
  }
  await removeJump();
  await iptables(["-N", CHAIN]).catch(async () => {
    await iptables(["-F", CHAIN]);
  });
  await iptables(["-F", CHAIN]);
  for (const dns of dnsServers) {
    await iptables(["-A", CHAIN, "-s", DEPENDENCY_INSTALL_CONTAINER_SUBNET, "-d", dns, "-p", "udp", "--dport", "53", "-j", "ACCEPT"]);
  }
  for (const ip of ips) {
    await iptables(["-A", CHAIN, "-s", DEPENDENCY_INSTALL_CONTAINER_SUBNET, "-d", ip, "-p", "tcp", "--dport", "443", "-j", "ACCEPT"]);
  }
  await iptables(["-A", CHAIN, "-s", DEPENDENCY_INSTALL_CONTAINER_SUBNET, "-j", "REJECT", "--reject-with", "icmp-port-unreachable"]);
  await iptables(["-I", "DOCKER-USER", "1", "-m", "comment", "--comment", JUMP_COMMENT, "-j", CHAIN]);
}
