// 项目自定义 skill（SKILL.md）的 frontmatter 解析与校验：纯字符串处理，浏览器与 Node 共用。
// 规则对齐 pi 1.10.0 的 skills 加载器（name 仅小写字母/数字/连字符，description 必填且不超过 1024 字）。
// 不引入 YAML 依赖：只读取 name / description 两个字段，支持引号、缩进续行与 | / > 块标量。

export const MAX_SKILL_NAME_LENGTH = 64;
export const MAX_SKILL_DESCRIPTION_LENGTH = 1024;

/** runner 镜像 /opt/pi-resources/skills 下的内置技能名：项目技能不能同名（pi 重名时先加载者胜，用户同名会被静默忽略） */
export const RESERVED_SKILL_NAMES = ["build-site"] as const;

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
