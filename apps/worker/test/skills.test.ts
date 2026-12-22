import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  inspectSkillEntryPath,
  isValidSkillName,
  normalizeSkillBundle,
  normalizeSkillSource,
  parseSkillManifest,
} from "@phalanx/shared";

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

// 仓库导入来源：仅公开 GitHub / owner/repo，拒绝本地、SSH、userinfo 与查询凭据
assert.equal(normalizeSkillSource("vercel-labs/skills"), "https://github.com/vercel-labs/skills");
assert.equal(normalizeSkillSource("https://github.com/vercel-labs/skills/tree/main/skills/find-skills"), "https://github.com/vercel-labs/skills/tree/main/skills/find-skills");
for (const bad of ["file:///tmp/a", "git@github.com:a/b.git", "https://github.com/a/b?token=x", "https://user:pass@github.com/a/b", "https://evil.example/a/b"]) {
  assert.equal(normalizeSkillSource(bad), null, bad);
}
console.log("✓ 仓库来源规范化且拒绝非公开 / 带凭据输入");

// 基本格式（标准 SKILL.md frontmatter）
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

// 多文件技能包：路径规范化与目录结构
assert.deepEqual(inspectSkillEntryPath("dir/"), { kind: "skip" });
assert.deepEqual(inspectSkillEntryPath("__MACOSX/._SKILL.md"), { kind: "skip" });
assert.deepEqual(inspectSkillEntryPath(".DS_Store"), { kind: "skip" });
assert.deepEqual(inspectSkillEntryPath("pdf-tools\\scripts\\run.sh"), {
  kind: "file",
  path: "pdf-tools/scripts/run.sh",
});
assert.equal(inspectSkillEntryPath("../evil.sh").kind, "invalid");
assert.equal(inspectSkillEntryPath("/etc/passwd").kind, "invalid");
assert.equal(inspectSkillEntryPath("C:\\Windows\\win.ini").kind, "invalid");
assert.equal(inspectSkillEntryPath("tools/.env").kind, "invalid");
assert.equal(inspectSkillEntryPath("tools/run.exe").kind, "invalid");
assert.equal(
  (inspectSkillEntryPath("tools/run.exe") as { code: string }).code,
  "unsupported_file_type",
);

const rootBundle = normalizeSkillBundle([
  { path: "scripts/run.sh", data: "sh" },
  { path: "SKILL.md", data: "m" },
  { path: ".DS_Store", data: "junk" },
  { path: "__MACOSX/._SKILL.md", data: "junk" },
  { path: "assets/logo.png", data: "png" },
]);
assert.ok(rootBundle.ok);
assert.deepEqual(
  rootBundle.files.map((f) => f.path),
  ["SKILL.md", "assets/logo.png", "scripts/run.sh"],
);
assert.equal(rootBundle.files[1]!.data, "png");

const wrappedBundle = normalizeSkillBundle([
  { path: "pdf-tools/SKILL.md", data: "m" },
  { path: "pdf-tools/scripts/extract.sh", data: "sh" },
  { path: "pdf-tools/references/formats.md", data: "ref" },
]);
assert.ok(wrappedBundle.ok);
assert.deepEqual(
  wrappedBundle.files.map((f) => f.path),
  ["SKILL.md", "references/formats.md", "scripts/extract.sh"],
);

function failBundle(entries: Array<{ path: string; data: string }>, pattern: RegExp) {
  const result = normalizeSkillBundle(entries);
  assert.equal(result.ok, false, `应当拒绝：${JSON.stringify(entries)}`);
  assert.match((result as { error: string }).error, pattern);
}
failBundle([{ path: "scripts/run.sh", data: "sh" }], /根目录必须包含 SKILL\.md/);
failBundle([{ path: "SKILL.md", data: "m" }, { path: "tools/../evil.sh", data: "x" }], /\.\./);
failBundle([{ path: "SKILL.md", data: "m" }, { path: "/etc/passwd", data: "x" }], /绝对路径/);
failBundle([{ path: "SKILL.md", data: "m" }, { path: "tools/.env", data: "x" }], /隐藏文件/);
failBundle([{ path: "SKILL.md", data: "m" }, { path: "tools/run.exe", data: "x" }], /不支持的文件类型/);
failBundle([{ path: "SKILL.md", data: "m" }, { path: "nested/skill.md", data: "x" }], /嵌套/);
failBundle(
  [{ path: "SKILL.md", data: "m" }, { path: "scripts/a.sh", data: "1" }, { path: "scripts/a.sh", data: "2" }],
  /重复文件/,
);
failBundle([], /技能包是空的/);

console.log("✓ SKILL.md frontmatter 解析与校验覆盖合法 / 非法 / 边界情况");
console.log("✓ 多文件技能包路径校验、垃圾文件过滤与顶层目录剥离");

// syncSkills：按整棵目录树写入 /workspace/skills/<name>/，每轮先清空旧文件
const dataDir = await mkdtemp(path.join(os.tmpdir(), "phalanx-skills-sync-"));
process.env.DATABASE_URL = "postgres://unused";
process.env.CREDENTIALS_ENC_KEY = "0".repeat(64);
process.env.DATA_DIR = dataDir;
const { syncSkills, syncPlatformSkills } = await import("../src/workspace");

try {
  const projectId = "11111111-1111-4111-8111-111111111111";
  const root = path.join(dataDir, "workspaces", projectId, "skills", "pdf-tools");
  const manifest = "---\nname: pdf-tools\ndescription: 测试多文件技能\n---\n正文\n";
  await syncSkills(projectId, [
    {
      name: "pdf-tools",
      content: manifest,
      files: [
        { path: "assets/icon.png", data: Buffer.from([0x89, 0x50, 0x4e]) },
        { path: "references/formats.md", data: Buffer.from("# 支持格式\n") },
        { path: "scripts/run.sh", data: Buffer.from("echo ok\n") },
      ],
    },
  ]);
  assert.equal(await readFile(path.join(root, "SKILL.md"), "utf8"), manifest);
  assert.equal(await readFile(path.join(root, "references/formats.md"), "utf8"), "# 支持格式\n");
  assert.equal(await readFile(path.join(root, "scripts/run.sh"), "utf8"), "echo ok\n");
  assert.deepEqual([...(await readFile(path.join(root, "assets/icon.png")))], [0x89, 0x50, 0x4e]);

  // 下一轮不再有附带文件：旧目录被整体清空重建
  await syncSkills(projectId, [{ name: "pdf-tools", content: manifest, files: [] }]);
  await assert.rejects(stat(path.join(root, "scripts/run.sh")), /ENOENT/);
  assert.equal(await readFile(path.join(root, "SKILL.md"), "utf8"), manifest);

  // 平台技能写到独立目录，不与项目 /skills 混写或互相清空
  const platformRoot = path.join(dataDir, "workspaces", projectId, "platform-skills", "company-brand");
  await syncPlatformSkills(projectId, [{ name: "company-brand", content: "---\nname: company-brand\ndescription: 平台品牌规范\n---\n正文\n", files: [{ path: "brand/colors.md", data: Buffer.from("品牌色\n") }] }]);
  assert.equal(await readFile(path.join(platformRoot, "brand/colors.md"), "utf8"), "品牌色\n");
  assert.equal(await readFile(path.join(root, "SKILL.md"), "utf8"), manifest);
  await syncPlatformSkills(projectId, []);
  await assert.rejects(stat(platformRoot), /ENOENT/);
  assert.equal(await readFile(path.join(root, "SKILL.md"), "utf8"), manifest);

  // 即使绕过 API 写库，worker 写入前仍拒绝越界路径、嵌套 SKILL.md 与未规范化的反斜杠路径
  for (const badPath of ["../evil.sh", "/etc/passwd", "sub/SKILL.md", "scripts\\run.sh", ".env"]) {
    await assert.rejects(
      syncSkills(projectId, [
        { name: "pdf-tools", content: manifest, files: [{ path: badPath, data: Buffer.from("x") }] },
      ]),
      /不合法的文件路径/,
      `应当拒绝非法路径：${badPath}`,
    );
  }
} finally {
  await rm(dataDir, { recursive: true, force: true });
}
console.log("✓ syncSkills / syncPlatformSkills 分别重建目录、清理旧文件并拒绝非法路径");
console.log("ALL PASSED");
