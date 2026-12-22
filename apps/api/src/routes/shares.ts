import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { LIMITS } from "@phalanx/shared";
import { decryptSecret } from "@phalanx/shared/crypto";
import { previewShareVisits, previewShares, versions } from "@phalanx/db/schema";
import { requireUser } from "../auth";
import { db } from "../db";
import { env } from "../env";
import { loadEditableProject, loadVisibleProject } from "../lib/access";
import { HttpError } from "../lib/errors";
import {
  encryptShareToken,
  hashSharePassword,
  newShareToken,
  shareTokenHash,
} from "../lib/preview-access";

const createShareBody = z.object({
  versionId: z.uuid(),
  expiresInDays: z.number().int().min(1).max(365).default(7),
  password: z.union([z.literal(""), z.string().regex(/^\d{4,8}$/)]).optional(),
});

const paramsSchema = z.object({ id: z.uuid() });

function shareUrl(token: string): string {
  return `${env.PREVIEW_BASE_URL.replace(/\/$/, "")}/s/${token}`;
}

export async function shareRoutes(app: FastifyInstance) {
  app.get("/projects/:id/shares", async (req) => {
    const user = await requireUser(req);
    const { id: projectId } = paramsSchema.parse(req.params);
    await loadVisibleProject(user, projectId);
    const rows = await db
      .select()
      .from(previewShares)
      .where(eq(previewShares.projectId, projectId))
      .orderBy(desc(previewShares.createdAt))
      .limit(100);
    const now = new Date();
    return {
      shares: rows.map((s) => ({
        id: s.id,
        projectId: s.projectId,
        versionId: s.versionId,
        url: shareUrl(decryptSecret(s.tokenEnc, env.CREDENTIALS_ENC_KEY)),
        hasPassword: Boolean(s.passwordHash),
        expiresAt: s.expiresAt,
        revokedAt: s.revokedAt,
        visitCount: s.visitCount,
        lastVisitedAt: s.lastVisitedAt,
        createdAt: s.createdAt,
        status: s.revokedAt ? "revoked" : s.expiresAt <= now ? "expired" : "active",
      })),
    };
  });

  app.post("/projects/:id/shares", async (req, reply) => {
    const user = await requireUser(req);
    const { id: projectId } = paramsSchema.parse(req.params);
    const project = await loadEditableProject(user, projectId);
    if (project.status === "archived") {
      throw new HttpError(409, "project_archived", "项目已归档，恢复后才能创建分享链接");
    }
    const body = createShareBody.parse(req.body);
    const [version] = await db
      .select({ id: versions.id, versionNo: versions.versionNo })
      .from(versions)
      .where(and(eq(versions.id, body.versionId), eq(versions.projectId, projectId)));
    if (!version) throw new HttpError(404, "version_not_found", "版本不存在");

    const [count] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(previewShares)
      .where(
        and(
          eq(previewShares.projectId, projectId),
          isNull(previewShares.revokedAt),
          sql`${previewShares.expiresAt} > now()`,
        ),
      );
    if ((count?.n ?? 0) >= LIMITS.maxActiveSharesPerProject) {
      throw new HttpError(409, "too_many_shares", "有效分享链接过多，请先撤销不再使用的链接");
    }

    const token = newShareToken();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + body.expiresInDays * 24 * 60 * 60 * 1000);
    const passwordHash = body.password ? await hashSharePassword(body.password) : null;
    const [share] = await db
      .insert(previewShares)
      .values({
        projectId,
        versionId: body.versionId,
        tokenHash: shareTokenHash(token),
        tokenEnc: encryptShareToken(token),
        passwordHash,
        expiresAt,
        createdBy: user.id,
      })
      .returning();
    reply.code(201);
    return {
      share: {
        id: share!.id,
        projectId,
        versionId: body.versionId,
        versionNo: version.versionNo,
        url: shareUrl(token),
        hasPassword: Boolean(passwordHash),
        expiresAt,
        visitCount: 0,
        lastVisitedAt: null,
        createdAt: now,
        status: "active",
      },
    };
  });

  app.post("/projects/:id/shares/:shareId/revoke", async (req) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    const shareId = z.uuid().parse((req.params as { shareId: string }).shareId);
    await loadEditableProject(user, projectId);
    const [share] = await db
      .update(previewShares)
      .set({ revokedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(previewShares.id, shareId),
          eq(previewShares.projectId, projectId),
          isNull(previewShares.revokedAt),
        ),
      )
      .returning({ id: previewShares.id, revokedAt: previewShares.revokedAt });
    if (!share) throw new HttpError(404, "share_not_found", "分享链接不存在或已撤销");
    return { share };
  });

  app.get("/projects/:id/shares/:shareId/visits", async (req) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    const shareId = z.uuid().parse((req.params as { shareId: string }).shareId);
    await loadVisibleProject(user, projectId);
    const query = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query ?? {});
    const [share] = await db
      .select({ id: previewShares.id })
      .from(previewShares)
      .where(and(eq(previewShares.id, shareId), eq(previewShares.projectId, projectId)));
    if (!share) throw new HttpError(404, "share_not_found", "分享链接不存在");
    const rows = await db
      .select({ day: previewShareVisits.day, visits: previewShareVisits.visits })
      .from(previewShareVisits)
      .where(eq(previewShareVisits.shareId, shareId))
      .orderBy(desc(previewShareVisits.day))
      .limit(query.days);
    return { visits: rows.reverse() };
  });
}
