import { desc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { LIMITS } from "@phalanx/shared";
import { projects } from "@phalanx/db/schema";
import { requireUser } from "../auth";
import { db } from "../db";
import { loadVisibleProject } from "../lib/access";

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
  app.get("/projects", async (req) => {
    const user = await requireUser(req);
    const rows = await db
      .select()
      .from(projects)
      .where(eq(projects.ownerId, user.id))
      .orderBy(desc(projects.updatedAt));
    return { projects: rows };
  });

  app.post("/projects", async (req, reply) => {
    const user = await requireUser(req);
    const body = createBody.parse(req.body);
    const [project] = await db
      .insert(projects)
      .values({ ownerId: user.id, name: body.name, goal: body.goal ?? null })
      .returning();
    reply.code(201);
    return { project };
  });

  app.get("/projects/:id", async (req) => {
    const user = await requireUser(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const project = await loadVisibleProject(user, id);
    return { project };
  });

  app.patch("/projects/:id", async (req) => {
    const user = await requireUser(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const body = patchBody.parse(req.body);
    await loadVisibleProject(user, id);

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
