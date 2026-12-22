import { and, eq } from "drizzle-orm";
import type { SessionUser } from "../auth";
import { db } from "../db";
import { projectMembers, projects, runs } from "@phalanx/db/schema";
import { HttpError } from "./errors";

export type ProjectRole = "owner" | "editor" | "viewer";
/** admin 对任意项目拥有全部权限，但不是成员表里的角色 */
export type EffectiveProjectRole = ProjectRole | "admin";

const ROLE_RANK: Record<ProjectRole, number> = { viewer: 1, editor: 2, owner: 3 };

export function roleAtLeast(role: EffectiveProjectRole | null, min: ProjectRole): boolean {
  if (!role) return false;
  return role === "admin" || ROLE_RANK[role] >= ROLE_RANK[min];
}

// owner_id 仍是主负责人（豁免成员表，避免老数据或刚建的项目短暂不可见），其余走 project_members
async function resolveRole(
  user: SessionUser,
  project: { id: string; ownerId: string },
): Promise<EffectiveProjectRole | null> {
  if (user.role === "admin") return "admin";
  if (project.ownerId === user.id) return "owner";
  const [member] = await db
    .select({ role: projectMembers.role })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, project.id), eq(projectMembers.userId, user.id)));
  return (member?.role as ProjectRole | undefined) ?? null;
}

/** 用户对项目的有效角色；项目不存在或不是成员返回 null（admin 恒为 admin） */
export async function getProjectRole(
  user: SessionUser,
  projectId: string,
): Promise<EffectiveProjectRole | null> {
  const [project] = await db
    .select({ id: projects.id, ownerId: projects.ownerId })
    .from(projects)
    .where(eq(projects.id, projectId));
  if (!project) return null;
  return resolveRole(user, project);
}

async function loadProjectAtLeast(user: SessionUser, projectId: string, min: ProjectRole) {
  const [project] = await db.select().from(projects).where(eq(projects.id, projectId));
  if (!project) throw new HttpError(404, "project_not_found", "项目不存在");
  const role = await resolveRole(user, project);
  if (!role) throw new HttpError(404, "project_not_found", "项目不存在");
  if (!roleAtLeast(role, min)) {
    throw new HttpError(
      403,
      "forbidden",
      min === "owner" ? "只有项目所有者可以执行此操作" : "只读成员无权执行此操作",
    );
  }
  return project;
}

/** 可读：任意成员（含 viewer）或管理员 */
export function loadVisibleProject(user: SessionUser, projectId: string) {
  return loadProjectAtLeast(user, projectId, "viewer");
}

/** 可写：上传/删除材料、发起/取消运行、切换当前版本等，需 editor 及以上 */
export function loadEditableProject(user: SessionUser, projectId: string) {
  return loadProjectAtLeast(user, projectId, "editor");
}

/** 可管理：成员增删改角色等，仅 owner（admin 例外） */
export function loadManageableProject(user: SessionUser, projectId: string) {
  return loadProjectAtLeast(user, projectId, "owner");
}

async function loadRunWithRole(user: SessionUser, runId: string) {
  const [row] = await db
    .select({ run: runs, projectId: projects.id, ownerId: projects.ownerId })
    .from(runs)
    .innerJoin(projects, eq(runs.projectId, projects.id))
    .where(eq(runs.id, runId));
  if (!row) throw new HttpError(404, "run_not_found", "运行不存在");
  const role = await resolveRole(user, { id: row.projectId, ownerId: row.ownerId });
  if (!role) throw new HttpError(404, "run_not_found", "运行不存在");
  return { run: row.run, role };
}

/** 可读：任意成员（含 viewer）或管理员 */
export async function loadVisibleRun(user: SessionUser, runId: string) {
  return (await loadRunWithRole(user, runId)).run;
}

/** 可写：取消运行等，需 editor 及以上 */
export async function loadEditableRun(user: SessionUser, runId: string) {
  const { run, role } = await loadRunWithRole(user, runId);
  if (!roleAtLeast(role, "editor")) {
    throw new HttpError(403, "forbidden", "只读成员无权执行此操作");
  }
  return run;
}
