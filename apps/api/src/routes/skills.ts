import { and, asc, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { LIMITS } from "@phalanx/shared";
import { projectSkillFiles, projectSkills, projects } from "@phalanx/db/schema";
import { requireUser } from "../auth";
import { db } from "../db";
import { loadEditableProject, loadVisibleProject } from "../lib/access";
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
  sourceUrl: projectSkills.sourceUrl,
  sourceCommit: projectSkills.sourceCommit,
  sourcePath: projectSkills.sourcePath,
  sourceCliVersion: projectSkills.sourceCliVersion,
  uploadedBy: projectSkills.uploadedBy,
  createdAt: projectSkills.createdAt,
  updatedAt: projectSkills.updatedAt,
};

// 技能目录的文件总数（含根目录 SKILL.md；附带文件存在 project_skill_files）
// 显式写表名：Drizzle 在 sql 模板里渲染列引用不带表前缀，子查询中的 "id" 会被解析成 f.id
const fileCountExpr = sql<number>`1 + (select count(*)::int from project_skill_files f where f.skill_id = "project_skills"."id")`;

const skillListColumns = {
  ...skillColumns,
  fileCount: fileCountExpr,
};

export async function skillRoutes(app: FastifyInstance) {
  app.get("/projects/:id/skills", async (req) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    await loadVisibleProject(user, projectId);
    const rows = await db
      .select(skillListColumns)
      .from(projectSkills)
      .where(eq(projectSkills.projectId, projectId))
      .orderBy(asc(projectSkills.createdAt));
    return { skills: rows };
  });

  // 单个技能详情：带完整 SKILL.md 正文与附带文件清单（不含文件内容），供查看 / 编辑弹窗使用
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
    const files = await db
      .select({ path: projectSkillFiles.path, sizeBytes: projectSkillFiles.sizeBytes })
      .from(projectSkillFiles)
      .where(eq(projectSkillFiles.skillId, skillId))
      .orderBy(asc(projectSkillFiles.path));
    return { skill: { ...skill, fileCount: files.length + 1, files } };
  });

  // multipart 上传：
  // - 字段 file：单个 .md（SKILL.md）或 .zip（技能包，可带一层顶层目录）
  // - 字段 files + paths（JSON 数组）：选择文件夹上传的整目录
  // SKILL.md 存 project_skills.content，其余文件按相对路径存 project_skill_files；
  // worker 每轮把整棵目录树重建到 /workspace/skills/<name>/，随 --skill 整目录交给 pi。
  app.post("/projects/:id/skills", async (req, reply) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    await editableProject(user, projectId);

    if (!req.isMultipart()) {
      throw new HttpError(400, "invalid_request", "请使用 multipart/form-data 上传（字段名 file 或 files）");
    }

    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(projectSkills)
      .where(eq(projectSkills.projectId, projectId));
    if (count >= LIMITS.maxSkillsPerProject) {
      throw tooManySkillsError(`每个项目最多上传 ${LIMITS.maxSkillsPerProject} 个技能`);
    }

    const upload = await readSkillUpload(req);
    const entries =
      upload.kind === "single" ? entriesFromSingle(upload.filename, upload.data) : upload.entries;
    const validated = validateSkillUpload(entries);
    const now = new Date();

    const created = await db
      .transaction(async (tx) => {
        const [skill] = await tx
          .insert(projectSkills)
          .values({
            projectId,
            name: validated.name,
            description: validated.description,
            content: validated.manifestContent,
            uploadedBy: user.id,
          })
          .returning(skillColumns);
        if (validated.files.length > 0) {
          await tx.insert(projectSkillFiles).values(
            validated.files.map((file) => ({
              skillId: skill!.id,
              path: file.path,
              data: file.data,
              sizeBytes: file.data.length,
            })),
          );
        }
        await tx.update(projects).set({ updatedAt: now }).where(eq(projects.id, projectId));
        return skill!;
      })
      .catch((err: unknown) => {
        if (pgErrorCode(err) === "23505") throw skillNameExistsError(validated.name);
        throw err;
      });

    reply.code(201);
    return { skill: { ...created, fileCount: validated.files.length + 1 } };
  });

  // 在线编辑 SKILL.md 全文：frontmatter 里的 name 可改，但要过与上传相同的校验与重名检查；附带文件保持不变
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
        if (pgErrorCode(err) === "23505") throw skillNameExistsError(name);
        throw err;
      });
    if (!updated) throw new HttpError(404, "skill_not_found", "技能不存在");
    const [{ count: extraCount }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(projectSkillFiles)
      .where(eq(projectSkillFiles.skillId, skillId));
    await db.update(projects).set({ updatedAt: now }).where(eq(projects.id, projectId));
    return { skill: { ...updated, fileCount: extraCount + 1 } };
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
