/**
 * 追问建议纯校验（runner/resources/extensions/follow-up-rules.ts + apps/worker/src/follow-up-suggestions.ts）的测试。
 * 守卫与 worker 共用同一份形状规则；worker 侧再叠一层 DLP。
 *
 *   pnpm --filter @phalanx/worker test:unit
 */
import assert from "node:assert/strict";
import { FOLLOW_UP_MAX_CHARS, FOLLOW_UP_MAX_ITEMS, normalizeFollowUpItems, sanitizeFollowUpItems } from "../src/follow-up-suggestions";

// 形状：只要字符串、去空白、丢空串、按原文去重、最多 3 条、重新编号
assert.deepEqual(
  normalizeFollowUpItems({ items: ["  给订单列表加筛选 ", "", "导出 CSV", "给订单列表加筛选", "第三个", "第四个"] }),
  [
    { idx: 0, text: "给订单列表加筛选" },
    { idx: 1, text: "导出 CSV" },
    { idx: 2, text: "第三个" },
  ],
  "去空白 / 去空 / 去重 / 截断到 3 条",
);
assert.deepEqual(normalizeFollowUpItems({ items: [42, null, { text: "x" }] }), [], "非字符串条目全部丢弃");
assert.deepEqual(normalizeFollowUpItems({ items: "not-an-array" }), [], "items 不是数组");
assert.deepEqual(normalizeFollowUpItems(null), [], "入参为 null");
assert.deepEqual(normalizeFollowUpItems({}), [], "缺少 items");
// 超长：按字符数截断丢弃（不是截断字符串，避免半句话）
const long = "a".repeat(FOLLOW_UP_MAX_CHARS + 1);
assert.deepEqual(normalizeFollowUpItems({ items: [long, "ok"] }), [{ idx: 0, text: "ok" }], "超长条目丢弃，其余重新编号");
assert.equal(normalizeFollowUpItems({ items: ["a".repeat(FOLLOW_UP_MAX_CHARS)] }).length, 1, "恰好 80 字保留");
assert.equal(FOLLOW_UP_MAX_ITEMS, 3);

// worker 侧 DLP：高危密钥条目丢弃，其余保留并重新编号；同一组里不重复
const sanitized = sanitizeFollowUpItems({
  items: ["把密钥 AKIAIOSFODNN7EXAMPLE 写进配置", "给订单列表加上按状态筛选", "sk-abcdefghijklmnopqrstuvwxyz0123456789", "导出 CSV"],
});
assert.deepEqual(
  sanitized,
  [
    { idx: 0, text: "给订单列表加上按状态筛选" },
    { idx: 1, text: "导出 CSV" },
  ],
  "含密钥的条目被丢弃",
);
assert.deepEqual(sanitizeFollowUpItems({ items: ["ghp_" + "a".repeat(36)] }), [], "全是密钥则为空，落库前直接返回");
// 先过滤再截断：模型给了 4 条、其中 1 条含密钥，剩下 3 条合法的都能保留
assert.deepEqual(
  sanitizeFollowUpItems({ items: ["AKIAIOSFODNN7EXAMPLE", "一", "二", "三"] }).map((item) => item.text),
  ["一", "二", "三"],
  "先丢弃含密钥条目，再截断到 3 条",
);
assert.deepEqual(sanitizeFollowUpItems(undefined), [], "undefined 不抛");

console.log("follow-up-suggestions: ok");
