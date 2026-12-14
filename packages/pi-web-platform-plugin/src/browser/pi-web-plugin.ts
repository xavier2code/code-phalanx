import type { LauncherAuthState, TaskStatus } from "@pi-platform/protocol";

export interface PlatformTaskSummary {
  taskId: string;
  title: string;
  specVersion: string;
  status: TaskStatus;
  previewUrl?: string;
}

export interface PlatformBrowserPluginState {
  authState: LauncherAuthState;
  lockReason?: string;
  activeTask?: PlatformTaskSummary;
}

/**
 * Browser entry skeleton for PI WEB Plugin API v5.
 * Renders platform workspace panels (task card, spec diff card, one-click preview trigger)
 * and displays lock overlay when server plugin broadcasts AUTH_LOCKED.
 */
export const PI_PLATFORM_PLUGIN_ID = "pi-platform" as const;

export function createInitialBrowserState(): PlatformBrowserPluginState {
  return { authState: "READY" };
}
