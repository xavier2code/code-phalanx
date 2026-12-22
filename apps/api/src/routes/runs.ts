import { and, asc, desc, eq, gt, inArray, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  ACTIVE_RUN_STATUSES,
  LIMITS,
  isTerminalRunStatus,
} from "@phalanx/shared";
import { materials, projects, providerCredentials, runEvents, runs, users } from "@phalanx/db/schema";
import { requireUser } from "../auth";
import { db } from "../db";
import {
  loadEditableProject,
  loadEditableRun,
  loadVisibleProject,
  loadVisibleRun,
} from "../lib/access";
import { HttpError } from "../lib/errors";
// DLP 规则的唯一来源（与守卫、材料转换同一份）
import { dlpScan } from "../../../../runner/resources/extensions/dlp-rules";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const createBody = z.object({
  prompt: z.string().trim().min(1).max(LIMITS.maxPromptChars),
  materialIds: z.array(z.uuid()).max(LIMITS.maxMaterialsPerProject).optional(),
  /** 本次生成使用的模型 Key；缺省仍为用户的默认 Key */
  credentialId: z.uuid().optional(),
});

async function loadDefaultCredential(userId: string) {
  const [cred] = await db
    .select()
    .from(providerCredentials)
    .where(and(eq(providerCredentials.userId, userId), eq(providerCredentials.isDefault, true)));
  return cred ?? null;
}

export async function runRoutes(app: FastifyInstance) {
  app.post("/projects/:id/runs", async (req, reply) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    const project = await loadEditableProject(user, projectId);
    const body = createBody.parse(req.body);

    // 入口 DLP：提示词里的高危密钥形态直接拒绝（它会原样进模型上下文；与 Mobius 对任务文本的 terminate 语义一致）
    const promptHits = dlpScan(body.prompt, "high");
    if (promptHits.length > 0) {
      throw new HttpError(
        400,
        "prompt_contains_secret",
        `提示词中疑似包含密钥（${promptHits.map((h) => h.label).join("、")}），请移除后再试`,
      );
    }

    const credential = body.credentialId
      ? (
          await db
            .select()
            .from(providerCredentials)
            .where(
              and(
                eq(providerCredentials.id, body.credentialId),
                eq(providerCredentials.userId, user.id),
              ),
            )
        )[0]
      : await loadDefaultCredential(user.id);
    if (!credential) {
      throw new HttpError(400, "no_model_key", "请先在「模型与 Key」里配置模型 Key 并设为默认");
    }
    if (!credential.defaultModel) {
      throw new HttpError(400, "no_default_model", "所选模型 Key 还没有指定模型");
    }

    const ready = await db
      .select({ id: materials.id })
      .from(materials)
      .where(and(eq(materials.projectId, project.id), eq(materials.status, "ready")));
    const readyIds = new Set(ready.map((r) => r.id));
    // 显式勾选的材料必须全部就绪，不能静默丢掉——否则用户以为用上了，实际没读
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

    const [active] = await db
      .select({ id: runs.id })
      .from(runs)
      .where(
        and(eq(runs.projectId, project.id), inArray(runs.status, [...ACTIVE_RUN_STATUSES])),
      );
    if (active) {
      throw new HttpError(409, "active_run_exists", "该项目已有进行中的生成任务");
    }

    const [run] = await db
      .insert(runs)
      .values({
        projectId: project.id,
        userId: user.id,
        prompt: body.prompt,
        materialIds,
        agentSessionId: project.agentSessionId,
        provider: credential.provider,
        model: credential.defaultModel,
        thinkingLevel: credential.thinkingLevel,
        credentialId: credential.id,
      })
      .returning()
      .catch((err: unknown) => {
        // 上面的活跃运行预检查有竞态窗口；部分唯一索引 runs_one_active_per_project 兜底，
        // 这里把 23505 翻译成 409，而不是让 Fastify 默认抛 500
        if ((err as { code?: string }).code === "23505") {
          throw new HttpError(409, "active_run_exists", "该项目已有进行中的生成任务");
        }
        throw err;
      });
    await db.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, project.id));

    reply.code(201);
    return { run };
  });

  app.get("/projects/:id/runs", async (req) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    await loadVisibleProject(user, projectId);
    // 是否发生过上下文压缩：运行结束后回放时用于标记「本轮整理过历史」
    // 注意：sql 模板里的 ${runs.id} 只会渲染成裸列名 "id"，在子查询作用域里会被
    // 解析成 run_events.id（bigint）而不是 runs.id（uuid），所以必须显式写表限定
    const compacted = sql<boolean>`exists (
      select 1 from run_events e
      where e.run_id = runs.id and e.kind = 'compaction'
        and e.payload->>'state' = 'end'
        and coalesce((e.payload->>'aborted')::boolean, false) = false
        and e.payload->>'errorMessage' is null
    )`;
    const rows = await db
      .select({
        run: runs,
        compacted,
        // 发起人姓名：多人项目里运行记录要显示是谁发起的
        userName: users.name,
      })
      .from(runs)
      .leftJoin(users, eq(users.id, runs.userId))
      .where(eq(runs.projectId, projectId))
      .orderBy(desc(runs.createdAt))
      .limit(50);
    return { runs: rows.map((r) => ({ ...r.run, compacted: r.compacted, userName: r.userName })) };
  });

  app.get("/runs/:runId", async (req) => {
    const user = await requireUser(req);
    const runId = z.uuid().parse((req.params as { runId: string }).runId);
    const run = await loadVisibleRun(user, runId);
    return { run };
  });

  app.post("/runs/:runId/cancel", async (req) => {
    const user = await requireUser(req);
    const runId = z.uuid().parse((req.params as { runId: string }).runId);
    const run = await loadEditableRun(user, runId);
    const now = new Date();

    if (run.status === "queued") {
      const [updated] = await db
        .update(runs)
        .set({ status: "canceled", finishedAt: now, updatedAt: now })
        .where(and(eq(runs.id, run.id), eq(runs.status, "queued")))
        .returning();
      return { run: updated };
    }
    if (run.status === "publishing") {
      // publishing 阶段 worker 已停止轮询取消标记，收下请求只会被静默忽略
      throw new HttpError(409, "run_publishing", "正在发布版本，无法取消");
    }
    if ((ACTIVE_RUN_STATUSES as readonly string[]).includes(run.status)) {
      const [updated] = await db
        .update(runs)
        .set({ cancelRequestedAt: now, updatedAt: now })
        .where(eq(runs.id, run.id))
        .returning();
      return { run: updated };
    }
    throw new HttpError(409, "run_not_active", "运行已结束，无法取消");
  });

  // SSE：Last-Event-ID 或 ?after=seq 断点续传；MVP 用轮询，后续可换 LISTEN/NOTIFY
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

    const deadline = Date.now() + 20 * 60 * 1000;
    try {
      while (!raw.destroyed && Date.now() < deadline) {
        const events = await db
          .select()
          .from(runEvents)
          .where(and(eq(runEvents.runId, run.id), gt(runEvents.seq, lastSeq)))
          .orderBy(asc(runEvents.seq))
          .limit(200);
        for (const ev of events) {
          lastSeq = ev.seq;
          raw.write(
            `id: ${ev.seq}\nevent: ${ev.kind}\ndata: ${JSON.stringify({ seq: ev.seq, ...(ev.payload as object) })}\n\n`,
          );
        }
        const [current] = await db
          .select({ status: runs.status })
          .from(runs)
          .where(eq(runs.id, run.id));
        if (current && isTerminalRunStatus(current.status) && events.length === 0) {
          raw.write(`event: done\ndata: ${JSON.stringify({ status: current.status })}\n\n`);
          break;
        }
        await sleep(400);
      }
    } catch (err) {
      req.log.error({ err }, "sse error");
    } finally {
      raw.end();
    }
  });
}
