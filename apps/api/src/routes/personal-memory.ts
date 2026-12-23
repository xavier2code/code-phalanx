import { and, desc, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { personalMemories, users } from "@phalanx/db/schema";
import { requireUser, type SessionUser } from "../auth";
import { db } from "../db";
import { HttpError } from "../lib/errors";
import { dlpScan } from "../../../../runner/resources/extensions/dlp-rules";

const contentSchema = z.string().trim().min(1).max(2000);
const scopeSchema = z.enum(["private", "shared"]);
const createBody = z.object({ content: contentSchema, scope: scopeSchema.default("private") });
const patchBody = z.object({ content: contentSchema.optional(), scope: scopeSchema.optional() }).refine(
  (b) => b.content !== undefined || b.scope !== undefined,
  { message: "至少需要提供 content 或 scope" },
);
const MAX_MEMORIES = 50;

/**
 * 把条目改成 shared 会让它进入其他成员可见的运行记录，必须显式确认。
 * 前端在切换时弹出说明，并把 confirmShared 一并提交。
 */
const shareConfirm = z.object({ confirmShared: z.literal(true).optional() });

function validateContent(content: string): string {
  const hits = dlpScan(content, "high");
  if (hits.length > 0) {
    throw new HttpError(400, "memory_contains_secret", `记忆中疑似包含密钥（${hits.map((h) => h.label).join("、")}），请移除后再保存`);
  }
  return content;
}

/** 个人记忆只属于本人：所有查询都带 user_id，没有任何管理员代管入口。 */
async function ownMemory(user: SessionUser, id: string) {
  const [memory] = await db.select().from(personalMemories)
    .where(and(eq(personalMemories.id, id), eq(personalMemories.userId, user.id)));
  if (!memory) throw new HttpError(404, "memory_not_found", "记忆不存在");
  return memory;
}

async function readEnabled(user: SessionUser): Promise<boolean> {
  const [row] = await db.select({ enabled: users.personalMemoryEnabled }).from(users).where(eq(users.id, user.id));
  return row?.enabled ?? false;
}

async function assertEnabled(user: SessionUser): Promise<void> {
  if (!(await readEnabled(user))) throw new HttpError(409, "personal_memory_disabled", "个人记忆已关闭，启用后才能维护");
}

export async function personalMemoryRoutes(app: FastifyInstance) {
  app.get("/settings/memory", async (req) => {
    const user = await requireUser(req);
    const memories = await db.select().from(personalMemories)
      .where(eq(personalMemories.userId, user.id)).orderBy(desc(personalMemories.createdAt)).limit(MAX_MEMORIES);
    return { memory: { enabled: await readEnabled(user), max: MAX_MEMORIES, memories } };
  });

  app.patch("/settings/memory", async (req) => {
    const user = await requireUser(req);
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    const [row] = await db.update(users).set({ personalMemoryEnabled: enabled, updatedAt: new Date() })
      .where(eq(users.id, user.id)).returning({ enabled: users.personalMemoryEnabled });
    return { memory: { enabled: row!.enabled } };
  });

  app.post("/settings/memory", async (req, reply) => {
    const user = await requireUser(req);
    await assertEnabled(user);
    const body = createBody.extend(shareConfirm.shape).parse(req.body);
    if (body.scope === "shared" && !body.confirmShared) {
      throw new HttpError(428, "share_confirmation_required", "把记忆设为「可用于所有项目」后，团队成员可能在运行记录中看到它，请确认后再保存");
    }
    validateContent(body.content);
    const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(personalMemories).where(eq(personalMemories.userId, user.id));
    if (count >= MAX_MEMORIES) throw new HttpError(409, "too_many_memories", `每人最多保存 ${MAX_MEMORIES} 条个人记忆`);
    const [memory] = await db.insert(personalMemories)
      .values({ userId: user.id, content: body.content, scope: body.scope }).returning();
    reply.code(201);
    return { memory };
  });

  app.patch("/settings/memory/:memoryId", async (req) => {
    const user = await requireUser(req);
    const memoryId = z.uuid().parse((req.params as { memoryId: string }).memoryId);
    // 先确认所有权再检查开关：顺序反了会通过错误码差异（404 vs 409）泄露「某个 ID 是否存在」
    const memory = await ownMemory(user, memoryId);
    await assertEnabled(user);
    const body = patchBody.extend(shareConfirm.shape).parse(req.body);
    const nextScope = body.scope ?? memory.scope;
    // 从 private 改成 shared 是一次新的暴露，需要确认；已经是 shared 的条目编辑正文不需要
    const newlyShared = nextScope === "shared" && memory.scope !== "shared";
    if (newlyShared && !body.confirmShared) {
      throw new HttpError(428, "share_confirmation_required", "把记忆设为「可用于所有项目」后，团队成员可能在运行记录中看到它，请确认后再保存");
    }
    if (body.content !== undefined) validateContent(body.content);
    const [updated] = await db.update(personalMemories)
      .set({ ...(body.content !== undefined ? { content: body.content } : {}), scope: nextScope, updatedAt: new Date() })
      .where(eq(personalMemories.id, memoryId)).returning();
    return { memory: updated };
  });

  app.delete("/settings/memory/:memoryId", async (req) => {
    const user = await requireUser(req);
    // 删除不要求开启：关闭状态下也要能清理旧数据
    const memoryId = z.uuid().parse((req.params as { memoryId: string }).memoryId);
    await ownMemory(user, memoryId);
    await db.delete(personalMemories).where(eq(personalMemories.id, memoryId));
    return { ok: true };
  });
}
