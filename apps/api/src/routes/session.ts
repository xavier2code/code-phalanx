import { and, desc, eq, inArray } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { ACTIVE_RUN_STATUSES, LIMITS } from "@phalanx/shared";
import { projectConversations, providerCredentials, runs, sessionOperations } from "@phalanx/db/schema";
import { requireUser, type SessionUser } from "../auth";
import { db } from "../db";
import {
  loadEditableConversation,
  loadEditableProject,
  loadVisibleConversation,
} from "../lib/access";
import { HttpError, pgErrorCode } from "../lib/errors";
import { dlpScan } from "../../../../runner/resources/extensions/dlp-rules";

const compactBody = z.object({
  customInstructions: z.string().trim().max(LIMITS.maxSessionInstructionChars).optional(),
  credentialId: z.uuid().optional(),
});
const resetBody = z.object({ credentialId: z.uuid().optional() });
const paramsSchema = z.object({ conversationId: z.uuid() });

async function credentialFor(user: SessionUser, credentialId?: string) {
  const [credential] = credentialId
    ? await db.select().from(providerCredentials).where(and(eq(providerCredentials.id, credentialId), eq(providerCredentials.userId, user.id)))
    : await db.select().from(providerCredentials).where(and(eq(providerCredentials.userId, user.id), eq(providerCredentials.isDefault, true)));
  if (!credential) throw new HttpError(400, "no_model_key", "请先在「设置 → 模型与 Key」里配置并设为默认");
  if (!credential.defaultModel) throw new HttpError(400, "no_default_model", "默认模型 Key 还没有指定模型");
  return credential;
}

async function enqueueOperation(req: FastifyRequest, kind: "compact" | "reset") {
  const user = await requireUser(req);
  const { conversationId } = paramsSchema.parse(req.params);
  const conversation = await loadEditableConversation(user, conversationId);
  if (!conversation.agentSessionId) {
    throw new HttpError(409, "session_not_initialized", "派生会话首次任务完成后才能管理会话");
  }
  const project = await loadEditableProject(user, conversation.projectId);
  if (project.status === "archived") throw new HttpError(409, "project_archived", "项目已归档，恢复后才能管理会话");
  const body = kind === "compact" ? compactBody.parse(req.body) : resetBody.parse(req.body);
  if (kind === "compact") {
    const instructions = (body as z.infer<typeof compactBody>).customInstructions;
    const hits = instructions ? dlpScan(instructions, "high") : [];
    if (hits.length > 0) {
      throw new HttpError(400, "instructions_contain_secret", `整理要求中疑似包含密钥（${hits.map((hit) => hit.label).join("、")}），请移除后再试`);
    }
  }
  const [active] = await db
    .select({ id: runs.id })
    .from(runs)
    .where(and(eq(runs.projectId, conversation.projectId), inArray(runs.status, [...ACTIVE_RUN_STATUSES])));
  if (active) throw new HttpError(409, "active_run_exists", "生成任务进行中，结束后才能管理会话");
  const credential = await credentialFor(user, body.credentialId);
  const [operation] = await db
    .insert(sessionOperations)
    .values({
      projectId: conversation.projectId,
      conversationId: conversation.id,
      userId: user.id,
      kind,
      credentialId: credential.id,
      provider: credential.provider,
      model: credential.defaultModel,
      thinkingLevel: credential.thinkingLevel,
      customInstructions: kind === "compact" ? (body as z.infer<typeof compactBody>).customInstructions || null : null,
    })
    .returning()
    .catch((error: unknown) => {
      if (pgErrorCode(error) === "23505") throw new HttpError(409, "session_operation_active", "已有一项会话操作正在进行");
      throw error;
    });
  return { operation };
}

export async function sessionRoutes(app: FastifyInstance) {
  app.get("/conversations/:conversationId/session", async (req) => {
    const user = await requireUser(req);
    const { conversationId } = paramsSchema.parse(req.params);
    const conversation = await loadVisibleConversation(user, conversationId);
    const operations = await db
      .select({
        id: sessionOperations.id,
        conversationId: sessionOperations.conversationId,
        kind: sessionOperations.kind,
        status: sessionOperations.status,
        result: sessionOperations.result,
        error: sessionOperations.error,
        costUsd: sessionOperations.costUsd,
        createdAt: sessionOperations.createdAt,
        finishedAt: sessionOperations.finishedAt,
      })
      .from(sessionOperations)
      .where(eq(sessionOperations.conversationId, conversation.id))
      .orderBy(desc(sessionOperations.createdAt))
      .limit(10);
    return {
      session: {
        agentSessionId: conversation.agentSessionId,
        stats: conversation.sessionStats,
        statsUpdatedAt: conversation.sessionStatsUpdatedAt,
        operations,
      },
    };
  });

  app.post("/conversations/:conversationId/session/compact", async (req, reply) => {
    const result = await enqueueOperation(req, "compact");
    reply.code(201);
    return result;
  });

  app.post("/conversations/:conversationId/session/reset", async (req, reply) => {
    const result = await enqueueOperation(req, "reset");
    reply.code(201);
    return result;
  });
}
