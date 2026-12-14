import type { ControlWSEvent, LauncherAuthState } from "@pi-platform/protocol";

export interface SessionTarget {
  projectId: string;
  workspaceId: string;
  sessionId: string;
}

export interface SessionLifecycleV2Like {
  abort(target: SessionTarget, options?: { signal?: AbortSignal }): Promise<void>;
}

export interface ActiveSessionDescriptor extends SessionTarget {
  runtime: "not-hosted" | "idle" | "busy";
}

export interface PlatformLockState {
  authState: LauncherAuthState;
  reason?: string;
}

/**
 * Server entry skeleton for PI WEB Plugin API v5 (runs inside pi-web-sessiond).
 *
 * Connects as a client to Layer 1 Local Auth Broker using PLUGIN_SECRET:
 *  - On control.lock (SESSION_REVOKED), invokes official
 *    PI_WEB_HOST_SESSION_LIFECYCLE_V2_CAPABILITY.abort() on all busy sessions
 *    (interrupts active turns without touching local disk files)
 *  - Broadcasts AUTH_LOCKED to paired browser plugin via v5 peer channel
 */
export async function handleRevocationLock(
  event: ControlWSEvent<{ reason?: string }>,
  busySessions: readonly ActiveSessionDescriptor[],
  lifecycle: SessionLifecycleV2Like,
  broadcastToBrowsers: (state: PlatformLockState) => void,
  timeoutMs = 5000,
): Promise<{ aborted: number; failed: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let aborted = 0;
  let failed = 0;

  try {
    const targets = busySessions.filter((s) => s.runtime === "busy");
    const results = await Promise.allSettled(
      targets.map((target) =>
        lifecycle.abort(
          {
            projectId: target.projectId,
            workspaceId: target.workspaceId,
            sessionId: target.sessionId,
          },
          { signal: controller.signal },
        ),
      ),
    );
    for (const r of results) {
      if (r.status === "fulfilled") aborted += 1;
      else failed += 1;
    }
  } finally {
    clearTimeout(timer);
    broadcastToBrowsers({
      authState: "REVOKED_LOCKING",
      reason: event.payload?.reason ?? "SESSION_REVOKED",
    });
  }

  return { aborted, failed };
}
