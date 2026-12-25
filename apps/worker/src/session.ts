/** 手动会话管理：在与生成相同的加固容器里执行真实 pi RPC。 */
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { rm } from "node:fs/promises";
import type { SessionOperationRow } from "./claim";
import { pool } from "./db";
import { agentDir } from "./paths";
import { PiRpc } from "./rpc";
import { rmContainerForce, startPiContainer } from "./sandbox";
import { loadPlatformSkills, loadProjectSkills } from "./skills";
import { loadPersonalMemoryState, loadProjectMemoryState } from "./memory";
import { combinedMemoryPrompt } from "./memory-prompt";
import {
  parseCompactionResult,
  parseSessionStats,
  type CompactionResult,
  type SessionStats,
} from "./session-stats";
import {
  fixOwnership,
  prepareProjectWorkspace,
  syncPlatformSkills,
  syncSkills,
  writeAgentDir,
  type CredentialRow,
  type GenerateRunRow,
} from "./workspace";

const GUARD_EXTENSION = "/opt/pi-resources/extensions/phalanx-guard.ts";
// 与 executor.ts 保持一致：平台 > 项目；会话操作也带上，避免 compact 摘要失去技能约定
const PLATFORM_SKILLS_DIR = "/workspace/platform-skills";
const PROJECT_SKILLS_DIR = "/workspace/skills";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function requestStats(rpc: PiRpc): Promise<SessionStats> {
  const response = await rpc.getSessionStats();
  if (!response.success) throw new Error(response.error ?? "读取会话统计失败");
  return parseSessionStats(response.data);
}

/** 生成结束与手动会话操作共用；只存统计，不存摘要原文或会话内容。 */
export async function captureSessionStats(
  conversationId: string,
  rpc: PiRpc,
  extra: Record<string, unknown> = {},
): Promise<SessionStats> {
  const stats = await requestStats(rpc);
  await pool.query(
    `UPDATE project_conversations
        SET session_stats = $2::jsonb, session_stats_updated_at = now(), updated_at = now()
      WHERE id = $1 AND deleted_at IS NULL`,
    [conversationId, JSON.stringify({ ...stats, ...extra })],
  );
  return stats;
}

async function finishOperation(
  id: string,
  status: "succeeded" | "failed",
  opts: { result?: unknown; error?: string; compaction?: CompactionResult } = {},
): Promise<void> {
  const usage = opts.compaction?.usage;
  await pool.query(
    `UPDATE session_operations
        SET status = $2, result = $3::jsonb, error = $4,
            cost_usd = $5, input_tokens = $6, output_tokens = $7,
            cache_read_tokens = $8, cache_write_tokens = $9,
            finished_at = now(), updated_at = now()
      WHERE id = $1`,
    [
      id,
      status,
      opts.result === undefined ? null : JSON.stringify(opts.result),
      opts.error ?? null,
      (usage?.cost ?? 0).toFixed(6),
      usage?.input ?? 0,
      usage?.output ?? 0,
      usage?.cacheRead ?? 0,
      usage?.cacheWrite ?? 0,
    ],
  );
}

export async function executeSessionOperation(operation: SessionOperationRow): Promise<void> {
  let child: ChildProcessWithoutNullStreams | null = null;
  const containerName = `phalanx-run-${operation.id}`;
  let stderrTail = "";
  try {
    if (!operation.credentialId || !operation.provider || !operation.model) {
      throw new Error("模型 Key 已被删除，请重新配置后重试");
    }
    const [credential] = (
      await pool.query<CredentialRow>(
        `SELECT id, provider, base_url AS "baseUrl", api_kind AS "apiKind", api_key_enc AS "apiKeyEnc"
           FROM provider_credentials WHERE id = $1`,
        [operation.credentialId],
      )
    ).rows;
    if (!credential) throw new Error("模型 Key 已被删除，请重新配置后重试");
    const [conversation] = (
      await pool.query<{ agent_session_id: string | null }>(
        `SELECT agent_session_id FROM project_conversations
          WHERE id = $1 AND project_id = $2 AND user_id = $3 AND deleted_at IS NULL`,
        [operation.conversationId, operation.projectId, operation.userId],
      )
    ).rows;
    if (!conversation?.agent_session_id) throw new Error("会话不存在或尚未初始化");

    await prepareProjectWorkspace(operation.projectId);
    const syntheticRun: GenerateRunRow = {
      id: operation.id,
      projectId: operation.projectId,
      userId: operation.userId,
      conversationId: operation.conversationId,
      prompt: "",
      materialIds: [],
      agentSessionId: conversation.agent_session_id,
      executionSeq: 0,
      resumeDependencyRequestId: null,
      initialOutputHash: null,
      provider: operation.provider,
      model: operation.model,
      thinkingLevel: operation.thinkingLevel,
      credentialId: operation.credentialId,
    };
    await syncSkills(operation.projectId, await loadProjectSkills(operation.projectId));
    await syncPlatformSkills(operation.projectId, await loadPlatformSkills());
    const projectMemory = await loadProjectMemoryState(operation.projectId);
    const personalMemory = await loadPersonalMemoryState(operation.userId, operation.projectId);
    await writeAgentDir(syntheticRun, credential, combinedMemoryPrompt(projectMemory, personalMemory));
    await fixOwnership(operation.projectId);

    const proc = await startPiContainer({
      containerName,
      projectId: operation.projectId,
      piArgs: [
        "--mode", "rpc",
        "--agent-dir", "/workspace/.pi-run/agent",
        "--session-dir", "/workspace/.pi-sessions",
        "--session-id", conversation.agent_session_id,
        "--provider", operation.provider,
        "--model", operation.model,
        ...(operation.thinkingLevel ? ["--thinking", operation.thinkingLevel] : []),
        "-e", GUARD_EXTENSION,
        "--skill", PLATFORM_SKILLS_DIR,
        "--skill", PROJECT_SKILLS_DIR,
        "--no-approve",
      ],
      extraEnv: { PHALANX_PROJECT_MEMORY_ENABLED: projectMemory.enabled ? "1" : "0" },
    });
    child = proc.child;
    child.stderr.on("data", (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-3000);
    });
    const rpc = new PiRpc(child.stdin, child.stdout);

    if (operation.kind === "compact") {
      const before = await requestStats(rpc);
      const response = await rpc.compact(operation.customInstructions ?? undefined);
      if (!response.success) throw new Error(response.error ?? "整理会话失败");
      const compaction = parseCompactionResult(response.data);
      const after = await requestStats(rpc);
      let contextEstimated = false;
      // pi 文档：刚 compact 后 contextUsage.tokens 可能为 null，直到下一次模型响应。
      // 用响应里的 estimatedTokensAfter 补一个明确标记的估算值，不冒充 provider 精确值。
      if (after.contextUsage && after.contextUsage.tokens === null) {
        const window = after.contextUsage.contextWindow ?? before.contextUsage?.contextWindow ?? null;
        after.contextUsage = {
          tokens: compaction.estimatedTokensAfter,
          contextWindow: window,
          percent: window ? Math.round((compaction.estimatedTokensAfter / window) * 1000) / 10 : null,
        };
        contextEstimated = true;
      }
      const result = { stats: after, compaction, contextEstimated };
      const entries = await rpc.getEntries();
      await pool.query(
        `UPDATE project_conversations
            SET session_stats = $2::jsonb, session_stats_updated_at = now(),
                current_entry_id = $3, updated_at = now()
          WHERE id = $1 AND deleted_at IS NULL`,
        [operation.conversationId, JSON.stringify({ ...after, lastCompaction: compaction, contextEstimated }), entries.leafId],
      );
      await finishOperation(operation.id, "succeeded", { result, compaction });
    } else {
      const previousSessionId = conversation.agent_session_id;
      const response = await rpc.newSession();
      if (!response.success) throw new Error(response.error ?? "重置会话失败");
      if ((response.data as { cancelled?: boolean } | undefined)?.cancelled) {
        throw new Error("Pi 取消了本次会话切换");
      }
      const stats = await requestStats(rpc);
      if (!stats.sessionId || !UUID_RE.test(stats.sessionId)) {
        throw new Error("Pi 未返回有效的新会话 ID");
      }
      await pool.query(
        `UPDATE project_conversations
            SET agent_session_id = $2, session_stats = $3::jsonb,
                current_entry_id = NULL, session_stats_updated_at = now(), updated_at = now()
          WHERE id = $1 AND deleted_at IS NULL`,
        [
          operation.conversationId,
          stats.sessionId,
          JSON.stringify({ ...stats, resetFromSessionId: previousSessionId, contextEstimated: false }),
        ],
      );
      await finishOperation(operation.id, "succeeded", {
        result: { stats, previousSessionId, sessionId: stats.sessionId },
      });
    }
  } catch (err) {
    const message = `${(err as Error).message || "会话操作失败"}${stderrTail ? `\n${stderrTail.slice(-600)}` : ""}`.slice(0, 1200);
    await finishOperation(operation.id, "failed", { error: message }).catch((e) =>
      console.error("[worker] session operation finalize failed:", e),
    );
    console.error(`[worker] session operation ${operation.id} failed:`, err);
  } finally {
    await rmContainerForce(containerName);
    try {
      child?.kill("SIGTERM");
    } catch {
      // 已退出
    }
    await rm(agentDir(operation.projectId), { recursive: true, force: true });
  }
}
