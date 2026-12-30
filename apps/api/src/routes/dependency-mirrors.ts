import { dependencyMirrors } from "@phalanx/db/schema";
import { normalizeDependencyMirrorUrl } from "@phalanx/shared";
import { desc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAdmin } from "../auth";
import { db } from "../db";
import { HttpError } from "../lib/errors";

const mirrorBody = z.object({
  name: z.string().trim().min(1).max(100),
  sourceUrl: z.string().trim().url(),
  mirrorUrl: z.string().trim().url(),
  enabled: z.boolean().optional().default(true),
  note: z.string().trim().max(500).optional(),
});

const mirrorPatchBody = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  sourceUrl: z.string().trim().url().optional(),
  mirrorUrl: z.string().trim().url().optional(),
  enabled: z.boolean().optional(),
  note: z.string().trim().max(500).optional(),
});

function normalizeMirrorUrls(sourceUrl: string, mirrorUrl: string): { sourceUrl: string; mirrorUrl: string } {
  try {
    const source = normalizeDependencyMirrorUrl(sourceUrl, "映射源地址");
    const mirror = normalizeDependencyMirrorUrl(mirrorUrl, "镜像地址");
    if (source === mirror) throw new Error("映射源地址和镜像地址不能相同");
    return { sourceUrl: source, mirrorUrl: mirror };
  } catch (error) {
    throw new HttpError(400, "invalid_dependency_mirror", (error as Error).message);
  }
}

export async function dependencyMirrorRoutes(app: FastifyInstance) {
  app.get("/admin/dependency-mirrors", async (req) => {
    await requireAdmin(req);
    const mirrors = await db.select().from(dependencyMirrors).orderBy(desc(dependencyMirrors.updatedAt));
    return { mirrors };
  });

  app.post("/admin/dependency-mirrors", async (req, reply) => {
    const user = await requireAdmin(req);
    const body = mirrorBody.parse(req.body);
    const urls = normalizeMirrorUrls(body.sourceUrl, body.mirrorUrl);
    const [mirror] = await db
      .insert(dependencyMirrors)
      .values({
        ...urls,
        name: body.name,
        enabled: body.enabled,
        note: body.note || null,
        createdBy: user.id,
      })
      .returning()
      .catch((error: unknown) => {
        if ((error as { code?: string }).code === "23505")
          throw new HttpError(409, "dependency_mirror_exists", "该源地址已有镜像映射");
        throw error;
      });
    reply.code(201);
    return { mirror };
  });

  app.patch("/admin/dependency-mirrors/:id", async (req) => {
    await requireAdmin(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const body = mirrorPatchBody.parse(req.body);
    const [existing] = await db.select().from(dependencyMirrors).where(eq(dependencyMirrors.id, id));
    if (!existing) throw new HttpError(404, "dependency_mirror_not_found", "镜像映射不存在");
    const urls =
      body.sourceUrl !== undefined || body.mirrorUrl !== undefined
        ? normalizeMirrorUrls(body.sourceUrl ?? existing.sourceUrl, body.mirrorUrl ?? existing.mirrorUrl)
        : { sourceUrl: existing.sourceUrl, mirrorUrl: existing.mirrorUrl };
    const [mirror] = await db
      .update(dependencyMirrors)
      .set({
        ...body,
        ...urls,
        ...(body.note !== undefined ? { note: body.note || null } : {}),
        updatedAt: new Date(),
      })
      .where(eq(dependencyMirrors.id, id))
      .returning()
      .catch((error: unknown) => {
        if ((error as { code?: string }).code === "23505")
          throw new HttpError(409, "dependency_mirror_exists", "该源地址已有镜像映射");
        throw error;
      });
    return { mirror };
  });

  app.delete("/admin/dependency-mirrors/:id", async (req) => {
    await requireAdmin(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const [mirror] = await db
      .delete(dependencyMirrors)
      .where(eq(dependencyMirrors.id, id))
      .returning({ id: dependencyMirrors.id });
    if (!mirror) throw new HttpError(404, "dependency_mirror_not_found", "镜像映射不存在");
    return { ok: true };
  });
}
