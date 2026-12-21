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

export const MATERIAL_STATUS_META: Record<string, StatusMeta> = {
  pending: { label: "解析中", variant: "info" },
  converting: { label: "解析中", variant: "info" },
  ready: { label: "已解析", variant: "success" },
  failed: { label: "解析失败", variant: "destructive" },
};

export function materialStatusMeta(status: string): StatusMeta {
  return MATERIAL_STATUS_META[status] ?? { label: status, variant: "secondary" };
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
