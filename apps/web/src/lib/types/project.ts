export type ProjectRole = "owner" | "editor" | "viewer";
/** admin 对任意项目拥有全部权限，但不是项目成员角色 */

export type ProjectAccessRole = ProjectRole | "admin";

export interface Project {
  id: string;
  ownerId: string;
  name: string;
  goal: string | null;
  status: "active" | "archived";
  currentPreviewRunId: string | null;
  archivedAt: string | null;
  memoryEnabled?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectWithRole extends Project {
  /** 当前用户在该项目中的有效角色（GET /api/projects 附带） */
  role: ProjectAccessRole;
  /** 含所有者的参与人数（GET /api/projects 附带） */
  memberCount: number;
}

export interface ProjectMember {
  userId: string;
  name: string;
  email: string;
  image?: string | null;
  role: ProjectRole;
  invitedBy: string | null;
  createdAt: string;
}

export interface PromptTemplate {
  id: string;
  projectId: string;
  name: string;
  prompt: string;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}
