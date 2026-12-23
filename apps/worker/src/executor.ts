import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { rm } from "node:fs/promises";
import { env } from "./env";
import { pool } from "./db";
import { cleanupRunBaseline, createRunBaseline } from "./file-snapshots";
import { PiEventNormalizer, RunRecorder, type UsageTotals } from "./events";
import { agentDir } from "./paths";
import { publishVersion, isRetryablePublishError } from "./publish";
import { restoreVersionWorkspace } from "./branch";
import { RunSessionTracker } from "./run-session";
import { PiRpc } from "./rpc";
import { restoreSiteFromVersion, RestoreSourceMissingError } from "./restore";
import { captureSessionStats } from "./session";
import type { WorkerRuntimeSettings } from "./platform-settings";
import { budgetExceededDetail, configuredTimeoutMs } from "./run-limits";
import { rmContainerForce, startPiContainer } from "./sandbox";
import { loadPlatformSkills, loadProjectSkills } from "./skills";
import { loadPersonalMemoryState, loadProjectMemoryState, ProjectMemoryToolTracker } from "./memory";
import { combinedMemoryPrompt } from "./memory-prompt";
import {
  fingerprintRunOutputs,
  fixOwnership,
  prepareProjectWorkspace,
  syncInputs,
  syncPlatformSkills,
  syncSkills,
  writeAgentDir,
  type CredentialRow,
  type GenerateRunRow,
  type MaterialForRun,
  type RunRow,
} from "./workspace";

/** 随 runner 镜像分发的守卫扩展（路径保护 / bash 拦截 / DLP），见 runner/resources/extensions/ */
const GUARD_EXTENSION = "/opt/pi-resources/extensions/phalanx-guard.ts";
/** 平台自定义 skills：worker 每轮按 platform_skills 表重建到项目独立目录 */
const PLATFORM_SKILLS_DIR = "/workspace/platform-skills";
/** 项目自定义 skills 目录：worker 每轮按 project_skills 表重建，只读挂进容器 */
const PROJECT_SKILLS_DIR = "/workspace/skills";

/**
 * stdout 关闭（rpc.closed）通常早于子进程 exit 事件，
 * 短等一会儿拿退出码/信号，超时则降级为空串。
 */
function waitExitDetail(child: ChildProcessWithoutNullStreams, timeoutMs = 1000): Promise<string> {
  const describe = (code: number | null, signal: NodeJS.Signals | null) =>
    `pi exited code=${code ?? "?"} signal=${signal ?? "-"}`;
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(describe(child.exitCode, child.signalCode));
  }
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout;
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      resolve(describe(code, signal));
    };
    child.once("exit", onExit);
    timer = setTimeout(() => {
      child.off("exit", onExit);
      resolve("");
    }, timeoutMs);
  });
}

async function loadReadyMaterials(run: RunRow): Promise<MaterialForRun[]> {
  const { rows } = await pool.query<{ id: string; filename: string; md_key: string }>(
    `SELECT id, filename, md_key FROM materials
      WHERE project_id = $1 AND status = 'ready' AND md_key IS NOT NULL AND id = ANY($2::uuid[])
      ORDER BY created_at`,
    [run.projectId, run.materialIds],
  );
  return rows.map((r) => ({ id: r.id, filename: r.filename, mdKey: r.md_key }));
}

async function persistUsage(runId: string, usage: UsageTotals): Promise<void> {
  await pool.query(
    `WITH message_usage AS (
       UPDATE run_messages
          SET input_tokens = $2, output_tokens = $3, cache_read_tokens = $4, cache_write_tokens = $5,
              cost_usd = $6, turn_count = $7, tool_call_count = $8, updated_at = now()
        WHERE run_id = $1 AND status = 'preparing'
     )
     UPDATE runs
        SET input_tokens = input_tokens + $2,
            output_tokens = output_tokens + $3,
            cache_read_tokens = cache_read_tokens + $4,
            cache_write_tokens = cache_write_tokens + $5,
            cost_usd = cost_usd + $6,
            turn_count = turn_count + $7,
            tool_call_count = tool_call_count + $8,
            updated_at = now()
      WHERE id = $1`,
    [
      runId,
      usage.inputTokens,
      usage.outputTokens,
      usage.cacheReadTokens,
      usage.cacheWriteTokens,
      usage.costUsd.toFixed(6),
      usage.turnCount,
      usage.toolCallCount,
    ],
  );
}

async function finalizeRun(
  runId: string,
  status: "succeeded" | "failed" | "canceled" | "timed_out",
  opts: { errorCode?: string; errorMessage?: string; versionId?: string } = {},
): Promise<void> {
  await pool.query(
    `UPDATE runs
        SET status = $2, error_code = $3, error_message = $4,
            version_id = COALESCE($5, version_id), finished_at = now(), updated_at = now(),
            duration_ms = (EXTRACT(EPOCH FROM (now() - COALESCE(started_at, now()))) * 1000)::int
      WHERE id = $1`,
    [runId, status, opts.errorCode ?? null, opts.errorMessage ?? null, opts.versionId ?? null],
  );
  await pool.query(
    `UPDATE run_messages
        SET status = $2, error_code = $3, error_message = $4,
            version_id = COALESCE($5, version_id), finished_at = COALESCE(finished_at, now()),
            updated_at = now(),
            duration_ms = (EXTRACT(EPOCH FROM (now() - COALESCE(started_at, now()))) * 1000)::int
      WHERE run_id = $6 AND status = 'preparing'`,
    [runId, status, opts.errorCode ?? null, opts.errorMessage ?? null, opts.versionId ?? null, runId],
  );
}

/**
 * restore 运行：不调模型，不花 token。只做「重放历史版本源码 → 重新发布」。
 * 事件流对用户仍然是「准备 → 恢复 → 发布 → 完成」四步，可取消（排队与构建阶段都会轮询取消标记）。
 */
async function executeRestore(run: RunRow): Promise<void> {
  const recorder = new RunRecorder(pool, run.id);
  await recorder.init();
  try {
    await recorder.append("status", { status: "preparing" });
    await recorder.append("stage", { stage: "analyze", label: "准备恢复历史版本" });

    const { rows } = await pool.query<{ version_no: number }>(
      "SELECT version_no FROM versions WHERE id = $1",
      [run.restoreFromVersionId],
    );
    const sourceVersionNo = rows[0]?.version_no;

    await pool.query(
      "UPDATE runs SET status = 'running', updated_at = now() WHERE id = $1",
      [run.id],
    );
    await recorder.append("status", { status: "running" });
    await recorder.append("stage", {
      stage: "code",
      label: `正在把 v${sourceVersionNo ?? "?"} 的页面放回工作区`,
    });

    // 构建阶段也要能取消：发布前检查一次
    const [cancelRow] = (
      await pool.query<{ cancel_requested_at: Date | null }>(
        "SELECT cancel_requested_at FROM runs WHERE id = $1",
        [run.id],
      )
    ).rows;
    if (cancelRow?.cancel_requested_at) {
      await finalizeRun(run.id, "canceled", { errorCode: "canceled", errorMessage: "用户取消" });
      await recorder.append("status", { status: "canceled" });
      return;
    }

    // 恢复（含独立构建 + 门禁 + 发布）。失败时 restore.ts 已把工作区还原
    await pool.query("UPDATE runs SET status = 'publishing', updated_at = now() WHERE id = $1", [
      run.id,
    ]);
    await recorder.append("status", { status: "publishing" });
    await recorder.append("stage", { stage: "publish", label: "重新校验并发布" });

    const published = await restoreSiteFromVersion(run);

    await finalizeRun(run.id, "succeeded", { versionId: published.versionId });
    await recorder.append("status", {
      status: "succeeded",
      versionId: published.versionId,
      versionNo: published.versionNo,
    });
  } catch (err) {
    const e = (err ?? {}) as Error & { code?: string };
    const code = e instanceof RestoreSourceMissingError ? e.code : (e.code && !/^E[A-Z]+$/.test(e.code) ? e.code : "internal");
    try {
      await finalizeRun(run.id, "failed", {
        errorCode: code,
        errorMessage: e.message || "恢复历史版本失败",
      });
      await recorder.append("error", { code, message: (e.message || "恢复历史版本失败").slice(0, 500) });
      await recorder.append("status", { status: "failed" });
    } catch (finalizeErr) {
      console.error("[worker] restore finalize failed:", finalizeErr);
    }
    console.error(`[worker] restore run ${run.id} failed:`, err);
  } finally {
    // 不启动 pi 容器、不写 agent 目录，所以没有 Key 与容器需要清理
  }
}

export async function executeRun(run: RunRow, settings: WorkerRuntimeSettings): Promise<void> {
  if (run.kind === "restore") return executeRestore(run);
  // generate 运行由 API 写入，provider / model 必然非空；这里只是把类型收窄给下面的 piArgs / writeAgentDir
  const genRun: GenerateRunRow | null =
    run.provider && run.model ? (run as GenerateRunRow) : null;
  if (!genRun) {
    const recorder = new RunRecorder(pool, run.id);
    await recorder.init();
    await finalizeRun(run.id, "failed", {
      errorCode: "internal",
      errorMessage: "运行缺少模型信息",
    });
    await recorder.append("status", { status: "failed" });
    return;
  }
  await executeGenerate(genRun, settings);
}

async function executeGenerate(run: GenerateRunRow, settings: WorkerRuntimeSettings): Promise<void> {
  const recorder = new RunRecorder(pool, run.id);
  await recorder.init();
  const containerName = `phalanx-run-${run.id}`;

  let child: ChildProcessWithoutNullStreams | null = null;
  let stderrTail = "";
  let timeoutTimer: NodeJS.Timeout | undefined;
  let cancelTimer: NodeJS.Timeout | undefined;
  let budgetTimer: NodeJS.Timeout | undefined;
  const clearTimers = () => {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (cancelTimer) clearInterval(cancelTimer);
    if (budgetTimer) clearInterval(budgetTimer);
  };

  try {
    await recorder.append("status", { status: "preparing" });
    await recorder.append("stage", { stage: "analyze", label: "准备材料与工作区" });

    if (!run.credentialId) {
      throw Object.assign(new Error("模型 Key 已被删除，请重新配置后重试"), {
        code: "credential_missing",
      });
    }
    const credRes = await pool.query<CredentialRow>(
      `SELECT id, provider, base_url AS "baseUrl", api_kind AS "apiKind", api_key_enc AS "apiKeyEnc"
         FROM provider_credentials WHERE id = $1`,
      [run.credentialId],
    );
    const credential = credRes.rows[0];
    if (!credential) {
      throw Object.assign(new Error("模型 Key 已被删除，请重新配置后重试"), {
        code: "credential_missing",
      });
    }

    await prepareProjectWorkspace(run.projectId);
    const mats = await loadReadyMaterials(run);
    await syncInputs(run.projectId, mats);
    await syncSkills(run.projectId, await loadProjectSkills(run.projectId));
    await syncPlatformSkills(run.projectId, await loadPlatformSkills());
    const projectMemory = await loadProjectMemoryState(run.projectId);
    const personalMemory = await loadPersonalMemoryState(run.userId, run.projectId);
    await writeAgentDir(run, credential, combinedMemoryPrompt(projectMemory, personalMemory));
    if (run.baseVersionId && run.parentEntryId) await restoreVersionWorkspace(run);
    await fixOwnership(run.projectId);
    const beforeFingerprint = await fingerprintRunOutputs(run.projectId);
    await createRunBaseline(run);

    await pool.query(
      "UPDATE runs SET status = 'running', container_id = $2, updated_at = now() WHERE id = $1",
      [run.id, containerName],
    );
    await recorder.append("status", { status: "running" });

    const piArgs = [
      "--mode",
      "rpc",
      "--agent-dir",
      "/workspace/.pi-run/agent",
      "--session-dir",
      "/workspace/.pi-sessions",
      "--session-id",
      run.agentSessionId,
      "--provider",
      run.provider,
      "--model",
      run.model,
      ...(run.thinkingLevel ? ["--thinking", run.thinkingLevel] : []),
      "-e",
      GUARD_EXTENSION,
      // 平台 > 项目：pi 重名时先加载者胜，后加载的同名技能不会覆盖
      "--skill",
      PLATFORM_SKILLS_DIR,
      "--skill",
      PROJECT_SKILLS_DIR,
      "--no-approve",
    ];
    const proc = await startPiContainer({
      containerName,
      projectId: run.projectId,
      piArgs,
      extraEnv: { PHALANX_PROJECT_MEMORY_ENABLED: projectMemory.enabled ? "1" : "0" },
    });
    const procChild = proc.child;
    child = procChild;

    procChild.stderr.on("data", (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-4000);
    });

    const rpc = new PiRpc(procChild.stdin, procChild.stdout);
    const normalizer = new PiEventNormalizer(recorder);
    const memoryTracker = new ProjectMemoryToolTracker();
    rpc.onRecord((record) => {
      void memoryTracker.handle(run.projectId, run.id, record).catch((err) => console.error("[worker] memory suggestion error:", err));
      void normalizer.handle(record).catch((err) => console.error("[worker] event handle error:", err));
    });
    const sessionTracker = new RunSessionTracker(run, rpc);
    await sessionTracker.initialize();

    const waitForSettled = (): Promise<{ aborted: boolean }> => {
      const settled = new Promise<{ aborted: boolean }>((resolve) => {
        normalizer.onSettled = resolve;
      });
      // pi 早退时 settled 永不 resolve：与 rpc.closed 竞速，快速落 failed
      return Promise.race([
        settled,
        rpc.closed.then(async () => {
          const exitDetail = await waitExitDetail(procChild);
          throw Object.assign(new Error(`Pi 进程在完成前退出${exitDetail ? `（${exitDetail}）` : ""}`), {
            code: "pi_exited",
          });
        }),
      ]);
    };

    let abortReason: "timeout" | "budget_exceeded" | "canceled" | null = null;
    const requestAbort = () => {
      void rpc.abort().catch(() => {});
    };

    const timeoutMs = configuredTimeoutMs(settings);
    if (timeoutMs !== null) {
      timeoutTimer = setTimeout(() => {
        if (!abortReason) {
          abortReason = "timeout";
          requestAbort();
        }
      }, timeoutMs);
    }

    cancelTimer = setInterval(() => {
      void pool
        .query<{ cancel_requested_at: Date | null }>(
          "SELECT cancel_requested_at FROM runs WHERE id = $1",
          [run.id],
        )
        .then(({ rows }) => {
          if (rows[0]?.cancel_requested_at && !abortReason) {
            abortReason = "canceled";
            requestAbort();
          }
        })
        .catch(() => {});
    }, 2000);

    let budgetDetail = "";
    const budgetExceeded = (): string | null => {
      const u = normalizer.usage;
      const totalTokens = u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens;
      return budgetExceededDetail(
        { costUsd: u.costUsd, totalTokens, turnCount: u.turnCount },
        settings,
        env.RUN_MAX_COST_USD,
        env.RUN_MAX_TURNS,
      );
    };
    budgetTimer = setInterval(() => {
      if (abortReason) return;
      const detail = budgetExceeded();
      if (detail) {
        abortReason = "budget_exceeded";
        budgetDetail = detail;
        requestAbort();
      }
    }, 3000);

    const accepted = await rpc.prompt(run.prompt);
    if (!accepted.success) {
      throw Object.assign(new Error(accepted.error ?? "Pi 拒绝了本次提示词"), {
        code: "prompt_rejected",
      });
    }
    if ((accepted.data as { disposition?: unknown } | undefined)?.disposition !== "started") {
      throw Object.assign(new Error("提示词被作为命令处理，未启动生成任务"), { code: "prompt_rejected" });
    }

    const outcome = await waitForSettled();
    await sessionTracker.sync();
    await persistUsage(run.id, normalizer.usage);
    // 统计展示失败不该把一次成功生成判死；只记录并继续发布链路
    try {
      await captureSessionStats(run.projectId, rpc);
    } catch (statsErr) {
      console.warn(`[worker] capture session stats for run ${run.id} failed:`, statsErr);
    }

    const finalizeAbortedOutcome = async (o: { aborted: boolean }): Promise<boolean> => {
      if (abortReason === "timeout") {
        await finalizeRun(run.id, "timed_out", {
          errorCode: "timeout",
          errorMessage: `运行超过 ${settings.runTimeoutSec} 秒上限`,
        });
        await recorder.append("status", { status: "timed_out" });
        return true;
      }
      if (abortReason === "budget_exceeded") {
        const detail = budgetDetail || `单次运行费用超过 $${env.RUN_MAX_COST_USD} 上限`;
        await finalizeRun(run.id, "failed", { errorCode: "budget_exceeded", errorMessage: detail });
        await recorder.append("error", { code: "budget_exceeded", message: `${detail}，已停止` });
        await recorder.append("status", { status: "failed" });
        return true;
      }
      if (abortReason === "canceled") {
        await finalizeRun(run.id, "canceled", { errorCode: "canceled", errorMessage: "用户取消" });
        await recorder.append("status", { status: "canceled" });
        return true;
      }
      if (o.aborted) {
        await finalizeRun(run.id, "failed", { errorCode: "aborted", errorMessage: "生成被中止" });
        await recorder.append("error", { code: "aborted", message: "生成被中止" });
        await recorder.append("status", { status: "failed" });
        return true;
      }
      return false;
    };

    const failIfAgentError = async (): Promise<boolean> => {
      if (normalizer.lastStopReason !== "error") return false;
      const detail = (normalizer.lastErrorMessage ?? "模型调用失败").slice(0, 1000);
      await finalizeRun(run.id, "failed", { errorCode: "agent_error", errorMessage: detail });
      await recorder.append("error", {
        code: "agent_error",
        message: `模型调用失败，未生成任何内容：${detail.slice(0, 300)}`,
      });
      await recorder.append("status", { status: "failed" });
      return true;
    };

    if (await finalizeAbortedOutcome(outcome)) return;

    // 发布前三道检查：agent_settled{aborted:false} ≠ 成功。
    // 否则模型调用失败 / 没干活时，会把未改动的模板占位页当成「成功版本」发布出去。
    if (await failIfAgentError()) return;
    if (normalizer.lastStopReason === null) {
      await finalizeRun(run.id, "failed", {
        errorCode: "no_response",
        errorMessage: "模型没有返回任何响应",
      });
      await recorder.append("error", { code: "no_response", message: "模型没有返回任何响应" });
      await recorder.append("status", { status: "failed" });
      return;
    }
    if ((await fingerprintRunOutputs(run.projectId)) === beforeFingerprint) {
      await finalizeRun(run.id, "failed", {
        errorCode: "no_changes",
        errorMessage: "模型没有修改任何文件",
      });
      await recorder.append("error", {
        code: "no_changes",
        message: "模型没有修改任何文件，未产生新版本；请调整提示词或检查模型配置后重试",
      });
      await recorder.append("status", { status: "failed" });
      return;
    }

    // B2：独立构建 / 门禁失败时，把结构化诊断 followUp 回灌同一会话，最多两轮修复
    for (let publishAttempt = 1; publishAttempt <= 3; publishAttempt++) {
      await pool.query("UPDATE runs SET status = 'publishing', updated_at = now() WHERE id = $1", [
        run.id,
      ]);
      await recorder.append("status", { status: "publishing" });
      await recorder.append("stage", { stage: "publish", label: "整理产物与版本" });

      try {
        const published = await publishVersion(run);
        await recorder.append("files", { count: published.runFileCount });
        await recorder.append("status", {
          status: "succeeded",
          versionId: published.versionId,
          versionNo: published.versionNo,
        });
        return;
      } catch (err) {
        if (!isRetryablePublishError(err) || publishAttempt === 3) throw err;

        // 修复期间回到 running，允许用户取消；超时 / 预算 / 取消计时器全程有效
        await pool.query("UPDATE runs SET status = 'running', updated_at = now() WHERE id = $1", [
          run.id,
        ]);
        await recorder.append("status", { status: "running" });
        await recorder.append("stage", {
          stage: "verify",
          label: `构建或验收未通过，回灌修复（第 ${publishAttempt} 轮）`,
        });
        const diagnostic = (err as { diagnostic?: string }).diagnostic ?? String(err);
        // agent_settled 后 pi 已空闲：follow_up 只会排队、不会自动开新 run（实测 disposition=queued），
        // 所以回灌必须用 prompt 直接发起新一轮
        const follow = await rpc.prompt(
          `独立构建或发布验收未通过。请根据下面的诊断修复，保持现有设计与其它功能不变，然后在 /workspace/site 执行 npm run build 确认成功：\n${diagnostic.slice(0, 3500)}`,
        );
        if (!follow.success) throw err;

        const retryOutcome = await waitForSettled();
        await sessionTracker.sync();
        await persistUsage(run.id, normalizer.usage);
        try {
          await captureSessionStats(run.projectId, rpc);
        } catch (statsErr) {
          console.warn(`[worker] capture session stats after repair ${run.id} failed:`, statsErr);
        }
        if (await finalizeAbortedOutcome(retryOutcome)) return;
        if (await failIfAgentError()) return;
      }
    }
  } catch (err) {
    clearTimers();
    // 版本、清单与 succeeded 已在 publish 事务原子提交；后续遥测失败不能反向降级。
    try {
      const { rows } = await pool.query<{ status: string; version_id: string | null }>(
        "SELECT status, version_id FROM runs WHERE id = $1",
        [run.id],
      );
      if (rows[0]?.status === "succeeded" && rows[0].version_id) {
        console.error(`[worker] run ${run.id} succeeded; post-commit event failed:`, err);
        return;
      }
    } catch (statusErr) {
      console.error(`[worker] run ${run.id} status check failed:`, statusErr);
    }
    const e = (err ?? {}) as Error & { code?: string; stderr?: string };
    const code = e.code && !/^E[A-Z]+$/.test(e.code) ? e.code : "internal";
    const rawDetail = e.stderr || e.message || String(err);
    const detail = (stderrTail ? `${rawDetail}\n--- stderr ---\n${stderrTail}` : rawDetail).slice(0, 1500);
    try {
      await finalizeRun(run.id, "failed", { errorCode: code, errorMessage: detail });
      await recorder.append("error", { code, message: (e.message || "生成失败").slice(0, 500) });
      await recorder.append("status", { status: "failed" });
    } catch (finalizeErr) {
      console.error("[worker] finalize failed:", finalizeErr);
    }
    console.error(`[worker] run ${run.id} failed:`, err);
  } finally {
    clearTimers();
    await rmContainerForce(containerName);
    try {
      child?.kill("SIGTERM");
    } catch {
      // 进程可能已退出
    }
    await cleanupRunBaseline(run.projectId);
    // agent 目录里有解密后的 Key，运行结束立即清除
    await rm(agentDir(run.projectId), { recursive: true, force: true });
  }
}
