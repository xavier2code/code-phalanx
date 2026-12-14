export type ErrorCode =
  | "TOKEN_EXPIRED"
  | "TOKEN_REVOKED"
  | "DEVICE_DISABLED"
  | "PROJECT_ACCESS_REVOKED"
  | "TICKET_INVALID"
  | "BROKER_UNAUTHORIZED"
  | "AUTH_OFFLINE"
  | "SYNC_LEASE_LOST"
  | "SYNC_PENDING"
  | "VERSION_CONFLICT"
  | "SENSITIVE_DATA_BLOCKED"
  | "AC_NOT_STRUCTURED"
  | "PREVIEW_QUOTA_EXCEEDED"
  | "GITEA_BRANCH_NOT_FOUND";

export interface APIError {
  code: ErrorCode;
  message: string;
}

export type RequirementStatus =
  | "draft"
  | "in_review"
  | "approved"
  | "in_iteration"
  | "accepted"
  | "archived";

export type ChangeRequestStatus =
  | "pending_analysis"
  | "pending_tech_lead_review"
  | "approved"
  | "deferred"
  | "rejected";

export type TaskStatus =
  | "ready"
  | "claimed"
  | "in_progress"
  | "spec_changed"
  | "in_review"
  | "merged"
  | "deployed";

export type LauncherAuthState =
  | "INIT"
  | "UNAUTHENTICATED"
  | "AUTHENTICATING"
  | "READY"
  | "OFFLINE_DEGRADED"
  | "REVOKED_LOCKING";

export type ControlWSEventType =
  | "SESSION_REVOKED"
  | "PROJECT_ACCESS_REVOKED"
  | "SESSION_LEASE_LOST"
  | "TASK_ASSIGNED"
  | "SPEC_UPDATED"
  | "PREVIEW_READY"
  | "PREVIEW_FAILED"
  | "TASK_PR_UPDATED"
  | "FORCE_UPDATE";

export interface ControlWSEvent<T = unknown> {
  type: ControlWSEventType;
  timestamp: string;
  payload?: T;
}

export const REQUIREMENT_TRANSITIONS: Record<RequirementStatus, readonly RequirementStatus[]> = {
  draft: ["in_review"],
  in_review: ["draft", "approved"],
  approved: ["in_iteration"],
  in_iteration: ["accepted"],
  accepted: ["archived"],
  archived: [],
};

export function canTransitionRequirement(
  from: RequirementStatus,
  to: RequirementStatus,
): boolean {
  return REQUIREMENT_TRANSITIONS[from].includes(to);
}
