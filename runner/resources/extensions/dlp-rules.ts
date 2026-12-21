/**
 * 敏感信息（DLP）规则的唯一来源。
 *
 * 三个消费方：
 *   - runner/resources/extensions/phalanx-guard.ts（pi 容器内，jiti 运行时编译）：写入内容拦截、工具输出脱敏
 *   - apps/worker/src/convert.ts：markitdown 转出的材料脱敏后再给模型
 *   - apps/api/src/routes/runs.ts：提示词含高危密钥时拒绝入队
 *
 * 约束：纯 RegExp，不 import 任何 Node / 浏览器 API——守卫在容器里只能依赖这类文件。
 * 规则来自 Mobius packages/agent-core/src/mobius_agent_core/sensitive.py（与 gitleaks 检测类别对齐）。
 */

export type DlpSeverity = "high" | "medium";

export interface DlpRule {
  id: string;
  /** 给用户看的中文名 */
  label: string;
  severity: DlpSeverity;
  /** 单次匹配用（test）；始终不带 g，避免 lastIndex 状态 */
  re: RegExp;
  /** 全量替换用（replace） */
  reAll: RegExp;
}

export interface DlpHit {
  id: string;
  label: string;
  severity: DlpSeverity;
  count: number;
}

function rule(id: string, label: string, source: string, flags = "", severity: DlpSeverity = "high"): DlpRule {
  return { id, label, severity, re: new RegExp(source, flags), reAll: new RegExp(source, `${flags}g`) };
}

export const DLP_RULES: DlpRule[] = [
  rule("openai-key", "OpenAI 风格 API 密钥", "sk-[A-Za-z0-9][A-Za-z0-9-]{19,}"),
  rule("aws-access-key", "AWS Access Key", "AKIA[0-9A-Z]{16}"),
  rule("github-token", "GitHub Token", "gh[pousr]_[A-Za-z0-9]{36,}"),
  rule("private-key", "私钥内容", "-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----"),
  rule("db-conn-string", "带凭证的数据库连接串", "(?:postgres(?:ql)?|mysql|mongodb(?:\\+srv)?|redis|amqp)://[^\\s:@/]+:[^\\s@/]+@"),
  rule("jwt-token", "JWT Token", "eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{5,}"),
  // medium：代码里的明文赋值、Bearer 头。守卫对写入内容只记不拦；材料与工具输出照常脱敏
  rule("password-assign", "明文密码/密钥赋值", "(?:password|passwd|secret|api_key|apikey|access_token)\\s*[:=]\\s*[\"'][^\"']{8,}[\"']", "i", "medium"),
  rule("bearer-token", "Bearer 凭证", "Bearer\\s+[A-Za-z0-9_\\-.=]{20,}", "", "medium"),
];

/** 哪些规则命上了（按规则计数）；minSeverity=high 只看高危 */
export function dlpScan(text: string, minSeverity: DlpSeverity = "medium"): DlpHit[] {
  const hits: DlpHit[] = [];
  for (const r of DLP_RULES) {
    if (minSeverity === "high" && r.severity !== "high") continue;
    const count = (text.match(r.reAll) ?? []).length;
    if (count > 0) hits.push({ id: r.id, label: r.label, severity: r.severity, count });
  }
  return hits;
}

/** 把命中的片段替换成 [REDACTED:<rule>]，返回脱敏文本与命中明细 */
export function dlpRedact(text: string): { text: string; hits: DlpHit[] } {
  let out = text;
  const hits: DlpHit[] = [];
  for (const r of DLP_RULES) {
    let count = 0;
    out = out.replace(r.reAll, () => {
      count += 1;
      return `[REDACTED:${r.id}]`;
    });
    if (count > 0) hits.push({ id: r.id, label: r.label, severity: r.severity, count });
  }
  return { text: out, hits };
}
