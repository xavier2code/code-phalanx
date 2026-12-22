import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { and, asc, eq, ne } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { runFiles, versions } from "@phalanx/db/schema";
import { requireUser } from "../auth";
import { db } from "../db";
import { loadVisibleProject, loadVisibleRun } from "../lib/access";
import { HttpError } from "../lib/errors";
import { presentRunFile } from "../lib/run-file-presenter";
import { absDataPath, dataDir } from "../lib/storage";

const INLINE_TEXT_LIMIT = 2 * 1024 * 1024;

async function resolveExistingFile(key: string): Promise<string> {
  let root: string;
  let target: string;
  try {
    root = await realpath(path.resolve(dataDir));
    target = await realpath(absDataPath(key));
  } catch {
    throw new HttpError(404, "file_not_found", "文件不存在或已被删除");
  }
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    throw new HttpError(403, "unsafe_file_path", "文件路径不安全");
  }
  return target;
}

export async function artifactRoutes(app: FastifyInstance) {
  app.get("/projects/:id/versions/:versionId/files", async (req) => {
    const user = await requireUser(req);
    const params = z.object({ id: z.uuid(), versionId: z.uuid() }).parse(req.params);
    await loadVisibleProject(user, params.id);
    const [version] = await db
      .select({ id: versions.id })
      .from(versions)
      .where(and(eq(versions.id, params.versionId), eq(versions.projectId, params.id)));
    if (!version) throw new HttpError(404, "version_not_found", "版本不存在");
    const rows = await db
      .select()
      .from(runFiles)
      .where(and(eq(runFiles.versionId, version.id), ne(runFiles.changeType, "deleted")))
      .orderBy(asc(runFiles.category), asc(runFiles.path));
    return { files: rows.map(presentRunFile) };
  });

  app.get("/files/:fileId", async (req, reply) => {
    const user = await requireUser(req);
    const fileId = z.uuid().parse((req.params as { fileId: string }).fileId);
    const query = req.query as { revision?: string; download?: string };
    const revision = query.revision === "before" || query.revision === "converted" ? query.revision : "after";
    const [file] = await db.select().from(runFiles).where(eq(runFiles.id, fileId));
    if (!file) throw new HttpError(404, "file_not_found", "文件不存在");
    await loadVisibleRun(user, file.runId);

    const metadata = (file.metadata ?? {}) as Record<string, unknown>;
    const key = revision === "before"
      ? file.beforeStorageKey
      : revision === "converted"
        ? (typeof metadata.convertedStorageKey === "string" ? metadata.convertedStorageKey : null)
        : file.storageKey;
    if (!key) throw new HttpError(404, "file_revision_not_found", "该文件版本不存在");
    const absPath = await resolveExistingFile(key);
    const info = await stat(absPath);
    if (!info.isFile()) throw new HttpError(404, "file_not_found", "文件不存在");
    const download = query.download === "1";
    const textPreview = ["code", "markdown", "json", "html", "office"].includes(file.previewKind);
    if (!download && textPreview && info.size > INLINE_TEXT_LIMIT) {
      throw new HttpError(413, "preview_too_large", "文件过大，请下载后查看");
    }

    const mime = revision === "converted"
      ? "text/markdown; charset=utf-8"
      : file.mime ?? "application/octet-stream";
    const filename = path.basename(file.path).replace(/["\r\n]/g, "_");
    const asciiName = filename.replace(/[^\x20-\x7E]/g, "_") || "file";
    reply
      .header("Content-Type", mime)
      .header("Content-Length", info.size)
      .header("X-Content-Type-Options", "nosniff")
      .header("Cache-Control", "private, no-store")
      .header(
        "Content-Disposition",
        `${download ? "attachment" : "inline"}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(filename).replace(/'/g, "%27")}`,
      );
    if (!download && file.previewKind === "html" && revision !== "converted") {
      reply.header(
        "Content-Security-Policy",
        "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:",
      );
    } else if (!download && file.previewKind === "image") {
      reply.header("Content-Security-Policy", "sandbox; default-src 'none'");
    }
    return reply.send(createReadStream(absPath));
  });
}
