import assert from "node:assert/strict";
import { parseCompactionResult, parseSessionStats } from "../src/session-stats";

const stats = parseSessionStats({
  sessionId: "s1",
  userMessages: 2,
  assistantMessages: 3,
  toolCalls: 4,
  totalMessages: 9,
  tokens: { input: 100, output: 20, cacheRead: 30, cacheWrite: 5, total: 155 },
  cost: 0.1234,
  contextUsage: { tokens: 80, contextWindow: 128000, percent: 0.0625 },
});
assert.equal(stats.totalMessages, 9);
assert.equal(stats.tokens.total, 155);
assert.equal(stats.contextUsage?.contextWindow, 128000);
console.log("✓ get_session_stats：消息、累计 token / 费用与上下文窗口完整解析");

const afterCompact = parseSessionStats({ contextUsage: { tokens: null, contextWindow: 128000, percent: null } });
assert.equal(afterCompact.contextUsage?.tokens, null);
assert.equal(afterCompact.contextUsage?.percent, null);
assert.equal(parseSessionStats(null).totalMessages, 0);
assert.equal(parseSessionStats({ tokens: { input: -10, output: "bad" } }).tokens.input, 0);
console.log("✓ 刚 compact 后的 null 上下文与缺失 / 非法字段安全处理");

const compaction = parseCompactionResult({
  tokensBefore: 150000,
  estimatedTokensAfter: 32000,
  usage: { input: 32000, output: 1200, cacheRead: 2, cacheWrite: 3, cost: { total: 0.03 } },
});
assert.equal(compaction.tokensBefore, 150000);
assert.equal(compaction.estimatedTokensAfter, 32000);
assert.deepEqual(compaction.usage, { input: 32000, output: 1200, cacheRead: 2, cacheWrite: 3, cost: 0.03 });
console.log("✓ compact：前后规模与摘要调用 usage 解析；摘要原文不进入统计结构");
console.log("ALL PASSED");
