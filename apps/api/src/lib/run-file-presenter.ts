import type { RunFile } from "@phalanx/shared";
import type { runFiles } from "@phalanx/db/schema";

type RunFileRow = typeof runFiles.$inferSelect;

/** 私有存储键只留在服务端，前端使用文件 ID 和 revision 请求内容。 */
export function presentRunFile(row: RunFileRow): RunFile {
  const raw = (row.metadata ?? {}) as Record<string, unknown>;
  const metadata: Record<string, unknown> = {};
  for (const key of ["ext", "beforeSize", "language"] as const) {
    if (typeof raw[key] === "string" || typeof raw[key] === "number") metadata[key] = raw[key];
  }
  return {
    id: row.id,
    runId: row.runId,
    versionId: row.versionId,
    category: row.category as RunFile["category"],
    path: row.path,
    changeType: row.changeType as RunFile["changeType"],
    materialId: row.materialId,
    mime: row.mime,
    sizeBytes: Number(row.sizeBytes),
    sha256: row.sha256,
    previewKind: row.previewKind as RunFile["previewKind"],
    available: Boolean(row.storageKey) && (row.category !== "input" || row.materialId !== null),
    beforeAvailable: Boolean(row.beforeStorageKey),
    convertedAvailable: typeof raw.convertedStorageKey === "string",
    metadata,
  };
}
