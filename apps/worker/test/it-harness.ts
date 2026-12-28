/**
 * 集成测试：真实的 pi 二进制（RPC 模式）+ 真实守卫扩展 + 真实 PiRpc / PiEventNormalizer，
 * 只有模型是假的（fixtures/fake-provider.ts）。零 token、不联网、不需要 Docker。
 *
 *   pnpm --filter @phalanx/worker test:it
 *
 * 覆盖七件事：
 *   A. happy   —— 守卫在真实工具管线里拦截 / 放行 / 脱敏，事件归一化正确，agent_settled 正常
 *   B. error   —— provider 返回 stopReason=error 时 agent_settled 仍是 aborted=false，
 *                 normalizer 必须记下 lastStopReason="error"（executor 据此落 agent_error，而不是发布空模板）
 *   C. pi 早退 —— PiRpc.prompt 快速以 code=pi_exited 拒绝，进程不崩，不等超时
 *   D. compact —— 真实 pi 自动压缩（threshold）：compaction 事件归一化，摘要调用的 usage 计入总量
 *   E. stream  —— 真实 pi 转发 thinking_delta，工具动作附带截断 / 脱敏后的关键参数，正文流不受影响
 *   F. session —— get_session_stats、手动 compact、new_session 返回新会话 ID 且消息归零
 *   G. skills  —— 平台与项目技能目录按优先级经 --skill 整目录加载进系统提示
 *
 * 前置：本机装有 pi（默认 ~/.pi/agent/bin/pi，可用 PI_BIN 覆盖）。
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { access, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { PiEventNormalizer, type RunRecorder } from "../src/events";
import { PiRpc } from "../src/rpc";

const PI_BIN = process.env.PI_BIN ?? path.join(process.env.HOME ?? "", ".pi/agent/bin/pi");
const REPO = path.resolve(import.meta.dirname, "../../..");
const GUARD = path.join(REPO, "runner/resources/extensions/phalanx-guard.ts");
const FAKE = path.join(import.meta.dirname, "fixtures/fake-provider.ts");
export const ROOT = path.join(import.meta.dirname, "..", ".it-tmp");

export const FAKE_SECRET = "sk-abcdefghijklmnopqrstuvwxyz0123456789";

export let failures = 0;
export function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    console.log(`  ✓ ${label}`);
  } else {
    failures += 1;
    console.log(`  ✗ ${label}${detail !== undefined ? `  → ${JSON.stringify(detail)}` : ""}`);
  }
}

// RunRecorder 需要 pg pool；这里只要收集事件，用结构相同的替身
export function fakeRecorder(): { recorder: RunRecorder; events: Array<{ kind: string; payload: unknown }> } {
  const events: Array<{ kind: string; payload: unknown }> = [];
  return {
    events,
    recorder: {
      init: async () => {},
      append: async (kind: string, payload: unknown) => {
        events.push({ kind, payload });
      },
    } as unknown as RunRecorder,
  };
}

export async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

/** 模仿容器内的 /workspace 布局 */
export async function mkWorkspace(name: string, settings: Record<string, unknown>): Promise<string> {
  const ws = path.join(ROOT, name, "ws");
  await rm(path.join(ROOT, name), { recursive: true, force: true });
  await mkdir(path.join(ws, "site/src"), { recursive: true });
  await mkdir(path.join(ws, "inputs"), { recursive: true });
  await mkdir(path.join(ws, "artifacts"), { recursive: true });
  await mkdir(path.join(ws, "skills"), { recursive: true });
  await mkdir(path.join(ws, "platform-skills"), { recursive: true });
  await mkdir(path.join(ws, ".pi-run/agent"), { recursive: true });
  await mkdir(path.join(ws, ".pi-sessions"), { recursive: true });
  await mkdir(path.join(ROOT, name, "home"), { recursive: true });
  await writeFile(
    path.join(ws, "inputs/01-doc.md"),
    `# 产品资料\n示例密钥：${FAKE_SECRET}\n`,
  );
  await writeFile(
    path.join(ws, ".pi-run/agent/auth.json"),
    JSON.stringify({ fake: { type: "api_key", key: "not-a-real-key" } }),
  );
  await writeFile(path.join(ws, ".pi-run/agent/settings.json"), JSON.stringify(settings));
  return ws;
}

export interface Harness {
  child: ChildProcessWithoutNullStreams;
  rpc: PiRpc;
  normalizer: PiEventNormalizer;
  events: Array<{ kind: string; payload: unknown }>;
  records: Record<string, any>[];
  settled: Promise<{ aborted: boolean }>;
  stderr: () => string;
  close: () => Promise<void>;
}

export function startPi(
  ws: string,
  opts: { sessionId: string; scenario: "happy" | "error" | "compact" | "stream" | "skills" | "memory" | "followups" | "dependency"; memoryEnabled?: boolean; extraArgs?: string[] },
): Harness {
  const nodeDir = path.dirname(process.execPath);
  // 允许 PI_BIN 直接指向 cli.js（Windows 本机验证）；Linux 默认仍是可执行文件。
  const jsCli = PI_BIN.endsWith(".js");
  const child = spawn(
    jsCli ? process.execPath : PI_BIN,
    [
      ...(jsCli ? [PI_BIN] : []),
      "--mode",
      "rpc",
      "--agent-dir",
      path.join(ws, ".pi-run/agent"),
      "--session-dir",
      path.join(ws, ".pi-sessions"),
      "--session-id",
      opts.sessionId,
      "--provider",
      "fake",
      "--model",
      "fake-1",
      "-e",
      GUARD,
      "-e",
      FAKE,
      // 与 executor / session 一致：平台 > 项目，重名先加载者胜
      "--skill",
      path.join(ws, "platform-skills"),
      "--skill",
      path.join(ws, "skills"),
      "--no-approve",
      "--offline",
      ...(opts.extraArgs ?? []),
    ],
    {
      cwd: ws,
      stdio: ["pipe", "pipe", "pipe"],
      // HOME 指向空目录：不读本机 ~/.pi、~/.agents/skills，保证测试密封
      env: { ...process.env, HOME: path.join(ROOT, path.basename(path.dirname(ws)), "home"), PATH: `${nodeDir}:${process.env.PATH}`, FAKE_SCENARIO: opts.scenario, PHALANX_PROJECT_MEMORY_ENABLED: opts.memoryEnabled === false ? "0" : "1" },
    },
  );

  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-8000);
  });

  const rpc = new PiRpc(child.stdin, child.stdout);
  const { recorder, events } = fakeRecorder();
  const normalizer = new PiEventNormalizer(recorder);
  const records: Record<string, any>[] = [];
  rpc.onRecord((record) => {
    records.push(record);
    void normalizer.handle(record).catch((err) => {
      failures += 1;
      console.log(`  ✗ normalizer threw: ${String(err)}`);
    });
  });
  const settled = new Promise<{ aborted: boolean }>((resolve) => {
    normalizer.onSettled = resolve;
  });

  return {
    child,
    rpc,
    normalizer,
    events,
    records,
    settled,
    stderr: () => stderr,
    close: async () => {
      rpc.closeStdin();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 3000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}

/** 从原始事件里配对 start/end，得到每个工具调用的参数与结果 */
export function toolCalls(records: Record<string, any>[]): Array<{ tool: string; args: any; isError: boolean; text: string }> {
  const starts = new Map<string, { tool: string; args: any }>();
  for (const r of records) if (r.type === "tool_execution_start") starts.set(r.toolCallId, { tool: r.toolName, args: r.args });
  return records
    .filter((r) => r.type === "tool_execution_end")
    .map((r) => {
      const s = starts.get(r.toolCallId) ?? { tool: r.toolName, args: {} };
      const text = (r.result?.content ?? [])
        .filter((b: any) => b.type === "text")
        .map((b: any) => b.text)
        .join("\n");
      return { tool: s.tool, args: s.args, isError: Boolean(r.isError), text };
    });
}

export function audits(records: Record<string, any>[]): Array<Record<string, any>> {
  return records
    .filter((r) => r.type === "entry_appended" && r.entry?.type === "custom" && r.entry.customType === "phalanx.audit")
    .map((r) => r.entry.data as Record<string, any>);
}

// ---------------------------------------------------------------------------

