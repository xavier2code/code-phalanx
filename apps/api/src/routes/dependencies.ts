import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { dependencyRequests, runs } from "@phalanx/db/schema";
import { requireUser } from "../auth";
import { db } from "../db";
import { loadEditableRun } from "../lib/access";
import { HttpError } from "../lib/errors";

const decisionBody = z.object({ decision: z.enum(["deny", "allow"]) });

export async function dependencyRoutes(app: FastifyInstance) {
  app.post("/dependency-requests/:id/decision", async (req) => {
    const user = await requireUser(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const { decision } = decisionBody.parse(req.body);
    const [existing] = await db.select().from(dependencyRequests).where(eq(dependencyRequests.id, id));
    if (!existing) throw new HttpError(404, "dependency_request_not_found", "依赖申请不存在");
    await loadEditableRun(user, existing.runId);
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
          updatedAt: now,
        })
        .where(eq(dependencyRequests.id, id))
        .returning();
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
}
