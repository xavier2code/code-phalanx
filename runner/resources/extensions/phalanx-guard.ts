/**
 * Code Phalanx 守卫扩展（随 runner 镜像分发，worker 用 `pi -e` 加载）。
 *
 * APPEND_SYSTEM.md 里的平台约定在这里做硬性兜底：
 *   1. 路径保护：read/write/edit 不得触碰运行目录 .pi-run/**（含解密后的模型 Key）
 *      与 .pi-sessions/**；写入只允许 <workspace>/site/** 与 /tmp/**（inputs/ 只读）。
 *   2. bash 拦截：引用受保护目录、联网/外带工具、下载安装类命令一律 block。
 *   3. DLP：写文件内容含密钥形态 → block；工具输出含密钥形态 → 脱敏后再回灌模型。
 *
 * 这是纵深防御的一层，不是安全边界：真正的出站限制要靠容器网络白名单。
 * 所有拦截与脱敏经 pi.appendEntry 落进会话 JSONL（不进模型上下文）。
 * RPC 模式没有 UI，无法问人 → 一律 fail closed。
 */
import { realpath } from "node:fs/promises";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// ---------- DLP 规则（移植自 Mobius packages/agent-core/src/mobius_agent_core/sensitive.py）----------

type Severity = "high" | "medium";

interface DlpRule {
  id: string;
  severity: Severity;
  /** 单次匹配用（test）；始终不带 g，避免 lastIndex 状态 */
  re: RegExp;
  /** 全量替换用（replace） */
  reAll: RegExp;
}

function rule(id: string, source: string, flags = "", severity: Severity = "high"): DlpRule {
  return { id, severity, re: new RegExp(source, flags), reAll: new RegExp(source, `${flags}g`) };
}

const DLP_RULES: DlpRule[] = [
  rule("openai-key", "sk-[A-Za-z0-9][A-Za-z0-9-]{19,}"),
  rule("aws-access-key", "AKIA[0-9A-Z]{16}"),
  rule("github-token", "gh[pousr]_[A-Za-z0-9]{36,}"),
  rule("private-key", "-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----"),
  rule("db-conn-string", "(?:postgres(?:ql)?|mysql|mongodb(?:\\+srv)?|redis|amqp)://[^\\s:@/]+:[^\\s@/]+@"),
  rule("jwt-token", "eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{5,}"),
  // medium：演示站里的模拟登录表单可能合理出现，写入只记不拦，输出照常脱敏
  rule("password-assign", "(?:password|passwd|secret|api_key|apikey|access_token)\\s*[:=]\\s*[\"'][^\"']{8,}[\"']", "i", "medium"),
  rule("bearer-token", "Bearer\\s+[A-Za-z0-9_\\-.=]{20,}", "", "medium"),
];

function dlpHitIds(text: string, minSeverity: Severity): string[] {
  const ids: string[] = [];
  for (const r of DLP_RULES) {
    if (minSeverity === "high" && r.severity !== "high") continue;
    if (r.re.test(text)) ids.push(r.id);
  }
  return ids;
}

function dlpRedact(text: string): { text: string; hits: string[] } {
  const hits: string[] = [];
  let out = text;
  for (const r of DLP_RULES) {
    out = out.replace(r.reAll, () => {
      hits.push(r.id);
      return `[REDACTED:${r.id}]`;
    });
  }
  return { text: out, hits };
}

// ---------- 路径规则 ----------

const PROTECTED_DIRS = [".pi-run", ".pi-sessions"];
const WRITE_DIRS = ["site"];
const WRITE_ABS_EXTRA = ["/tmp"];

function stripAt(p: unknown): string {
  return typeof p === "string" ? p.replace(/^@/, "") : "";
}

/** 解析成绝对路径并尽量跟进符号链接；不存在的文件按父目录的真实路径判断，防止 site/ 下的软链指向 .pi-run */
async function resolveReal(cwd: string, p: string): Promise<string> {
  const abs = path.resolve(cwd, p);
  try {
    return await realpath(abs);
  } catch {
    try {
      return path.join(await realpath(path.dirname(abs)), path.basename(abs));
    } catch {
      return abs;
    }
  }
}

function isUnder(target: string, root: string): boolean {
  return target === root || target.startsWith(root.endsWith("/") ? root : `${root}/`);
}

/** 递归收集入参里的字符串字段的原始值。不能扫 JSON.stringify：引号会被转义成 \" ，密钥正则的 ["'] 对不上 */
function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) collectStrings(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) collectStrings(v, out);
  return out;
}

// ---------- bash 命令规则（文本级；拦不住所有变形，出站白名单才是边界）----------

// 命令前缀：行首或空白/管道/分隔符/引号之后，避免误伤 grep 'curl' 之类的子串
const CMD_PREFIX = "(?:^|[\\s;&|`(\"'])";
const BASH_RULES: Array<{ id: string; re: RegExp; reason: string }> = [
  {
    id: "protected-dir",
    re: /\.pi-run\b|\.pi-sessions\b/,
    reason: "受平台保护的运行目录（含模型凭据与会话文件），不可访问。",
  },
  {
    id: "network-tool",
    re: new RegExp(`${CMD_PREFIX}(?:curl|wget|nc|ncat|netcat|ssh|scp|sftp|rsync|telnet|ftp)\\b`),
    reason: "运行环境禁止联网，不要使用 curl/wget/nc/ssh 等网络工具；页面也不要请求外部接口。",
  },
  {
    id: "install",
    re: new RegExp(
      `${CMD_PREFIX}(?:npm\\s+(?:install|i|add)\\b|pnpm\\s+(?:install|add|i|dlx)\\b|yarn\\s+(?:add|install)\\b|bun\\s+(?:add|install)\\b|bunx\\b|npx\\b|pip3?\\s+install\\b|apt(?:-get)?\\s+install\\b)`,
    ),
    reason: "不要安装或下载依赖，只能使用模板已有依赖；构建请用 npm run build。",
  },
  {
    id: "git-push",
    re: /\bgit\s+(?:-c\s+\S+\s+)*push\b/,
    reason: "禁止 git push；产物由平台发布。",
  },
];

// ---------- 审计 ----------

interface AuditRecord {
  rule_id: string;
  tool: string;
  direction: "tool_call" | "tool_result";
  action: "block" | "redact" | "observe";
  detail?: string;
}

function audit(pi: ExtensionAPI, rec: AuditRecord): void {
  try {
    pi.appendEntry("phalanx.audit", { ...rec, ts: Date.now() });
  } catch {
    // 审计失败不能拖垮工具管线
  }
}

// ---------- 钩子 ----------

async function checkToolCall(
  ctx: ExtensionContext,
  tool: string,
  input: Record<string, unknown>,
): Promise<{ ruleId: string; reason: string; detail?: string } | null> {
  // 目标路径做了 realpath，工作区根也要做，否则两边前缀对不上（如 macOS /tmp → /private/tmp）
  let workspace = ctx.cwd;
  try {
    workspace = await realpath(ctx.cwd);
  } catch {
    // cwd 不可解析时按词法路径比较
  }
  const protectedRoots = PROTECTED_DIRS.map((d) => path.join(workspace, d));
  const extraWriteRoots = await Promise.all(
    WRITE_ABS_EXTRA.map(async (root) => {
      try {
        return await realpath(root);
      } catch {
        return root;
      }
    }),
  );

  // 1) 路径类工具：read / write / edit / grep / find / ls
  const rawPath = input.path ?? input.directory;
  if (typeof rawPath === "string") {
    const target = await resolveReal(workspace, stripAt(rawPath));
    if (protectedRoots.some((root) => isUnder(target, root))) {
      return { ruleId: "protected-dir", reason: BASH_RULES[0]!.reason, detail: stripAt(rawPath) };
    }
    if (tool === "write" || tool === "edit") {
      const writeOk =
        WRITE_DIRS.some((d) => isUnder(target, path.join(workspace, d))) ||
        extraWriteRoots.some((root) => isUnder(target, root));
      if (!writeOk) {
        return {
          ruleId: "write-outside-site",
          reason: `只能写入 ${path.join(workspace, "site")}/ 下的文件（/tmp 可作临时目录）；inputs/ 等其他目录只读。`,
          detail: stripAt(rawPath),
        };
      }
      // 2) 入口 DLP：写入内容含高危密钥形态 → block；中危只记
      const content = collectStrings(input).join("\n");
      const high = dlpHitIds(content, "high");
      if (high.length > 0) {
        return {
          ruleId: `dlp-${high[0]}`,
          reason: `内容疑似包含密钥（${high.join(", ")}），请改用占位符或示例数据。`,
          detail: high.join(","),
        };
      }
      const medium = dlpHitIds(content, "medium");
      if (medium.length > 0) {
        return { ruleId: "dlp-observe", reason: "", detail: medium.join(",") };
      }
    }
  }

  // 3) bash：文本级规则
  if (tool === "bash") {
    const command = typeof input.command === "string" ? input.command : "";
    for (const r of BASH_RULES) {
      if (r.re.test(command)) {
        return { ruleId: r.id, reason: r.reason, detail: command.slice(0, 200) };
      }
    }
  }

  return null;
}

export default function phalanxGuard(pi: ExtensionAPI): void {
  pi.on("tool_call", async (event, ctx) => {
    const verdict = await checkToolCall(ctx, event.toolName, (event.input ?? {}) as Record<string, unknown>);
    if (!verdict) return;

    if (verdict.ruleId === "dlp-observe") {
      audit(pi, { rule_id: verdict.ruleId, tool: event.toolName, direction: "tool_call", action: "observe", detail: verdict.detail });
      return;
    }
    audit(pi, { rule_id: verdict.ruleId, tool: event.toolName, direction: "tool_call", action: "block", detail: verdict.detail });
    return { block: true, reason: verdict.reason };
  });

  pi.on("tool_result", async (event) => {
    // 4) 出口 DLP：工具输出里的密钥形态先脱敏再进模型上下文
    let changed = false;
    const hits = new Set<string>();
    const content = event.content.map((block) => {
      if (block.type !== "text") return block;
      const r = dlpRedact(block.text);
      if (r.hits.length > 0) {
        changed = true;
        for (const h of r.hits) hits.add(h);
      }
      return { type: "text" as const, text: r.text };
    });
    if (!changed) return;
    audit(pi, {
      rule_id: `dlp-${[...hits].join(",")}`,
      tool: event.toolName,
      direction: "tool_result",
      action: "redact",
      detail: `${hits.size} rule(s)`,
    });
    return { content };
  });
}
