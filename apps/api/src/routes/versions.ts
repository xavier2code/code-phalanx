import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { and, desc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { projects, users, versions } from "@phalanx/db/schema";
import { requireUser } from "../auth";
import { db } from "../db";
import { loadEditableProject, loadVisibleProject } from "../lib/access";
import { HttpError } from "../lib/errors";
import { absStoragePath } from "../lib/storage";

export async function versionRoutes(app: FastifyInstance) {
  app.get("/projects/:id/versions", async (req) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    await loadVisibleProject(user, projectId);
    const rows = await db
      .select({ version: versions, createdByName: users.name })
      .from(versions)
      .leftJoin(users, eq(users.id, versions.createdBy))
      .where(eq(versions.projectId, projectId))
      .orderBy(desc(versions.versionNo));
    return { versions: rows.map((r) => ({ ...r.version, createdByName: r.createdByName })) };
  });

  app.post("/projects/:id/versions/:versionId/activate", async (req) => {
    const user = await requireUser(req);
    const params = req.params as { id: string; versionId: string };
    const projectId = z.uuid().parse(params.id);
    const versionId = z.uuid().parse(params.versionId);
    await loadEditableProject(user, projectId);

    const [version] = await db
      .select({ id: versions.id, projectId: versions.projectId })
      .from(versions)
      .where(eq(versions.id, versionId));
    if (!version || version.projectId !== projectId) {
      throw new HttpError(404, "version_not_found", "版本不存在");
    }

    const [project] = await db
      .update(projects)
      .set({ currentVersionId: versionId, updatedAt: new Date() })
      .where(eq(projects.id, projectId))
      .returning();
    return { project };
  });

  app.get("/projects/:id/versions/:versionId/source.zip", async (req, reply) => {
    const user = await requireUser(req);
    const params = req.params as { id: string; versionId: string };
    const projectId = z.uuid().parse(params.id);
    const versionId = z.uuid().parse(params.versionId);
    const project = await loadVisibleProject(user, projectId);

    const [version] = await db
      .select({ id: versions.id, versionNo: versions.versionNo, sourceKey: versions.sourceKey })
      .from(versions)
      .where(and(eq(versions.id, versionId), eq(versions.projectId, projectId)));
    if (!version) throw new HttpError(404, "version_not_found", "版本不存在");

    const absPath = absStoragePath(version.sourceKey);
    let size: number;
    try {
      size = (await stat(absPath)).size;
    } catch {
      throw new HttpError(404, "source_not_found", "源码包不存在，可能该版本尚未生成完成");
    }

    const displayName = `${project.name}-v${version.versionNo}-source.zip`;
    const asciiName = `project-${projectId.slice(0, 8)}-v${version.versionNo}-source.zip`;
    const encodedName = encodeURIComponent(displayName).replace(/'/g, "%27");
    reply
      .header("Content-Type", "application/zip")
      .header("Content-Length", String(size))
      .header(
        "Content-Disposition",
        `attachment; filename="${asciiName}"; filename*=UTF-8''${encodedName}`,
      )
      .header("Cache-Control", "private, no-store");
    return reply.send(createReadStream(absPath));
  });
}
