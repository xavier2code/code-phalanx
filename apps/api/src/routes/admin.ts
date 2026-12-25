import { randomBytes } from "node:crypto";
import { asc, desc, eq, gte, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { LIMITS } from "@phalanx/shared";
import {
  CONCURRENCY_MAX,
  CONCURRENCY_MIN,
  invites,
  platformSettings,
  runs,
  sessionOperations,
  sessions,
  users,
} from "@phalanx/db/schema";
import { requireAdmin, requireUser } from "../auth";
import { db } from "../db";
import { env } from "../env";
import { HttpError } from "../lib/errors";
import { readPlatformSettings } from "../lib/platform-settings";
import { collectSystemResources } from "../lib/system-resources";

const patchUserBody = z
  .object({
    role: z.enum(["member", "admin"]).optional(),
    status: z.enum(["active", "disabled"]).optional(),
  })
  .refine((b) => b.role !== undefined || b.status !== undefined, {
    message: "至少需要提供 role 或 status 之一",
  });

const usageQuery = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
});

const DAY_MS = 24 * 60 * 60 * 1000;
// 按天分桶固定用北京时间（UTC+8，无夏令时），与数据库 AT TIME ZONE 'Asia/Shanghai' 一致
const CN_OFFSET_MS = 8 * 60 * 60 * 1000;

function cnDayKey(d: Date): string {
  return new Date(d.getTime() + CN_OFFSET_MS).toISOString().slice(0, 10);
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

const usd = (v: unknown): number => Math.round(num(v) * 1e6) / 1e6;

const rate = (succeeded: number, finished: number): number | null =>
  finished > 0 ? Math.round((succeeded / finished) * 10000) / 10000 : null;

const toIso = (v: unknown): string | null =>
  v == null ? null : new Date(v as string | Date).toISOString();

const createInviteBody = z.object({
  email: z.email().optional(),
  note: z.string().trim().max(120).optional(),
  expiresInDays: z.number().int().min(1).max(30).default(LIMITS.inviteTtlDays),
});

const settingsBody = z.object({
  concurrency: z.number().int().min(CONCURRENCY_MIN).max(CONCURRENCY_MAX).optional(),
  runTimeoutEnabled: z.boolean().optional(),
  runTimeoutSec: z.number().int().min(60).max(86400).optional(),
  runMaxTokensEnabled: z.boolean().optional(),
  runMaxTokens: z.number().int().min(1000).max(1_000_000_000).optional(),
}).refine((b) => Object.values(b).some((v) => v !== undefined), { message: "至少需要提供一项设置" });

export async function adminRoutes(app: FastifyInstance) {
  app.get("/admin/invites", async (req) => {
    await requireAdmin(req);
    const query = z
      .object({
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(20),
      })
      .parse(req.query);
    const [{ count: total }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(invites);
    const rows = await db
      .select()
      .from(invites)
      .orderBy(desc(invites.createdAt))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    return {
      invites: rows.map((invite) => ({
        ...invite,
        registerUrl: `${env.APP_BASE_URL}/register?invite=${invite.code}`,
      })),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      },
    };
  });

  app.post("/admin/invites", async (req, reply) => {
    const admin = await requireAdmin(req);
    const body = createInviteBody.parse(req.body ?? {});
    const code = randomBytes(24).toString("base64url");
    const expiresAt = new Date(Date.now() + body.expiresInDays * 24 * 60 * 60 * 1000);

    const [invite] = await db
      .insert(invites)
      .values({
        code,
        email: body.email ?? null,
        note: body.note ?? null,
        createdBy: admin.id,
        expiresAt,
      })
      .returning();

    reply.code(201);
    return {
      invite,
      registerUrl: `${env.APP_BASE_URL}/register?invite=${invite.code}`,
    };
  });

  app.post("/admin/invites/:id/revoke", async (req) => {
    await requireAdmin(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const [invite] = await db
      .select()
      .from(invites)
      .where(eq(invites.id, id));
    if (!invite) throw new HttpError(404, "invite_not_found", "邀请不存在");
    if (invite.usedAt) throw new HttpError(409, "invite_already_used", "邀请已被使用");

    await db.update(invites).set({ revokedAt: new Date() }).where(eq(invites.id, id));
    return { ok: true };
  });

  app.get("/admin/users", async (req) => {
    await requireAdmin(req);
    const query = z
      .object({
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(20),
      })
      .parse(req.query);
    const [{ count: total }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(users);
    const rows = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
        status: users.status,
        createdAt: users.createdAt,
      })
      .from(users)
      .orderBy(desc(users.createdAt))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    return {
      users: rows,
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      },
    };
  });

  app.patch("/admin/users/:id", async (req) => {
    const admin = await requireAdmin(req);
    const targetId = z.string().trim().min(1).max(200).parse((req.params as { id: string }).id);
    const body = patchUserBody.parse(req.body ?? {});

    if (targetId === admin.id && body.status === "disabled") {
      throw new HttpError(400, "cannot_disable_self", "不能禁用当前登录的管理员账号");
    }
    if (targetId === admin.id && body.role === "member") {
      throw new HttpError(400, "cannot_demote_self", "不能降低当前登录管理员自己的角色");
    }

    const now = new Date();
    const updated = await db.transaction(async (tx) => {
      const [target] = await tx
        .select({ id: users.id, status: users.status })
        .from(users)
        .where(eq(users.id, targetId));
      if (!target) throw new HttpError(404, "user_not_found", "用户不存在");

      const [row] = await tx
        .update(users)
        .set({
          ...(body.role !== undefined ? { role: body.role } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          updatedAt: now,
        })
        .where(eq(users.id, targetId))
        .returning({
          id: users.id,
          name: users.name,
          email: users.email,
          role: users.role,
          status: users.status,
          createdAt: users.createdAt,
        });

      if (body.status === "disabled") {
        // 禁用时立即清除会话；即便有残留会话，getSessionUser 也会按 status 拒绝
        await tx.delete(sessions).where(eq(sessions.userId, targetId));
      }
      return row;
    });

    return { user: updated };
  });

  // ---- 平台设置（并发与默认关闭的生成限制） ----

  app.get("/settings/platform", async (req) => {
    await requireUser(req);
    return {
      settings: {
        ...(await readPlatformSettings()),
        min: CONCURRENCY_MIN,
        max: CONCURRENCY_MAX,
      },
    };
  });

  app.patch("/admin/settings", async (req) => {
    const user = await requireAdmin(req);
    const body = settingsBody.parse(req.body);
    const current = await readPlatformSettings();
    const next = { ...current, ...body };
    const values = { ...next, updatedBy: user.id, updatedAt: new Date() };
    const [row] = await db
      .insert(platformSettings)
      .values({ id: 1, ...values })
      .onConflictDoUpdate({ target: platformSettings.id, set: values })
      .returning();
    return { settings: row };
  });

  app.get("/admin/usage", async (req) => {
    await requireAdmin(req);
    const { days } = usageQuery.parse(req.query ?? {});

    const now = new Date();
    const todayKey = cnDayKey(now);
    const from = new Date(
      new Date(`${todayKey}T00:00:00+08:00`).getTime() - (days - 1) * DAY_MS,
    );

    const [totals] = await db
      .select({
        runs: sql<number>`count(*)::int`,
        succeeded: sql<number>`count(*) filter (where ${runs.status} = 'succeeded')::int`,
        failed: sql<number>`count(*) filter (where ${runs.status} = 'failed')::int`,
        canceled: sql<number>`count(*) filter (where ${runs.status} = 'canceled')::int`,
        timedOut: sql<number>`count(*) filter (where ${runs.status} = 'timed_out')::int`,
        active: sql<number>`count(*) filter (where ${runs.status} in ('queued', 'preparing', 'running', 'publishing', 'waiting_approval'))::int`,
        inputTokens: sql<number>`coalesce(sum(${runs.inputTokens}), 0)::bigint`,
        outputTokens: sql<number>`coalesce(sum(${runs.outputTokens}), 0)::bigint`,
        cacheReadTokens: sql<number>`coalesce(sum(${runs.cacheReadTokens}), 0)::bigint`,
        cacheWriteTokens: sql<number>`coalesce(sum(${runs.cacheWriteTokens}), 0)::bigint`,
        costUsd: sql<string>`coalesce(sum(${runs.costUsd}), 0)`,
        durationCount: sql<number>`count(${runs.durationMs})::int`,
        durationTotal: sql<number>`coalesce(sum(${runs.durationMs}), 0)::bigint`,
      })
      .from(runs)
      .where(gte(runs.createdAt, from));

    const [operationTotals] = await db
      .select({
        inputTokens: sql<number>`coalesce(sum(${sessionOperations.inputTokens}), 0)::bigint`,
        outputTokens: sql<number>`coalesce(sum(${sessionOperations.outputTokens}), 0)::bigint`,
        cacheReadTokens: sql<number>`coalesce(sum(${sessionOperations.cacheReadTokens}), 0)::bigint`,
        cacheWriteTokens: sql<number>`coalesce(sum(${sessionOperations.cacheWriteTokens}), 0)::bigint`,
        costUsd: sql<string>`coalesce(sum(${sessionOperations.costUsd}), 0)`,
      })
      .from(sessionOperations)
      .where(gte(sessionOperations.createdAt, from));

    const succeeded = num(totals.succeeded);
    const failed = num(totals.failed);
    const canceled = num(totals.canceled);
    const timedOut = num(totals.timedOut);
    const finished = succeeded + failed + canceled + timedOut;
    const inputTokens = num(totals.inputTokens) + num(operationTotals?.inputTokens);
    const outputTokens = num(totals.outputTokens) + num(operationTotals?.outputTokens);
    const cacheReadTokens = num(totals.cacheReadTokens) + num(operationTotals?.cacheReadTokens);
    const cacheWriteTokens = num(totals.cacheWriteTokens) + num(operationTotals?.cacheWriteTokens);

    const summary = {
      runs: num(totals.runs),
      succeeded,
      failed,
      canceled,
      timedOut,
      active: num(totals.active),
      finished,
      successRate: rate(succeeded, finished),
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
      costUsd: usd(totals.costUsd) + usd(operationTotals?.costUsd),
      avgDurationMs:
        num(totals.durationCount) > 0
          ? Math.round(num(totals.durationTotal) / num(totals.durationCount))
          : null,
    };

    const userRows = await db
      .select({
        userId: runs.userId,
        name: users.name,
        email: users.email,
        runs: sql<number>`count(*)::int`,
        succeeded: sql<number>`count(*) filter (where ${runs.status} = 'succeeded')::int`,
        failed: sql<number>`count(*) filter (where ${runs.status} = 'failed')::int`,
        canceled: sql<number>`count(*) filter (where ${runs.status} = 'canceled')::int`,
        timedOut: sql<number>`count(*) filter (where ${runs.status} = 'timed_out')::int`,
        inputTokens: sql<number>`coalesce(sum(${runs.inputTokens}), 0)::bigint`,
        outputTokens: sql<number>`coalesce(sum(${runs.outputTokens}), 0)::bigint`,
        costUsd: sql<string>`coalesce(sum(${runs.costUsd}), 0)`,
        lastRunAt: sql<string | Date | null>`max(${runs.createdAt})`,
      })
      .from(runs)
      .leftJoin(users, eq(users.id, runs.userId))
      .where(gte(runs.createdAt, from))
      .groupBy(runs.userId, users.name, users.email)
      .orderBy(sql`sum(${runs.costUsd}) desc, count(*) desc`);

    const byUser = userRows.map((r) => {
      const uSucceeded = num(r.succeeded);
      const uFailed = num(r.failed);
      const uCanceled = num(r.canceled);
      const uTimedOut = num(r.timedOut);
      const uFinished = uSucceeded + uFailed + uCanceled + uTimedOut;
      return {
        userId: r.userId,
        name: r.name ?? "",
        email: r.email ?? "",
        runs: num(r.runs),
        succeeded: uSucceeded,
        failed: uFailed,
        canceled: uCanceled,
        timedOut: uTimedOut,
        successRate: rate(uSucceeded, uFinished),
        inputTokens: num(r.inputTokens),
        outputTokens: num(r.outputTokens),
        costUsd: usd(r.costUsd),
        lastRunAt: toIso(r.lastRunAt),
      };
    });

    const operationUserRows = await db
      .select({
        userId: sessionOperations.userId,
        name: users.name,
        email: users.email,
        inputTokens: sql<number>`coalesce(sum(${sessionOperations.inputTokens}), 0)::bigint`,
        outputTokens: sql<number>`coalesce(sum(${sessionOperations.outputTokens}), 0)::bigint`,
        costUsd: sql<string>`coalesce(sum(${sessionOperations.costUsd}), 0)`,
      })
      .from(sessionOperations)
      .leftJoin(users, eq(users.id, sessionOperations.userId))
      .where(gte(sessionOperations.createdAt, from))
      .groupBy(sessionOperations.userId, users.name, users.email);
    for (const op of operationUserRows) {
      const existing = byUser.find((r) => r.userId === op.userId);
      if (existing) {
        existing.inputTokens += num(op.inputTokens);
        existing.outputTokens += num(op.outputTokens);
        existing.costUsd += usd(op.costUsd);
      } else {
        byUser.push({
          userId: op.userId, name: op.name ?? "", email: op.email ?? "",
          runs: 0, succeeded: 0, failed: 0, canceled: 0, timedOut: 0, successRate: null,
          inputTokens: num(op.inputTokens), outputTokens: num(op.outputTokens),
          costUsd: usd(op.costUsd), lastRunAt: null,
        });
      }
    }
    byUser.sort((a, b) => b.costUsd - a.costUsd || b.runs - a.runs);

    const dayExpr = sql<string>`to_char(${runs.createdAt} at time zone 'Asia/Shanghai', 'YYYY-MM-DD')`;
    const dayRows = await db
      .select({
        day: dayExpr,
        runs: sql<number>`count(*)::int`,
        succeeded: sql<number>`count(*) filter (where ${runs.status} = 'succeeded')::int`,
        failed: sql<number>`count(*) filter (where ${runs.status} = 'failed')::int`,
        canceled: sql<number>`count(*) filter (where ${runs.status} = 'canceled')::int`,
        timedOut: sql<number>`count(*) filter (where ${runs.status} = 'timed_out')::int`,
        inputTokens: sql<number>`coalesce(sum(${runs.inputTokens}), 0)::bigint`,
        outputTokens: sql<number>`coalesce(sum(${runs.outputTokens}), 0)::bigint`,
        costUsd: sql<string>`coalesce(sum(${runs.costUsd}), 0)`,
      })
      .from(runs)
      .where(gte(runs.createdAt, from))
      .groupBy(dayExpr)
      .orderBy(asc(dayExpr));

    const dayMap = new Map(dayRows.map((r) => [r.day, r]));
    const operationDayExpr = sql<string>`to_char(${sessionOperations.createdAt} at time zone 'Asia/Shanghai', 'YYYY-MM-DD')`;
    const operationDayRows = await db
      .select({
        day: operationDayExpr,
        inputTokens: sql<number>`coalesce(sum(${sessionOperations.inputTokens}), 0)::bigint`,
        outputTokens: sql<number>`coalesce(sum(${sessionOperations.outputTokens}), 0)::bigint`,
        costUsd: sql<string>`coalesce(sum(${sessionOperations.costUsd}), 0)`,
      })
      .from(sessionOperations)
      .where(gte(sessionOperations.createdAt, from))
      .groupBy(operationDayExpr);
    const operationDayMap = new Map(operationDayRows.map((r) => [r.day, r]));
    const byDay = Array.from({ length: days }, (_, i) => {
      const date = cnDayKey(new Date(from.getTime() + i * DAY_MS));
      const r = dayMap.get(date);
      const op = operationDayMap.get(date);
      return {
        date,
        runs: r ? num(r.runs) : 0,
        succeeded: r ? num(r.succeeded) : 0,
        failed: r ? num(r.failed) : 0,
        canceled: r ? num(r.canceled) : 0,
        timedOut: r ? num(r.timedOut) : 0,
        inputTokens: (r ? num(r.inputTokens) : 0) + num(op?.inputTokens),
        outputTokens: (r ? num(r.outputTokens) : 0) + num(op?.outputTokens),
        costUsd: (r ? usd(r.costUsd) : 0) + usd(op?.costUsd),
      };
    });

    return {
      range: { days, from: from.toISOString(), to: now.toISOString(), timezone: "Asia/Shanghai" },
      summary,
      byUser,
      byDay,
    };
  });

  // 服务器资源：CPU / 内存 / 磁盘 / 负载 / 运行时间（容器内读到的 /proc 即宿主机内核视图）
  app.get("/admin/resources", async (req, reply) => {
    await requireAdmin(req);
    reply.header("Cache-Control", "private, no-store");
    return { resources: await collectSystemResources(env.DATA_DIR) };
  });
}
