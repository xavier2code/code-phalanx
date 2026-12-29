import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface IptablesBackend {
  iptables: "iptables-legacy" | "iptables-nft";
  ip6tables: "ip6tables-legacy" | "ip6tables-nft";
}

/** 宿主机 Docker 通常使用 legacy；按 legacy 优先探测，找不到 DOCKER-USER 再尝试 nft。 */
const CANDIDATES: readonly IptablesBackend[] = [
  { iptables: "iptables-legacy", ip6tables: "ip6tables-legacy" },
  { iptables: "iptables-nft", ip6tables: "ip6tables-nft" },
];

type Exec = (command: string, args: string[]) => Promise<string>;

const defaultExec: Exec = async (command, args) => {
  const { stdout } = await execFileAsync(command, args, { timeout: 15_000, maxBuffer: 1024 * 1024 });
  return String(stdout);
};

function errorMessage(error: unknown): string {
  const e = error as { stderr?: string; message?: string };
  return (e.stderr || e.message || String(error)).trim();
}

/** 选出真正拥有宿主机 DOCKER-USER 链的 iptables 后端。 */
export async function selectIptablesBackend(exec: Exec = defaultExec): Promise<IptablesBackend> {
  const failures: string[] = [];
  for (const candidate of CANDIDATES) {
    try {
      await exec(candidate.iptables, ["-S", "DOCKER-USER"]);
      return candidate;
    } catch (error) {
      failures.push(`${candidate.iptables}: ${errorMessage(error)}`);
    }
  }
  throw new Error(`看不到宿主机 DOCKER-USER 链（请确认 Docker 使用 iptables 后端）：${failures.join("；")}`);
}

let backendPromise: Promise<IptablesBackend> | null = null;

async function backend(): Promise<IptablesBackend> {
  if (!backendPromise) {
    backendPromise = selectIptablesBackend().catch((error) => {
      backendPromise = null;
      throw error;
    });
  }
  return backendPromise;
}

export async function execIptables(args: string[]): Promise<string> {
  const selected = await backend();
  return defaultExec(selected.iptables, args);
}

export async function execIp6tables(args: string[]): Promise<string> {
  const selected = await backend();
  return defaultExec(selected.ip6tables, args);
}
