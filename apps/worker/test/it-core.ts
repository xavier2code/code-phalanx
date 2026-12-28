import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { startPi, mkWorkspace, check, toolCalls, audits, exists, FAKE_SECRET, } from "./it-harness";

export async function scenarioHappy(): Promise<void> {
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


export async function scenarioError(): Promise<void> {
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


export async function scenarioEarlyExit(): Promise<void> {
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
