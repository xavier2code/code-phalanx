import {
  execFile,
  spawn,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { promisify } from "node:util";
import { env } from "./env";
import { RUNNER_GID, RUNNER_UID, hardenedArgs } from "./hardening";
import { allocateEgressIp, egressNetworkArgs } from "./egress-ip";
import { ensureDependencyInstallEgress } from "./dependency-egress";
import { workspaceDir } from "./paths";

const execFileAsync = promisify(execFile);

export interface PiProcess {
  containerName: string;
  child: ChildProcessWithoutNullStreams;
}

/**
 * 运行 pi 的一次性容器：加固 flag 来自 deploy/hardening.json（需要出网调模型 API）。
 * 分配固定 IP（172.18.250.x），使出站白名单的 iptables 规则能只作用于它。
 */
export async function startPiContainer(opts: {
  containerName: string;
  projectId: string;
  piArgs: string[];
  extraEnv?: Record<string, string>;
}): Promise<PiProcess> {
  const ip = await allocateEgressIp("pi");
  const args = [
    "run",
    "--rm",
    "-i",
    "--name",
    opts.containerName,
    ...egressNetworkArgs(ip),
    "--memory",
    `${env.RUN_MEMORY_MB}m`,
    "--memory-swap",
    `${env.RUN_MEMORY_MB + 1024}m`,
    "--cpus",
    String(env.RUN_CPUS),
    ...hardenedArgs("pi"),
    "--user",
    `${RUNNER_UID}:${RUNNER_GID}`,
    ...Object.entries(opts.extraEnv ?? {}).flatMap(([key, value]) => ["-e", `${key}=${value}`]),
    "-v",
    `${workspaceDir(opts.projectId)}:/workspace`,
    "-w",
    "/workspace",
    env.RUNNER_IMAGE,
    "pi",
    ...opts.piArgs,
  ];
  const child = spawn("docker", args, { stdio: ["pipe", "pipe", "pipe"] });
  return { containerName: opts.containerName, child };
}

/** 一次性容器：断网、只读根、限额；用于构建校验 */
export async function runOneShot(opts: {
  projectId: string;
  containerWorkdir: string;
  command: string[];
  user?: string;
  memoryMb?: number;
  timeoutMs?: number;
  /** 额外的只读 bind mount（宿主机绝对路径 → 容器内路径），如 restore 的源码包 */
  readOnlyMounts?: Array<{ host: string; container: string }>;
}): Promise<{ stdout: string; stderr: string }> {
  const extraMounts: string[] = [];
  for (const m of opts.readOnlyMounts ?? []) {
    // 只读：解压容器对源码包不该有写权限
    extraMounts.push("-v", `${m.host}:${m.container}:ro`);
  }
  const args = [
    "run",
    "--rm",
    ...hardenedArgs("oneShot"),
    "--memory",
    `${opts.memoryMb ?? 768}m`,
    "--cpus",
    String(env.RUN_CPUS),
    ...(opts.user ? ["--user", opts.user] : []),
    "-v",
    `${workspaceDir(opts.projectId)}:/workspace`,
    ...extraMounts,
    "-w",
    opts.containerWorkdir,
    env.RUNNER_IMAGE,
    ...opts.command,
  ];
  const { stdout, stderr } = await execFileAsync("docker", args, {
    timeout: opts.timeoutMs ?? 3 * 60 * 1000,
    maxBuffer: 8 * 1024 * 1024,
  });
  return { stdout: String(stdout), stderr: String(stderr) };
}

/** 首次运行时把镜像里预装好依赖的站点模板拷进项目 workspace（可信的 root 命令，不走加固 flag） */
export async function seedSite(projectId: string): Promise<void> {
  await execFileAsync(
    "docker",
    [
      "run",
      "--rm",
      "--network",
      "none",
      "--user",
      "0:0",
      "-v",
      `${workspaceDir(projectId)}:/workspace`,
      env.RUNNER_IMAGE,
      "sh",
      "-lc",
      "mkdir -p /workspace/site && cp -a /opt/site-template/. /workspace/site/ && chown -R 1000:1000 /workspace",
    ],
    { timeout: 60 * 1000 },
  );
}

/** 依赖安装 / 暂存构建专用容器：只挂暂存 site 与缓存，不接触 Pi 凭据或会话。 */
export async function runDependencyContainer(opts: {
  containerName: string;
  stagingSiteDir: string;
  cacheDir: string;
  command: string[];
  network: "registry" | "none";
  networkTargets?: import("./dependency-egress").DependencyNetworkTarget[];
  image?: string;
  configDir?: string;
  secretDir?: string;
  extraEnv?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<{ stdout: string; stderr: string }> {
  if (opts.signal?.aborted) {
    const error = new Error("用户取消了运行");
    (error as Error & { code?: string }).code = "canceled";
    throw error;
  }
  let networkArgs: string[] = [];
  if (opts.network === "registry") {
    const targets = await ensureDependencyInstallEgress(opts.networkTargets ?? [{ host: "registry.npmjs.org" }]);
    networkArgs = [
      ...egressNetworkArgs(await allocateEgressIp("dependencyInstall")),
      ...targets.flatMap((target) => ["--add-host", `${target.host}:${target.ip}`]),
    ];
  }
  const timeoutMs = opts.timeoutMs ?? 3 * 60 * 1000;
  const args = [
    "run", "--rm", "--name", opts.containerName,
    ...networkArgs,
    "--memory", "1024m", "--memory-swap", "1536m", "--cpus", String(env.RUN_CPUS),
    ...hardenedArgs(opts.network === "registry" ? "dependencyInstall" : "oneShot"),
    "--user", `${RUNNER_UID}:${RUNNER_GID}`,
    "-e", "NPM_CONFIG_AUDIT=false",
    "-e", "NPM_CONFIG_FUND=false",
    "-e", "NPM_CONFIG_UPDATE_NOTIFIER=false",
    "-e", "NPM_CONFIG_CACHE=/cache",
    "-e", `NPM_CONFIG_USERCONFIG=${opts.configDir ? "/phalanx-config/npmrc" : "/tmp/phalanx-empty-npmrc"}`,
    "-e", "HTTP_PROXY=", "-e", "HTTPS_PROXY=", "-e", "ALL_PROXY=",
    ...Object.entries(opts.extraEnv ?? {}).flatMap(([key, value]) => ["-e", `${key}=${value}`]),
    "-v", `${opts.stagingSiteDir}:/workspace/site`,
    "-v", `${opts.cacheDir}:/cache`,
    ...(opts.configDir ? ["-v", `${opts.configDir}:/phalanx-config:ro`] : []),
    ...(opts.secretDir ? ["-v", `${opts.secretDir}:/phalanx-secrets:ro`] : []),
    "-w", "/workspace/site",
    opts.image ?? env.RUNNER_IMAGE,
    ...opts.command,
  ];
  try {
    const { stdout, stderr } = await execFileAsync("docker", args, {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      signal: opts.signal,
    });
    return { stdout: String(stdout), stderr: String(stderr) };
  } catch (error) {
    if (opts.signal?.aborted) {
      const canceled = new Error("用户取消了运行");
      (canceled as Error & { code?: string }).code = "canceled";
      throw canceled;
    }
    const e = error as { killed?: boolean; signal?: string; stderr?: string; message?: string };
    if (e.killed) {
      const raw = typeof e.stderr === "string" && e.stderr.trim() ? e.stderr : (e.message ?? "");
      const detail = raw.includes("\n") ? raw.slice(raw.indexOf("\n") + 1).trim() : raw.trim();
      const partial = detail.slice(-800);
      throw new Error(
        `依赖容器执行超时（${Math.round(timeoutMs / 1000)} 秒），已终止${partial ? `：${partial}` : ""}`,
      );
    }
    throw error;
  } finally {
    await rmContainerForce(opts.containerName);
  }
}

export async function rmContainerForce(containerName: string): Promise<void> {
  try {
    await execFileAsync("docker", ["rm", "-f", containerName], { timeout: 15 * 1000 });
  } catch {
    // 容器可能已经退出并被 --rm 清理
  }
}
