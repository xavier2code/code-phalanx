import { and, eq, isNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { invites, users } from "@phalanx/db/schema";
import { auth } from "../auth";
import { db } from "../db";
import { HttpError } from "../lib/errors";

const bodySchema = z.object({
  name: z.string().trim().min(1).max(40),
  email: z.email(),
  password: z.string().min(10).max(128),
  inviteCode: z.string().trim().min(8).max(200),
});

export async function signupRoutes(app: FastifyInstance) {
  // 邀请制注册：校验邀请码 → 调 better-auth 建账号 → 首个用户自动成为管理员
  app.post("/register", async (req, reply) => {
    const body = bodySchema.parse(req.body);
    const email = body.email.toLowerCase();
    const now = new Date();

    const [invite] = await db.select().from(invites).where(eq(invites.code, body.inviteCode));
    if (!invite || invite.revokedAt || invite.usedAt || invite.expiresAt <= now) {
      throw new HttpError(400, "invalid_invite", "邀请码无效、已使用或已过期");
    }
    if (invite.email && invite.email.toLowerCase() !== email) {
      throw new HttpError(400, "invite_email_mismatch", "该邀请码限定了邮箱");
    }

    const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(users);
    const role = count === 0 ? "admin" : "member";

    try {
      await auth.api.signUpEmail({
        body: { name: body.name, email, password: body.password },
      });
    } catch (err) {
      const message = (err as Error)?.message ?? "";
      if (/exist/i.test(message)) throw new HttpError(409, "email_taken", "该邮箱已注册");
      throw err;
    }

    const [created] = await db.select().from(users).where(eq(users.email, email));
    if (created) {
      await db.update(users).set({ role, updatedAt: now }).where(eq(users.id, created.id));
      await db
        .update(invites)
        .set({ usedBy: created.id, usedAt: now })
        .where(and(eq(invites.id, invite.id), isNull(invites.usedBy)));
    }
    reply.code(201);
    return { ok: true };
  });
}
