/**
 * DLP 规则（runner/resources/extensions/dlp-rules.ts）的纯函数测试。
 * 这份规则被守卫（pi 容器内）、材料转换（worker）、提示词扫描（api）三处共用，这里守住语义。
 *
 *   pnpm --filter @phalanx/worker test:unit
 */
import assert from "node:assert/strict";
import { DLP_RULES, dlpRedact, dlpScan } from "../../../runner/resources/extensions/dlp-rules";

// 规则表完整性：与 Mobius sensitive.py 对齐的 8 条，id 唯一，单次匹配的正则不带 g
assert.equal(DLP_RULES.length, 8);
assert.equal(new Set(DLP_RULES.map((r) => r.id)).size, 8);
for (const r of DLP_RULES) {
  assert.ok(!r.re.global, `${r.id}.re 不能带 g（test 会受 lastIndex 影响）`);
  assert.ok(r.reAll.global, `${r.id}.reAll 必须带 g`);
  assert.ok(r.label.length > 0, `${r.id} 缺中文 label`);
}
console.log("✓ 规则表：8 条、id 唯一、re/reAll 的 g 标记正确、都有中文 label");

// 每条规则都能被 scan 命中并计数、被 redact 替换成占位符
const samples: Record<string, string> = {
  "openai-key": "sk-abcdefghijklmnopqrstuvwxyz0123456789",
  "aws-access-key": "AKIAIOSFODNN7EXAMPLE",
  "github-token": `ghp_${"a".repeat(36)}`,
  "private-key": "-----BEGIN RSA PRIVATE KEY-----",
  "db-conn-string": "postgres://admin:s3cretpw@db.internal:5432/app",
  "jwt-token": "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92y27jWJbmfQ",
  "password-assign": 'const password = "hunter2hunter2"',
  "bearer-token": "Bearer abcdefghijklmnopqrstuvwxyz0123",
};
for (const r of DLP_RULES) {
  const text = `前缀 ${samples[r.id]} 后缀`;
  const hits = dlpScan(text);
  assert.ok(hits.some((h) => h.id === r.id && h.count === 1), `${r.id} 未被 scan 命中: ${JSON.stringify(hits)}`);
  const out = dlpRedact(text);
  assert.ok(out.text.includes(`[REDACTED:${r.id}]`), `${r.id} 未被 redact 替换`);
  assert.ok(!out.text.includes(samples[r.id]), `${r.id} 原文残留`);
  assert.ok(out.text.startsWith("前缀 ") && out.text.endsWith(" 后缀"), `${r.id} 前后文被破坏`);
}
console.log("✓ 8 条规则各自能被 scan 命中计数、被 redact 替换，且不伤及前后文");

// 同一规则多次出现要累加计数；多条规则同时存在各自计数
const multi = dlpScan(`a ${samples["openai-key"]} b ${samples["openai-key"]} c ${samples["aws-access-key"]}`);
assert.deepEqual(
  multi.map((h) => [h.id, h.count]).sort(),
  [
    ["aws-access-key", 1],
    ["openai-key", 2],
  ],
);
console.log("✓ 多次出现累加计数，多规则各自计数");

// minSeverity 过滤：提示词扫描只看高危
const mixed = `${samples["password-assign"]} ${samples["openai-key"]}`;
assert.deepEqual(dlpScan(mixed, "high").map((h) => h.id), ["openai-key"]);
assert.deepEqual(dlpScan(mixed).map((h) => h.id).sort(), ["openai-key", "password-assign"]);
console.log("✓ minSeverity=high 只看高危（提示词扫描用）");

// 干净文本不动：普通产品文案、短 sk- 前缀、示例占位不应命中
const clean = [
  "本产品支持 SSO 登录，密码由管理员分配。",
  "密钥格式形如 sk-xxxx，请妥善保管。", // 短于 20 字符不算
  "价格表 v2.3：企业版 ¥99/人/月",
  "示例：password = \"123\"", // 短于 8 字符不算
].join("\n");
assert.equal(dlpScan(clean).length, 0);
assert.equal(dlpRedact(clean).text, clean);
console.log("✓ 干净文本不误伤（短占位、示例短密码、普通文案）");

// 中文与多字节：替换不破坏周边字符
const zh = `接口文档：Authorization 头写法示例——${samples["bearer-token"]}——请勿外传。`;
const zhOut = dlpRedact(zh);
assert.ok(zhOut.text.includes("接口文档：Authorization 头写法示例——[REDACTED:bearer-token]——请勿外传。"), zhOut.text);
console.log("✓ 中文上下文中的替换边界正确");

console.log("ALL PASSED");
