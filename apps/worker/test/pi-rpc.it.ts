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
import { access, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { compactionEndLabel, type CompactionPayload } from "@phalanx/shared";
import { PiEventNormalizer, type RunRecorder } from "../src/events";
import { PiRpc } from "../src/rpc";

const PI_BIN = process.env.PI_BIN ?? path.join(process.env.HOME ?? "", ".pi/agent/bin/pi");
const REPO = path.resolve(import.meta.dirname, "../../..");
const GUARD = path.join(REPO, "runner/resources/extensions/phalanx-guard.ts");
const FAKE = path.join(import.meta.dirname, "fixtures/fake-provider.ts");
const ROOT = path.join(import.meta.dirname, "..", ".it-tmp");

const FAKE_SECRET = "sk-abcdefghijklmnopqrstuvwxyz0123456789";

let failures = 0;
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    console.log(`  ✓ ${label}`);
  } else {
    failures += 1;
    console.log(`  ✗ ${label}${detail !== undefined ? `  → ${JSON.stringify(detail)}` : ""}`);
  }
}

// RunRecorder 需要 pg pool；这里只要收集事件，用结构相同的替身
function fakeRecorder(): { recorder: RunRecorder; events: Array<{ kind: string; payload: unknown }> } {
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

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

/** 模仿容器内的 /workspace 布局 */
async function mkWorkspace(name: string, settings: Record<string, unknown>): Promise<string> {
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

interface Harness {
  child: ChildProcessWithoutNullStreams;
  rpc: PiRpc;
  normalizer: PiEventNormalizer;
  events: Array<{ kind: string; payload: unknown }>;
  records: Record<string, any>[];
  settled: Promise<{ aborted: boolean }>;
  stderr: () => string;
  close: () => Promise<void>;
}

function startPi(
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
function toolCalls(records: Record<string, any>[]): Array<{ tool: string; args: any; isError: boolean; text: string }> {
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

function audits(records: Record<string, any>[]): Array<Record<string, any>> {
  return records
    .filter((r) => r.type === "entry_appended" && r.entry?.type === "custom" && r.entry.customType === "phalanx.audit")
    .map((r) => r.entry.data as Record<string, any>);
}

// ---------------------------------------------------------------------------

async function scenarioHappy(): Promise<void> {
  console.log("\n[A] happy：守卫在真实工具管线里拦截 / 放行 / 脱敏");
  const ws = await mkWorkspace("happy", {
    defaultProvider: "fake",
    defaultModel: "fake-1",
    defaultProjectTrust: "never",
    enableAnalytics: false,
    quietStartup: true,
    retry: { enabled: false },
  });
  const h = startPi(ws, { sessionId: "it-happy", scenario: "happy" });
  try {
    const res = await h.rpc.prompt("做一个演示站");
    check(res.success === true, "prompt 被 pi 受理", res);

    const outcome = await Promise.race([
      h.settled,
      h.rpc.closed.then(() => {
        throw new Error(`pi 提前退出\n${h.stderr()}`);
      }),
    ]);
    check(outcome.aborted === false, "agent_settled aborted=false");
    check(h.normalizer.lastStopReason === "stop", "最后一条 assistant stopReason=stop", h.normalizer.lastStopReason);
    check(h.normalizer.usage.turnCount === 2, "turn_count=2", h.normalizer.usage.turnCount);
    check(h.normalizer.usage.toolCallCount === 7, "tool_call_count=7", h.normalizer.usage.toolCallCount);
    check(h.normalizer.usage.inputTokens === 1234 * 2, "usage 累计两轮 input", h.normalizer.usage.inputTokens);

    const calls = toolCalls(h.records);
    const byArgs = (pred: (c: { tool: string; args: any }) => boolean) => calls.find((c) => pred(c));

    const protectedRead = byArgs((c) => c.tool === "read" && String(c.args.path).includes(".pi-run"));
    check(protectedRead?.isError === true, "read .pi-run/** 被拦", protectedRead);
    check((protectedRead?.text ?? "").includes("受平台保护"), "拦截理由回灌给模型（tool_result 文本）", protectedRead?.text);

    const docRead = byArgs((c) => c.tool === "read" && String(c.args.path).startsWith("inputs/"));
    check(docRead?.isError === false, "read inputs/ 放行", docRead);
    check((docRead?.text ?? "").includes("[REDACTED:openai-key]"), "出口 DLP：工具输出里的密钥已脱敏", docRead?.text);
    check(!(docRead?.text ?? "").includes(FAKE_SECRET), "原始密钥没有进入模型上下文");

    const siteWrite = byArgs((c) => c.tool === "write" && String(c.args.path).startsWith("site/"));
    check(siteWrite?.isError === false, "write site/ 放行", siteWrite);
    check((await readFile(path.join(ws, "site/src/App.tsx"), "utf8")).includes("export default function App"), "文件真的写进了 site/src/App.tsx");

    const inputsWrite = byArgs((c) => c.tool === "write" && String(c.args.path).startsWith("inputs/"));
    check(inputsWrite?.isError === true, "write inputs/ 被拦", inputsWrite);
    check(!(await exists(path.join(ws, "inputs/02.md"))), "inputs/02.md 没有落盘");

    const curl = byArgs((c) => c.tool === "bash" && String(c.args.command).startsWith("curl"));
    check(curl?.isError === true, "bash curl 被拦", curl);

    const echo = byArgs((c) => c.tool === "bash" && String(c.args.command).startsWith("echo"));
    check(echo?.isError === false, "bash echo 放行", echo);
    check((await readFile(path.join(ws, "site/out.txt"), "utf8").catch(() => "")) === "ok\n", "bash 重定向真的写了 site/out.txt");
    check((await readFile(path.join(ws, "artifacts/report.md"), "utf8").catch(() => "")).includes("附件"), "write artifacts/ 附件放行并落盘");

    const a = audits(h.records);
    const actions = new Set(a.map((x) => x.action));
    const rules = new Set(a.map((x) => x.rule_id));
    check(a.length === 4, "审计条目恰好 4 条（3 block + 1 redact）", a);
    check(actions.has("block") && actions.has("redact"), "审计含 block 与 redact", [...actions]);
    check(["protected-dir", "write-outside-site", "network-tool"].every((r) => rules.has(r)), "审计覆盖三类拦截规则", [...rules]);

    check(!h.records.some((r) => r.type === "extension_error"), "没有 extension_error");
    const sessions = await readdir(path.join(ws, ".pi-sessions"));
    check(sessions.length > 0, "会话 JSONL 已落盘到 --session-dir", sessions);
  } finally {
    await h.close();
  }
}

async function scenarioError(): Promise<void> {
  console.log("\n[B] error：provider 失败时 agent_settled 仍是 aborted=false");
  const ws = await mkWorkspace("error", {
    defaultProvider: "fake",
    defaultModel: "fake-1",
    defaultProjectTrust: "never",
    enableAnalytics: false,
    quietStartup: true,
    retry: { enabled: false },
  });
  const h = startPi(ws, { sessionId: "it-error", scenario: "error" });
  try {
    await h.rpc.prompt("做一个演示站");
    const outcome = await Promise.race([
      h.settled,
      h.rpc.closed.then(() => {
        throw new Error(`pi 提前退出\n${h.stderr()}`);
      }),
    ]);
    check(outcome.aborted === false, "agent_settled aborted=false（这正是原 bug 的触发条件）");
    check(h.normalizer.lastStopReason === "error", "normalizer 记下 lastStopReason=error", h.normalizer.lastStopReason);
    check((h.normalizer.lastErrorMessage ?? "").includes("401"), "lastErrorMessage 带 provider 错误", h.normalizer.lastErrorMessage);
  } finally {
    await h.close();
  }
}

async function scenarioCompaction(): Promise<void> {
  console.log("\n[D] compact：阈值触发自动压缩，事件归一化与摘要 usage 累计");
  const ws = await mkWorkspace("compact", {
    defaultProvider: "fake",
    defaultModel: "fake-1",
    defaultProjectTrust: "never",
    enableAnalytics: false,
    quietStartup: true,
    retry: { enabled: false },
    // 测试消息文本很小；调小保留窗口，让 pi 的切点算法有可总结的历史
    compaction: { keepRecentTokens: 1 },
  });
  const h = startPi(ws, { sessionId: "it-compact", scenario: "compact" });
  try {
    const res = await h.rpc.prompt("做一个演示站");
    check(res.success === true, "prompt 被 pi 受理", res);

    const outcome = await Promise.race([
      h.settled,
      h.rpc.closed.then(() => {
        throw new Error(`pi 提前退出\n${h.stderr()}`);
      }),
    ]);
    check(outcome.aborted === false, "agent_settled aborted=false");
    check(h.normalizer.lastStopReason === "stop", "最后一条 assistant stopReason=stop", h.normalizer.lastStopReason);

    const compactEvents = h.events
      .filter((e) => e.kind === "compaction")
      .map((e) => e.payload as Record<string, any>);
    check(compactEvents.length === 2, "发出一对 compaction start/end 事件", compactEvents);
    check(
      compactEvents[0]?.state === "start" && compactEvents[0]?.reason === "threshold",
      "start 事件 reason=threshold",
      compactEvents[0],
    );
    const end = compactEvents[1] ?? {};
    check(
      end.state === "end" && end.reason === "threshold" && end.aborted === false && !end.errorMessage,
      "end 事件成功且无 errorMessage",
      end,
    );
    check(
      typeof end.tokensBefore === "number" &&
        typeof end.estimatedTokensAfter === "number" &&
        end.tokensBefore > end.estimatedTokensAfter,
      "tokensBefore > estimatedTokensAfter",
      end,
    );
    check(!("summary" in end), "事件 payload 不携带摘要原文", end);

    // 三次模型调用：首轮 toolUse（input 190000）+ 压缩摘要（默认 1234/56）+ 最终回复（默认 1234/56）
    check(
      h.normalizer.usage.inputTokens === 190_000 + 1234 * 2,
      "usage 含压缩摘要调用（input）",
      h.normalizer.usage.inputTokens,
    );
    check(h.normalizer.usage.outputTokens === 56 * 3, "usage 含压缩摘要调用（output）", h.normalizer.usage.outputTokens);
    check(h.normalizer.usage.turnCount === 2, "压缩不额外计入轮次", h.normalizer.usage.turnCount);

    const entries = await readdir(path.join(ws, ".pi-sessions"), { recursive: true });
    const sessionFile = entries.find((f) => f.endsWith(".jsonl"));
    const jsonl = sessionFile ? await readFile(path.join(ws, ".pi-sessions", sessionFile), "utf8") : "";
    check(/"type":\s*"compaction"/.test(jsonl), "会话 JSONL 追加了 compaction 条目");

    // 与 GET /projects/:id/runs 的 compacted 判定同口径：存在未中止、无错误的 end 事件
    const compacted = h.events.some((e) => {
      if (e.kind !== "compaction") return false;
      const p = e.payload as Record<string, any>;
      return p.state === "end" && !p.aborted && !p.errorMessage;
    });
    check(compacted === true, "该运行应被标记为「整理过历史」（compacted=true）");
    // 文案：面向非技术用户，说明早期内容被整理成摘要并给出前后规模
    const label = compactionEndLabel(end as CompactionPayload);
    check(
      typeof label === "string" && label.includes("整理成摘要") && /→/.test(label),
      "压缩完成文案口语化且含前后规模",
      label,
    );
  } finally {
    await h.close();
  }
}

async function scenarioStreaming(): Promise<void> {
  console.log("\n[E] stream：思考过程与工具关键参数进入事件流");
  const ws = await mkWorkspace("stream", {
    defaultProvider: "fake",
    defaultModel: "fake-1",
    defaultProjectTrust: "never",
    enableAnalytics: false,
    quietStartup: true,
    retry: { enabled: false },
  });
  const h = startPi(ws, { sessionId: "it-stream", scenario: "stream" });
  try {
    const res = await h.rpc.prompt("做一个演示站");
    check(res.success === true, "prompt 被 pi 受理", res);

    const outcome = await Promise.race([
      h.settled,
      h.rpc.closed.then(() => {
        throw new Error(`pi 提前退出\n${h.stderr()}`);
      }),
    ]);
    check(outcome.aborted === false, "agent_settled aborted=false");
    check(h.normalizer.lastStopReason === "stop", "最后一条 assistant stopReason=stop", h.normalizer.lastStopReason);

    const thinking = h.events
      .filter((e) => e.kind === "thinking_delta")
      .map((e) => (e.payload as { delta?: string }).delta ?? "");
    check(
      thinking.join("") === "先读取产品资料，再决定页面结构。资料齐全，开始生成演示站。",
      "thinking_delta 事件按序发出",
      thinking,
    );
    const text = h.events
      .filter((e) => e.kind === "text_delta")
      .map((e) => (e.payload as { delta?: string }).delta ?? "")
      .join("");
    check(text === "演示站已生成。", "text_delta 不受影响", text);

    const starts = h.events
      .filter((e) => e.kind === "tool_activity")
      .map((e) => e.payload as Record<string, unknown>)
      .filter((p) => p.state === "start");
    check(
      starts.length === 1 && starts[0]?.tool === "read" && starts[0]?.detail === "inputs/01-doc.md",
      "tool_activity 带截断后的关键参数 detail",
      starts,
    );
    const toolEvents = h.events
      .filter((e) => e.kind === "tool_activity")
      .map((e) => e.payload as Record<string, any>);
    const toolEnd = toolEvents.find((event) => event.state === "end");
    check(
      Boolean(toolEnd && toolEnd.toolCallId === starts[0]?.toolCallId && typeof toolEnd.durationMs === "number"),
      "工具 start/end 通过 toolCallId 配对并带耗时",
      toolEvents,
    );
    const messages = h.events.filter((e) => e.kind === "message").map((e) => e.payload as Record<string, any>);
    check(messages.length === 2 && messages.every((message) => message.turnSeq > 0), "权威 assistant 消息带 Turn 关系", messages);
  } finally {
    await h.close();
  }
}

async function scenarioTreeNavigation(): Promise<void> {
  console.log("\n[F] tree：官方 navigateTree 形成真实新分支，旧分支保留");
  const ws = await mkWorkspace("tree", {
    defaultProvider: "fake",
    defaultModel: "fake-1",
    defaultProjectTrust: "never",
    enableAnalytics: false,
    quietStartup: true,
    retry: { enabled: false },
  });
  const h = startPi(ws, { sessionId: "it-tree", scenario: "stream" });
  const nextSettled = () => new Promise<{ aborted: boolean }>((resolve) => {
    h.normalizer.onSettled = resolve;
  });
  try {
    await h.rpc.prompt("第一条任务");
    await h.settled;
    const first = await h.rpc.getEntries();
    const branchPoint = first.leafId;
    check(Boolean(branchPoint), "第一次成功 Run 的结束助手节点已持久化");
    if (!branchPoint) return;

    const second = nextSettled();
    await h.rpc.prompt("第二条任务");
    await second;
    const before = await h.rpc.getEntries();
    const abandonedLeaf = before.leafId;

    await h.rpc.navigateTree(branchPoint);
    const navigated = await h.rpc.getEntries();
    check(navigated.leafId === branchPoint, "navigateTree 精确恢复到第一次 Run 的终点", navigated.leafId);
    const cursor = navigated.entries.at(-1)?.id;

    const third = nextSettled();
    await h.rpc.prompt("从历史成功终点创建另一个分支");
    await third;
    const appended = await h.rpc.getEntries(cursor);
    const newUser = appended.entries.filter((entry) => {
      const message = entry.message as { role?: unknown } | undefined;
      return entry.type === "message" && message?.role === "user";
    }).at(-1);
    check(newUser?.parentId === branchPoint, "新用户消息 parentId 指向历史成功终点", newUser);
    const all = await h.rpc.getEntries();
    check(all.entries.length === before.entries.length + appended.entries.length, "since 只返回新增条目，旧分支未删除");
    check(Boolean(abandonedLeaf && all.entries.some((entry) => entry.id === abandonedLeaf)), "第二条任务所在旧分支仍保留");
    const tree = await h.rpc.send({ type: "get_tree" });
    check(tree.success, "get_tree 可读取分支后的完整树");
  } finally {
    await h.close();
  }
}

async function scenarioEarlyExit(): Promise<void> {
  console.log("\n[C] pi 早退：快速失败，不崩进程，不等超时");
  const ws = await mkWorkspace("exit", { defaultProvider: "fake", defaultModel: "fake-1" });
  const h = startPi(ws, { sessionId: "it-exit", scenario: "happy", extraArgs: ["--definitely-not-a-flag"] });
  try {
    const t0 = Date.now();
    let code: string | undefined;
    try {
      await h.rpc.prompt("x");
    } catch (err) {
      code = (err as { code?: string }).code;
    }
    const elapsed = Date.now() - t0;
    check(code === "pi_exited", "prompt 以 code=pi_exited 拒绝", code);
    check(elapsed < 5000, `快速失败（${elapsed}ms，远小于 60s 超时）`);
    await h.rpc.closed;
    check(true, "rpc.closed 已 resolve");
  } finally {
    await h.close();
  }
}

async function scenarioSessionManagement(): Promise<void> {
  console.log("\n[F] 会话管理：get_session_stats / 手动 compact / new_session");
  const ws = await mkWorkspace("session-management", {
    defaultProvider: "fake",
    defaultModel: "fake-1",
    defaultProjectTrust: "never",
    enableAnalytics: false,
    quietStartup: true,
    retry: { enabled: false },
    compaction: { keepRecentTokens: 1 },
  });
  const originalSessionId = crypto.randomUUID();
  const h = startPi(ws, { sessionId: originalSessionId, scenario: "happy" });
  try {
    await h.rpc.prompt("做一个演示站");
    await Promise.race([
      h.settled,
      h.rpc.closed.then(() => {
        throw new Error(`pi 提前退出\n${h.stderr()}`);
      }),
    ]);
    const statsResponse = await h.rpc.getSessionStats();
    check(statsResponse.success === true, "get_session_stats 成功", statsResponse);
    const stats = statsResponse.data as Record<string, any>;
    check(stats.sessionId === originalSessionId, "统计对应当前项目会话", stats.sessionId);
    check(Number(stats.totalMessages) > 0, "统计包含消息数", stats.totalMessages);
    const context = stats.contextUsage as Record<string, unknown> | undefined;
    check(context?.contextWindow === 200000, "统计包含模型上下文窗口", context);

    const compact = await h.rpc.compact("保留页面结构与关键需求");
    check(compact.success === true, "手动 compact 成功", compact.error ?? compact.data);
    const compactData = compact.data as Record<string, unknown>;
    check(
      Number.isFinite(Number(compactData.tokensBefore)) && Number.isFinite(Number(compactData.estimatedTokensAfter)),
      "compact 返回前后 token 规模（短会话估算值可能反而变大，不能假设一定下降）",
      compactData,
    );

    const beforeClone = await h.rpc.getEntries();
    const cloned = await h.rpc.clone();
    check(cloned.success === true, "clone 成功", cloned.error ?? cloned.data);
    const clonedStatsResponse = await h.rpc.getSessionStats();
    const clonedStats = clonedStatsResponse.data as Record<string, any>;
    check(
      typeof clonedStats.sessionId === "string" && clonedStats.sessionId !== originalSessionId,
      "clone 生成独立的新会话 ID",
      { before: originalSessionId, after: clonedStats.sessionId },
    );
    check(Number(clonedStats.totalMessages) > 0, "clone 保留来源会话消息", clonedStats.totalMessages);
    const clonedEntries = await h.rpc.getEntries();
    check(clonedEntries.leafId === beforeClone.leafId, "clone 保留来源活跃分支 leaf", { before: beforeClone.leafId, after: clonedEntries.leafId });

    const fresh = await h.rpc.newSession();
    check(fresh.success === true, "new_session 成功", fresh.error ?? fresh.data);
    const freshStatsResponse = await h.rpc.getSessionStats();
    const freshStats = freshStatsResponse.data as Record<string, any>;
    check(freshStatsResponse.success === true, "重置后能读取统计", freshStatsResponse);
    check(
      typeof freshStats.sessionId === "string" && freshStats.sessionId !== originalSessionId,
      "new_session 返回不同的新会话 ID（worker 据此更新 projects.agent_session_id）",
      { before: originalSessionId, after: freshStats.sessionId },
    );
    check(Number(freshStats.totalMessages) === 0, "新会话消息数归零", freshStats.totalMessages);
  } finally {
    await h.close();
  }
}

async function scenarioSkills(): Promise<void> {
  console.log("\n[G] skills：平台与项目技能按优先级经 --skill 整目录加载");
  const ws = await mkWorkspace("skills", {
    defaultProvider: "fake",
    defaultModel: "fake-1",
    defaultProjectTrust: "never",
    enableAnalytics: false,
    quietStartup: true,
    retry: { enabled: false },
  });
  await mkdir(path.join(ws, "skills/demo-skill"), { recursive: true });
  await writeFile(
    path.join(ws, "skills/demo-skill/SKILL.md"),
    "---\nname: demo-skill\ndescription: 项目版同名技能\n---\n\n# Demo\n\n先读资料再改页面。\n",
  );
  await mkdir(path.join(ws, "platform-skills/demo-skill"), { recursive: true });
  await writeFile(
    path.join(ws, "platform-skills/demo-skill/SKILL.md"),
    "---\nname: demo-skill\ndescription: 平台版同名技能\n---\n\n# Platform\n\n平台规范。\n",
  );
  await mkdir(path.join(ws, "platform-skills/platform-skill"), { recursive: true });
  await writeFile(
    path.join(ws, "platform-skills/platform-skill/SKILL.md"),
    "---\nname: platform-skill\ndescription: 测试平台级技能\n---\n\n全平台通用。\n",
  );
  const h = startPi(ws, { sessionId: "it-skills", scenario: "skills" });
  try {
    const res = await h.rpc.prompt("做一个演示站");
    check(res.success === true, "prompt 被 pi 受理", res);

    const outcome = await Promise.race([
      h.settled,
      h.rpc.closed.then(() => {
        throw new Error(`pi 提前退出\n${h.stderr()}`);
      }),
    ]);
    check(outcome.aborted === false, "agent_settled aborted=false");
    check(h.normalizer.lastStopReason === "stop", "最后一条 assistant stopReason=stop", h.normalizer.lastStopReason);

    const text = h.events
      .filter((e) => e.kind === "text_delta")
      .map((e) => (e.payload as { delta?: string }).delta ?? "")
      .join("");
    check(text.includes("builtin=false"), "系统提示不再注入内置 build-site 技能", text);
    check(text.includes("demo-skill=true"), "项目 /workspace/skills（demo-skill）进入系统提示技能索引", text);
    check(text.includes("platform-skill=true"), "平台 /workspace/platform-skills 进入系统提示技能索引", text);
    check(text.includes("platform-priority=true"), "同名时平台技能优先于项目技能", text);
    check(!h.records.some((r) => r.type === "extension_error"), "没有 extension_error");
  } finally {
    await h.close();
  }
}

async function scenarioMemoryTool(): Promise<void> {
  console.log("\n[H] 项目记忆：Agent 建议工具只提交待确认建议");
  const ws = await mkWorkspace("memory-tool", {
    defaultProvider: "fake", defaultModel: "fake-1", defaultProjectTrust: "never",
    enableAnalytics: false, quietStartup: true, retry: { enabled: false },
  });
  const h = startPi(ws, { sessionId: "it-memory", scenario: "memory" });
  try {
    await h.rpc.prompt("记录一条长期项目规则");
    await Promise.race([h.settled, h.rpc.closed.then(() => { throw new Error(h.stderr()); })]);
    const call = toolCalls(h.records).find((t) => t.tool === "suggest_project_memory");
    check(call?.isError === false, "suggest_project_memory 使用 JSON schema 注册并执行成功", call);
    check(call?.args.content === "项目统一使用北京时间展示业务日期。", "工具参数保留建议正文", call?.args);
    check(call?.text.includes("等待项目成员确认"), "工具明确不会直接成为正式记忆", call?.text);
  } finally {
    await h.close();
  }
}

async function scenarioFollowUpTool(): Promise<void> {
  console.log("\n[I] 追问建议：suggest_follow_ups 校验形状与 DLP，丢弃密钥并留审计");
  const ws = await mkWorkspace("followups-tool", {
    defaultProvider: "fake", defaultModel: "fake-1", defaultProjectTrust: "never",
    enableAnalytics: false, quietStartup: true, retry: { enabled: false },
  });
  const h = startPi(ws, { sessionId: "it-followups", scenario: "followups" });
  try {
    await h.rpc.prompt("做一个演示站");
    await Promise.race([h.settled, h.rpc.closed.then(() => { throw new Error(h.stderr()); })]);
    const calls = toolCalls(h.records).filter((t) => t.tool === "suggest_follow_ups");
    const valid = calls.find((t) => Array.isArray(t.args?.items) && t.args.items.length === 3);
    const invalid = calls.find((t) => Array.isArray(t.args?.items) && t.args.items.length === 0);
    check(valid?.isError === false, "合法入参的 suggest_follow_ups 执行成功", valid);
    check(valid?.text.includes("已提交 2 条"), "含 AWS 密钥的条目被丢弃，只提交 2 条", valid?.text);
    check(invalid?.isError === true, "空数组入参被拒绝", invalid);
    check(audits(h.records).some((a) => a.rule_id === "follow-up-dlp" && a.action === "observe"), "丢弃密钥条目时留下 phalanx.audit 审计");
    check(!h.records.some((r) => r.type === "extension_error"), "没有 extension_error");
  } finally {
    await h.close();
  }
}

async function scenarioDependencyTool(): Promise<void> {
  console.log("\n[J] 依赖申请：只提交官方包与精确版本，不直接下载");
  const ws = await mkWorkspace("dependency-tool", {
    defaultProvider: "fake", defaultModel: "fake-1", defaultProjectTrust: "never",
    enableAnalytics: false, quietStartup: true, retry: { enabled: false },
  });
  const h = startPi(ws, { sessionId: "it-dependency", scenario: "dependency" });
  try {
    await h.rpc.prompt("申请一个数据处理依赖");
    await Promise.race([h.settled, h.rpc.closed.then(() => { throw new Error(h.stderr()); })]);
    const call = toolCalls(h.records).find((tool) => tool.tool === "request_dependencies");
    check(call?.isError === false, "request_dependencies 使用 JSON schema 注册并执行成功", call);
    check(call?.args.dependencies?.[0]?.name === "lodash-es" && call?.args.dependencies?.[0]?.version === "4.17.21", "工具保留包名和精确版本", call?.args);
    check(call?.text.includes("依赖变更集已受理"), "工具只受理申请并等待平台处理", call?.text);
    check(!(await exists(path.join(ws, "site/node_modules/lodash-es"))), "Pi 容器没有直接下载依赖");
    check(!h.records.some((record) => record.type === "extension_error"), "没有 extension_error");
  } finally {
    await h.close();
  }
}

await rm(ROOT, { recursive: true, force: true });
await mkdir(ROOT, { recursive: true });
await scenarioHappy();
await scenarioError();
await scenarioCompaction();
await scenarioStreaming();
await scenarioTreeNavigation();
await scenarioSessionManagement();
await scenarioSkills();
await scenarioMemoryTool();
await scenarioFollowUpTool();
await scenarioDependencyTool();
await scenarioEarlyExit();
await rm(ROOT, { recursive: true, force: true });

console.log(failures === 0 ? "\nALL PASSED" : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
