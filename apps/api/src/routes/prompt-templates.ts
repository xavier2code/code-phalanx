import { and, desc, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { LIMITS } from "@phalanx/shared";
import { promptTemplates } from "@phalanx/db/schema";
import { requireUser } from "../auth";
import { db } from "../db";
import { loadEditableProject, loadVisibleProject } from "../lib/access";
import { HttpError, pgErrorCode } from "../lib/errors";

const templateBody = z.object({
  name: z.string().trim().min(1).max(LIMITS.maxNameChars),
  prompt: z.string().trim().min(1).max(LIMITS.maxPromptChars),
});

async function editableProject(user: Parameters<typeof loadEditableProject>[0], projectId: string) {
  const project = await loadEditableProject(user, projectId);
  if (project.status === "archived") {
    throw new HttpError(409, "project_archived", "项目已归档，恢复后才能修改模板");
  }
  return project;
}

export async function promptTemplateRoutes(app: FastifyInstance) {
  app.get("/projects/:id/prompt-templates", async (req) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    await loadVisibleProject(user, projectId);
    const rows = await db
      .select()
      .from(promptTemplates)
      .where(eq(promptTemplates.projectId, projectId))
      .orderBy(desc(promptTemplates.updatedAt))
      .limit(LIMITS.maxTemplatesPerProject);
    return { templates: rows };
  });

  app.post("/projects/:id/prompt-templates", async (req, reply) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    await editableProject(user, projectId);
    const body = templateBody.parse(req.body);
    const [count] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(promptTemplates)
      .where(eq(promptTemplates.projectId, projectId));
    if ((count?.n ?? 0) >= LIMITS.maxTemplatesPerProject) {
      throw new HttpError(409, "too_many_templates", `每个项目最多保存 ${LIMITS.maxTemplatesPerProject} 个模板`);
    }
    const [template] = await db
      .insert(promptTemplates)
      .values({ projectId, name: body.name, prompt: body.prompt, createdBy: user.id })
      .returning()
      .catch((err: unknown) => {
        if (pgErrorCode(err) === "23505") {
          throw new HttpError(409, "template_name_exists", "已有同名模板，请换一个名称");
        }
        throw err;
      });
    reply.code(201);
    return { template };
  });

  app.patch("/projects/:id/prompt-templates/:templateId", async (req) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    const templateId = z.uuid().parse((req.params as { templateId: string }).templateId);
    await editableProject(user, projectId);
    const body = templateBody.parse(req.body);
    const [template] = await db
      .update(promptTemplates)
      .set({ name: body.name, prompt: body.prompt, updatedAt: new Date() })
      .where(and(eq(promptTemplates.id, templateId), eq(promptTemplates.projectId, projectId)))
      .returning()
      .catch((err: unknown) => {
        if (pgErrorCode(err) === "23505") {
          throw new HttpError(409, "template_name_exists", "已有同名模板，请换一个名称");
        }
        throw err;
      });
    if (!template) throw new HttpError(404, "template_not_found", "模板不存在");
    return { template };
  });

  app.delete("/projects/:id/prompt-templates/:templateId", async (req) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    const templateId = z.uuid().parse((req.params as { templateId: string }).templateId);
    await editableProject(user, projectId);
    const [deleted] = await db
      .delete(promptTemplates)
      .where(and(eq(promptTemplates.id, templateId), eq(promptTemplates.projectId, projectId)))
      .returning({ id: promptTemplates.id });
    if (!deleted) throw new HttpError(404, "template_not_found", "模板不存在");
    return { ok: true };
  });
}
