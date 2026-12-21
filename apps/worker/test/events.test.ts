/**
 * PiEventNormalizer 的 compaction 事件与 usage 累计测试。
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

console.log("ALL PASSED");
