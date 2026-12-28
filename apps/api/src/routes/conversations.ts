import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, ilike, inArray, isNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ACTIVE_RUN_STATUSES, LIMITS } from "@phalanx/shared";
import {
  projectConversations,
  runEvents,
  runs,
  sessionOperations,
} from "@phalanx/db/schema";
import { requireUser, type SessionUser } from "../auth";
import { db } from "../db";
import {
  loadEditableConversation,
  loadEditableProject,
  loadVisibleProject,
} from "../lib/access";
import { HttpError } from "../lib/errors";

const projectParams = z.object({ id: z.uuid() });
const conversationParams = z.object({ conversationId: z.uuid() });
const listQuery = z.object({ q: z.string().trim().max(LIMITS.maxNameChars).optional() });
const createBody = z.object({
  name: z.string().trim().min(1).max(LIMITS.maxNameChars).optional(),
});
const renameBody = z.object({
  name: z.string().trim().min(1).max(LIMITS.maxNameChars),
});

async function loadActiveProject(user: SessionUser, projectId: string) {
  const project = await loadEditableProject(user, projectId);
  if (project.status === "archived") {
    throw new HttpError(409, "project_archived", "项目已归档，恢复后才能创建会话");
  }
  return project;
}

export async function conversationRoutes(app: FastifyInstance) {
  app.get("/projects/:id/conversations", async (req) => {
    const user = await requireUser(req);
    const { id: projectId } = projectParams.parse(req.params);
    const { q } = listQuery.parse(req.query ?? {});
    await loadVisibleProject(user, projectId);
    const conditions = [
      eq(projectConversations.projectId, projectId),
      eq(projectConversations.userId, user.id),
      isNull(projectConversations.deletedAt),
    ];
    if (q) conditions.push(ilike(projectConversations.name, `%${q}%`));
    const conversations = await db
      .select()
      .from(projectConversations)
      .where(and(...conditions))
      .orderBy(desc(projectConversations.updatedAt));
    const conversationIds = conversations.map((conversation) => conversation.id);
    const runRows = conversationIds.length
      ? await db
          .select()
          .from(runs)
          .where(inArray(runs.conversationId, conversationIds))
          .orderBy(asc(runs.createdAt))
      : [];
    const compactedRuns = new Set(runRows.length
      ? (await db
          .select({ runId: runEvents.runId })
          .from(runEvents)
          .where(and(
            inArray(runEvents.runId, runRows.map((run) => run.id)),
            eq(runEvents.kind, "compaction"),
            sql`${runEvents.payload}->>'state' = 'end'`,
            sql`coalesce((${runEvents.payload}->>'aborted')::boolean, false) = false`,
          ))
          .groupBy(runEvents.runId)
        ).map((row) => row.runId)
      : []);
    return {
      conversations: conversations.map((conversation) => ({
        ...conversation,
        runs: runRows
          .filter((run) => run.conversationId === conversation.id)
          .map((run) => ({
            id: run.id,
            projectId: run.projectId,
            conversationId: run.conversationId,
            status: run.status,
            prompt: run.prompt,
            model: run.model,
            errorMessage: run.errorMessage,
            durationMs: run.durationMs,
            endEntryId: run.endEntryId,
            compacted: compactedRuns.has(run.id),
            createdAt: run.createdAt,
          })),
      })),
    };
  });

  app.post("/projects/:id/conversations", async (req, reply) => {
    const user = await requireUser(req);
    const { id: projectId } = projectParams.parse(req.params);
    const body = createBody.parse(req.body ?? {});
    await loadActiveProject(user, projectId);
    const [conversation] = await db
      .insert(projectConversations)
      .values({
        projectId,
        userId: user.id,
        name: body.name ?? "新会话",
        agentSessionId: randomUUID(),
      })
      .returning();
    reply.code(201);
    return { conversation: { ...conversation, runs: [] } };
  });

  app.patch("/conversations/:conversationId", async (req) => {
    const user = await requireUser(req);
    const { conversationId } = conversationParams.parse(req.params);
    const body = renameBody.parse(req.body);
    const current = await loadEditableConversation(user, conversationId);
    const [conversation] = await db
      .update(projectConversations)
      .set({ name: body.name, updatedAt: new Date() })
      .where(and(eq(projectConversations.id, current.id), isNull(projectConversations.deletedAt)))
      .returning();
    return { conversation };
  });

  app.delete("/conversations/:conversationId", async (req) => {
    const user = await requireUser(req);
    const { conversationId } = conversationParams.parse(req.params);
    const current = await loadEditableConversation(user, conversationId);
    const [activeRun] = await db
      .select({ id: runs.id })
      .from(runs)
      .where(and(eq(runs.conversationId, current.id), inArray(runs.status, [...ACTIVE_RUN_STATUSES])))
      .limit(1);
    if (activeRun) throw new HttpError(409, "conversation_active", "该会话有进行中的任务，结束后才能删除");
    const [activeOperation] = await db
      .select({ id: sessionOperations.id })
      .from(sessionOperations)
      .where(and(eq(sessionOperations.conversationId, current.id), inArray(sessionOperations.status, ["queued", "running"])))
      .limit(1);
    if (activeOperation) throw new HttpError(409, "conversation_active", "该会话正在整理或重置，结束后才能删除");
    const [conversation] = await db
      .update(projectConversations)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(projectConversations.id, current.id), isNull(projectConversations.deletedAt)))
      .returning();
    return { conversation };
  });

  app.post("/conversations/:conversationId/derive", async (req, reply) => {
    const user = await requireUser(req);
    const { conversationId } = conversationParams.parse(req.params);
    const body = createBody.parse(req.body ?? {});
    const sourceConversation = await loadEditableConversation(user, conversationId);
    await loadActiveProject(user, sourceConversation.projectId);

    const [activeRun] = await db
      .select({ id: runs.id })
      .from(runs)
      .where(and(
        eq(runs.conversationId, sourceConversation.id),
        inArray(runs.status, [...ACTIVE_RUN_STATUSES]),
      ))
      .limit(1);
    if (activeRun) {
      throw new HttpError(409, "conversation_active", "当前会话有进行中的任务，结束后才能派生");
    }
    const [activeOperation] = await db
      .select({ id: sessionOperations.id })
      .from(sessionOperations)
      .where(and(
        eq(sessionOperations.conversationId, sourceConversation.id),
        inArray(sessionOperations.status, ["queued", "running"]),
      ))
      .limit(1);
    if (activeOperation) {
      throw new HttpError(409, "conversation_active", "当前会话正在整理或重置，结束后才能派生");
    }
    if (!sourceConversation.agentSessionId || !sourceConversation.currentEntryId) {
      throw new HttpError(409, "derivation_unavailable", "当前会话还没有可派生的上下文");
    }

    const defaultName = `${sourceConversation.name} · 派生`.slice(0, LIMITS.maxNameChars);
    const [conversation] = await db
      .insert(projectConversations)
      .values({
        projectId: sourceConversation.projectId,
        userId: user.id,
        name: body.name ?? defaultName,
        agentSessionId: null,
        derivedFromConversationId: sourceConversation.id,
        derivedFromSessionId: sourceConversation.agentSessionId,
        derivedFromEntryId: sourceConversation.currentEntryId,
      })
      .returning();
    reply.code(201);
    return { conversation: { ...conversation, runs: [] } };
  });
}
