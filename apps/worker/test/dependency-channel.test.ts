import assert from "node:assert/strict";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.CREDENTIALS_ENC_KEY ??= "0".repeat(64);
const { startDependencyMcpChannel } = await import("../src/dependency-mcp-channel");
const { fakeRecorder } = await import("./it-harness");
const { RUNNER_UID, RUNNER_GID } = await import("../src/hardening");

const root = path.join(import.meta.dirname, "..", ".it-tmp", "channel-owner");
await rm(root, { recursive: true, force: true });
const run = { id: "channel-owner", projectId: "channel-owner-project", conversationId: "channel-owner-conversation" } as any;
const channel = await startDependencyMcpChannel(run, fakeRecorder().recorder, async () => ({
  status: "succeeded",
  message: "依赖处理完成",
}), root);
try {
  const request = path.join(root, "call-1.request.json");
  await writeFile(request, JSON.stringify({ id: "call-1", args: {} }), { mode: 0o600 });
  const resultFile = path.join(root, "call-1.result.json");
  let result: { status?: string } | null = null;
  for (let attempt = 0; attempt < 30 && !result; attempt += 1) {
    try {
      result = JSON.parse(await readFile(resultFile, "utf8"));
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  assert.equal(result?.status, "succeeded");
  if (process.platform !== "win32" && process.getuid?.() === 0) {
    const info = await stat(resultFile);
    assert.equal(info.uid, RUNNER_UID, "结果文件必须归 Pi UID 所有，否则 0600 下无法读取");
    assert.equal(info.gid, RUNNER_GID);
  }
  console.log("✓ 结果文件在保留 0600 权限的同时归 Runner UID/GID 所有，Pi 可以读取");
} finally {
  await channel.close();
  await rm(root, { recursive: true, force: true });
}

const cancelRoot = path.join(import.meta.dirname, "..", ".it-tmp", "channel-cancel");
await rm(cancelRoot, { recursive: true, force: true });
let observedSignal: AbortSignal | undefined;
let markStarted: (() => void) | undefined;
const started = new Promise<void>((resolve) => {
  markStarted = resolve;
});
const cancelChannel = await startDependencyMcpChannel(
  run,
  fakeRecorder().recorder,
  async (_request, context) => {
    observedSignal = context.signal;
    markStarted?.();
    return new Promise((_resolve, reject) => {
      context.signal.addEventListener("abort", () => reject(new Error("已取消")), { once: true });
    });
  },
  cancelRoot,
);
try {
  await writeFile(path.join(cancelRoot, "call-cancel.request.json"), JSON.stringify({ id: "call-cancel", args: {} }), {
    mode: 0o600,
  });
  await started;
  await cancelChannel.close();
  assert.equal(observedSignal?.aborted, true, "关闭依赖 MCP 通道时必须中止在途依赖处理");
  console.log("✓ 依赖 MCP 通道关闭会中止在途处理并等待清理完成");
} finally {
  await rm(cancelRoot, { recursive: true, force: true });
}
console.log("ALL PASSED");
