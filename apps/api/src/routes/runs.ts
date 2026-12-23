import { and, asc, desc, eq, gt, inArray, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  ACTIVE_RUN_STATUSES,
  LIMITS,
  isTerminalRunStatus,
} from "@phalanx/shared";
import {
  materials,
  projects,
  providerCredentials,
  runEvents,
  runFiles,
  runMessages,
  runSessionEntries,
  runs,
  sessionOperations,
  users,
  versions,
} from "@phalanx/db/schema";
import { requireUser } from "../auth";
import { db, pool } from "../db";
import { readConcurrency } from "../lib/platform-settings";
import {
  loadEditableProject,
  loadEditableRun,
  loadVisibleProject,
  loadVisibleRun,
} from "../lib/access";
import { HttpError, pgErrorCode } from "../lib/errors";
import { presentRunFile } from "../lib/run-file-presenter";
// DLP 规则的唯一来源（与守卫、材料转换同一份）
import { dlpScan } from "../../../../runner/resources/extensions/dlp-rules";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
  /** 本次生成使用的模型 Key；缺省仍为用户的默认 Key */
  credentialId: z.uuid().optional(),
  /** 从历史成功版本继续：同时恢复其源码快照和关联 Run 的 Pi 终点 */
  baseVersionId: z.uuid().optional(),
  /** 首次从某条历史 Run 派生新路径；后续续写请使用 /runs/:runId/messages */
  parentRunId: z.uuid().optional(),
});

const messageBody = createBody.extend({
  baseVersionId: z.undefined().optional(),
});

const restoreBody = z.object({
  /** 要重放回工作区的历史版本 */
  versionId: z.uuid(),
});

async function loadDefaultCredential(userId: string) {
  const [cred] = await db
    .select()
    .from(providerCredentials)
    .where(and(eq(providerCredentials.userId, userId), eq(providerCredentials.isDefault, true)));
  return cred ?? null;
}

export async function runRoutes(app: FastifyInstance) {
  /**
   * 跨项目的活跃任务：顶栏指示与完成通知用（任务由 worker 服务端执行，离开页面不会中断）。
   * 可见性 = 项目 owner / 成员 / admin；isMine 标记自己发起的（只有自己的才发通知）。
   * 必须注册在 `/runs/:runId` 之前：静态路由优先于参数路由，写在这里是为了不依赖路由器的优先级实现。
   */
  app.get("/runs/active", async (req) => {
    const user = await requireUser(req);
    const isAdmin = user.role === "admin";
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
        WHERE r.status = ANY($1::text[])
          AND ($2::boolean
               OR p.owner_id = $3
               OR EXISTS (SELECT 1 FROM project_members m
                           WHERE m.project_id = p.id AND m.user_id = $3))
        ORDER BY r.created_at`,
      [active, isAdmin, user.id],
    );
    // 全局负载：用于告诉用户「现在是否需要排队」
    const { rows: counts } = await pool.query<{ status: string; n: string }>(
      `SELECT status, count(*)::text AS n FROM runs WHERE status = ANY($1::text[]) GROUP BY status`,
      [active],
    );
    let running = 0;
    let queued = 0;
    for (const c of counts) {
      const n = Number(c.n);
      if (c.status === "queued") queued += n;
      else running += n;
    }
    const concurrency = await readConcurrency();
    // 排队位置按全局 FIFO（claimNextRun 的 ORDER BY created_at）计算：
    // 位置 = 排在自己前面、且对全平台可见的 queued 数 + 1。用最近 50 次成功运行的中位耗时估等待，
    // 没有历史数据时不给 ETA（宁可不说，也不编一个）
    const { rows: aheadRows } = await pool.query<{ id: string; ahead: number }>(
      `SELECT q.id,
              (SELECT count(*)::int FROM runs o
                WHERE o.status = 'queued' AND o.created_at < q.created_at) AS ahead
         FROM runs q WHERE q.status = 'queued'`,
    );
    const aheadOf = new Map(aheadRows.map((r) => [r.id, r.ahead]));
    const { rows: durRows } = await pool.query<{ d: number }>(
      `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) AS d
         FROM (SELECT duration_ms FROM runs
                WHERE status = 'succeeded' AND duration_ms IS NOT NULL
                ORDER BY created_at DESC LIMIT 50) t`,
    );
    const medianMs = durRows[0]?.d == null ? null : Math.round(Number(durRows[0].d));
    const eta = (ahead: number): number | null => {
      if (medianMs == null) return null;
      // 并发为 c 时，前面 ahead 个任务大约需要 ceil(ahead / c) 批；再加半批作为当前批次已跑部分的近似
      return Math.round(((Math.ceil(ahead / concurrency) + 0.5) * medianMs) / 1000);
    };
    return {
      running,
      queued,
      concurrency,
      runs: rows.map((r) => {
        const ahead = aheadOf.get(r.id) ?? 0;
        return {
          id: r.id,
          projectId: r.project_id,
          projectName: r.project_name,
          status: r.status,
          prompt: r.prompt,
          createdAt: r.created_at,
          startedAt: r.started_at,
          userId: r.user_id,
          userName: r.user_name,
          isMine: r.user_id === user.id,
          queuePosition: r.status === "queued" ? ahead + 1 : null,
          estimatedWaitSec: r.status === "queued" ? eta(ahead) : null,
        };
      }),
    };
  });

  /** 项目已有进行中的生成任务（含 restore）或会话操作时 409；部分唯一索引兜底并发 */
  async function assertNoActiveRun(projectId: string): Promise<void> {
    const [active] = await db
      .select({ id: runs.id, kind: runs.kind })
      .from(runs)
      .where(and(eq(runs.projectId, projectId), inArray(runs.status, [...ACTIVE_RUN_STATUSES])));
    if (active) {
      throw new HttpError(409, "active_run_exists", "该项目已有进行中的生成任务");
    }
    const [operation] = await db
      .select({ id: sessionOperations.id })
      .from(sessionOperations)
      .where(and(eq(sessionOperations.projectId, projectId), inArray(sessionOperations.status, ["queued", "running"])));
    if (operation) {
      throw new HttpError(409, "session_operation_active", "该项目正在整理或重置会话，请完成后再生成");
    }
  }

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
      throw new HttpError(400, "no_model_key", "请先在「设置 → 模型与 Key」里配置模型 Key 并设为默认");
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

    await assertNoActiveRun(project.id);

    let baseVersionId = project.workspaceVersionId;
    let parentRunId: string | null = body.parentRunId ?? null;
    let parentEntryId: string | null = null;
    if (body.baseVersionId) {
      const [base] = await db
        .select({
          id: versions.id,
          runId: versions.runId,
          endEntryId: runs.endEntryId,
          runStatus: runs.status,
        })
        .from(versions)
        .leftJoin(runs, eq(runs.id, versions.runId))
        .where(and(eq(versions.id, body.baseVersionId), eq(versions.projectId, project.id)));
      const [snapshot] = base
        ? await db
            .select({ id: runFiles.id })
            .from(runFiles)
            .where(and(eq(runFiles.versionId, base.id), eq(runFiles.category, "source")))
            .limit(1)
        : [];
      if (!base?.runId || base.runStatus !== "succeeded" || !base.endEntryId || !snapshot) {
        throw new HttpError(409, "branch_base_unavailable", "该旧版本缺少可恢复的源码或会话终点，不能作为分支起点");
      }
      baseVersionId = base.id;
      parentRunId = base.runId;
      parentEntryId = base.endEntryId;
    } else if (body.parentRunId) {
      const [parent] = await db
        .select({ id: runs.id, endEntryId: runs.endEntryId, versionId: runs.versionId })
        .from(runs)
        .where(and(eq(runs.id, body.parentRunId), eq(runs.projectId, project.id)));
      if (!parent?.endEntryId) {
        throw new HttpError(409, "continuation_unavailable", "该历史记录还没有可续写的 Pi 会话终点");
      }
      parentEntryId = parent.endEntryId;
      baseVersionId = parent.versionId ?? baseVersionId;
    }

    const [run] = await db
      .insert(runs)
      .values({
        projectId: project.id,
        userId: user.id,
        prompt: body.prompt,
        materialIds,
        agentSessionId: project.agentSessionId,
        baseVersionId,
        parentRunId,
        parentEntryId,
        provider: credential.provider,
        model: credential.defaultModel,
        thinkingLevel: credential.thinkingLevel,
        credentialId: credential.id,
      })
      .returning()
      .catch((err: unknown) => {
        // 上面的活跃运行预检查有竞态窗口；部分唯一索引 runs_one_active_per_project 兜底，
        // 这里把 23505 翻译成 409，而不是让 Fastify 默认抛 500
        if (pgErrorCode(err) === "23505") {
          throw new HttpError(409, "active_run_exists", "该项目已有进行中的生成任务");
        }
        throw err;
      });
    await db.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, project.id));

    reply.code(201);
    return { run };
  });

  /** 在当前 Run 路径上追加一条续写消息；不新建 Run、不改变 parentRunId。 */
  app.post("/runs/:runId/messages", async (req, reply) => {
    const user = await requireUser(req);
    const runId = z.uuid().parse((req.params as { runId: string }).runId);
    const parentRun = await loadEditableRun(user, runId);
    if (!parentRun.endEntryId) {
      throw new HttpError(409, "continuation_unavailable", "该历史记录还没有可续写的 Pi 会话终点");
    }
    const body = messageBody.parse(req.body);
    const promptHits = dlpScan(body.prompt, "high");
    if (promptHits.length > 0) {
      throw new HttpError(400, "prompt_contains_secret", `提示词中疑似包含密钥（${promptHits.map((h) => h.label).join("、")}），请移除后再试`);
    }

    const credential = body.credentialId
      ? (await db
          .select()
          .from(providerCredentials)
          .where(and(eq(providerCredentials.id, body.credentialId), eq(providerCredentials.userId, user.id))))[0]
      : parentRun.credentialId
        ? (await db.select().from(providerCredentials).where(eq(providerCredentials.id, parentRun.credentialId)))[0]
        : await loadDefaultCredential(user.id);
    if (!credential) throw new HttpError(400, "no_model_key", "请先在「设置 → 模型与 Key」里配置模型 Key 并设为默认");
    if (!credential.defaultModel) throw new HttpError(400, "no_default_model", "所选模型 Key 还没有指定模型");

    const ready = await db
      .select({ id: materials.id })
      .from(materials)
      .where(and(eq(materials.projectId, parentRun.projectId), eq(materials.status, "ready")));
    const readyIds = new Set(ready.map((r) => r.id));
    if (body.materialIds && body.materialIds.length > 0) {
      const notReady = body.materialIds.filter((id) => !readyIds.has(id));
      if (notReady.length > 0) {
        throw new HttpError(409, "materials_not_ready", `所选材料中有 ${notReady.length} 份尚未转换完成或转换失败，请等待转换完成或取消勾选`);
      }
    }
    const materialIds = body.materialIds && body.materialIds.length > 0 ? [...body.materialIds] : [...readyIds];
    await assertNoActiveRun(parentRun.projectId);
    const [{ nextSeq }] = await db
      .select({ nextSeq: sql<number>`COALESCE(MAX(seq), 0) + 1` })
      .from(runMessages)
      .where(eq(runMessages.runId, parentRun.id));
    const [message] = await db
      .insert(runMessages)
      .values({
        runId: parentRun.id,
        seq: nextSeq,
        prompt: body.prompt,
        materialIds,
        credentialId: credential.id,
      })
      .returning();
    await db
      .update(runs)
      .set({
        status: "queued",
        baseVersionId: parentRun.versionId ?? parentRun.baseVersionId,
        cancelRequestedAt: null,
        finishedAt: null,
        durationMs: null,
        errorCode: null,
        errorMessage: null,
        updatedAt: new Date(),
      })
      .where(eq(runs.id, parentRun.id));
    await db.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, parentRun.projectId));
    reply.code(201);
    return { run: parentRun, message };
  });

  /**
   * 从历史版本继续创作：把该版本的 source.zip 重放回工作区并发布为新版本（不调模型，不花 token）。
   * 仍走 worker 队列而不是在 API 里直接改文件：API 不该碰工作区，且必须与生成任务互斥
   * （runs_one_active_per_project 天然保证）。worker 会换新的 agent 会话，避免旧记忆与新代码不一致。
   */
  app.post("/projects/:id/versions/:versionId/restore", async (req, reply) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    const versionId = z.uuid().parse((req.params as { versionId: string }).versionId);
    const project = await loadEditableProject(user, projectId);
    restoreBody.parse({ versionId });

    const [version] = await db
      .select({ id: versions.id, projectId: versions.projectId, versionNo: versions.versionNo, sourceKey: versions.sourceKey })
      .from(versions)
      .where(eq(versions.id, versionId));
    if (!version || version.projectId !== projectId) {
      throw new HttpError(404, "version_not_found", "版本不存在");
    }
    if (!version.sourceKey) {
      throw new HttpError(409, "version_source_missing", "该版本没有源码包，无法恢复");
    }
    await assertNoActiveRun(projectId);

    // 提示词不来自用户，写成可读的说明；它会在版本列表与运行记录里展示
    const prompt = `从 v${version.versionNo} 恢复为当前工作区`;
    const [run] = await db
      .insert(runs)
      .values({
        projectId,
        userId: user.id,
        prompt,
        materialIds: [],
        agentSessionId: project.agentSessionId,
        kind: "restore",
        restoreFromVersionId: versionId,
      })
      .returning()
      .catch((err: unknown) => {
        if (pgErrorCode(err) === "23505") {
          throw new HttpError(409, "active_run_exists", "该项目已有进行中的生成任务");
        }
        throw err;
      });
    await db.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, projectId));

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

  app.get("/projects/:id/tree", async (req) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    const project = await loadVisibleProject(user, projectId);
    const [allRuns, allVersions] = await Promise.all([
      db.select().from(runs).where(eq(runs.projectId, projectId)).orderBy(asc(runs.createdAt)),
      db.select().from(versions).where(eq(versions.projectId, projectId)).orderBy(asc(versions.createdAt)),
    ]);
    const snapshotRows = allRuns.length
      ? await db
          .select({ runId: runFiles.runId })
          .from(runFiles)
          .where(inArray(runFiles.runId, allRuns.map((run) => run.id)))
          .groupBy(runFiles.runId)
      : [];
    const snapshotRuns = new Set(snapshotRows.map((row) => row.runId));
    const runMap = new Map(allRuns.map((run) => [run.id, run]));
    return {
      currentVersionId: project.currentVersionId,
      workspaceVersionId: project.workspaceVersionId,
      runs: allRuns.map((run) => ({
        id: run.id,
        projectId,
        parentRunId: run.parentRunId,
        parentEntryId: run.parentEntryId,
        startEntryId: run.startEntryId,
        endEntryId: run.endEntryId,
        baseVersionId: run.baseVersionId,
        versionId: run.versionId,
        status: run.status,
        prompt: run.prompt,
        model: run.model,
        errorMessage: run.errorMessage,
        durationMs: run.durationMs,
        createdAt: run.createdAt,
        legacy: !run.endEntryId && isTerminalRunStatus(run.status),
        canContinue: Boolean(
          run.status === "succeeded" && run.versionId && run.endEntryId && snapshotRuns.has(run.id),
        ),
      })),
      versions: allVersions.map((version) => {
        const sourceRun = version.runId ? runMap.get(version.runId) : null;
        return {
          id: version.id,
          projectId,
          runId: version.runId,
          parentVersionId: version.parentVersionId,
          versionNo: version.versionNo,
          prompt: version.prompt,
          fileCount: version.fileCount,
          createdAt: version.createdAt,
          legacy: !sourceRun?.endEntryId || !snapshotRuns.has(version.runId ?? ""),
          canContinue: Boolean(
            sourceRun?.status === "succeeded" && sourceRun.endEntryId && snapshotRuns.has(sourceRun.id),
          ),
        };
      }),
    };
  });

  app.get("/runs/:runId/details", async (req) => {
    const user = await requireUser(req);
    const runId = z.uuid().parse((req.params as { runId: string }).runId);
    const run = await loadVisibleRun(user, runId);
    const [entries, files, messages, finalMessage] = await Promise.all([
      db.select().from(runSessionEntries).where(eq(runSessionEntries.runId, run.id)).orderBy(asc(runSessionEntries.createdAt), asc(runSessionEntries.entryId)),
      db.select().from(runFiles).where(eq(runFiles.runId, run.id)).orderBy(asc(runFiles.category), asc(runFiles.path)),
      db.select().from(runMessages).where(eq(runMessages.runId, run.id)).orderBy(asc(runMessages.seq)),
      db.select({ payload: runEvents.payload })
        .from(runEvents)
        .where(and(eq(runEvents.runId, run.id), eq(runEvents.kind, "message")))
        .orderBy(desc(runEvents.seq))
        .limit(1),
    ]);
    return {
      run,
      entries,
      files: files.map(presentRunFile),
      messages,
      finalResponse: finalMessageText(finalMessage[0]?.payload),
    };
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
