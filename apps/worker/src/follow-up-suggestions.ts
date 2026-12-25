/** 追问建议的纯校验（worker 侧）：形状规则与守卫共用同一份 follow-up-rules，这里再加 DLP。不 import db / paths。 */
import { dlpScan } from "../../../runner/resources/extensions/dlp-rules";
import { FOLLOW_UP_MAX_CHARS, FOLLOW_UP_MAX_ITEMS, normalizeFollowUpItems, type FollowUpItem } from "../../../runner/resources/extensions/follow-up-rules";

export { FOLLOW_UP_MAX_CHARS, FOLLOW_UP_MAX_ITEMS, normalizeFollowUpItems, type FollowUpItem };

/** 高危密钥条目一律丢弃（与守卫同一口径） */
export const hasHighRiskSecret = (text: string): boolean => dlpScan(text, "high").length > 0;

/** 守卫已经过滤过一遍；worker 落库前再过一次（纵深防御）：先丢弃含密钥的条目，再截断到 3 条。 */
export function sanitizeFollowUpItems(input: unknown): FollowUpItem[] {
  return normalizeFollowUpItems(input, { reject: hasHighRiskSecret });
}
