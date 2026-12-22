/**
 * PiEventNormalizer 的事件归一化与 usage 累计测试：
 * compaction / thinking_delta / tool_activity 关键参数（脱敏、截断）。
 *
 *   pnpm --filter @phalanx/worker test:unit
 */
import assert from "node:assert/strict";
import { PiEventNormalizer, type RunRecorder } from "../src/events";

function fakeRecorder() {
  const events: Array<{ kind: string; payload: Record<string, any> }> = [];
  const recorder = {
    init: async () => {},
    append: async (kind: string, payload: Record<string, any>) => {
      events.push({ kind, payload });
    },
  } as unknown as RunRecorder;
  return { recorder, events };
}

// 正常压缩：start/end 归一化为面向用户的事件，摘要调用 usage 计入总额，原文不进事件
{
  const { recorder, events } = fakeRecorder();
  const n = new PiEventNormalizer(recorder);
  await n.handle({
    type: "message_end",
    message: {
      role: "assistant",
      stopReason: "toolUse",
      usage: { input: 100, output: 20, cacheRead: 5, cacheWrite: 2, cost: { total: 0.125 } },
    },
  });
  await n.handle({ type: "compaction_start", reason: "threshold" });
  await n.handle({
    type: "compaction_end",
    reason: "threshold",
    aborted: false,
    willRetry: false,
    result: {
      summary: "不应出现在事件里的摘要原文",
      tokensBefore: 190058,
      estimatedTokensAfter: 21000,
      usage: {
        input: 900,
        output: 120,
        cacheRead: 40,
        cacheWrite: 10,
        totalTokens: 1070,
        cost: { total: 0.25 },
      },
    },
  });
  // 没有 usage 的 assistant 消息不应报错，也不改变统计
  await n.handle({ type: "message_end", message: { role: "assistant", stopReason: "stop" } });

  assert.deepEqual(n.usage, {
    inputTokens: 1000,
    outputTokens: 140,
    cacheReadTokens: 45,
    cacheWriteTokens: 12,
    costUsd: 0.375,
    turnCount: 0,
    toolCallCount: 0,
  });
  assert.equal(n.lastStopReason, "stop");
  assert.deepEqual(events, [
    { kind: "compaction", payload: { state: "start", reason: "threshold" } },
    {
      kind: "compaction",
      payload: {
        state: "end",
        reason: "threshold",
        aborted: false,
        willRetry: false,
        tokensBefore: 190058,
        estimatedTokensAfter: 21000,
      },
    },
  ]);
  assert.ok(!JSON.stringify(events).includes("不应出现在事件里的摘要原文"), "摘要原文不应进 run_events");
  console.log("✓ 压缩 start/end 归一化，摘要 usage 累计进用量，摘要原文不进事件");
}

// 失败 / 中止：没有 result 时不改用量，错误信息与标志位透传
{
  const { recorder, events } = fakeRecorder();
  const n = new PiEventNormalizer(recorder);
  await n.handle({ type: "compaction_start", reason: "overflow" });
  await n.handle({
    type: "compaction_end",
    reason: "overflow",
    aborted: false,
    willRetry: true,
    errorMessage: "summarization failed: 429",
  });
  await n.handle({ type: "compaction_end", reason: "manual", aborted: true, willRetry: false });
  await n.handle({ type: "compaction_start", reason: "bogus" });

  assert.equal(n.usage.inputTokens, 0);
  assert.equal(n.usage.outputTokens, 0);
  assert.equal(n.usage.cacheReadTokens, 0);
  assert.equal(n.usage.cacheWriteTokens, 0);
  assert.equal(n.usage.costUsd, 0);
  assert.deepEqual(events, [
    { kind: "compaction", payload: { state: "start", reason: "overflow" } },
    {
      kind: "compaction",
      payload: {
        state: "end",
        reason: "overflow",
        aborted: false,
        willRetry: true,
        errorMessage: "summarization failed: 429",
      },
    },
    { kind: "compaction", payload: { state: "end", reason: "manual", aborted: true, willRetry: false } },
    { kind: "compaction", payload: { state: "start" } },
  ]);
  console.log("✓ 压缩失败 / 中止不污染用量，未知 reason 不透传");
}

// result 缺 usage 或字段类型不对时安全忽略
{
  const { recorder, events } = fakeRecorder();
  const n = new PiEventNormalizer(recorder);
  await n.handle({
    type: "compaction_end",
    reason: "threshold",
    aborted: false,
    willRetry: false,
    result: { summary: "x", tokensBefore: 100, estimatedTokensAfter: "bad" },
  });
  await n.handle({
    type: "compaction_end",
    reason: "threshold",
    aborted: false,
    willRetry: false,
    result: { usage: { input: "bad", output: null } },
  });
  assert.equal(n.usage.inputTokens, 0);
  assert.equal(n.usage.outputTokens, 0);
  assert.deepEqual(events[0], {
    kind: "compaction",
    payload: {
      state: "end",
      reason: "threshold",
      aborted: false,
      willRetry: false,
      tokensBefore: 100,
    },
  });
  assert.deepEqual(events[1], {
    kind: "compaction",
    payload: { state: "end", reason: "threshold", aborted: false, willRetry: false },
  });
  console.log("✓ result 字段缺失或类型不对时安全忽略");
}

// 思考增量：thinking_delta 归一化为独立事件；非增量子事件与空 delta 忽略
{
  const { recorder, events } = fakeRecorder();
  const n = new PiEventNormalizer(recorder);
  await n.handle({
    type: "message_update",
    assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
  });
  await n.handle({
    type: "message_update",
    assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "先想" },
  });
  await n.handle({
    type: "message_update",
    assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "" },
  });
  await n.handle({
    type: "message_update",
    assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "先想一想" },
  });
  await n.handle({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "好的" },
  });
  await n.handle({
    type: "message_update",
    assistantMessageEvent: { type: "toolcall_delta", contentIndex: 2, delta: '{"path"' },
  });
  assert.deepEqual(events, [
    { kind: "thinking_delta", payload: { delta: "先想" } },
    { kind: "text_delta", payload: { delta: "好的" } },
  ]);
  console.log("✓ thinking_delta 归一化，空 delta 与非增量事件忽略");
}

// 工具动作附带关键参数：只取命令 / 路径 / 模式，折成单行、DLP 脱敏、截断；write 正文不进事件
{
  const { recorder, events } = fakeRecorder();
  const n = new PiEventNormalizer(recorder);
  const start = (toolName: string, args: Record<string, unknown>) =>
    n.handle({ type: "tool_execution_start", toolName, args });

  await start("bash", { command: "npm run\n  build" });
  await start("bash", { command: "echo sk-abcdefghijklmnopqrstuvwxyz0123456789 > site/a.txt" });
  await start("write", { path: "site/src/App.tsx", content: "正文".repeat(200) });
  await start("read", { path: " inputs/01-doc.md " });
  await start("grep", { pattern: "TODO", path: "site/src" });
  await start("find", { pattern: "*.tsx" });
  await start("ls", {});
  await start("bash", { command: `echo ${"a".repeat(300)}` });
  await start("custom_tool", { foo: "bar" });

  const payloads = events.filter((e) => e.kind === "tool_activity").map((e) => e.payload);
  assert.deepEqual(payloads[0], {
    tool: "bash",
    label: "运行命令",
    state: "start",
    detail: "npm run build",
  });
  assert.deepEqual(payloads[1], {
    tool: "bash",
    label: "运行命令",
    state: "start",
    detail: "echo [REDACTED:openai-key] > site/a.txt",
  });
  assert.ok(
    !JSON.stringify(events).includes("sk-abcdefghijklmnopqrstuvwxyz0123456789"),
    "原始密钥不应进 run_events",
  );
  assert.deepEqual(payloads[2], {
    tool: "write",
    label: "写入文件",
    state: "start",
    detail: "site/src/App.tsx",
  });
  assert.ok(!JSON.stringify(events).includes("正文正文"), "write 正文不应进 run_events");
  assert.equal(payloads[3]?.detail, "inputs/01-doc.md");
  assert.equal(payloads[4]?.detail, "TODO · site/src");
  assert.equal(payloads[5]?.detail, "*.tsx");
  assert.ok(!("detail" in (payloads[6] ?? {})), "无关键参数时不带 detail");
  const long = String(payloads[7]?.detail ?? "");
  assert.ok(long.endsWith("…") && long.length <= 160, "超长参数截断到 160 字以内");
  assert.deepEqual(payloads[8], {
    tool: "custom_tool",
    label: "调用工具 custom_tool",
    state: "start",
    detail: '{"foo":"bar"}',
  });
  console.log("✓ 工具动作附带折行 / 脱敏 / 截断后的关键参数，write 正文不进事件");
}

console.log("ALL PASSED");
