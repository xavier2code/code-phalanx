/**
 * Code Phalanx 守卫扩展（随 runner 镜像分发，worker 用 `pi -e` 加载）。
 *
 * APPEND_SYSTEM.md 里的平台约定在这里做硬性兜底：
 *   1. 路径保护：read/write/edit 不得触碰运行目录 .pi-run/**（含解密后的模型 Key）
 *      与 .pi-sessions/**；写入只允许 <workspace>/site/**、<workspace>/artifacts/** 与 /tmp/**（inputs/ 只读）。
 *   2. bash 拦截：引用受保护目录、联网/外带工具、下载安装类命令一律 block。
 *   3. DLP：写文件内容含高危密钥形态 → block（中危只记）；工具输出含密钥形态 → 脱敏后再回灌模型。
 *      规则在 ./dlp-rules.ts（与 worker 的材料脱敏、api 的提示词扫描同一份）。
 *
 * 这是纵深防御的一层，不是安全边界：真正的出站限制要靠容器网络白名单。
 * 所有拦截与脱敏经 pi.appendEntry 落进会话 JSONL（不进模型上下文）。
 * RPC 模式没有 UI，无法问人 → 一律 fail closed。
 */
import { realpath } from "node:fs/promises";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { dlpRedact, dlpScan } from "./dlp-rules.ts";
import { normalizeFollowUpItems } from "./follow-up-rules.ts";
import { normalizeSkillSuggestion } from "./skill-suggestion-rules.ts";
import { normalizeGoalReport } from "./goal-rules.ts";

// ---------- 路径规则 ----------

const PROTECTED_DIRS = [".pi-run", ".pi-sessions"];
const WRITE_DIRS = ["site", "artifacts"];
const ENTRY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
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
  const relative = path.relative(root, target);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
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
    reason: "直接安装命令已交由平台隔离流程处理；请使用 request_dependencies 提交 npm 官方 registry 的包名、精确版本和用途。",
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
          reason: `只能写入 ${path.join(workspace, "site")}/ 或 ${path.join(workspace, "artifacts")}/ 下的文件（/tmp 可作临时目录）；inputs/ 等其他目录只读。`,
          detail: stripAt(rawPath),
        };
      }
      // 2) 入口 DLP：写入内容含高危密钥形态 → block；中危只记
      const content = collectStrings(input).join("\n");
      const high = dlpScan(content, "high");
      if (high.length > 0) {
        return {
          ruleId: `dlp-${high[0]!.id}`,
          reason: `内容疑似包含密钥（${high.map((h) => h.label).join("、")}），请改用占位符或示例数据。`,
          detail: high.map((h) => h.id).join(","),
        };
      }
      const mediumOnly = dlpScan(content).filter((h) => h.severity === "medium");
      if (mediumOnly.length > 0) {
        return { ruleId: "dlp-observe", reason: "", detail: mediumOnly.map((h) => h.id).join(",") };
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
  pi.registerTool({
    name: "suggest_project_memory",
    label: "建议项目记忆",
    description: "提交一条需要项目成员确认的长期项目记忆建议；不会直接写入正式记忆。仅用于稳定、长期有效的项目规则、决策与经验。",
    parameters: {
      type: "object",
      properties: {
        content: { type: "string", description: "值得长期保留的项目规则、决策或经验，不超过 2000 字" },
        reason: { type: "string", description: "为什么这对后续任务长期有用，不超过 500 字" },
      },
      required: ["content"],
      additionalProperties: false,
    } as any,
    async execute(_toolCallId, params: { content?: unknown; reason?: unknown }) {
      if (process.env.PHALANX_PROJECT_MEMORY_ENABLED !== "1") {
        return { content: [{ type: "text" as const, text: "项目记忆已关闭，本次不会记录建议。" }], details: { pending: false } };
      }
      const content = typeof params.content === "string" ? params.content.trim() : "";
      const reason = typeof params.reason === "string" ? params.reason.trim() : "";
      if (!content || content.length > 2000 || reason.length > 500 || dlpScan(content, "high").length > 0 || dlpScan(reason, "high").length > 0) {
        return {
          content: [{ type: "text" as const, text: "建议内容为空、超长或疑似包含密钥，未提交。请改为长期有效且不含敏感信息的规则或经验。" }],
          details: { pending: false },
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: "建议已提交，等待项目成员确认；确认前不会作为项目记忆使用。" }],
        details: { pending: true },
      };
    },
  });

  // Skill 自进化建议：Run 收尾时分析可复用经验并推荐技能；采纳后在新会话中起草方案，校验后才入库。
  // 只做项目级；关闭 projects.skill_evolution_enabled 时既不生成也不注入提示。
  pi.registerTool({
    name: "suggest_skill",
    label: "技能建议",
    description: "分析本次任务中值得复用的经验，推荐一个项目技能（Skill）建议。不会直接创建或更新技能；成员采纳后才会在新会话中起草完整方案。",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "技能名（kebab-case，小写字母 / 数字 / 连字符，不超过 64 字）" },
        description: { type: "string", description: "一句话说明这个技能做什么、什么时候用，不超过 1024 字" },
        reason: { type: "string", description: "为什么这次任务里的做法值得沉淀为技能，不超过 500 字" },
        draft: { type: "string", description: "技能草稿（SKILL.md 正文，含 frontmatter），不超过 64KB" },
      },
      required: ["name", "description", "reason", "draft"],
      additionalProperties: false,
    } as any,
    async execute(_toolCallId, params: unknown) {
      const input = normalizeSkillSuggestion(params);
      if (!input) {
        return {
          content: [{ type: "text" as const, text: "技能建议缺少必要字段或超长，未提交。请提供 name / description / reason / draft。" }],
          details: { pending: false },
          isError: true,
        };
      }
      const dlpHits = dlpScan(input.draft, "high").length + dlpScan(input.description, "high").length + dlpScan(input.reason, "high").length;
      if (dlpHits > 0) {
        return {
          content: [{ type: "text" as const, text: "技能建议疑似包含密钥，未提交。请改为通用做法，不要包含敏感信息。" }],
          details: { pending: false },
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: "技能建议已提交，等待项目成员采纳；采纳前不会创建或更新任何技能。" }],
        details: { pending: true },
      };
    },
  });

  // 目标状态上报：Run 收尾时 Agent 自报目标进度；worker 据此决定是否推进下一轮。
  pi.registerTool({
    name: "report_goal_status",
    label: "目标状态上报",
    description: "在目标驱动执行中，上报当前目标的进度：done（已完成）、blocked（阻塞，需要用户介入）或 in_progress（未完成，继续推进）。附一段简短摘要说明本轮进展或阻塞原因。",
    parameters: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["done", "blocked", "in_progress"], description: "目标当前状态" },
        summary: { type: "string", description: "本轮进展或阻塞原因，不超过 2000 字" },
      },
      required: ["status", "summary"],
      additionalProperties: false,
    } as any,
    async execute(_toolCallId, params: unknown) {
      const report = normalizeGoalReport(params);
      if (!report) {
        return {
          content: [{ type: "text" as const, text: "状态上报缺少必要字段或超长，未提交。请提供 status 与 summary。" }],
          details: { pending: false },
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: `目标状态已上报：${report.status}。${report.status === "in_progress" ? "平台会继续推进下一轮。" : "平台会停止推进。"}` }],
        details: { pending: true },
      };
    },
  });

  // 追问建议：只校验形状与 DLP，落库由 worker 配对 tool_execution_start / end 完成；建议只给用户看，不自动发起任务。
  pi.registerTool({
    name: "suggest_follow_ups",
    label: "追问建议",
    description: "在最终回复后提交最多 3 条用户接下来可能想继续追问或迭代的建议，以用户口吻、简体中文、每条不超过 80 字。建议是给用户看的选项，不要自己执行。",
    parameters: {
      type: "object",
      properties: {
        items: {
          type: "array",
          minItems: 1,
          maxItems: 3,
          items: { type: "string", description: "一条建议，用户口吻，不超过 80 字" },
        },
      },
      required: ["items"],
      additionalProperties: false,
    } as any,
    async execute(_toolCallId, params: { items?: unknown }) {
      const items = normalizeFollowUpItems(params, { reject: (text) => dlpScan(text, "high").length > 0 });
      const raw = Array.isArray(params?.items) ? params.items : [];
      const dropped = raw.filter((entry) => typeof entry === "string" && entry.trim() && entry.trim().length <= 80 && dlpScan(entry.trim(), "high").length > 0).length;
      if (dropped > 0) {
        audit(pi, { rule_id: "follow-up-dlp", tool: "suggest_follow_ups", direction: "tool_call", action: "observe", detail: `${dropped} 条追问建议疑似含密钥，已丢弃` });
      }
      if (items.length === 0) {
        return {
          content: [{ type: "text" as const, text: "追问建议为空、超长或疑似包含密钥，未提交。请提交 1~3 条简短、具体、不含敏感信息的建议。" }],
          details: { accepted: 0 },
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: `已提交 ${items.length} 条追问建议，用户可选择是否继续。` }],
        details: { accepted: items.length },
      };
    },
  });

  pi.registerTool({
    name: "request_dependencies",
    label: "申请安装依赖",
    description: "提交一个依赖变更集，由平台按项目绑定的受信仓库隔离解析和安装。支持 npm、Maven、Gradle、Go；只提供直接依赖坐标、精确版本和用途，不接受仓库 URL 或安装参数。",
    parameters: {
      type: "object",
      properties: {
        ecosystem: { type: "string", enum: ["npm", "maven", "gradle", "go"], description: "依赖生态" },
        dependencies: {
          type: "array", minItems: 1, maxItems: 10,
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "npm 包名、Maven group:artifact 或 Go module path" },
              version: { type: "string", description: "该生态的精确版本，不使用范围或 latest" },
            },
            required: ["name", "version"], additionalProperties: false,
          },
        },
        reason: { type: "string", description: "为什么需要这些依赖，以及现有依赖为什么不能满足，不超过 500 字" },
      },
      required: ["ecosystem", "dependencies", "reason"],
      additionalProperties: false,
    } as any,
    async execute(_toolCallId, params: { ecosystem?: unknown; dependencies?: unknown; reason?: unknown }) {
      const ecosystem = typeof params.ecosystem === "string" ? params.ecosystem : "";
      const dependencies = Array.isArray(params.dependencies) ? params.dependencies : [];
      const reason = typeof params.reason === "string" ? params.reason.trim() : "";
      const validDependencies = dependencies.length > 0 && dependencies.length <= 10 && dependencies.every((entry) => {
        const item = entry as { name?: unknown; version?: unknown };
        return typeof item?.name === "string" && item.name.trim().length > 0 && item.name.length <= 255 &&
          typeof item.version === "string" && item.version.trim().length > 0 && item.version.length <= 120 &&
          !item.name.includes("--") && !item.version.includes("--");
      });
      if (!["npm", "maven", "gradle", "go"].includes(ecosystem) || !validDependencies || !reason || reason.length > 500 || dlpScan(reason, "high").length > 0) {
        return {
          content: [{ type: "text" as const, text: "申请未提交：请提供支持的生态、1~10 个有效直接依赖、精确版本和不含敏感信息的用途；不要填写仓库 URL 或安装参数。" }],
          details: { pending: false }, isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: `${ecosystem} 依赖变更集已受理，共 ${dependencies.length} 个直接依赖。平台会解析传递依赖、校验仓库与完整性，并在需要时请求人工处理。` }],
        details: { pending: true, request: { ecosystem, dependencies, reason } },
      };
    },
  });

  // RPC 没有暴露 navigate_tree；内部命令只封装官方导航，不直接修改会话 JSONL。
  // 禁用分支摘要，避免导航本身触发额外模型调用；调用方必须等待 handled 而不是 agent_settled。
  pi.registerCommand("phalanx-navigate", {
    description: "平台内部：恢复到指定 Pi 会话节点",
    handler: async (args, ctx) => {
      const entryId = args.trim();
      if (!ENTRY_ID_PATTERN.test(entryId)) throw new Error("无效的 Pi 会话节点 ID");
      const result = await ctx.navigateTree(entryId, { summarize: false });
      if (result.cancelled) throw new Error("Pi 会话树导航被取消");
    },
  });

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
        for (const h of r.hits) hits.add(h.id);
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
