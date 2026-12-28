export interface ProjectMemory {
  id: string;
  projectId: string;
  content: string;
  source: "manual" | "agent";
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectMemorySuggestion {
  id: string;
  projectId: string;
  runId: string | null;
  content: string;
  reason: string | null;
  status: "pending" | "accepted" | "rejected";
  createdAt: string;
}

export interface PersonalMemory {
  id: string;
  userId: string;
  content: string;
  /** private = 只在自己的项目使用；shared = 用于所有项目（可能被团队成员看到） */
  scope: "private" | "shared";
  createdAt: string;
  updatedAt: string;
}
