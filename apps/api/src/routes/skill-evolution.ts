/** Skill 自进化建议：项目级开关 + 建议列表 / 采纳 / 忽略。
 * 开关与建议都按项目隔离；采纳 = 新建会话起草（由前端走现有 conversations + runs 接口），
 * 本路由只负责标记状态；起草完成后由前端走现有技能上传接口入库（同一套 validateSkillUpload 校验）。
 */
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { skillSuggestions, projects } from "@phalanx/db/schema";
import { requireUser } from "../auth";
import { db } from "../db";
import { HttpError } from "../lib/errors";
import { loadEditableProject, loadVisibleProject } from "../lib/access";

export async function skillEvolutionRoutes(app: FastifyInstance) {
  // 建议列表（含过期推导：pending 且超过 expires_at 的视为 expired）
  app.get("/projects/:id/skill-suggestions", async (req) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    await loadVisibleProject(user, projectId);
    const rows = await db
      .select()
      .from(skillSuggestions)
      .where(eq(skillSuggestions.projectId, projectId))
      .orderBy(skillSuggestions.createdAt);
    const now = new Date();
    return {
      suggestions: rows.map((row) => ({
        id: row.id,
        name: row.name,
        description: row.description,
        reason: row.reason,
        draft: row.draft,
        status: row.status === "pending" && row.expiresAt <= now ? "expired" : row.status,
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
      })),
    };
  });

  // 采纳：标记 accepted，由前端接着新建会话起草；不在这里创建技能
  app.post("/projects/:id/skill-suggestions/:suggestionId/accept", async (req) => {
    const user = await requireUser(req);
    const { id, suggestionId } = req.params as { id: string; suggestionId: string };
    await loadEditableProject(user, id);
    const [row] = await db
      .update(skillSuggestions)
      .set({ status: "accepted", createdBy: user.id })
      .where(and(eq(skillSuggestions.id, suggestionId), eq(skillSuggestions.projectId, id), eq(skillSuggestions.status, "pending")))
      .returning({ id: skillSuggestions.id, name: skillSuggestions.name, draft: skillSuggestions.draft });
    if (!row) throw new HttpError(409, "suggestion_not_pending", "建议已被处理或已过期");
    return { suggestion: row };
  });

  // 忽略：标记 dismissed
  app.post("/projects/:id/skill-suggestions/:suggestionId/dismiss", async (req) => {
    const user = await requireUser(req);
    const { id, suggestionId } = req.params as { id: string; suggestionId: string };
    await loadEditableProject(user, id);
    const [row] = await db
      .update(skillSuggestions)
      .set({ status: "dismissed" })
      .where(and(eq(skillSuggestions.id, suggestionId), eq(skillSuggestions.projectId, id), eq(skillSuggestions.status, "pending")))
      .returning({ id: skillSuggestions.id });
    if (!row) throw new HttpError(409, "suggestion_not_pending", "建议已被处理或已过期");
    return { ok: true };
  });

  // 项目开关：Skill 自进化建议
  app.patch("/projects/:id/skill-evolution", async (req) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    await loadEditableProject(user, projectId);
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    const [row] = await db.update(projects).set({ skillEvolutionEnabled: enabled, updatedAt: new Date() })
      .where(eq(projects.id, projectId)).returning({ enabled: projects.skillEvolutionEnabled });
    return { enabled: row!.enabled };
  });
}
