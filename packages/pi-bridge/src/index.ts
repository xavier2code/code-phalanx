import type { LauncherAuthState } from "@pi-platform/protocol";
import { isPathBlocked, redactText } from "@pi-platform/redaction";

export interface BrokerClientConfig {
  socketPath: string;
  pluginSecret: string;
}

export interface SyncEnvelope {
  clientOpId: string;
  sessionId: string;
  seq: number;
  payload: string;
}

/**
 * Layer 2 platform bridge entry (pi-agent Extension + MCP).
 * Communicates exclusively through Layer 1 Local Auth Broker; never holds platform tokens.
 */
export function prepareRedactedSyncEnvelope(env: SyncEnvelope): {
  envelope: SyncEnvelope;
  redactedCount: number;
} {
  const res = redactText(env.payload);
  return {
    envelope: { ...env, payload: res.text },
    redactedCount: res.redactedCount,
  };
}

export function canUploadLocalAsset(localPath: string): boolean {
  return !isPathBlocked(localPath);
}

export function isAuthStateOperational(state: LauncherAuthState): boolean {
  return state === "READY";
}
