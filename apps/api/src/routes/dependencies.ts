import { desc, eq, ilike, or } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { parseDependencyRequestInput } from "@phalanx/shared";
import { dependencyRequests, dependencyWhitelist, runs } from "@phalanx/db/schema";
import { requireAdmin, requireUser } from "../auth";
import { db } from "../db";
import { loadEditableRun } from "../lib/access";
import { HttpError } from "../lib/errors";

const decisionBody = z.object({ decision: z.enum(["deny", "allow", "allow_whitelist"]) });
const whitelistBody = z.object({
  name: z.string().trim(),
  version: z.string().trim(),
  note: z.string().trim().max(500).optional(),
});
const packageWhitelistPatchBody = z.object({
  enabled: z.boolean().optional(),
  note: z.string().trim().max(500).nullable().optional(),
}).refine((body) => Object.values(body).some((value) => value !== undefined));

export async function dependencyRoutes(app: FastifyInstance) {
  app.post("/dependency-requests/:id/decision", async (req) => {
    const user = await requireUser(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const { decision } = decisionBody.parse(req.body);
    const [existing] = await db.select().from(dependencyRequests).where(eq(dependencyRequests.id, id));
    if (!existing) throw new HttpError(404, "dependency_request_not_found", "依赖申请不存在");
    await loadEditableRun(user, existing.runId);
    if (decision === "allow_whitelist" && user.role !== "admin") {
      throw new HttpError(403, "dependency_whitelist_admin_only", "只有平台管理员可以加入系统白名单");
    }
    if (decision === "allow_whitelist" && existing.ecosystem !== "npm") {
      throw new HttpError(400, "package_exception_npm_only", "包级例外规则目前仅用于 npm；其他生态请使用仓库与 namespace 策略");
    }
    if (existing.status !== "pending_approval") {
      throw new HttpError(409, "dependency_request_decided", "该依赖申请已经处理");
    }

    const request = await db.transaction(async (tx) => {
      const [current] = await tx.select().from(dependencyRequests).where(eq(dependencyRequests.id, id)).for("update");
      if (!current || current.status !== "pending_approval") {
        throw new HttpError(409, "dependency_request_decided", "该依赖申请已经处理");
      }
      const now = new Date();
      const [updated] = await tx
        .update(dependencyRequests)
        .set({
          status: decision === "deny" ? "denied" : "approved",
          decision,
          decidedBy: user.id,
          decidedAt: now,
          whitelistAdded: decision === "allow_whitelist",
          updatedAt: now,
        })
        .where(eq(dependencyRequests.id, id))
        .returning();
      if (decision === "allow_whitelist") {
        const dependencies = current.dependencies.length > 0 ? current.dependencies : [{ name: current.name, version: current.version }];
        for (const dependency of dependencies) {
          await tx
            .insert(dependencyWhitelist)
            .values({
              name: dependency.name,
              version: dependency.version,
              enabled: true,
              note: `由依赖变更集 ${current.id} 加入`,
              createdBy: user.id,
            })
            .onConflictDoUpdate({
              target: [dependencyWhitelist.name, dependencyWhitelist.version],
              set: { enabled: true, updatedAt: now },
            });
        }
      }
      const [run] = await tx.select().from(runs).where(eq(runs.id, current.runId)).for("update");
      if (run?.status === "waiting_approval") {
        await tx
          .update(runs)
          .set({
            status: "queued",
            resumeDependencyRequestId: current.id,
            workerId: null,
            lockedAt: null,
            cancelRequestedAt: null,
            finishedAt: null,
            errorCode: null,
            errorMessage: null,
            updatedAt: now,
          })
          .where(eq(runs.id, run.id));
      }
      return updated;
    });
    return { request };
  });

  app.get("/admin/dependency-whitelist", async (req) => {
    await requireAdmin(req);
    const query = z.object({ q: z.string().trim().max(214).optional() }).parse(req.query ?? {});
    const conditions = query.q
      ? or(ilike(dependencyWhitelist.name, `%${query.q}%`), ilike(dependencyWhitelist.version, `%${query.q}%`))
      : undefined;
    const entries = await db
      .select()
      .from(dependencyWhitelist)
      .where(conditions)
      .orderBy(desc(dependencyWhitelist.updatedAt));
    return { entries };
  });

  app.post("/admin/dependency-whitelist", async (req, reply) => {
    const user = await requireAdmin(req);
    const body = whitelistBody.parse(req.body);
    let input;
    try {
      input = parseDependencyRequestInput({ ...body, reason: "平台设置白名单" });
    } catch (error) {
      throw new HttpError(400, "invalid_dependency", (error as Error).message);
    }
    const [entry] = await db
      .insert(dependencyWhitelist)
      .values({ name: input.name, version: input.version, note: body.note || null, createdBy: user.id })
      .onConflictDoUpdate({
        target: [dependencyWhitelist.name, dependencyWhitelist.version],
        set: { enabled: true, note: body.note || null, updatedAt: new Date() },
      })
      .returning();
    reply.code(201);
    return { entry };
  });

  app.patch("/admin/dependency-whitelist/:id", async (req) => {
    await requireAdmin(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const body = packageWhitelistPatchBody.parse(req.body);
    const [entry] = await db
      .update(dependencyWhitelist)
      .set({ ...body, updatedAt: new Date() })
      .where(eq(dependencyWhitelist.id, id))
      .returning();
    if (!entry) throw new HttpError(404, "dependency_whitelist_not_found", "白名单条目不存在");
    return { entry };
  });

  app.delete("/admin/dependency-whitelist/:id", async (req) => {
    await requireAdmin(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const [entry] = await db.delete(dependencyWhitelist).where(eq(dependencyWhitelist.id, id)).returning({ id: dependencyWhitelist.id });
    if (!entry) throw new HttpError(404, "dependency_whitelist_not_found", "白名单条目不存在");
    return { ok: true };
  });
}
