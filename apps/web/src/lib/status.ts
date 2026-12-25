import type { Invite } from "./types";

export type StatusTone =
  | "default"
  | "secondary"
  | "destructive"
  | "outline"
  | "success"
  | "warning"
  | "info";

export interface StatusMeta {
  label: string;
  variant: StatusTone;
}

/** 运行状态 → Badge variant 的唯一权威映射（RunStream 的中间态 aborted/settled 也在内）。 */
export const RUN_STATUS_META: Record<string, StatusMeta> = {
  queued: { label: "排队中", variant: "secondary" },
  preparing: { label: "准备中", variant: "info" },
  running: { label: "生成中", variant: "info" },
  publishing: { label: "正在发布", variant: "info" },
  waiting_approval: { label: "等待依赖确认", variant: "warning" },
  succeeded: { label: "已完成", variant: "success" },
  failed: { label: "失败", variant: "destructive" },
  canceled: { label: "已取消", variant: "outline" },
  timed_out: { label: "超时", variant: "destructive" },
  aborted: { label: "已中止", variant: "destructive" },
  settled: { label: "生成结束", variant: "secondary" },
};

export function runStatusMeta(status: string): StatusMeta {
  return RUN_STATUS_META[status] ?? { label: status, variant: "secondary" };
}

export const RUN_STEPS = ["准备", "生成", "发布"] as const;

export type StepState = "pending" | "active" | "done" | "error";

/** 状态事件把运行推进到的最远步骤下标（失败/取消时据此定位停在哪一步） */
export function runStatusStep(status: string): number | null {
  switch (status) {
    case "preparing":
      return 0;
    case "running":
    case "waiting_approval":
    case "settled":
    case "aborted":
      return 1;
    case "publishing":
    case "succeeded":
      return 2;
    default:
      return null;
  }
}

/** 当前状态 + 已到达的最远步骤 → 分步进度条（RUN_STEPS）的位置与状态 */
export function runProgress(
  status: string,
  reachedStep: number,
): { current: number; state: StepState } {
  const reached = Math.min(Math.max(reachedStep, 0), RUN_STEPS.length - 1);
  switch (status) {
    case "preparing":
      return { current: 0, state: "active" };
    case "running":
    case "waiting_approval":
    case "settled":
      return { current: 1, state: "active" };
    case "aborted":
      return { current: 1, state: "error" };
    case "publishing":
      return { current: 2, state: "active" };
    case "succeeded":
      return { current: 2, state: "done" };
    case "failed":
    case "timed_out":
      return { current: reached, state: "error" };
    case "canceled":
      return { current: reached, state: "pending" };
    default:
      return { current: 0, state: "pending" };
  }
}

export const MATERIAL_STATUS_META: Record<string, StatusMeta> = {
  pending: { label: "解析中", variant: "info" },
  converting: { label: "解析中", variant: "info" },
  ready: { label: "已解析", variant: "success" },
  failed: { label: "解析失败", variant: "destructive" },
};

export function materialStatusMeta(status: string): StatusMeta {
  return MATERIAL_STATUS_META[status] ?? { label: status, variant: "secondary" };
}

export const PROJECT_ROLE_META: Record<string, StatusMeta> = {
  owner: { label: "所有者", variant: "default" },
  editor: { label: "可编辑", variant: "secondary" },
  viewer: { label: "只读", variant: "outline" },
  admin: { label: "管理员", variant: "info" },
};

export function projectRoleMeta(role: string): StatusMeta {
  return PROJECT_ROLE_META[role] ?? { label: role, variant: "secondary" };
}

export interface InviteState extends StatusMeta {
  key: "active" | "used" | "revoked" | "expired";
}

export function inviteState(
  invite: Pick<Invite, "usedAt" | "revokedAt" | "expiresAt">,
): InviteState {
  if (invite.usedAt) return { key: "used", label: "已使用", variant: "secondary" };
  if (invite.revokedAt) return { key: "revoked", label: "已撤销", variant: "destructive" };
  if (new Date(invite.expiresAt) <= new Date()) {
    return { key: "expired", label: "已过期", variant: "warning" };
  }
  return { key: "active", label: "有效", variant: "success" };
}
