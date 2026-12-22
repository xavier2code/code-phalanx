import type { CompactionPayload } from "./types";

/**
 * 上下文压缩（compaction）面向用户的文案。
 * 与 worker 的 CompactionPayload 同源，前端运行过程面板与集成测试共用，
 * 保证「用户看到的解释」和「事件的实际语义」不会漂移。
 * 原则：不用「压缩上下文」这类术语，说明发生了什么、对后续迭代意味着什么。
 */

const START_LABELS: Record<NonNullable<CompactionPayload["reason"]>, string> = {
  threshold: "对话比较长了，正在把早期内容整理成摘要，请稍候…",
  overflow: "内容超出了模型一次能读的长度，正在整理成摘要后继续…",
  manual: "正在把早期对话整理成摘要…",
};
const START_FALLBACK = "正在整理较早的对话内容…";

/** 压缩开始时的提示 */
export function compactionStartLabel(reason?: CompactionPayload["reason"]): string {
  return (reason && START_LABELS[reason]) || START_FALLBACK;
}

/**
 * 压缩结束后的说明；中止（用户取消 / 被打断）时返回 null，不展示。
 * 成功时带上前后规模，让用户知道「早期细节被概括了」这件事有多大幅度。
 */
export function compactionEndLabel(payload: CompactionPayload): string | null {
  if (payload.state !== "end") return null;
  if (payload.errorMessage) return `整理早期对话失败：${payload.errorMessage}`;
  if (payload.aborted) return null;
  const before = typeof payload.tokensBefore === "number" ? payload.tokensBefore : null;
  const after = typeof payload.estimatedTokensAfter === "number" ? payload.estimatedTokensAfter : null;
  return before !== null && after !== null
    ? `对话较长，已把早期内容整理成摘要（约 ${before.toLocaleString("zh-CN")} → ${after.toLocaleString("zh-CN")} tokens），继续生成`
    : "对话较长，已把早期内容整理成摘要，继续生成";
}

/** 运行记录列表里「整理过历史」标签的悬停说明 */
export const COMPACTED_BADGE_REASON =
  "本轮生成时对话较长，平台已把早期内容整理成摘要后再继续；之后的迭代会基于摘要，较早的细节可能被概括";
