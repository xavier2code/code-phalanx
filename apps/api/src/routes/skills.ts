import { and, asc, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { LIMITS, RESERVED_SKILL_NAMES, parseSkillManifest } from "@phalanx/shared";
import { projectSkills, projects } from "@phalanx/db/schema";
import { requireUser } from "../auth";
import { db } from "../db";
import { loadEditableProject, loadVisibleProject } from "../lib/access";
import { HttpError, pgErrorCode } from "../lib/errors";
// DLP 规则的唯一来源（与守卫、材料转换同一份）
import { dlpScan } from "../../../../runner/resources/extensions/dlp-rules";

const MAX_SKILL_KB = Math.round(LIMITS.maxSkillBytes / 1024);

function skillTooLargeError(): HttpError {
  return new HttpError(413, "skill_too_large", `单个技能文件不能超过 ${MAX_SKILL_KB}KB`);
}

function isTooLarge(err: unknown): boolean {
  return (err as { code?: string })?.code === "FST_REQ_FILE_TOO_LARGE";
}

// 去掉客户端可能带上的路径，只保留文件名本身
function cleanFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  return base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
}

async function editableProject(user: Parameters<typeof loadEditableProject>[0], projectId: string) {
  const project = await loadEditableProject(user, projectId);
  if (project.status === "archived") {
    throw new HttpError(409, "project_archived", "项目已归档，恢复后才能修改技能");
  }
  return project;
}

const skillColumns = {
  id: projectSkills.id,
  name: projectSkills.name,
  description: projectSkills.description,
  uploadedBy: projectSkills.uploadedBy,
  createdAt: projectSkills.createdAt,
  updatedAt: projectSkills.updatedAt,
};

const patchSkillBody = z.object({
  content: z.string().min(1).max(LIMITS.maxSkillBytes),
});

// 上传与在线编辑共用同一套内容校验：大小、UTF-8、frontmatter、保留名与 DLP
function validateSkillContent(content: string, action: "上传" | "保存"): { name: string; description: string } {
  if (Buffer.byteLength(content, "utf8") > LIMITS.maxSkillBytes) throw skillTooLargeError();
  if (content.includes("\0")) {
    throw new HttpError(400, "invalid_skill", "技能必须是 UTF-8 编码的文本内容");
  }
  const parsed = parseSkillManifest(content);
  if (!parsed.ok) {
    throw new HttpError(400, "invalid_skill", parsed.error);
  }
  if ((RESERVED_SKILL_NAMES as readonly string[]).includes(parsed.name)) {
    throw new HttpError(
      400,
      "skill_name_reserved",
      `名称「${parsed.name}」是平台内置技能的保留名，请修改 frontmatter 里的 name`,
    );
  }
  const hits = dlpScan(content, "high");
  if (hits.length > 0) {
    throw new HttpError(
      400,
      "skill_contains_secret",
      `技能内容中疑似包含密钥（${hits.map((h) => h.label).join("、")}），请移除后再${action}`,
    );
  }
  return { name: parsed.name, description: parsed.description };
}

export async function skillRoutes(app: FastifyInstance) {
  app.get("/projects/:id/skills", async (req) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    await loadVisibleProject(user, projectId);
    const rows = await db
      .select(skillColumns)
      .from(projectSkills)
      .where(eq(projectSkills.projectId, projectId))
      .orderBy(asc(projectSkills.createdAt));
    return { skills: rows };
  });

  // 单个技能详情：带完整 SKILL.md 正文，供查看 / 编辑弹窗使用（列表接口不回传正文）
  app.get("/projects/:id/skills/:skillId", async (req) => {
    const user = await requireUser(req);
    const params = req.params as { id: string; skillId: string };
    const projectId = z.uuid().parse(params.id);
    const skillId = z.uuid().parse(params.skillId);
    await loadVisibleProject(user, projectId);
    const [skill] = await db
      .select({ ...skillColumns, content: projectSkills.content })
      .from(projectSkills)
      .where(and(eq(projectSkills.id, skillId), eq(projectSkills.projectId, projectId)));
    if (!skill) throw new HttpError(404, "skill_not_found", "技能不存在");
    return { skill };
  });

  // multipart 单文件（字段名 file）：只接受单个 .md（SKILL.md 格式，frontmatter 含 name / description）。
  // 内容存库；worker 每轮把它写成 /workspace/skills/<name>/SKILL.md，随 --skill 整目录交给 pi。
  app.post("/projects/:id/skills", async (req, reply) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    await editableProject(user, projectId);

    if (!req.isMultipart()) {
      throw new HttpError(400, "invalid_request", "请使用 multipart/form-data 上传（字段名 file）");
    }

    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(projectSkills)
      .where(eq(projectSkills.projectId, projectId));
    if (count >= LIMITS.maxSkillsPerProject) {
      throw new HttpError(
        409,
        "too_many_skills",
        `每个项目最多上传 ${LIMITS.maxSkillsPerProject} 个技能`,
      );
    }

    let file;
    try {
      file = await req.file();
    } catch (err) {
      if (isTooLarge(err)) throw skillTooLargeError();
      throw err;
    }
    if (!file) {
      throw new HttpError(400, "file_required", "没有收到文件（字段名 file）");
    }

    const filename = cleanFilename(file.filename ?? "");
    if (!filename.toLowerCase().endsWith(".md")) {
      file.file.resume();
      throw new HttpError(400, "unsupported_file_type", "技能只支持单个 .md 文件（SKILL.md 格式）");
    }

    let buffer: Buffer;
    try {
      buffer = await file.toBuffer();
    } catch (err) {
      if (isTooLarge(err)) throw skillTooLargeError();
      throw err;
    }
    if (buffer.length === 0) {
      throw new HttpError(400, "empty_file", "文件内容为空");
    }
    if (buffer.length > LIMITS.maxSkillBytes) {
      throw skillTooLargeError();
    }
    if (buffer.includes(0)) {
      throw new HttpError(400, "invalid_skill", "请上传 UTF-8 编码的文本 .md 文件");
    }

    const content = buffer.toString("utf8");
    const { name, description } = validateSkillContent(content, "上传");

    const [skill] = await db
      .insert(projectSkills)
      .values({
        projectId,
        name,
        description,
        content,
        uploadedBy: user.id,
      })
      .returning(skillColumns)
      .catch((err: unknown) => {
        if (pgErrorCode(err) === "23505") {
          throw new HttpError(
            409,
            "skill_name_exists",
            `已有同名技能「${name}」，请修改 frontmatter 里的 name`,
          );
        }
        throw err;
      });
    await db.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, projectId));
    reply.code(201);
    return { skill };
  });

  // 在线编辑 SKILL.md 全文：frontmatter 里的 name 可改，但要过与上传相同的校验与重名检查
  app.patch("/projects/:id/skills/:skillId", async (req) => {
    const user = await requireUser(req);
    const params = req.params as { id: string; skillId: string };
    const projectId = z.uuid().parse(params.id);
    const skillId = z.uuid().parse(params.skillId);
    await editableProject(user, projectId);
    const { content } = patchSkillBody.parse(req.body);
    const { name, description } = validateSkillContent(content, "保存");
    const now = new Date();
    const [updated] = await db
      .update(projectSkills)
      .set({ name, description, content, updatedAt: now })
      .where(and(eq(projectSkills.id, skillId), eq(projectSkills.projectId, projectId)))
      .returning(skillColumns)
      .catch((err: unknown) => {
        if (pgErrorCode(err) === "23505") {
          throw new HttpError(
            409,
            "skill_name_exists",
            `已有同名技能「${name}」，请修改 frontmatter 里的 name`,
          );
        }
        throw err;
      });
    if (!updated) throw new HttpError(404, "skill_not_found", "技能不存在");
    await db.update(projects).set({ updatedAt: now }).where(eq(projects.id, projectId));
    return { skill: updated };
  });

  app.delete("/projects/:id/skills/:skillId", async (req) => {
    const user = await requireUser(req);
    const params = req.params as { id: string; skillId: string };
    const projectId = z.uuid().parse(params.id);
    const skillId = z.uuid().parse(params.skillId);
    await editableProject(user, projectId);
    const [deleted] = await db
      .delete(projectSkills)
      .where(and(eq(projectSkills.id, skillId), eq(projectSkills.projectId, projectId)))
      .returning({ id: projectSkills.id });
    if (!deleted) throw new HttpError(404, "skill_not_found", "技能不存在");
    await db.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, projectId));
    return { ok: true };
  });
}
