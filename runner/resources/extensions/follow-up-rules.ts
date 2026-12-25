/**
 * 追问建议的纯校验：守卫（容器内由 pi 的 jiti 编译）与 worker 共用同一份规则。
 * 不 import 任何 Node / 浏览器 API；DLP 由两侧各自用 dlpScan 以 reject 回调传入（这里只管形状与顺序）。
 */

export const FOLLOW_UP_MAX_ITEMS = 3;
export const FOLLOW_UP_MAX_CHARS = 80;

export interface FollowUpItem {
  idx: number;
  text: string;
}

export interface NormalizeFollowUpOptions {
  /** 对去空白后的每条做额外拒绝（如 DLP）；被拒绝的条目先丢弃，再截断到上限 */
  reject?: (text: string) => boolean;
}

/**
 * 把工具入参规范化为建议列表：只要字符串、去首尾空白、丢弃空串 / 超长 / 被 reject 的条目、按原文去重，
 * 然后最多 3 条、重新编号。先过滤再截断，模型多给的合法条目可以补上被丢弃的名额。
 * 入参不是对象或 items 不是数组时返回空数组。
 */
export function normalizeFollowUpItems(input: unknown, options: NormalizeFollowUpOptions = {}): FollowUpItem[] {
  if (!input || typeof input !== "object") return [];
  const raw = (input as { items?: unknown }).items;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const text = entry.trim();
    if (!text || text.length > FOLLOW_UP_MAX_CHARS || seen.has(text)) continue;
    if (options.reject?.(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= FOLLOW_UP_MAX_ITEMS) break;
  }
  return out.map((text, idx) => ({ idx, text }));
}
