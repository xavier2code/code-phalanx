import assert from "node:assert/strict";
import { isValidSkillName, parseSkillManifest } from "@phalanx/shared";

function ok(content: string) {
  const result = parseSkillManifest(content);
  assert.ok(result.ok, `应当解析成功：${JSON.stringify(result)}`);
  return result as { ok: true; name: string; description: string };
}

function fail(content: string, pattern: RegExp) {
  const result = parseSkillManifest(content);
  assert.equal(result.ok, false, `应当解析失败：${JSON.stringify(result)}`);
  assert.match((result as { ok: false; error: string }).error, pattern);
}

// 基本格式（build-site 同款）
const basic = ok(
  "---\nname: retail-demo\ndescription: 把零售资料做成可交互演示站，客户拜访时使用。\n---\n\n# 步骤\n\n先读资料。\n",
);
assert.equal(basic.name, "retail-demo");
assert.equal(basic.description, "把零售资料做成可交互演示站，客户拜访时使用。");

// BOM、CRLF、带引号的值、行尾注释与缩进续行
const quoted = ok(
  '\uFEFF---\r\nname: "quoted-skill" # 注释\r\ndescription: \'带 \'\'单引号\'\' 的描述\'\r\n---\r\nbody\r\n',
);
assert.equal(quoted.name, "quoted-skill");
assert.equal(quoted.description, "带 '单引号' 的描述");

const folded = ok("---\nname: folded\ndescription: >\n  第一行描述\n  第二行描述\n---\n正文\n");
assert.equal(folded.description, "第一行描述 第二行描述");

const literal = ok("---\nname: literal\ndescription: |-\n  第一行\n  第二行\n---\n正文\n");
assert.equal(literal.description, "第一行\n第二行");

const plainMultiline = ok("---\nname: plain\ndescription: 第一段\n  续行\n---\n正文\n");
assert.equal(plainMultiline.description, "第一段 续行");

const unicode = ok('---\nname: cn-desc\ndescription: "含\\"引号\\"与\\n换行"\n---\n正文\n');
assert.equal(unicode.description, '含"引号"与\n换行');

// 只有 frontmatter 与 body 之间空行的极简文件也合法
ok("---\nname: minimal\ndescription: 最小技能\n---\n用\n");

// 非法 name：大写、下划线、首尾连字符、连续连字符、超长
for (const bad of ["Upper", "has_underscore", "-lead", "trail-", "double--hyphen", "中文名", "a".repeat(65)]) {
  assert.equal(isValidSkillName(bad), false, `应当拒绝非法 name: ${bad}`);
  fail(`---\nname: ${bad}\ndescription: 描述\n---\n正文\n`, /name 只能包含|缺少 name/);
}
assert.equal(isValidSkillName("a".repeat(64)), true);
assert.equal(isValidSkillName("x1-y2"), true);

// 缺失 / 空值 / 超长 description
fail("---\nname: no-desc\n---\n正文\n", /缺少 description/);
fail("---\nname: empty-desc\ndescription: \"\"\n---\n正文\n", /缺少 description/);
fail(`---\nname: long-desc\ndescription: ${"字".repeat(1025)}\n---\n正文\n`, /description 不能超过 1024/);
fail("---\ndescription: 缺 name\n---\n正文\n", /缺少 name/);

// 结构性错误
fail("# 没有 frontmatter\n", /文件开头必须是 ---/);
fail("---\nname: unclosed\ndescription: 没闭合\n", /缺少单独一行的闭合 ---/);
fail("---\nname: no-body\ndescription: 只有元数据\n---\n   \n", /技能正文为空/);

// 只读取需要的字段，忽略其他 frontmatter 键
const extras = ok(
  "---\nname: with-extra\ndescription: 带其他字段\nallowed-tools: read\n---\n正文\n",
);
assert.equal(extras.name, "with-extra");
assert.equal(extras.description, "带其他字段");

console.log("✓ SKILL.md frontmatter 解析与校验覆盖合法 / 非法 / 边界情况");
console.log("ALL PASSED");
