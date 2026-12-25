/** 目标驱动执行：目标 CRUD + 暂停 / 继续。
 * 目标归属于某个会话，各轮推进复用该会话的 Pi Session；每轮推进就是同一会话下的一个新 Run。
 * 「不限」只去掉目标级轮数上限；每一个 Run 的费用 / Token / 轮次闸照旧生效。
 */
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { goals, projectConversations } from "@phalanx/db/schema";
import { requireUser } from "../auth";
import { db } from "../db";
import { HttpError } from "../lib/errors";
import { loadEditableProject, loadVisibleProject } from "../lib/access";

const createBody = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(4000),
  conversationId: z.uuid(),
  maxRounds: z.number().int().min(1).max(1000).nullable().optional(),
});

const patchBody = z.object({
  maxRounds: z.number().int().min(1).max(1000).nullable(),
});

export async function goalRoutes(app: FastifyInstance) {
  // 创建目标
  app.post("/projects/:id/goals", async (req, reply) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    await loadEditableProject(user, projectId);
    const body = createBody.parse(req.body);
    // 目标归属于某个会话
    const [conversation] = await db.select().from(projectConversations)
      .where(and(eq(projectConversations.id, body.conversationId), eq(projectConversations.projectId, projectId)));
    if (!conversation) throw new HttpError(404, "conversation_not_found", "会话不存在");
    const [goal] = await db.insert(goals).values({
      projectId,
      conversationId: body.conversationId,
      title: body.title,
      description: body.description,
      maxRounds: body.maxRounds ?? null,
      createdBy: user.id,
    }).returning();
    reply.code(201);
    return { goal };
  });

  // 目标列表
  app.get("/projects/:id/goals", async (req) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    await loadVisibleProject(user, projectId);
    const rows = await db.select().from(goals).where(eq(goals.projectId, projectId)).orderBy(goals.createdAt);
    return { goals: rows };
  });

  // 单个目标详情
  app.get("/goals/:goalId", async (req) => {
    const user = await requireUser(req);
    const goalId = z.uuid().parse((req.params as { goalId: string }).goalId);
    const [goal] = await db.select().from(goals).where(eq(goals.id, goalId));
    if (!goal) throw new HttpError(404, "goal_not_found", "目标不存在");
    await loadVisibleProject(user, goal.projectId);
    return { goal };
  });

  // 暂停：worker 在每轮开始前检查状态，paused 不再开新轮
  app.post("/goals/:goalId/pause", async (req) => {
    const user = await requireUser(req);
    const goalId = z.uuid().parse((req.params as { goalId: string }).goalId);
    const [goal] = await db.select().from(goals).where(eq(goals.id, goalId));
    if (!goal) throw new HttpError(404, "goal_not_found", "目标不存在");
    await loadEditableProject(user, goal.projectId);
    if (goal.status !== "active") throw new HttpError(409, "goal_not_active", "只有进行中的目标可以暂停");
    const [updated] = await db.update(goals).set({ status: "paused" }).where(eq(goals.id, goalId)).returning();
    return { goal: updated };
  });

  // 继续：只对 paused / usage_limited / rounds_exhausted 开放
  app.post("/goals/:goalId/resume", async (req) => {
    const user = await requireUser(req);
    const goalId = z.uuid().parse((req.params as { goalId: string }).goalId);
    const [goal] = await db.select().from(goals).where(eq(goals.id, goalId));
    if (!goal) throw new HttpError(404, "goal_not_found", "目标不存在");
    await loadEditableProject(user, goal.projectId);
    if (!["paused", "usage_limited", "rounds_exhausted"].includes(goal.status)) {
      throw new HttpError(409, "goal_not_resumable", "只有已暂停、用量受限或已达轮数上限的目标可以继续");
    }
    const [updated] = await db.update(goals).set({ status: "active", lastError: null }).where(eq(goals.id, goalId)).returning();
    return { goal: updated };
  });

  // 修改最大轮数（不改变目标描述）
  app.patch("/goals/:goalId", async (req) => {
    const user = await requireUser(req);
    const goalId = z.uuid().parse((req.params as { goalId: string }).goalId);
    const [goal] = await db.select().from(goals).where(eq(goals.id, goalId));
    if (!goal) throw new HttpError(404, "goal_not_found", "目标不存在");
    await loadEditableProject(user, goal.projectId);
    const body = patchBody.parse(req.body);
    const [updated] = await db.update(goals).set({ maxRounds: body.maxRounds }).where(eq(goals.id, goalId)).returning();
    return { goal: updated };
  });
}
