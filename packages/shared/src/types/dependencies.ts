export type DependencyRequestStatus =
  | "pending_approval"
  | "resolving"
  | "approved"
  | "denied"
  | "installing"
  | "succeeded"
  | "failed";

export type DependencyDecision = "deny" | "allow";

export type DependencyEcosystem = "npm" | "maven" | "gradle" | "go";

export type DependencyTrustMode = "source_only" | "allow_all" | "namespace_only";

export interface DependencyRepository {
  id: string;
  ecosystem: DependencyEcosystem;
  name: string;
  baseUrl: string;
  repositoryKind: string;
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
  dependencies: Array<{ name: string; version: string }>;
  repositories: Array<Record<string, unknown>>;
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
