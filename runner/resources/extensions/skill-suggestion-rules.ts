/** Skill 自进化建议的纯校验：守卫（容器内由 pi 的 jiti 编译）与 worker 共用同一份规则。
 * 不 import 任何 Node / 浏览器 API；DLP 过滤由两侧各自用 dlpScan 做（这里只管形状与名称）。
 */

export const SKILL_SUGGESTION_MAX_REASON_CHARS = 500;
export const SKILL_SUGGESTION_MAX_DRAFT_CHARS = 64 * 1024;
export const SKILL_SUGGESTION_EXPIRE_DAYS = 30;

export interface SkillSuggestionInput {
  name: string;
  description: string;
  reason: string;
  draft: string;
}

/**
 * 规范化建议入参：名称合法性由调用方用 isValidSkillName 再校验（这里只做形状与长度）。
 * 任何一项不合法返回 null。
 */
export function normalizeSkillSuggestion(input: unknown): SkillSuggestionInput | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const description = typeof raw.description === "string" ? raw.description.trim() : "";
  const reason = typeof raw.reason === "string" ? raw.reason.trim() : "";
  const draft = typeof raw.draft === "string" ? raw.draft.trim() : "";
  if (!name || !description || !reason || !draft) return null;
  if (name.length > 64 || description.length > 1024) return null;
  if (reason.length > SKILL_SUGGESTION_MAX_REASON_CHARS) return null;
  if (draft.length > SKILL_SUGGESTION_MAX_DRAFT_CHARS) return null;
  return { name, description, reason, draft };
}
