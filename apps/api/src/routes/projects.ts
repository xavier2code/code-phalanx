import { and, desc, eq, getTableColumns, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { LIMITS } from "@phalanx/shared";
import { dependencyRepositories, projectDependencyRepositories, projectMembers, projects } from "@phalanx/db/schema";
import { requireUser } from "../auth";
import { db } from "../db";
import {
  getProjectRole,
  loadEditableProject,
  loadManageableProject,
  loadVisibleProject,
} from "../lib/access";

const createBody = z.object({
  name: z.string().trim().min(1).max(LIMITS.maxNameChars),
  goal: z.string().trim().max(LIMITS.maxGoalChars).optional(),
});

const patchBody = z.object({
  name: z.string().trim().min(1).max(LIMITS.maxNameChars).optional(),
  goal: z.string().trim().max(LIMITS.maxGoalChars).nullable().optional(),
  status: z.enum(["active", "archived"]).optional(),
});

export async function projectRoutes(app: FastifyInstance) {
  // 自己拥有的 + 被添加为成员的（含角色，前端据此隐藏无权操作）
  app.get("/projects", async (req) => {
    const user = await requireUser(req);
    const rows = await db
      .select({
        ...getTableColumns(projects),
        role: projectMembers.role,
        memberCount: sql<number>`(select count(*)::int from project_members pm where pm.project_id = ${projects.id})`,
      })
      .from(projects)
      .innerJoin(projectMembers, eq(projectMembers.projectId, projects.id))
      .where(eq(projectMembers.userId, user.id))
      .orderBy(desc(projects.updatedAt));
    return { projects: rows };
  });

  app.post("/projects", async (req, reply) => {
    const user = await requireUser(req);
    const body = createBody.parse(req.body);
    const project = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(projects)
        .values({ ownerId: user.id, name: body.name, goal: body.goal ?? null })
        .returning();
      await tx
        .insert(projectMembers)
        .values({ projectId: created.id, userId: user.id, role: "owner" });
      const publicRepositories = await tx.select({ id: dependencyRepositories.id }).from(dependencyRepositories).where(and(eq(dependencyRepositories.repositoryKind, "public"), eq(dependencyRepositories.enabled, true)));
      if (publicRepositories.length > 0) {
        await tx.insert(projectDependencyRepositories).values(publicRepositories.map(({ id }) => ({ projectId: created.id, repositoryId: id, createdBy: user.id })));
      }
      return created;
    });
    reply.code(201);
    return { project };
  });

  app.get("/projects/:id", async (req) => {
    const user = await requireUser(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const project = await loadVisibleProject(user, id);
    const role = await getProjectRole(user, id);
    return { project, role };
  });

  app.patch("/projects/:id", async (req) => {
    const user = await requireUser(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const body = patchBody.parse(req.body);
    // 归档/恢复仅 owner；改名、改目标 editor 及以上即可
    if (body.status !== undefined) {
      await loadManageableProject(user, id);
    } else {
      await loadEditableProject(user, id);
    }

    const now = new Date();
    const [project] = await db
      .update(projects)
      .set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.goal !== undefined ? { goal: body.goal } : {}),
        ...(body.status !== undefined
          ? { status: body.status, archivedAt: body.status === "archived" ? now : null }
          : {}),
        updatedAt: now,
      })
      .where(eq(projects.id, id))
      .returning();
    return { project };
  });
}
