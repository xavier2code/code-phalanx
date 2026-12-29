import { randomUUID } from "node:crypto";
import { and, desc, eq, ilike, inArray, isNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ACTIVE_RUN_STATUSES, LIMITS, type ConversationRun } from "@phalanx/shared";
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
const listQuery = z.object({
  q: z.string().trim().max(LIMITS.maxNameChars).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  includeConversation: z.uuid().optional(),
  includeRun: z.uuid().optional(),
});
const RUNS_PER_CONVERSATION = 20;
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
    const { q, limit, includeRun } = listQuery.parse(req.query ?? {});
    let includeConversation = listQuery.parse(req.query ?? {}).includeConversation;
    await loadVisibleProject(user, projectId);
    // 只传 run 的深链也能定位所属会话
    if (includeRun && !includeConversation) {
      const [selected] = await db.select({ conversationId: runs.conversationId }).from(runs).where(eq(runs.id, includeRun));
      includeConversation = selected?.conversationId;
    }
    const conditions = [
      eq(projectConversations.projectId, projectId),
      eq(projectConversations.userId, user.id),
      isNull(projectConversations.deletedAt),
    ];
    if (q) conditions.push(ilike(projectConversations.name, `%${q}%`));
    const [{ total }] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(projectConversations)
      .where(and(...conditions));
    const conversations = await db
      .select()
      .from(projectConversations)
      .where(and(...conditions))
      .orderBy(desc(projectConversations.updatedAt))
      .limit(limit);
    // 深链的会话即使不在当前页也带上，避免旧链接被分页吃掉
    if (includeConversation && !conversations.some((conversation) => conversation.id === includeConversation)) {
      const [included] = await db
        .select()
        .from(projectConversations)
        .where(and(...conditions, eq(projectConversations.id, includeConversation)));
      if (included) conversations.unshift(included);
    }
    const baseCount = Math.min(total, limit);
    const conversationIds = conversations.map((conversation) => conversation.id);
    const runRows = conversationIds.length
      ? (await db.execute(sql`
          WITH ranked AS (
            SELECT r.id, r.project_id, r.conversation_id, r.status, r.prompt, r.model,
                   r.error_message, r.duration_ms, r.end_entry_id, r.created_at,
                   count(*) OVER (PARTITION BY r.conversation_id)::int AS run_count,
                   row_number() OVER (PARTITION BY r.conversation_id ORDER BY r.created_at DESC) AS rn
              FROM runs r
             WHERE r.conversation_id IN (${sql.join(conversationIds.map((id) => sql`${id}`), sql`, `)})
          )
          SELECT * FROM ranked WHERE rn <= ${RUNS_PER_CONVERSATION}
          ORDER BY conversation_id, created_at ASC
        `)).rows as Array<Record<string, any> & { run_count: number }>
      : [];
    const runsByConversation = new Map<string, { runs: ConversationRun[]; runCount: number }>();
    for (const row of runRows) {
      const current = runsByConversation.get(row.conversation_id) ?? { runs: [], runCount: Number(row.run_count) };
      current.runs.push({
        id: row.id,
        projectId: row.project_id,
        conversationId: row.conversation_id,
        status: row.status as ConversationRun["status"],
        prompt: row.prompt,
        model: row.model,
        errorMessage: row.error_message,
        durationMs: row.duration_ms,
        endEntryId: row.end_entry_id,
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      });
      runsByConversation.set(row.conversation_id, current);
    }
    // 深链的旧 Run 不在最近 20 条时单独补上
    if (includeRun && conversationIds.length > 0) {
      const [selected] = await db.select().from(runs).where(and(eq(runs.id, includeRun), inArray(runs.conversationId, conversationIds)));
      if (selected) {
        const current = runsByConversation.get(selected.conversationId) ?? { runs: [], runCount: 0 };
        if (!current.runs.some((run) => run.id === selected.id)) {
          current.runs.push({
            id: selected.id,
            projectId: selected.projectId,
            conversationId: selected.conversationId,
            status: selected.status as ConversationRun["status"],
            prompt: selected.prompt,
            model: selected.model,
            errorMessage: selected.errorMessage,
            durationMs: selected.durationMs,
            endEntryId: selected.endEntryId,
            createdAt: selected.createdAt.toISOString(),
          });
          current.runs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
          current.runCount = Math.max(current.runCount, current.runs.length);
          runsByConversation.set(selected.conversationId, current);
        }
      }
    }
    const allRunIds = [...runsByConversation.values()].flatMap((entry) => entry.runs.map((run) => run.id));
    const compactedRuns = new Set(allRunIds.length
      ? (await db
          .select({ runId: runEvents.runId })
          .from(runEvents)
          .where(and(
            inArray(runEvents.runId, allRunIds),
            eq(runEvents.kind, "compaction"),
            sql`${runEvents.payload}->>'state' = 'end'`,
            sql`coalesce((${runEvents.payload}->>'aborted')::boolean, false) = false`,
          ))
          .groupBy(runEvents.runId)
        ).map((row) => row.runId)
      : []);
    return {
      conversations: conversations.map((conversation) => {
        const entry = runsByConversation.get(conversation.id) ?? { runs: [], runCount: 0 };
        return {
          ...conversation,
          runCount: entry.runCount,
          hasMoreRuns: entry.runCount > entry.runs.length,
          runs: entry.runs.map((run) => ({ ...run, compacted: compactedRuns.has(run.id) })),
        };
      }),
      pagination: { limit, total, hasMore: baseCount < total },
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
