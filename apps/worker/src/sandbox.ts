import {
  execFile,
  spawn,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { promisify } from "node:util";
import { env } from "./env";
import { workspaceDir } from "./paths";

const execFileAsync = promisify(execFile);

const HARDEN_ARGS = [
  "--read-only",
  "--cap-drop",
  "ALL",
  "--security-opt",
  "no-new-privileges",
  "--pids-limit",
  "512",
  "-e",
  "HOME=/tmp",
  "--tmpfs",
  "/tmp:rw,size=256m,mode=1777",
  "--tmpfs",
  "/run:rw,size=64m,mode=1777",
];

export interface PiProcess {
  containerName: string;
  child: ChildProcessWithoutNullStreams;
}

export function startPiContainer(opts: {
  containerName: string;
  projectId: string;
  piArgs: string[];
}): PiProcess {
  const args = [
    "run",
    "--rm",
    "-i",
    "--name",
    opts.containerName,
    "--memory",
    `${env.RUN_MEMORY_MB}m`,
    "--memory-swap",
    `${env.RUN_MEMORY_MB + 1024}m`,
    "--cpus",
    String(env.RUN_CPUS),
    ...HARDEN_ARGS,
    "--user",
    "1000:1000",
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

/** 一次性容器：断网、只读根、限额；用于构建校验与文档转换 */
export async function runOneShot(opts: {
  projectId: string;
  containerWorkdir: string;
  command: string[];
  user?: string;
  memoryMb?: number;
  timeoutMs?: number;
}): Promise<{ stdout: string; stderr: string }> {
  const args = [
    "run",
    "--rm",
    "--network",
    "none",
    "--read-only",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--pids-limit",
    "512",
    "--memory",
    `${opts.memoryMb ?? 768}m`,
    "--cpus",
    String(env.RUN_CPUS),
    ...(opts.user ? ["--user", opts.user] : []),
    "-e",
    "HOME=/tmp",
    "--tmpfs",
    "/tmp:rw,size=256m,mode=1777",
    "-v",
    `${workspaceDir(opts.projectId)}:/workspace`,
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

/** 首次运行时把镜像里预装好依赖的站点模板拷进项目 workspace */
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

export async function rmContainerForce(containerName: string): Promise<void> {
  try {
    await execFileAsync("docker", ["rm", "-f", containerName], { timeout: 15 * 1000 });
  } catch {
    // 容器可能已经退出并被 --rm 清理
  }
}
