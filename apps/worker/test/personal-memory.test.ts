import assert from "node:assert/strict";
import { combinedMemoryPrompt, personalMemoryPrompt } from "../src/memory-prompt";

const closed = personalMemoryPrompt({ enabled: false, entries: [] });
assert.match(closed, /没有启用个人记忆/);
assert.match(closed, /不要假设、推断或声称沿用任何个人偏好/);
assert.equal(personalMemoryPrompt({ enabled: false, entries: [{ id: "1", content: "不该出现", scope: "private" }] }).includes("不该出现"), false, "关闭时即使有条目也不得注入");
console.log("✓ 关闭：不注入任何内容，并明确禁止模型假设个人偏好");

const empty = personalMemoryPrompt({ enabled: true, entries: [] });
assert.match(empty, /没有适用于本项目的条目/);
assert.match(empty, /不要猜测个人偏好/);
console.log("✓ 开启但无可用条目：说明没有偏好，不猜测");

const withEntries = personalMemoryPrompt({
  enabled: true,
  entries: [
    { id: "1", content: "回答统一用简体中文", scope: "private" },
    { id: "2", content: "优先使用 Tailwind", scope: "shared" },
  ],
});
assert.match(withEntries, /1\. 回答统一用简体中文/);
assert.match(withEntries, /2\. 优先使用 Tailwind/);
assert.match(withEntries, /不是项目团队的约定/);
assert.match(withEntries, /以当前要求和项目记忆为准/);
assert.match(withEntries, /不要把它们写进页面内容、代码注释、项目记忆建议/);
assert.match(withEntries, /不要建议修改，也不要推断出新的个人偏好/);
console.log("✓ 有条目：标明是发起人的个人偏好、优先级低于项目记忆，且不得外泄到产物或建议");

const combined = combinedMemoryPrompt(
  { enabled: true, entries: [{ id: "p", content: "项目统一北京时间" }] },
  { enabled: true, entries: [{ id: "u", content: "回答用简体中文", scope: "shared" }] },
);
assert.ok(combined.indexOf("项目长期记忆") < combined.indexOf("个人记忆"), "项目记忆在前，个人记忆在后");
console.log("✓ 合并顺序：团队约定的项目记忆优先于个人偏好");
console.log("ALL PASSED");
