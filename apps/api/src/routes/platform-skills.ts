import { asc, eq, sql } from "drizzle-orm";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { LIMITS, parseSkillManifest, SKILL_MANIFEST_FILENAME } from "@phalanx/shared";
import { platformSkillFiles, platformSkills } from "@phalanx/db/schema";
import { requireAdmin, requireUser } from "../auth";
import { db } from "../db";
import { HttpError, pgErrorCode } from "../lib/errors";
import {
  entriesFromSingle,
  patchSkillBody,
  readSkillUpload,
  skillNameExistsError,
  tooManySkillsError,
  validateSkillContent,
  validateSkillUpload,
} from "../lib/skill-upload";

// 平台级技能：管理员维护、对所有项目生效；成员只读。
// 上传 / 校验 / 限制 / DLP 与项目技能共用 lib/skill-upload 的同一套管线。

const skillColumns = {
  id: platformSkills.id,
  name: platformSkills.name,
  description: platformSkills.description,
  uploadedBy: platformSkills.uploadedBy,
  createdAt: platformSkills.createdAt,
  updatedAt: platformSkills.updatedAt,
};

// 与项目技能相同：显式写表名，避免 Drizzle 渲染成裸 "id" 在子查询里解析成 f.id
const fileCountExpr = sql<number>`1 + (select count(*)::int from platform_skill_files f where f.skill_id = "platform_skills"."id")`;

const skillListColumns = {
  ...skillColumns,
  fileCount: fileCountExpr,
};

export async function platformSkillRoutes(app: FastifyInstance) {
  // 内置技能随 runner 镜像分发，只读展示；必须注册在 /:skillId 之前
  app.get("/platform/skills/builtin", async (req) => {
    await requireUser(req);
    const root = fileURLToPath(new URL("../../../../runner/resources/skills", import.meta.url));
    const entries = await readdir(root, { withFileTypes: true });
    const skills = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const content = await readFile(path.join(root, entry.name, SKILL_MANIFEST_FILENAME), "utf8");
      const parsed = parseSkillManifest(content);
      if (!parsed.ok) throw new HttpError(500, "builtin_skill_invalid", `内置技能 ${entry.name} 格式无效`);
      skills.push({
        id: `builtin:${parsed.name}`,
        name: parsed.name,
        description: parsed.description,
        content,
        files: [],
        fileCount: 1,
        builtin: true,
        updatedAt: null,
      });
    }
    return { skills };
  });

  app.get("/platform/skills", async (req) => {
    await requireUser(req);
    const rows = await db
      .select(skillListColumns)
      .from(platformSkills)
      .orderBy(asc(platformSkills.createdAt));
    return { skills: rows };
  });

  // 详情带完整 SKILL.md 正文与附带文件清单（不含文件内容）
  app.get("/platform/skills/:skillId", async (req) => {
    await requireUser(req);
    const skillId = z.uuid().parse((req.params as { skillId: string }).skillId);
    const [skill] = await db
      .select({ ...skillColumns, content: platformSkills.content })
      .from(platformSkills)
      .where(eq(platformSkills.id, skillId));
    if (!skill) throw new HttpError(404, "skill_not_found", "技能不存在");
    const files = await db
      .select({ path: platformSkillFiles.path, sizeBytes: platformSkillFiles.sizeBytes })
      .from(platformSkillFiles)
      .where(eq(platformSkillFiles.skillId, skillId))
      .orderBy(asc(platformSkillFiles.path));
    return { skill: { ...skill, fileCount: files.length + 1, files } };
  });

  // 管理员上传：与项目技能相同的 multipart（file .md/.zip 或 files+paths 文件夹）
  app.post("/platform/skills", async (req, reply) => {
    const admin = await requireAdmin(req);
    if (!req.isMultipart()) {
      throw new HttpError(400, "invalid_request", "请使用 multipart/form-data 上传（字段名 file 或 files）");
    }

    const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(platformSkills);
    if (count >= LIMITS.maxPlatformSkills) {
      throw tooManySkillsError(`平台最多上传 ${LIMITS.maxPlatformSkills} 个技能`);
    }

    const upload = await readSkillUpload(req);
    const entries =
      upload.kind === "single" ? entriesFromSingle(upload.filename, upload.data) : upload.entries;
    const validated = validateSkillUpload(entries);

    const created = await db
      .transaction(async (tx) => {
        const [skill] = await tx
          .insert(platformSkills)
          .values({
            name: validated.name,
            description: validated.description,
            content: validated.manifestContent,
            uploadedBy: admin.id,
          })
          .returning(skillColumns);
        if (validated.files.length > 0) {
          await tx.insert(platformSkillFiles).values(
            validated.files.map((file) => ({
              skillId: skill!.id,
              path: file.path,
              data: file.data,
              sizeBytes: file.data.length,
            })),
          );
        }
        return skill!;
      })
      .catch((err: unknown) => {
        if (pgErrorCode(err) === "23505") throw skillNameExistsError(validated.name);
        throw err;
      });

    reply.code(201);
    return { skill: { ...created, fileCount: validated.files.length + 1 } };
  });

  // 在线编辑 SKILL.md 全文：与上传同一套校验；附带文件保持不变
  app.patch("/platform/skills/:skillId", async (req) => {
    await requireAdmin(req);
    const skillId = z.uuid().parse((req.params as { skillId: string }).skillId);
    const { content } = patchSkillBody.parse(req.body);
    const { name, description } = validateSkillContent(content, "保存");
    const [updated] = await db
      .update(platformSkills)
      .set({ name, description, content, updatedAt: new Date() })
      .where(eq(platformSkills.id, skillId))
      .returning(skillColumns)
      .catch((err: unknown) => {
        if (pgErrorCode(err) === "23505") throw skillNameExistsError(name);
        throw err;
      });
    if (!updated) throw new HttpError(404, "skill_not_found", "技能不存在");
    const [{ count: extraCount }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(platformSkillFiles)
      .where(eq(platformSkillFiles.skillId, skillId));
    return { skill: { ...updated, fileCount: extraCount + 1 } };
  });

  // 删除技能，附带文件由外键 ON DELETE CASCADE 一并删除
  app.delete("/platform/skills/:skillId", async (req) => {
    await requireAdmin(req);
    const skillId = z.uuid().parse((req.params as { skillId: string }).skillId);
    const [deleted] = await db
      .delete(platformSkills)
      .where(eq(platformSkills.id, skillId))
      .returning({ id: platformSkills.id });
    if (!deleted) throw new HttpError(404, "skill_not_found", "技能不存在");
    return { ok: true };
  });
}
