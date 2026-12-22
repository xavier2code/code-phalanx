import { and, eq, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { isValidSkillName, normalizeSkillSource } from "@phalanx/shared";
import { skillImports } from "@phalanx/db/schema";
import { requireUser, type SessionUser } from "../auth";
import { db } from "../db";
import { loadEditableProject, loadVisibleProject } from "../lib/access";
import { HttpError } from "../lib/errors";

const sourceBody = z.object({
  scope: z.enum(["platform", "project"]),
  projectId: z.uuid().optional(),
  sourceUrl: z.string().trim().min(1).max(500),
});
const discoverBody = sourceBody;
const installBody = sourceBody.extend({
  skillName: z.string().trim().max(64).refine(isValidSkillName, "技能名称格式无效"),
});

async function authorize(user: SessionUser, scope: "platform" | "project", projectId?: string) {
  if (scope === "platform") {
    if (projectId) throw new HttpError(400, "invalid_request", "平台技能不应指定项目");
    await requireAdminUser(user);
    return null;
  }
  if (!projectId) throw new HttpError(400, "invalid_request", "项目技能必须指定项目");
  const project = await loadEditableProject(user, projectId);
  if (project.status === "archived") throw new HttpError(409, "project_archived", "项目已归档，恢复后才能安装技能");
  return projectId;
}

async function requireAdminUser(user: SessionUser) {
  if (user.role !== "admin") throw new HttpError(403, "forbidden", "只有管理员可以安装平台技能");
}

async function enqueue(req: FastifyRequest, kind: "discover" | "install") {
  const user = await requireUser(req);
  const body = kind === "discover" ? discoverBody.parse(req.body) : installBody.parse(req.body);
  const projectId = await authorize(user, body.scope, body.projectId);
  const sourceUrl = normalizeSkillSource(body.sourceUrl);
  if (!sourceUrl) {
    throw new HttpError(400, "invalid_skill_source", "只支持公开 GitHub 仓库地址或 owner/repo，不接受凭据、SSH、本地路径或查询参数");
  }
  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(skillImports)
    .where(and(eq(skillImports.requestedBy, user.id), sql`${skillImports.status} IN ('queued', 'running')`));
  if (count >= 3) throw new HttpError(429, "too_many_skill_imports", "同时最多执行 3 个仓库导入，请等待当前任务完成");
  const [job] = await db
    .insert(skillImports)
    .values({
      kind,
      scope: body.scope,
      projectId,
      requestedBy: user.id,
      sourceUrl,
      skillName: kind === "install" ? (body as z.infer<typeof installBody>).skillName : null,
    })
    .returning();
  return { import: job };
}

export async function skillImportRoutes(app: FastifyInstance) {
  app.post("/skills/imports/discover", async (req, reply) => {
    const result = await enqueue(req, "discover");
    reply.code(202);
    return result;
  });
  app.post("/skills/imports", async (req, reply) => {
    const result = await enqueue(req, "install");
    reply.code(202);
    return result;
  });
  app.get("/skills/imports/:id", async (req) => {
    const user = await requireUser(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const [job] = await db.select().from(skillImports).where(eq(skillImports.id, id));
    if (!job) throw new HttpError(404, "skill_import_not_found", "导入任务不存在");
    if (job.scope === "project" && job.projectId) await loadVisibleProject(user, job.projectId);
    return { import: job };
  });
}
