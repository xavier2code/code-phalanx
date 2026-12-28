export interface ProjectShare {
  id: string;
  projectId: string;
  runId: string;
  url: string;
  hasPassword: boolean;
  expiresAt: string;
  revokedAt: string | null;
  visitCount: number;
  lastVisitedAt: string | null;
  createdAt: string;
  status: "active" | "expired" | "revoked";
}

export interface ShareVisitDay {
  day: string;
  visits: number;
}
