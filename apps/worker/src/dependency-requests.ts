import { pool } from "./db";
import { parseDependencyChangeInput } from "@phalanx/shared";
import { loadProjectRepositories, serializeRepository } from "./dependency-repositories";
import { dlpScan } from "../../../runner/resources/extensions/dlp-rules";
import type { RunRecorder } from "./events";

export interface DependencyRequestRow {
  id: string;
  project_id: string;
  conversation_id: string;
  run_id: string;
  tool_call_id: string;
  name: string;
  version: string;
  ecosystem: "npm" | "maven" | "gradle" | "go";
  dependencies: Array<{ name: string; version: string }>;
  repositories: Array<Record<string, any>>;
  resolved_artifacts: Array<Record<string, any>>;
  risk_flags: string[];
  lock_diff: Record<string, any>;
  staging_ready: boolean;
  reason: string;
  status: "pending_approval" | "resolving" | "approved" | "denied" | "installing" | "succeeded" | "failed";
  decision: "deny" | "allow" | "allow_whitelist" | null;
  decided_by: string | null;
  decided_at: Date | null;
  whitelist_added: boolean;
  error: string | null;
  started_at: Date | null;
  finished_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export async function emitDependencyRequest(recorder: RunRecorder, request: DependencyRequestRow): Promise<void> {
  await recorder.append("dependency", { request: serializeDependencyRequest(request) });
}

export function serializeDependencyRequest(request: DependencyRequestRow) {
  return {
    id: request.id,
    projectId: request.project_id,
    conversationId: request.conversation_id,
    runId: request.run_id,
    toolCallId: request.tool_call_id,
    name: request.name,
    version: request.version,
    ecosystem: request.ecosystem,
    dependencies: request.dependencies,
    repositories: request.repositories,
    resolvedArtifacts: request.resolved_artifacts,
    riskFlags: request.risk_flags,
    lockDiff: request.lock_diff,
    stagingReady: request.staging_ready,
    reason: request.reason,
    status: request.status,
    decision: request.decision,
    decidedBy: request.decided_by,
    decidedAt: request.decided_at,
    whitelistAdded: request.whitelist_added,
    error: request.error,
    startedAt: request.started_at,
    finishedAt: request.finished_at,
    createdAt: request.created_at,
    updatedAt: request.updated_at,
  };
}

async function captureDependencyRequest(
  projectId: string,
  conversationId: string,
  runId: string,
  toolCallId: string,
  args: unknown,
  recorder: RunRecorder,
): Promise<void> {
  const input = parseDependencyChangeInput(args);
  if (dlpScan(input.reason, "high").length > 0) return;
  const { rows: activeRuns } = await pool.query<{ id: string }>(
    `SELECT id FROM runs
      WHERE id = $1 AND project_id = $2 AND conversation_id = $3
        AND status IN ('queued','preparing','running','publishing')`,
    [runId, projectId, conversationId],
  );
  if (!activeRuns[0]) return;
  const repositories = await loadProjectRepositories(projectId, input.ecosystem);
  const first = input.dependencies[0]!;
  const { rows } = await pool.query<DependencyRequestRow>(
    `INSERT INTO dependency_requests
       (project_id, conversation_id, run_id, tool_call_id, name, version, reason, status,
        ecosystem, dependencies, repositories)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'resolving',$8,$9::jsonb,$10::jsonb)
     ON CONFLICT (run_id, tool_call_id) DO NOTHING
     RETURNING *`,
    [projectId, conversationId, runId, toolCallId, first.name, first.version, input.reason,
      input.ecosystem, JSON.stringify(input.dependencies), JSON.stringify(repositories.map(serializeRepository))],
  );
  if (rows[0]) await emitDependencyRequest(recorder, rows[0]);
}

/** 与项目记忆工具相同：只有工具执行成功才落库，工具 ID 防重放。 */
export class DependencyRequestTracker {
  private calls = new Map<string, unknown>();

  async handle(
    projectId: string,
    conversationId: string,
    runId: string,
    record: Record<string, any>,
    recorder: RunRecorder,
  ): Promise<void> {
    if (record.toolName !== "request_dependencies") return;
    const id = typeof record.toolCallId === "string" ? record.toolCallId : "";
    if (!id) return;
    if (record.type === "tool_execution_start") {
      this.calls.set(id, record.args ?? {});
      return;
    }
    if (record.type === "tool_execution_end") {
      const args = this.calls.get(id);
      this.calls.delete(id);
      if (args && !record.isError) {
        await captureDependencyRequest(projectId, conversationId, runId, id, args, recorder);
      }
    }
  }
}

export async function loadDependencyRequest(id: string): Promise<DependencyRequestRow | null> {
  const { rows } = await pool.query<DependencyRequestRow>("SELECT * FROM dependency_requests WHERE id = $1", [id]);
  return rows[0] ?? null;
}

export async function actionableDependencyRequest(runId: string): Promise<DependencyRequestRow | null> {
  const { rows } = await pool.query<DependencyRequestRow>(
    `SELECT * FROM dependency_requests
      WHERE run_id = $1 AND status IN ('resolving','pending_approval','approved')
      ORDER BY created_at DESC LIMIT 1`,
    [runId],
  );
  return rows[0] ?? null;
}
