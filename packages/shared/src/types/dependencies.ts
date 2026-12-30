import type { DependencyEcosystem, DependencyRepositoryKind, DependencyTrustMode } from "../dependency";

export type DependencyRequestStatus =
  | "pending_repository_approval"
  | "pending_approval"
  | "resolving"
  | "approved"
  | "denied"
  | "installing"
  | "succeeded"
  | "failed";

export type DependencyDecision = "deny" | "allow" | "allow_whitelist";

export interface DependencyMirror {
  id: string;
  name: string;
  sourceUrl: string;
  mirrorUrl: string;
  enabled: boolean;
  note: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DependencyRepository {
  id: string;
  ecosystem: DependencyEcosystem;
  name: string;
  url: string;
  repositoryKind: DependencyRepositoryKind;
  trustMode: DependencyTrustMode;
  namespaceRules: string[];
  artifactHosts: string[];
  networkCidrs: string[];
  allowSnapshots: boolean;
  enabled: boolean;
  note: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  credential?: { authType: "basic" | "bearer"; username: string | null; hasCaBundle: boolean } | null;
}

export interface DependencyRequest {
  id: string;
  projectId: string;
  conversationId: string;
  runId: string;
  toolCallId: string;
  name: string;
  version: string;
  ecosystem: DependencyEcosystem;
  dependencies: Array<{ name: string; version: string; dependencyUrl: string; downloadUrl: string }>;
  repositories: Array<Record<string, unknown>>;
  candidateRepositories: Array<Record<string, unknown>>;
  resolvedArtifacts: Array<Record<string, unknown>>;
  riskFlags: string[];
  lockDiff: Record<string, unknown>;
  stagingReady: boolean;
  reason: string;
  status: DependencyRequestStatus;
  decision: DependencyDecision | null;
  decidedBy: string | null;
  decidedAt: string | null;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
