/** 运行历史保留策略的纯常量与判定。 */
import type { RunEventKind } from "@phalanx/shared";

export const RUN_DETAIL_EVENT_RETENTION_DAYS = 30;
export const RUN_SESSION_ENTRY_RETENTION_DAYS = 30;
export const RUN_ARTIFACT_RETENTION_DAYS = 90;
export const SHARE_RETENTION_GRACE_DAYS = 30;
export const RETENTION_BATCH_SIZE = 200;
export const RETENTION_RUN_BATCH_SIZE = 50;
export const RETENTION_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const RETENTION_RETRY_MS = 10 * 60 * 1000;

/** 只清理高频过程明细；message / status / usage / error / compaction 等必须保留。 */
export const DETAIL_EVENT_KINDS: readonly RunEventKind[] = ["text_delta", "thinking_delta", "tool_activity"];

export function isDetailEventKind(kind: string): boolean {
  return (DETAIL_EVENT_KINDS as readonly string[]).includes(kind);
}
