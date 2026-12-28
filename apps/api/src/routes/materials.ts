import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { asc, eq, sql, and, ne } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { LIMITS } from "@phalanx/shared";
import { materials, projects } from "@phalanx/db/schema";
import { requireUser } from "../auth";
import { db } from "../db";
import { loadEditableProject, loadVisibleProject } from "../lib/access";
import { HttpError } from "../lib/errors";
import { absStoragePath, uploadRelKey } from "../lib/storage";

const MAX_FILENAME_CHARS = 160;

function fileTooLargeError(): HttpError {
  const mb = Math.floor(LIMITS.maxUploadBytes / 1024 / 1024);
  return new HttpError(413, "file_too_large", `单个文件不能超过 ${mb}MB`);
}

function isTooLarge(err: unknown): boolean {
  return (err as { code?: string })?.code === "FST_REQ_FILE_TOO_LARGE";
}

// 去掉客户端可能带上的路径，只保留文件名本身
function cleanFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 材料文件名必须清理控制字符，规则有意如此
  return base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
}

function truncateFilename(filename: string, ext: string): string {
  if (filename.length <= MAX_FILENAME_CHARS) return filename;
  return `${filename.slice(0, MAX_FILENAME_CHARS - ext.length - 1)}.${ext}`;
}

export async function materialRoutes(app: FastifyInstance) {
  app.get("/projects/:id/materials", async (req) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    await loadVisibleProject(user, projectId);
    const rows = await db
      .select({
        id: materials.id,
        filename: materials.filename,
        ext: materials.ext,
        sizeBytes: materials.sizeBytes,
        status: materials.status,
        error: materials.error,
        dlpHits: materials.dlpHits,
        createdAt: materials.createdAt,
      })
      .from(materials)
      .where(eq(materials.projectId, projectId))
      .orderBy(asc(materials.createdAt));
    return { materials: rows };
  });

  // multipart 单文件（字段名 file）→ 校验 → 流式落盘并同时算 sha256 → 插入 materials(pending) 入队
  // worker 轮询 pending 材料，用 pi-runner 里的 markitdown 转成 Markdown 后置为 ready
  app.post("/projects/:id/materials", async (req, reply) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    await loadEditableProject(user, projectId);

    if (!req.isMultipart()) {
      throw new HttpError(400, "invalid_request", "请使用 multipart/form-data 上传（字段名 file）");
    }

    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(materials)
      .where(eq(materials.projectId, projectId));
    if (count >= LIMITS.maxMaterialsPerProject) {
      throw new HttpError(
        400,
        "too_many_materials",
        `每个项目最多保留 ${LIMITS.maxMaterialsPerProject} 份材料`,
      );
    }

    let file: Awaited<ReturnType<typeof req.file>>;
    try {
      file = await req.file();
    } catch (err) {
      if (isTooLarge(err)) throw fileTooLargeError();
      throw err;
    }
    if (!file) {
      throw new HttpError(400, "file_required", "没有收到文件（字段名 file）");
    }

    const rawName = cleanFilename(file.filename ?? "");
    const extMatch = /\.([A-Za-z0-9]+)$/.exec(rawName);
    const ext = extMatch ? extMatch[1]!.toLowerCase() : "";
    if (!rawName || !(LIMITS.allowedExts as readonly string[]).includes(ext)) {
      file.file.resume();
      throw new HttpError(400, "unsupported_file_type", "只支持 .docx / .md / .pdf 文件");
    }
    const filename = truncateFilename(rawName, ext);

    const materialId = randomUUID();
    const relKey = uploadRelKey(projectId, materialId, ext);
    const absPath = absStoragePath(relKey);
    await mkdir(path.dirname(absPath), { recursive: true });

    const hash = createHash("sha256");
    let size = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        hash.update(chunk);
        size += chunk.length;
        callback(null, chunk);
      },
    });

    try {
      await pipeline(file.file, meter, createWriteStream(absPath, { flags: "wx" }));
    } catch (err) {
      await rm(path.dirname(absPath), { recursive: true, force: true });
      if (isTooLarge(err)) throw fileTooLargeError();
      const code = (err as { code?: string }).code ?? "";
      const msg = (err as Error).message ?? "";
      if (code.startsWith("FST_") || /unexpected end of form|premature close|aborted|truncated/i.test(msg)) {
        throw new HttpError(400, "upload_failed", "上传中断或文件格式损坏，请重试");
      }
      throw err;
    }
    if (size === 0) {
      await rm(path.dirname(absPath), { recursive: true, force: true });
      throw new HttpError(400, "empty_file", "文件内容为空");
    }

    try {
      const [material] = await db
        .insert(materials)
        .values({
          id: materialId,
          projectId,
          uploadedBy: user.id,
          filename,
          ext,
          mime: file.mimetype || null,
          sizeBytes: size,
          sha256: hash.digest("hex"),
          storageKey: relKey,
          status: "pending",
        })
        .returning({
          id: materials.id,
          filename: materials.filename,
          ext: materials.ext,
          sizeBytes: materials.sizeBytes,
          status: materials.status,
          createdAt: materials.createdAt,
        });
      await db.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, projectId));
      reply.code(201);
      return { material };
    } catch (err) {
      await rm(path.dirname(absPath), { recursive: true, force: true });
      throw err;
    }
  });

  app.delete("/projects/:id/materials/:materialId", async (req) => {
    const user = await requireUser(req);
    const params = req.params as { id: string; materialId: string };
    const projectId = z.uuid().parse(params.id);
    const materialId = z.uuid().parse(params.materialId);
    await loadEditableProject(user, projectId);

    // 与 worker 的抢占（pending → converting）通过行锁串行：正在转换的材料拒绝删除
    const [removed] = await db
      .delete(materials)
      .where(
        and(
          eq(materials.id, materialId),
          eq(materials.projectId, projectId),
          ne(materials.status, "converting"),
        ),
      )
      .returning({
        id: materials.id,
        storageKey: materials.storageKey,
        mdKey: materials.mdKey,
      });

    if (!removed) {
      const [existing] = await db
        .select({ status: materials.status })
        .from(materials)
        .where(and(eq(materials.id, materialId), eq(materials.projectId, projectId)));
      if (!existing) throw new HttpError(404, "material_not_found", "材料不存在");
      if (existing.status === "converting") {
        throw new HttpError(409, "material_converting", "材料正在解析中，请稍后再删除");
      }
      throw new HttpError(409, "material_busy", "材料状态刚发生变化，请重试");
    }

    // 行已删除，文件清理失败只记日志；workspace/inputs 每次运行都会整体重建，无需处理
    try {
      await Promise.all([
        rm(path.dirname(absStoragePath(removed.storageKey)), { recursive: true, force: true }),
        ...(removed.mdKey ? [rm(absStoragePath(removed.mdKey), { force: true })] : []),
      ]);
    } catch (err) {
      req.log.error({ err, materialId }, "cleanup material files failed");
    }

    await db.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, projectId));
    return { ok: true };
  });
}
