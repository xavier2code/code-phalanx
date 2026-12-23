import { and, desc, eq, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { projectMemories, projectMemorySuggestions, projects } from "@phalanx/db/schema";
import { requireUser, type SessionUser } from "../auth";
import { db } from "../db";
import { loadEditableProject, loadVisibleProject } from "../lib/access";
import { HttpError } from "../lib/errors";
import { dlpScan } from "../../../../runner/resources/extensions/dlp-rules";

const contentSchema = z.string().trim().min(1).max(2000);
const createBody = z.object({ content: contentSchema });
const patchBody = z.object({ content: contentSchema });
const acceptBody = z.object({ content: contentSchema.optional() });

async function editable(user: SessionUser, projectId: string) {
  const project = await loadEditableProject(user, projectId);
  if (project.status === "archived") throw new HttpError(409, "project_archived", "项目已归档，恢复后才能修改记忆");
  return project;
}

async function editableEnabled(user: SessionUser, projectId: string) {
  const project = await editable(user, projectId);
  if (!project.memoryEnabled) throw new HttpError(409, "memory_disabled", "项目记忆已关闭，启用后才能修改");
  return project;
}

function validateContent(content: string): string {
  const hits = dlpScan(content, "high");
  if (hits.length > 0) throw new HttpError(400, "memory_contains_secret", `记忆中疑似包含密钥（${hits.map((h) => h.label).join("、")}），请移除后再保存`);
  return content;
}

function params(req: FastifyRequest): { id: string } {
  return z.object({ id: z.uuid() }).parse(req.params);
}

export async function projectMemoryRoutes(app: FastifyInstance) {
  app.get("/projects/:id/memory", async (req) => {
    const user = await requireUser(req);
    const projectId = params(req).id;
    const project = await loadVisibleProject(user, projectId);
    const memories = await db.select().from(projectMemories).where(eq(projectMemories.projectId, projectId)).orderBy(desc(projectMemories.createdAt)).limit(50);
    const suggestions = await db.select().from(projectMemorySuggestions).where(eq(projectMemorySuggestions.projectId, projectId))
      .orderBy(sql`case when ${projectMemorySuggestions.status} = 'pending' then 0 else 1 end`, desc(projectMemorySuggestions.createdAt)).limit(50);
    return { memory: { enabled: project.memoryEnabled, memories, suggestions } };
  });

  app.patch("/projects/:id/memory", async (req) => {
    const user = await requireUser(req);
    const projectId = params(req).id;
    await editable(user, projectId);
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    const [project] = await db.update(projects).set({ memoryEnabled: enabled, updatedAt: new Date() }).where(eq(projects.id, projectId)).returning({ memoryEnabled: projects.memoryEnabled });
    return { memory: project };
  });

  app.post("/projects/:id/memory", async (req, reply) => {
    const user = await requireUser(req);
    const projectId = params(req).id;
    await editableEnabled(user, projectId);
    const { content } = createBody.parse(req.body);
    validateContent(content);
    const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(projectMemories).where(eq(projectMemories.projectId, projectId));
    if (count >= 50) throw new HttpError(409, "too_many_memories", "每个项目最多保存 50 条长期记忆");
    const [memory] = await db.insert(projectMemories).values({ projectId, content, source: "manual", createdBy: user.id, updatedBy: user.id }).returning();
    await db.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, projectId));
    reply.code(201);
    return { memory };
  });

  app.patch("/projects/:id/memory/:memoryId", async (req) => {
    const user = await requireUser(req);
    const projectId = params(req).id;
    const memoryId = z.uuid().parse((req.params as { memoryId: string }).memoryId);
    await editableEnabled(user, projectId);
    const { content } = patchBody.parse(req.body);
    validateContent(content);
    const [memory] = await db.update(projectMemories).set({ content, updatedBy: user.id, updatedAt: new Date() })
      .where(and(eq(projectMemories.id, memoryId), eq(projectMemories.projectId, projectId))).returning();
    if (!memory) throw new HttpError(404, "memory_not_found", "记忆不存在");
    return { memory };
  });

  app.delete("/projects/:id/memory/:memoryId", async (req) => {
    const user = await requireUser(req);
    const projectId = params(req).id;
    const memoryId = z.uuid().parse((req.params as { memoryId: string }).memoryId);
    await editableEnabled(user, projectId);
    const [deleted] = await db.delete(projectMemories).where(and(eq(projectMemories.id, memoryId), eq(projectMemories.projectId, projectId))).returning({ id: projectMemories.id });
    if (!deleted) throw new HttpError(404, "memory_not_found", "记忆不存在");
    return { ok: true };
  });

  app.post("/projects/:id/memory/suggestions/:suggestionId/accept", async (req) => {
    const user = await requireUser(req);
    const projectId = params(req).id;
    const suggestionId = z.uuid().parse((req.params as { suggestionId: string }).suggestionId);
    await editableEnabled(user, projectId);
    const body = acceptBody.parse(req.body ?? {});
    const result = await db.transaction(async (tx) => {
      const [suggestion] = await tx.select().from(projectMemorySuggestions)
        .where(and(eq(projectMemorySuggestions.id, suggestionId), eq(projectMemorySuggestions.projectId, projectId))).for("update");
      if (!suggestion) throw new HttpError(404, "suggestion_not_found", "建议记忆不存在");
      if (suggestion.status !== "pending") throw new HttpError(409, "suggestion_resolved", "这条建议已经处理");
      const content = validateContent(body.content ?? suggestion.content);
      const [{ count }] = await tx.select({ count: sql<number>`count(*)::int` }).from(projectMemories).where(eq(projectMemories.projectId, projectId));
      if (count >= 50) throw new HttpError(409, "too_many_memories", "每个项目最多保存 50 条长期记忆");
      const [memory] = await tx.insert(projectMemories).values({ projectId, content, source: "agent", createdBy: user.id, updatedBy: user.id }).returning();
      await tx.update(projectMemorySuggestions).set({ status: "accepted", memoryId: memory!.id, resolvedBy: user.id, resolvedAt: new Date() }).where(eq(projectMemorySuggestions.id, suggestionId));
      return memory!;
    });
    return { memory: result };
  });

  app.post("/projects/:id/memory/suggestions/:suggestionId/reject", async (req) => {
    const user = await requireUser(req);
    const projectId = params(req).id;
    const suggestionId = z.uuid().parse((req.params as { suggestionId: string }).suggestionId);
    await editableEnabled(user, projectId);
    const [suggestion] = await db.update(projectMemorySuggestions).set({ status: "rejected", resolvedBy: user.id, resolvedAt: new Date() })
      .where(and(eq(projectMemorySuggestions.id, suggestionId), eq(projectMemorySuggestions.projectId, projectId), eq(projectMemorySuggestions.status, "pending"))).returning({ id: projectMemorySuggestions.id });
    if (!suggestion) throw new HttpError(409, "suggestion_resolved", "建议不存在或已经处理");
    return { ok: true };
  });
}
