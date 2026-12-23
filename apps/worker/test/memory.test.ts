import assert from "node:assert/strict";
import { projectMemoryPrompt } from "../src/memory-prompt";

const prompt = projectMemoryPrompt({ enabled: true, entries: [{ id: "1", content: "统一使用北京时间。" }] });
assert.match(prompt, /团队确认/);
assert.match(prompt, /统一使用北京时间/);
assert.match(prompt, /等待团队成员确认/);
console.log("✓ 已确认记忆进入系统提示，建议必须等待成员确认");

const empty = projectMemoryPrompt({ enabled: true, entries: [] });
assert.match(empty, /暂无已确认/);
assert.doesNotMatch(empty, /pending-content/);
console.log("✓ 空记忆与未确认建议不会伪装成正式记忆");

const disabled = projectMemoryPrompt({ enabled: false, entries: [{ id: "1", content: "不应读取" }] });
assert.match(disabled, /项目记忆已关闭/);
assert.doesNotMatch(disabled, /不应读取/);
assert.match(disabled, /不要读取、依赖或更新/);
console.log("✓ 关闭后既不注入历史内容，也禁止读取和更新");
console.log("ALL PASSED");
