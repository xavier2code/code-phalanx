import { chown, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { RUNNER_GID, RUNNER_UID } from "./hardening";
import { pool } from "./db";
import { installDependencyRequest } from "./dependency-install";
import { createDependencyRequest } from "./dependency-requests";
import type { RunRecorder } from "./events";
import { runTmpDir } from "./paths";
import type { GenerateRunRow } from "./workspace";

interface ChannelResult {
  status: "succeeded" | "denied" | "failed";
  message: string;
  requestId?: string;
  error?: string;
}

type RequestHandler = (request: { id: string; args: unknown }) => Promise<ChannelResult>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function atomicWrite(file: string, value: unknown) {
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(value), { mode: 0o600 });
  // 结果由 root Worker 写出，但必须仍由 Pi 的 UID 1000 读取；保留 0600 而不是放开给所有用户。
  if (process.platform !== "win32" && process.getuid?.() === 0) {
    await chown(temp, RUNNER_UID, RUNNER_GID);
  }
  await rename(temp, file);
}

async function setRunStatus(runId: string, status: "waiting_approval" | "running", recorder: RunRecorder) {
  await pool.query("UPDATE runs SET status = $2, updated_at = now() WHERE id = $1", [runId, status]);
  await recorder.append("status", { status });
}

async function waitForDecision(runId: string, requestId: string): Promise<void> {
  for (;;) {
    const { rows } = await pool.query<{ status: string; run_status: string }>(
      `SELECT dr.status, r.status AS run_status
         FROM dependency_requests dr JOIN runs r ON r.id = dr.run_id
        WHERE dr.id = $1 AND r.id = $2`,
      [requestId, runId],
    );
    const row = rows[0];
    if (!row) throw new Error("依赖申请已不存在");
    if (["canceled", "failed"].includes(row.run_status)) throw new Error("运行已取消或失败");
    if (!["pending_repository_approval", "pending_approval"].includes(row.status)) return;
    await sleep(500);
  }
}

async function processRequest(
  run: GenerateRunRow,
  recorder: RunRecorder,
  input: { id: string; args: unknown },
): Promise<ChannelResult> {
  let request = await createDependencyRequest(
    run.projectId,
    run.conversationId,
    run.id,
    input.id,
    input.args,
    recorder,
  );
  try {
    let result = await installDependencyRequest(request, recorder);
    while (["pending_repository_approval", "pending_approval"].includes(result.status)) {
      await setRunStatus(run.id, "waiting_approval", recorder);
      await waitForDecision(run.id, result.id);
      await setRunStatus(run.id, "running", recorder);
      request = await createDependencyRequest(
        run.projectId,
        run.conversationId,
        run.id,
        input.id,
        input.args,
        recorder,
      );
      result = await installDependencyRequest(request, recorder);
    }
    if (result.status === "succeeded") {
      return {
        status: "succeeded",
        requestId: result.id,
        message: `依赖处理完成：${result.ecosystem} 依赖已隔离安装并通过构建验证，可以继续当前任务。`,
      };
    }
    if (result.status === "denied") {
      return { status: "denied", requestId: result.id, message: "依赖申请被拒绝，请改用项目已有依赖或原生能力。" };
    }
    return {
      status: "failed",
      requestId: result.id,
      message: `依赖处理失败：${result.error ?? "未知错误"}`,
      error: result.error ?? undefined,
    };
  } catch (error) {
    const message = (error as Error).message;
    return { status: "failed", requestId: request.id, message: `依赖处理失败：${message}`, error: message };
  }
}

/** Pi 与 Worker 的受保护文件通道：工具保持 pending，直到 Worker 写回最终结果。 */
export async function startDependencyMcpChannel(
  run: GenerateRunRow,
  recorder: RunRecorder,
  handler?: RequestHandler,
  dir = path.join(runTmpDir(run.projectId), "mcp"),
): Promise<{ dir: string; close: () => Promise<void> }> {
  await mkdir(dir, { recursive: true });
  let closed = false;
  let processing = false;
  const processFile = handler ?? ((input: { id: string; args: unknown }) => processRequest(run, recorder, input));
  const tick = async () => {
    if (closed || processing) return;
    processing = true;
    try {
      const files = await readdir(dir).catch(() => [] as string[]);
      for (const name of files.filter((file) => file.endsWith(".request.json")).sort()) {
        if (closed) break;
        const requestFile = path.join(dir, name);
        const processingFile = path.join(dir, `${name}.processing`);
        await rename(requestFile, processingFile).catch(() => {});
        const id = name.slice(0, -".request.json".length);
        const resultFile = path.join(dir, `${id}.result.json`);
        try {
          const input = JSON.parse(await readFile(processingFile, "utf8")) as { id: string; args: unknown };
          const result = await processFile(input);
          await atomicWrite(resultFile, result);
        } catch (error) {
          const message = (error as Error).message;
          await atomicWrite(resultFile, { status: "failed", message: `依赖处理失败：${message}`, error: message });
        } finally {
          await rm(processingFile, { force: true }).catch(() => {});
        }
      }
    } finally {
      processing = false;
    }
  };
  const timer = setInterval(() => {
    void tick().catch((error) => console.error(`[worker] dependency MCP channel ${run.id} failed:`, error));
  }, 250);
  void tick().catch((error) => console.error(`[worker] dependency MCP channel ${run.id} failed:`, error));
  return {
    dir,
    close: async () => {
      closed = true;
      clearInterval(timer);
      await rm(dir, { recursive: true, force: true });
    },
  };
}
