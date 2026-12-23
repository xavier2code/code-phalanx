import assert from "node:assert/strict";
import { budgetExceededDetail, configuredTimeoutMs } from "../src/run-limits";

assert.equal(configuredTimeoutMs({ runTimeoutEnabled: false, runTimeoutSec: 900 }), null);
assert.equal(configuredTimeoutMs({ runTimeoutEnabled: true, runTimeoutSec: 1200 }), 1200000);
console.log("✓ 超时默认关闭时不创建计时器，管理员开启后才按秒数限制");

const disabled = { runMaxTokensEnabled: false, runMaxTokens: 3_000_000 };
assert.equal(budgetExceededDetail({ costUsd: 0, totalTokens: 999_999_999, turnCount: 1 }, disabled, 5, 200), null);
const enabled = { runMaxTokensEnabled: true, runMaxTokens: 3_000_000 };
assert.match(budgetExceededDetail({ costUsd: 0, totalTokens: 3_000_001, turnCount: 1 }, enabled, 5, 200) ?? "", /token/);
console.log("✓ Token 关闭时超大消耗不中止，开启并越界后才触发");

assert.match(budgetExceededDetail({ costUsd: 6, totalTokens: 0, turnCount: 0 }, disabled, 5, 200) ?? "", /费用/);
assert.match(budgetExceededDetail({ costUsd: 0, totalTokens: 0, turnCount: 201 }, disabled, 5, 200) ?? "", /轮次/);
console.log("✓ 费用与轮次安全闸保持现有行为");
console.log("ALL PASSED");
