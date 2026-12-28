import { and, asc, eq, ilike, ne, notInArray, or } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { projectMembers, users } from "@phalanx/db/schema";
import { requireUser } from "../auth";
import { db } from "../db";
import { loadManageableProject, loadVisibleProject } from "../lib/access";
import { HttpError, pgErrorCode } from "../lib/errors";

const addBody = z.object({
  email: z.email(),
  role: z.enum(["editor", "viewer"]).default("editor"),
});

const patchBody = z.object({
  role: z.enum(["editor", "viewer"]),
});

export async function memberRoutes(app: FastifyInstance) {
  // 成员列表：任意成员可见（含 viewer）
  app.get("/projects/:id/members", async (req) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    await loadVisibleProject(user, projectId);
    const rows = await db
      .select({
        userId: users.id,
        name: users.name,
        email: users.email,
        image: users.image,
        role: projectMembers.role,
        invitedBy: projectMembers.invitedBy,
        createdAt: projectMembers.createdAt,
      })
      .from(projectMembers)
      .innerJoin(users, eq(users.id, projectMembers.userId))
      .where(eq(projectMembers.projectId, projectId))
      .orderBy(asc(projectMembers.createdAt));
    return { members: rows };
  });

  // 成员候选：仅项目所有者可搜索；只返回正常账号，排除已在项目里的成员，最多 10 条。
  // 姓名与邮箱片段均可；% / _ 按字面量处理，不作为通配符注入。
  app.get("/projects/:id/member-candidates", async (req) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    await loadManageableProject(user, projectId);
    const { q } = z.object({ q: z.string().trim().max(80).default("") }).parse(req.query ?? {});
    if (!q) return { users: [] };
    const existing = await db
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .where(eq(projectMembers.projectId, projectId));
    const excluded = existing.map((row) => row.userId);
    const escaped = q.replace(/[\\%_]/g, "\\$&");
    const pattern = `%${escaped}%`;
    const rows = await db
      .select({ id: users.id, name: users.name, email: users.email, image: users.image })
      .from(users)
      .where(and(
        eq(users.status, "active"),
        or(ilike(users.name, pattern), ilike(users.email, pattern)),
        excluded.length > 0 ? notInArray(users.id, excluded) : undefined,
      ))
      .orderBy(asc(users.name), asc(users.email))
      .limit(10);
    return { users: rows };
  });

  // 按已注册邮箱添加成员（仅 owner / admin）
  app.post("/projects/:id/members", async (req, reply) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    await loadManageableProject(user, projectId);
    const body = addBody.parse(req.body);
    const email = body.email.toLowerCase();

    const [target] = await db
      .select({ id: users.id, status: users.status })
      .from(users)
      .where(eq(users.email, email));
    if (!target) {
      throw new HttpError(404, "user_not_found", "未找到该邮箱对应的用户，请对方先注册");
    }
    if (target.status !== "active") {
      throw new HttpError(400, "user_disabled", "该用户已被禁用，无法添加");
    }

    try {
      const [member] = await db
        .insert(projectMembers)
        .values({ projectId, userId: target.id, role: body.role, invitedBy: user.id })
        .returning();
      reply.code(201);
      return { member };
    } catch (err) {
      if (pgErrorCode(err) === "23505") {
        throw new HttpError(409, "already_member", "该用户已是项目成员");
      }
      throw err;
    }
  });

  // 修改成员角色（仅 owner / admin；所有者不可被改）
  app.patch("/projects/:id/members/:userId", async (req) => {
    const user = await requireUser(req);
    const params = req.params as { id: string; userId: string };
    const projectId = z.uuid().parse(params.id);
    await loadManageableProject(user, projectId);
    const { role } = patchBody.parse(req.body);

    const [existing] = await db
      .select({ role: projectMembers.role })
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, params.userId)));
    if (!existing) throw new HttpError(404, "member_not_found", "成员不存在");
    if (existing.role === "owner") {
      throw new HttpError(409, "cannot_modify_owner", "不能修改项目所有者的角色");
    }
    const [member] = await db
      .update(projectMembers)
      .set({ role })
      .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, params.userId)))
      .returning();
    return { member };
  });

  // 移除成员（仅 owner / admin；所有者不可被移除）
  app.delete("/projects/:id/members/:userId", async (req) => {
    const user = await requireUser(req);
    const params = req.params as { id: string; userId: string };
    const projectId = z.uuid().parse(params.id);
    await loadManageableProject(user, projectId);

    const [removed] = await db
      .delete(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, projectId),
          eq(projectMembers.userId, params.userId),
          ne(projectMembers.role, "owner"),
        ),
      )
      .returning({ userId: projectMembers.userId });
    if (removed) return { ok: true };

    const [existing] = await db
      .select({ role: projectMembers.role })
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, params.userId)));
    if (!existing) throw new HttpError(404, "member_not_found", "成员不存在");
    throw new HttpError(409, "cannot_remove_owner", "不能移除项目所有者");
  });
}
