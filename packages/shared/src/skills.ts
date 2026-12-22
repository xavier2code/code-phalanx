// 项目自定义 skill（SKILL.md）的 frontmatter 解析与校验：纯字符串处理，浏览器与 Node 共用。
// 规则对齐 pi 1.10.0 的 skills 加载器（name 仅小写字母/数字/连字符，description 必填且不超过 1024 字）。
// 不引入 YAML 依赖：只读取 name / description 两个字段，支持引号、缩进续行与 | / > 块标量。

export const MAX_SKILL_NAME_LENGTH = 64;
export const MAX_SKILL_DESCRIPTION_LENGTH = 1024;
export const SKILL_MANIFEST_FILENAME = "SKILL.md";
export const MAX_SKILL_PATH_LENGTH = 200;
export const MAX_SKILL_PATH_SEGMENT_LENGTH = 100;

/** runner 镜像 /opt/pi-resources/skills 下的内置技能名：项目技能不能同名（pi 重名时先加载者胜，用户同名会被静默忽略） */
export const RESERVED_SKILL_NAMES = ["build-site"] as const;

// 可执行文件、原生库与嵌套压缩包不进入技能包：第一步只做多文件存储，不引入二进制/归档分发面
const BLOCKED_SKILL_FILE_EXTENSIONS = new Set([
  "exe", "dll", "so", "dylib", "bin", "o", "a", "class", "jar", "war", "msi",
  "bat", "cmd", "com", "ps1", "vbs", "scr", "apk", "dmg", "pkg", "deb", "rpm",
  "iso", "img", "elf", "wasm", "zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "zst",
]);

const SKIPPED_SKILL_FILENAMES = new Set([".ds_store", "thumbs.db", "desktop.ini"]);

export type RawSkillEntry<T> = { path: string; data: T };

export type SkillEntryPathResult =
  | { kind: "file"; path: string }
  | { kind: "skip" }
  | { kind: "invalid"; code: SkillBundleErrorCode; error: string };

export type SkillBundleErrorCode = "invalid_skill" | "unsupported_file_type";

export type SkillBundleResult<T> =
  | { ok: true; files: RawSkillEntry<T>[] }
  | { ok: false; code: SkillBundleErrorCode; error: string };

/**
 * 规范化单个技能包的相对路径：统一 / 分隔符，丢弃目录项与系统垃圾文件（.DS_Store / __MACOSX 等），
 * 拒绝绝对路径、..、隐藏文件与可执行/压缩包扩展名。返回的 path 即入库与落盘使用的相对路径。
 */
export function inspectSkillEntryPath(raw: string): SkillEntryPathResult {
  if (raw.includes("\0")) {
    return { kind: "invalid", code: "invalid_skill", error: "文件路径包含非法字符" };
  }
  let p = raw.replace(/\\/g, "/");
  if (p.endsWith("/")) return { kind: "skip" };
  while (p.startsWith("./")) p = p.slice(2);
  if (p.length === 0) return { kind: "skip" };
  if (/[\u0000-\u001f\u007f]/.test(p)) {
    return { kind: "invalid", code: "invalid_skill", error: "文件路径包含非法控制字符" };
  }
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p)) {
    return { kind: "invalid", code: "invalid_skill", error: "技能包内不允许绝对路径" };
  }
  if (p.length > MAX_SKILL_PATH_LENGTH) {
    return {
      kind: "invalid",
      code: "invalid_skill",
      error: `技能包内路径过长（最多 ${MAX_SKILL_PATH_LENGTH} 个字符）`,
    };
  }
  const segments = p.split("/");
  if (segments.some((seg) => seg.length === 0)) {
    return { kind: "invalid", code: "invalid_skill", error: "技能包内路径包含多余的 /" };
  }
  for (const seg of segments) {
    if (seg === "." || seg === "..") {
      return { kind: "invalid", code: "invalid_skill", error: "技能包内路径不允许包含 . 或 .." };
    }
    if (seg.length > MAX_SKILL_PATH_SEGMENT_LENGTH) {
      return {
        kind: "invalid",
        code: "invalid_skill",
        error: `技能包内文件名或目录名过长（最多 ${MAX_SKILL_PATH_SEGMENT_LENGTH} 个字符）`,
      };
    }
  }
  if (segments.includes("__MACOSX")) return { kind: "skip" };
  const base = segments[segments.length - 1]!;
  const lowerBase = base.toLowerCase();
  if (SKIPPED_SKILL_FILENAMES.has(lowerBase) || base.startsWith("._")) return { kind: "skip" };
  if (segments.some((seg) => seg.startsWith("."))) {
    return { kind: "invalid", code: "invalid_skill", error: "技能包内不允许隐藏文件或以 . 开头的目录" };
  }
  const dot = base.lastIndexOf(".");
  const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
  if (ext && BLOCKED_SKILL_FILE_EXTENSIONS.has(ext)) {
    return {
      kind: "invalid",
      code: "unsupported_file_type",
      error: `技能包包含不支持的文件类型 .${ext}（${p}）`,
    };
  }
  return { kind: "file", path: p };
}

/**
 * 校验并按目录结构整理技能包：允许只有根目录 SKILL.md、或所有文件都在唯一一层顶层目录里
 * （浏览器选文件夹 / zip 打包常带这一层），去掉该层后 SKILL.md 必须位于根目录。
 * 不校验内容、大小与 DLP——这些由上传接口完成。
 */
export function normalizeSkillBundle<T>(entries: RawSkillEntry<T>[]): SkillBundleResult<T> {
  const kept: RawSkillEntry<T>[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const inspected = inspectSkillEntryPath(entry.path);
    if (inspected.kind === "skip") continue;
    if (inspected.kind === "invalid") {
      return { ok: false, code: inspected.code, error: inspected.error };
    }
    if (seen.has(inspected.path)) {
      return { ok: false, code: "invalid_skill", error: `技能包内存在重复文件：${inspected.path}` };
    }
    seen.add(inspected.path);
    kept.push({ path: inspected.path, data: entry.data });
  }
  if (kept.length === 0) {
    return {
      ok: false,
      code: "invalid_skill",
      error: "技能包是空的：根目录必须包含 SKILL.md",
    };
  }

  let files = kept;
  if (!files.some((f) => f.path === SKILL_MANIFEST_FILENAME)) {
    const roots = new Set(files.map((f) => f.path.split("/")[0]!));
    if (roots.size === 1) {
      const root = [...roots][0]!;
      const prefix = `${root}/`;
      if (
        files.some((f) => f.path === `${prefix}${SKILL_MANIFEST_FILENAME}`) &&
        files.every((f) => f.path.startsWith(prefix))
      ) {
        files = files.map((f) => ({ ...f, path: f.path.slice(prefix.length) }));
      }
    }
  }
  if (!files.some((f) => f.path === SKILL_MANIFEST_FILENAME)) {
    return {
      ok: false,
      code: "invalid_skill",
      error: "技能包根目录必须包含 SKILL.md（zip 可把 SKILL.md 放在压缩包根目录或唯一的一层文件夹里）",
    };
  }
  for (const file of files) {
    if (file.path === SKILL_MANIFEST_FILENAME) continue;
    const base = file.path.split("/").pop()!.toLowerCase();
    if (base === "skill.md") {
      return {
        ok: false,
        code: "invalid_skill",
        error: `技能包只能有一个根目录 SKILL.md，发现嵌套的 ${file.path}`,
      };
    }
  }
  files.sort((a, b) => {
    if (a.path === SKILL_MANIFEST_FILENAME) return -1;
    if (b.path === SKILL_MANIFEST_FILENAME) return 1;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });
  return { ok: true, files };
}

export function isValidSkillName(name: string): boolean {
  if (name.length === 0 || name.length > MAX_SKILL_NAME_LENGTH) return false;
  if (!/^[a-z0-9-]+$/.test(name)) return false;
  if (name.startsWith("-") || name.endsWith("-")) return false;
  if (name.includes("--")) return false;
  return true;
}

export type SkillManifestResult =
  | { ok: true; name: string; description: string }
  | { ok: false; error: string };

interface RawField {
  block: "|" | ">" | null;
  lines: string[];
}

function parseSkillFields(yaml: string): Map<string, RawField> {
  const fields = new Map<string, RawField>();
  let current: RawField | null = null;
  for (const line of yaml.split("\n")) {
    const keyMatch = /^([A-Za-z0-9_-]+)\s*:(.*)$/.exec(line);
    if (keyMatch) {
      const key = keyMatch[1]!;
      const rest = keyMatch[2]!.trim();
      const blockMatch = /^([|>])[+-]?$/.exec(rest);
      current = { block: blockMatch ? (blockMatch[1] as "|" | ">") : null, lines: blockMatch ? [] : [rest] };
      fields.set(key, current);
      continue;
    }
    if (current && /^\s+\S/.test(line)) {
      current.lines.push(line.trim());
    }
  }
  return fields;
}

function unquote(raw: string): string {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    return raw
      .slice(1, -1)
      .replace(/\\(["\\n])/g, (_, ch: string) => (ch === "n" ? "\n" : ch));
  }
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) {
    return raw.slice(1, -1).replace(/''/g, "'");
  }
  return raw;
}

function stripInlineComment(first: string): string {
  const quote = first[0];
  if (quote === '"' || quote === "'") {
    // 引号内的值原样保留，只截到闭合引号（双引号支持 \" 转义，单引号支持 '' 转义）
    let i = 1;
    while (i < first.length) {
      const ch = first[i];
      if (quote === '"' && ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === quote) {
        if (quote === "'" && first[i + 1] === "'") {
          i += 2;
          continue;
        }
        return first.slice(0, i + 1);
      }
      i += 1;
    }
    return first;
  }
  // 未加引号的单行值去掉 YAML 行尾注释（" # ..."）
  return first.replace(/\s+#.*$/, "");
}

function readSkillField(field: RawField | undefined): string {
  if (!field) return "";
  if (field.block === "|") return field.lines.join("\n").trim();
  if (field.block === ">") return field.lines.filter(Boolean).join(" ").trim();
  const [first = "", ...rest] = field.lines;
  const joined = [stripInlineComment(first), ...rest].filter(Boolean).join(" ");
  return unquote(joined).trim();
}

/**
 * 解析并校验 SKILL.md 全文。
 * 成功返回 name 与 description（description 会进入模型系统提示的技能索引）。
 */
export function parseSkillManifest(content: string): SkillManifestResult {
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { ok: false, error: "文件开头必须是 --- 包起来的 frontmatter（包含 name 与 description）" };
  }
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (!match) {
    return { ok: false, error: "frontmatter 缺少单独一行的闭合 ---（应为 name 与 description 之后另起一行 ---）" };
  }
  const fields = parseSkillFields(match[1]!);
  const name = readSkillField(fields.get("name"));
  const description = readSkillField(fields.get("description"));

  if (!name) {
    return { ok: false, error: "frontmatter 缺少 name" };
  }
  if (!isValidSkillName(name)) {
    return {
      ok: false,
      error:
        "name 只能包含小写字母、数字和连字符，不能以连字符开头或结尾，不能连续出现两个连字符，且不超过 64 个字符",
    };
  }
  if (!description) {
    return { ok: false, error: "frontmatter 缺少 description（说明这个技能做什么、什么时候使用）" };
  }
  if (description.length > MAX_SKILL_DESCRIPTION_LENGTH) {
    return { ok: false, error: `description 不能超过 ${MAX_SKILL_DESCRIPTION_LENGTH} 个字符` };
  }
  const body = normalized.slice(match[0].length).trim();
  if (!body) {
    return { ok: false, error: "技能正文为空：请在 frontmatter 之后写清使用步骤与要求" };
  }
  return { ok: true, name, description };
}
