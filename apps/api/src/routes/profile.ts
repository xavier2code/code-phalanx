import { randomUUID } from "node:crypto";
import { and, eq, gte, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { runs, sessionOperations, userAvatars, users } from "@phalanx/db/schema";
import { requireUser } from "../auth";
import { db } from "../db";
import { HttpError } from "../lib/errors";

const AVATAR_MAX_BYTES = 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const CN_OFFSET_MS = 8 * 60 * 60 * 1000;

const profileColumns = {
  id: users.id,
  name: users.name,
  email: users.email,
  image: users.image,
  bio: users.bio,
  role: users.role,
  status: users.status,
  weatherCity: users.weatherCity,
  weatherLat: users.weatherLat,
  weatherLon: users.weatherLon,
  createdAt: users.createdAt,
  updatedAt: users.updatedAt,
};

const patchBody = z.object({
  name: z.string().trim().min(1).max(40).optional(),
  bio: z.string().trim().max(200).optional(),
});

function cnDayKey(d: Date): string {
  return new Date(d.getTime() + CN_OFFSET_MS).toISOString().slice(0, 10);
}

function shiftDayKey(dayKey: string, delta: number): string {
  return new Date(Date.parse(`${dayKey}T00:00:00Z`) + delta * DAY_MS).toISOString().slice(0, 10);
}

function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function usd(v: unknown): number {
  return Math.round(num(v) * 1e6) / 1e6;
}

// 只按文件头识别图片类型：拒绝 SVG（可执行脚本）与伪造 Content-Type 的文件
function detectImageMime(data: Buffer): "image/png" | "image/jpeg" | "image/webp" | null {
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return "image/png";
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    data.length >= 12 &&
    data.toString("ascii", 0, 4) === "RIFF" &&
    data.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

function isTooLarge(err: unknown): boolean {
  return (err as { code?: string })?.code === "FST_REQ_FILE_TOO_LARGE";
}

function avatarTooLargeError(): HttpError {
  return new HttpError(413, "avatar_too_large", "头像图片不能超过 1MB");
}

/**
 * 个人活跃与用量统计（北京时间自然日）：
 * - 近一年 = 含今天在内的最近 365 天
 * - daily = 近一年逐日 Token 与估算费用，按日期升序补零（固定 365 项），供热力图前端切片
 * - 活跃日 = 当天有生成运行或会话操作（compact / reset）
 * - 连续活跃 = 从今天（今天尚未活跃则从昨天）往前连续活跃的天数
 */
async function loadUserStats(userId: string) {
  const now = new Date();
  const todayKey = cnDayKey(now);
  const fromKey = shiftDayKey(todayKey, -364);
  const from = new Date(`${fromKey}T00:00:00+08:00`);

  const [runTotals] = await db
    .select({
      inputTokens: sql<number>`coalesce(sum(${runs.inputTokens}), 0)::bigint`,
      outputTokens: sql<number>`coalesce(sum(${runs.outputTokens}), 0)::bigint`,
      cacheReadTokens: sql<number>`coalesce(sum(${runs.cacheReadTokens}), 0)::bigint`,
      cacheWriteTokens: sql<number>`coalesce(sum(${runs.cacheWriteTokens}), 0)::bigint`,
      costUsd: sql<string>`coalesce(sum(${runs.costUsd}), 0)`,
    })
    .from(runs)
    .where(and(eq(runs.userId, userId), gte(runs.createdAt, from)));

  const [opTotals] = await db
    .select({
      inputTokens: sql<number>`coalesce(sum(${sessionOperations.inputTokens}), 0)::bigint`,
      outputTokens: sql<number>`coalesce(sum(${sessionOperations.outputTokens}), 0)::bigint`,
      cacheReadTokens: sql<number>`coalesce(sum(${sessionOperations.cacheReadTokens}), 0)::bigint`,
      cacheWriteTokens: sql<number>`coalesce(sum(${sessionOperations.cacheWriteTokens}), 0)::bigint`,
      costUsd: sql<string>`coalesce(sum(${sessionOperations.costUsd}), 0)`,
    })
    .from(sessionOperations)
    .where(and(eq(sessionOperations.userId, userId), gte(sessionOperations.createdAt, from)));

  const inputTokens = num(runTotals?.inputTokens) + num(opTotals?.inputTokens);
  const outputTokens = num(runTotals?.outputTokens) + num(opTotals?.outputTokens);
  const cacheReadTokens = num(runTotals?.cacheReadTokens) + num(opTotals?.cacheReadTokens);
  const cacheWriteTokens = num(runTotals?.cacheWriteTokens) + num(opTotals?.cacheWriteTokens);

  const year = {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
    costUsd: usd(num(runTotals?.costUsd) + num(opTotals?.costUsd)),
  };

  const runDayExpr = sql<string>`to_char(${runs.createdAt} at time zone 'Asia/Shanghai', 'YYYY-MM-DD')`;
  const runDayRows = await db
    .select({
      day: runDayExpr,
      tokens: sql<number>`(coalesce(sum(${runs.inputTokens}), 0) + coalesce(sum(${runs.outputTokens}), 0) + coalesce(sum(${runs.cacheReadTokens}), 0) + coalesce(sum(${runs.cacheWriteTokens}), 0))::bigint`,
      costUsd: sql<string>`coalesce(sum(${runs.costUsd}), 0)`,
    })
    .from(runs)
    .where(and(eq(runs.userId, userId), gte(runs.createdAt, from)))
    .groupBy(runDayExpr);

  const opDayExpr = sql<string>`to_char(${sessionOperations.createdAt} at time zone 'Asia/Shanghai', 'YYYY-MM-DD')`;
  const opDayRows = await db
    .select({
      day: opDayExpr,
      tokens: sql<number>`(coalesce(sum(${sessionOperations.inputTokens}), 0) + coalesce(sum(${sessionOperations.outputTokens}), 0) + coalesce(sum(${sessionOperations.cacheReadTokens}), 0) + coalesce(sum(${sessionOperations.cacheWriteTokens}), 0))::bigint`,
      costUsd: sql<string>`coalesce(sum(${sessionOperations.costUsd}), 0)`,
    })
    .from(sessionOperations)
    .where(and(eq(sessionOperations.userId, userId), gte(sessionOperations.createdAt, from)))
    .groupBy(opDayExpr);

  const dayTotals = new Map<string, { tokens: number; costUsd: number }>();
  for (const row of [...runDayRows, ...opDayRows]) {
    const cur = dayTotals.get(row.day) ?? { tokens: 0, costUsd: 0 };
    cur.tokens += num(row.tokens);
    cur.costUsd += num(row.costUsd);
    dayTotals.set(row.day, cur);
  }
  let dailyPeak: { date: string; tokens: number } | null = null;
  for (const [date, { tokens }] of [...dayTotals.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (tokens > 0 && (!dailyPeak || tokens >= dailyPeak.tokens)) dailyPeak = { date, tokens };
  }
  const daily: Array<{ date: string; tokens: number; costUsd: number }> = [];
  for (let day = fromKey; day <= todayKey; day = shiftDayKey(day, 1)) {
    const totals = dayTotals.get(day);
    daily.push({
      date: day,
      tokens: totals?.tokens ?? 0,
      costUsd: usd(totals?.costUsd ?? 0),
    });
  }

  const activeRows = await db.execute(sql`
    select day from (
      select distinct to_char(created_at at time zone 'Asia/Shanghai', 'YYYY-MM-DD') as day
        from runs where user_id = ${userId}
      union
      select distinct to_char(created_at at time zone 'Asia/Shanghai', 'YYYY-MM-DD') as day
        from session_operations where user_id = ${userId}
    ) d
    order by day
  `);
  const activeDays = new Set(
    (activeRows.rows as unknown as Array<{ day: string }>).map((r) => r.day),
  );
  const todayActive = activeDays.has(todayKey);
  let currentStreak = 0;
  let cursor = todayActive ? todayKey : shiftDayKey(todayKey, -1);
  while (activeDays.has(cursor)) {
    currentStreak += 1;
    cursor = shiftDayKey(cursor, -1);
  }
  const sortedDays = [...activeDays].sort();

  return {
    range: { from: fromKey, to: todayKey, timezone: "Asia/Shanghai" },
    year,
    daily,
    dailyPeak,
    streak: {
      current: currentStreak,
      todayActive,
      lastActiveDate: sortedDays.at(-1) ?? null,
    },
    totalActiveDays: activeDays.size,
  };
}

export async function profileRoutes(app: FastifyInstance) {
  app.get("/settings/profile", async (req) => {
    const user = await requireUser(req);
    const [profile] = await db.select(profileColumns).from(users).where(eq(users.id, user.id));
    if (!profile) throw new HttpError(404, "user_not_found", "用户不存在");
    const stats = await loadUserStats(user.id);
    return { profile, stats };
  });

  app.patch("/settings/profile", async (req) => {
    const user = await requireUser(req);
    const body = patchBody.parse(req.body ?? {});
    if (body.name === undefined && body.bio === undefined) {
      throw new HttpError(400, "invalid_request", "请至少修改昵称或个人简介中的一项");
    }
    const [profile] = await db
      .update(users)
      .set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.bio !== undefined ? { bio: body.bio } : {}),
        updatedAt: new Date(),
      })
      .where(eq(users.id, user.id))
      .returning(profileColumns);
    if (!profile) throw new HttpError(404, "user_not_found", "用户不存在");
    return { profile };
  });

  app.post("/settings/avatar", async (req) => {
    const user = await requireUser(req);
    if (!req.isMultipart()) {
      throw new HttpError(400, "invalid_request", "请使用 multipart/form-data 上传（字段名 file）");
    }

    let data: Buffer | null = null;
    try {
      for await (const part of req.parts({
        limits: { fileSize: AVATAR_MAX_BYTES, files: 1, fields: 2 },
      })) {
        if (part.type === "field") continue;
        if (part.fieldname !== "file") {
          part.file.resume();
          throw new HttpError(400, "invalid_request", "未知的文件字段名（应为 file）");
        }
        if (data) {
          part.file.resume();
          throw new HttpError(400, "invalid_request", "一次只能上传一张头像");
        }
        data = await part.toBuffer();
      }
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (isTooLarge(err)) throw avatarTooLargeError();
      const code = (err as { code?: string })?.code ?? "";
      if (code === "FST_FILES_LIMIT") {
        throw new HttpError(400, "invalid_request", "一次只能上传一张头像");
      }
      if (code.startsWith("FST_")) {
        throw new HttpError(400, "upload_failed", "上传中断或文件格式损坏，请重试");
      }
      throw err;
    }
    if (!data) throw new HttpError(400, "file_required", "没有收到图片文件（字段名 file）");
    if (data.length === 0) throw new HttpError(400, "empty_file", "图片内容为空");
    if (data.length > AVATAR_MAX_BYTES) throw avatarTooLargeError();

    const mimeType = detectImageMime(data);
    if (!mimeType) {
      throw new HttpError(400, "unsupported_avatar_type", "仅支持 PNG、JPEG、WebP 格式的图片");
    }

    const version = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
    const image = `/api/users/${encodeURIComponent(user.id)}/avatar?v=${version}`;
    const updatedAt = new Date();
    await db.transaction(async (tx) => {
      await tx
        .insert(userAvatars)
        .values({ userId: user.id, mimeType, data, sizeBytes: data.length, updatedAt })
        .onConflictDoUpdate({
          target: userAvatars.userId,
          set: { mimeType, data, sizeBytes: data.length, updatedAt },
        });
      await tx.update(users).set({ image, updatedAt }).where(eq(users.id, user.id));
    });
    return { image };
  });

  app.delete("/settings/avatar", async (req) => {
    const user = await requireUser(req);
    const updatedAt = new Date();
    await db.transaction(async (tx) => {
      await tx.delete(userAvatars).where(eq(userAvatars.userId, user.id));
      await tx.update(users).set({ image: null, updatedAt }).where(eq(users.id, user.id));
    });
    return { image: null };
  });

  app.get("/users/:id/avatar", async (req, reply) => {
    await requireUser(req);
    const userId = (req.params as { id: string }).id;
    const [row] = await db
      .select({ mimeType: userAvatars.mimeType, data: userAvatars.data })
      .from(userAvatars)
      .where(eq(userAvatars.userId, userId));
    if (!row) throw new HttpError(404, "avatar_not_found", "头像不存在");
    return reply
      .header("Content-Type", row.mimeType)
      .header("Cache-Control", "private, max-age=3600")
      .header("X-Content-Type-Options", "nosniff")
      .send(row.data);
  });
}
