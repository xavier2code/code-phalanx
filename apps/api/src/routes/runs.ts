import {
  dependencyRequests,
  materials,
  projectConversations,
  projects,
  providerCredentials,
  runEvents,
  runFiles,
  runFollowUpSuggestions,
  runSessionEntries,
  runs,
  sessionOperations,
} from "@phalanx/db/schema";
import { ACTIVE_RUN_STATUSES, isTerminalRunStatus, LIMITS } from "@phalanx/shared";
import { and, asc, desc, eq, gt, inArray, notInArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { dlpScan } from "../../../../runner/resources/extensions/dlp-rules";
import { requireUser } from "../auth";
import { db, pool } from "../db";
import { loadEditableConversation, loadEditableProject, loadEditableRun, loadVisibleRun } from "../lib/access";
import { HttpError, pgErrorCode } from "../lib/errors";
import { readConcurrency } from "../lib/platform-settings";
import { runEventBus } from "../lib/run-event-bus";
import { presentRunFile } from "../lib/run-file-presenter";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 取消运行时把尚未结束的依赖申请一并拒绝，避免前端仍显示审批中或 Worker 继续安装后覆盖状态。 */
async function cancelRunDependencyRequests(tx: any, runId: string, userId: string, now: Date): Promise<void> {
  await tx
    .update(dependencyRequests)
    .set({
      status: "denied",
      decision: "deny",
      error: "用户取消了运行",
      decidedBy: userId,
      decidedAt: now,
      finishedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(dependencyRequests.runId, runId),
        notInArray(dependencyRequests.status, ["succeeded", "failed", "denied"]),
      ),
    );
}

function finalMessageText(payload: unknown): string | null {
  const content = (payload as { content?: unknown } | null)?.content;
  if (!Array.isArray(content)) return null;
  const text = content
    .filter((block) => (block as { type?: unknown })?.type === "text")
    .map((block) => (block as { text?: unknown }).text)
    .filter((value): value is string => typeof value === "string")
    .join("\n\n");
  return text || null;
}

const createBody = z.object({
  prompt: z.string().trim().min(1).max(LIMITS.maxPromptChars),
  materialIds: z.array(z.uuid()).max(LIMITS.maxMaterialsPerProject).optional(),
  credentialId: z.uuid().optional(),
});

async function loadDefaultCredential(userId: string) {
  const [credential] = await db
    .select()
    .from(providerCredentials)
    .where(and(eq(providerCredentials.userId, userId), eq(providerCredentials.isDefault, true)));
  return credential ?? null;
}

export async function runRoutes(app: FastifyInstance) {
  /** 顶栏只展示本人会话任务；全局计数仍用于说明平台队列负载。 */
  app.get("/runs/active", async (req) => {
    const user = await requireUser(req);
    const active = [...ACTIVE_RUN_STATUSES];
    const { rows } = await pool.query<{
      id: string;
      project_id: string;
      project_name: string;
      status: string;
      prompt: string;
      created_at: Date;
      started_at: Date | null;
      user_id: string;
      user_name: string | null;
    }>(
      `SELECT r.id, r.project_id, p.name AS project_name, r.status, r.prompt,
              r.created_at, r.started_at, r.user_id, u.name AS user_name
         FROM runs r
         JOIN projects p ON p.id = r.project_id
         LEFT JOIN users u ON u.id = r.user_id
        WHERE r.status = ANY($1::text[]) AND r.user_id = $2
        ORDER BY r.created_at`,
      [active, user.id],
    );
    const { rows: counts } = await pool.query<{ status: string; n: string }>(
      `SELECT status, count(*)::text AS n FROM runs WHERE status = ANY($1::text[]) GROUP BY status`,
      [active],
    );
    let running = 0;
    let queued = 0;
    for (const count of counts) {
      const n = Number(count.n);
      if (count.status === "queued") queued += n;
      else running += n;
    }
    const concurrency = await readConcurrency();
    const { rows: aheadRows } = await pool.query<{ id: string; ahead: number }>(
      `SELECT q.id,
              (row_number() OVER (ORDER BY q.created_at, q.id) - 1)::int AS ahead
         FROM runs q WHERE q.status = 'queued'`,
    );
    const aheadOf = new Map(aheadRows.map((row) => [row.id, row.ahead]));
    const { rows: durationRows } = await pool.query<{ d: number }>(
      `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) AS d
         FROM (SELECT duration_ms FROM runs
                WHERE status = 'succeeded' AND duration_ms IS NOT NULL
                ORDER BY created_at DESC LIMIT 50) t`,
    );
    const medianMs = durationRows[0]?.d == null ? null : Math.round(Number(durationRows[0].d));
    const eta = (ahead: number): number | null => {
      if (medianMs == null) return null;
      return Math.round(((Math.ceil(ahead / concurrency) + 0.5) * medianMs) / 1000);
    };
    return {
      running,
      queued,
      concurrency,
      runs: rows.map((row) => {
        const ahead = aheadOf.get(row.id) ?? 0;
        return {
          id: row.id,
          projectId: row.project_id,
          projectName: row.project_name,
          status: row.status,
          prompt: row.prompt,
          createdAt: row.created_at,
          startedAt: row.started_at,
          userId: row.user_id,
          userName: row.user_name,
          isMine: true,
          queuePosition: row.status === "queued" ? ahead + 1 : null,
          estimatedWaitSec: row.status === "queued" ? eta(ahead) : null,
        };
      }),
    };
  });

  /** 项目工作区共享，生成与会话操作仍需项目级互斥。 */
  async function assertNoActiveRun(projectId: string): Promise<void> {
    const [active] = await db
      .select({ id: runs.id })
      .from(runs)
      .where(and(eq(runs.projectId, projectId), inArray(runs.status, [...ACTIVE_RUN_STATUSES])));
    if (active) throw new HttpError(409, "active_run_exists", "该项目已有进行中的生成任务");
    const [operation] = await db
      .select({ id: sessionOperations.id })
      .from(sessionOperations)
      .where(and(eq(sessionOperations.projectId, projectId), inArray(sessionOperations.status, ["queued", "running"])));
    if (operation) throw new HttpError(409, "session_operation_active", "该项目正在整理或重置会话，请完成后再生成");
  }

  /** 每次提交都是所选会话中的新 Run，并复用该会话的 Pi Session。 */
  app.post("/conversations/:conversationId/runs", async (req, reply) => {
    const user = await requireUser(req);
    const conversationId = z.uuid().parse((req.params as { conversationId: string }).conversationId);
    const body = createBody.parse(req.body);
    const conversation = await loadEditableConversation(user, conversationId);
    const project = await loadEditableProject(user, conversation.projectId);
    if (project.status === "archived") throw new HttpError(409, "project_archived", "项目已归档，恢复后才能生成");

    const promptHits = dlpScan(body.prompt, "high");
    if (promptHits.length > 0) {
      throw new HttpError(
        400,
        "prompt_contains_secret",
        `提示词中疑似包含密钥（${promptHits.map((hit) => hit.label).join("、")}），请移除后再试`,
      );
    }
    const credential = body.credentialId
      ? (
          await db
            .select()
            .from(providerCredentials)
            .where(and(eq(providerCredentials.id, body.credentialId), eq(providerCredentials.userId, user.id)))
        )[0]
      : await loadDefaultCredential(user.id);
    if (!credential) throw new HttpError(400, "no_model_key", "请先在「设置 → 模型与 Key」里配置模型 Key 并设为默认");
    if (!credential.defaultModel) throw new HttpError(400, "no_default_model", "所选模型 Key 还没有指定模型");

    const ready = await db
      .select({ id: materials.id })
      .from(materials)
      .where(and(eq(materials.projectId, project.id), eq(materials.status, "ready")));
    const readyIds = new Set(ready.map((material) => material.id));
    if (body.materialIds && body.materialIds.length > 0) {
      const notReady = body.materialIds.filter((id) => !readyIds.has(id));
      if (notReady.length > 0) {
        throw new HttpError(
          409,
          "materials_not_ready",
          `所选材料中有 ${notReady.length} 份尚未转换完成或转换失败，请等待转换完成或取消勾选`,
        );
      }
    }
    const materialIds = body.materialIds && body.materialIds.length > 0 ? [...body.materialIds] : [...readyIds];
    await assertNoActiveRun(project.id);

    const [run] = await db
      .insert(runs)
      .values({
        projectId: project.id,
        userId: user.id,
        conversationId: conversation.id,
        agentSessionId: conversation.agentSessionId,
        prompt: body.prompt,
        materialIds,
        provider: credential.provider,
        model: credential.defaultModel,
        thinkingLevel: credential.thinkingLevel,
        credentialId: credential.id,
      })
      .returning()
      .catch((error: unknown) => {
        if (pgErrorCode(error) === "23505") throw new HttpError(409, "active_run_exists", "该项目已有进行中的生成任务");
        throw error;
      });
    const now = new Date();
    await db.update(projectConversations).set({ updatedAt: now }).where(eq(projectConversations.id, conversation.id));
    await db.update(projects).set({ updatedAt: now }).where(eq(projects.id, project.id));
    reply.code(201);
    return { run };
  });

  app.get("/runs/:runId/details", async (req) => {
    const user = await requireUser(req);
    const runId = z.uuid().parse((req.params as { runId: string }).runId);
    const run = await loadVisibleRun(user, runId);
    const [entries, files, finalMessage, dependencies, suggestions] = await Promise.all([
      db
        .select()
        .from(runSessionEntries)
        .where(eq(runSessionEntries.runId, run.id))
        .orderBy(asc(runSessionEntries.createdAt), asc(runSessionEntries.entryId)),
      db.select().from(runFiles).where(eq(runFiles.runId, run.id)).orderBy(asc(runFiles.category), asc(runFiles.path)),
      db
        .select({ payload: runEvents.payload })
        .from(runEvents)
        .where(and(eq(runEvents.runId, run.id), eq(runEvents.kind, "message")))
        .orderBy(desc(runEvents.seq))
        .limit(1),
      db
        .select()
        .from(dependencyRequests)
        .where(eq(dependencyRequests.runId, run.id))
        .orderBy(asc(dependencyRequests.createdAt)),
      // 追问建议只对成功的 Run 展示：失败 / 中止的 Run 里的半成品建议不显示
      run.status === "succeeded"
        ? db
            .select({ idx: runFollowUpSuggestions.idx, text: runFollowUpSuggestions.text })
            .from(runFollowUpSuggestions)
            .where(eq(runFollowUpSuggestions.runId, run.id))
            .orderBy(asc(runFollowUpSuggestions.idx))
        : Promise.resolve([]),
    ]);
    return {
      run,
      entries,
      files: files.map(presentRunFile),
      dependencyRequests: dependencies,
      finalResponse: finalMessageText(finalMessage[0]?.payload),
      suggestions,
    };
  });

  app.get("/runs/:runId", async (req) => {
    const user = await requireUser(req);
    const runId = z.uuid().parse((req.params as { runId: string }).runId);
    return { run: await loadVisibleRun(user, runId) };
  });

  app.post("/runs/:runId/cancel", async (req) => {
    const user = await requireUser(req);
    const runId = z.uuid().parse((req.params as { runId: string }).runId);
    const run = await loadEditableRun(user, runId);
    const now = new Date();
    if (run.status === "waiting_approval" || run.status === "queued") {
      const [updated] = await db.transaction(async (tx) => {
        const [runRow] = await tx
          .update(runs)
          .set({
            status: "canceled",
            ...(run.status === "waiting_approval" ? { cancelRequestedAt: now } : {}),
            finishedAt: now,
            updatedAt: now,
          })
          .where(and(eq(runs.id, run.id), eq(runs.status, run.status)))
          .returning();
        if (!runRow) throw new HttpError(409, "run_not_active", "运行状态已变化，请重试");
        await cancelRunDependencyRequests(tx, run.id, user.id, now);
        return [runRow];
      });
      return { run: updated };
    }
    if (run.status === "publishing") throw new HttpError(409, "run_publishing", "正在更新当前预览，无法取消");
    if ((ACTIVE_RUN_STATUSES as readonly string[]).includes(run.status)) {
      const [updated] = await db.transaction(async (tx) => {
        const [runRow] = await tx
          .update(runs)
          .set({ cancelRequestedAt: now, updatedAt: now })
          .where(eq(runs.id, run.id))
          .returning();
        await cancelRunDependencyRequests(tx, run.id, user.id, now);
        return [runRow];
      });
      return { run: updated };
    }
    throw new HttpError(409, "run_not_active", "运行已结束，无法取消");
  });

  app.get("/runs/:runId/events", async (req, reply) => {
    const user = await requireUser(req);
    const runId = z.uuid().parse((req.params as { runId: string }).runId);
    const run = await loadVisibleRun(user, runId);
    const query = req.query as { after?: string };
    let lastSeq = Number(query.after ?? req.headers["last-event-id"] ?? 0);
    if (!Number.isFinite(lastSeq) || lastSeq < 0) lastSeq = 0;
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    // 立即发出注释帧，让代理与客户端确认连接已建立；EventSource 会忽略它。
    raw.write(": connected\n\n");
    let finished = false;
    // 通知与兜底补拉串行执行，避免同一连接上的并发查询打乱事件顺序。
    let chain: Promise<void> = Promise.resolve();
    const push = async () => {
      if (finished || raw.destroyed) return;
      const events = await db
        .select()
        .from(runEvents)
        .where(and(eq(runEvents.runId, run.id), gt(runEvents.seq, lastSeq)))
        .orderBy(asc(runEvents.seq))
        .limit(200);
      for (const event of events) {
        lastSeq = event.seq;
        raw.write(
          `id: ${event.seq}\nevent: ${event.kind}\ndata: ${JSON.stringify({ seq: event.seq, ...(event.payload as object) })}\n\n`,
        );
      }
      const [current] = await db.select({ status: runs.status }).from(runs).where(eq(runs.id, run.id));
      if (current && isTerminalRunStatus(current.status)) {
        raw.write(`event: done\ndata: ${JSON.stringify({ status: current.status })}\n\n`);
        finished = true;
      }
    };
    const trigger = () => {
      chain = chain.then(push).catch((err) => {
        req.log.warn({ err }, "run event push failed");
      });
      return chain;
    };
    const unsubscribe = runEventBus.subscribe(run.id, () => { void trigger(); });
    const deadline = Date.now() + 20 * 60 * 1000;
    try {
      await trigger();
      // 通知负责即时推送；5 秒兜底补拉覆盖 LISTEN 断线或通知丢失。
      while (!raw.destroyed && !finished && Date.now() < deadline) {
        await sleep(5000);
        if (!raw.destroyed && !finished) await trigger();
      }
    } finally {
      unsubscribe();
      if (!raw.destroyed) raw.end();
    }
  });
}
