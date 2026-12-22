import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
} from "node:fs/promises";
import path from "node:path";
import type { RunFileCategory, RunFileChange, RunFilePreviewKind } from "@phalanx/shared";
import { pool } from "./db";
import { env } from "./env";
import {
  artifactsDir,
  runStorageDir,
  runTmpDir,
  siteDir,
  versionSourceSnapshotDir,
} from "./paths";
import type { RunRow } from "./workspace";

const SITE_EXCLUDES = new Set(["node_modules", "dist", ".git", ".vite"]);
const MAX_FILES = 4_000;
const MAX_SINGLE_BYTES = 50 * 1024 * 1024;
const MAX_TOTAL_BYTES = 500 * 1024 * 1024;

interface FileInfo {
  path: string;
  absPath: string;
  sizeBytes: number;
  sha256: string;
}

export interface PendingRunFile {
  runId: string;
  versionId: string | null;
  category: RunFileCategory;
  path: string;
  changeType: RunFileChange;
  storageKey: string | null;
  beforeStorageKey: string | null;
  materialId: string | null;
  mime: string | null;
  sizeBytes: number;
  sha256: string | null;
  previewKind: RunFilePreviewKind;
  metadata: Record<string, unknown>;
}

const toPosix = (value: string) => value.split(path.sep).join("/");

function dataKey(absPath: string): string {
  const rel = path.relative(env.DATA_DIR, absPath);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw Object.assign(new Error("产物路径超出数据目录"), { code: "snapshot_failed" });
  }
  return toPosix(rel);
}

function safeJoin(root: string, relative: string): string {
  const target = path.resolve(root, relative);
  const resolvedRoot = path.resolve(root);
  if (target !== resolvedRoot && !target.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw Object.assign(new Error("产物路径不安全"), { code: "snapshot_failed" });
  }
  return target;
}

async function hashFile(absPath: string): Promise<string> {
  return createHash("sha256").update(await readFile(absPath)).digest("hex");
}

async function walkFiles(root: string, excludes: Set<string> = new Set()): Promise<FileInfo[]> {
  const out: FileInfo[] = [];
  let totalBytes = 0;
  async function walk(current: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      throw err;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue; // 快照不跟随软链，避免泄露工作区外内容。
      if (entry.isDirectory()) {
        if (excludes.has(entry.name)) continue;
        await walk(full);
      } else if (entry.isFile()) {
        const info = await stat(full);
        if (info.size > MAX_SINGLE_BYTES) {
          throw Object.assign(new Error(`文件 ${entry.name} 超过 50MB 快照上限`), { code: "snapshot_failed" });
        }
        totalBytes += info.size;
        if (out.length >= MAX_FILES || totalBytes > MAX_TOTAL_BYTES) {
          throw Object.assign(new Error("本次产物数量或总大小超过快照上限"), { code: "snapshot_failed" });
        }
        const relative = toPosix(path.relative(root, full));
        out.push({ path: relative, absPath: full, sizeBytes: info.size, sha256: await hashFile(full) });
      }
    }
  }
  await walk(root);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

async function copySnapshot(source: string, target: string, excludes: Set<string> = new Set()): Promise<FileInfo[]> {
  const files = await walkFiles(source, excludes);
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true });
  for (const file of files) {
    const destination = safeJoin(target, file.path);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(file.absPath, destination);
  }
  return files;
}

export function previewForPath(filename: string): { mime: string | null; previewKind: RunFilePreviewKind } {
  const ext = path.extname(filename).toLowerCase();
  const map: Record<string, [string, RunFilePreviewKind]> = {
    ".md": ["text/markdown; charset=utf-8", "markdown"],
    ".markdown": ["text/markdown; charset=utf-8", "markdown"],
    ".json": ["application/json; charset=utf-8", "json"],
    ".html": ["text/html; charset=utf-8", "html"],
    ".htm": ["text/html; charset=utf-8", "html"],
    ".svg": ["image/svg+xml", "image"],
    ".png": ["image/png", "image"],
    ".jpg": ["image/jpeg", "image"],
    ".jpeg": ["image/jpeg", "image"],
    ".gif": ["image/gif", "image"],
    ".webp": ["image/webp", "image"],
    ".pdf": ["application/pdf", "pdf"],
    ".docx": ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "office"],
    ".mp3": ["audio/mpeg", "audio"],
    ".wav": ["audio/wav", "audio"],
    ".mp4": ["video/mp4", "video"],
    ".webm": ["video/webm", "video"],
  };
  if (map[ext]) return { mime: map[ext]![0], previewKind: map[ext]![1] };
  const codeExts = new Set([
    ".txt", ".css", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".xml", ".yml", ".yaml",
    ".toml", ".csv", ".sql", ".sh", ".py", ".java", ".go", ".rs", ".lock", ".env.example",
  ]);
  if (!ext || codeExts.has(ext) || /^(dockerfile|license|makefile)$/i.test(path.basename(filename))) {
    return { mime: "text/plain; charset=utf-8", previewKind: "code" };
  }
  return { mime: "application/octet-stream", previewKind: "binary" };
}

function baselineDir(projectId: string): string {
  return path.join(runTmpDir(projectId), "baseline");
}

export async function createRunBaseline(run: RunRow): Promise<void> {
  const root = baselineDir(run.projectId);
  await rm(root, { recursive: true, force: true });
  await copySnapshot(siteDir(run.projectId), path.join(root, "site"), SITE_EXCLUDES);
  await copySnapshot(artifactsDir(run.projectId), path.join(root, "artifacts"));
}

export async function cleanupRunBaseline(projectId: string): Promise<void> {
  await rm(baselineDir(projectId), { recursive: true, force: true });
}

function makeRow(
  run: RunRow,
  versionId: string,
  category: RunFileCategory,
  file: FileInfo,
  changeType: RunFileChange,
  storageKey: string | null,
  beforeStorageKey: string | null = null,
): PendingRunFile {
  const preview = previewForPath(file.path);
  return {
    runId: run.id,
    versionId,
    category,
    path: file.path,
    changeType,
    storageKey,
    beforeStorageKey,
    materialId: null,
    mime: preview.mime,
    sizeBytes: file.sizeBytes,
    sha256: file.sha256,
    previewKind: preview.previewKind,
    metadata: changeType === "deleted" ? { beforeSize: file.sizeBytes } : {},
  };
}

async function changedRows(
  run: RunRow,
  versionId: string,
  category: RunFileCategory,
  baselineRoot: string,
  afterFiles: FileInfo[],
  beforeRoot: string,
): Promise<PendingRunFile[]> {
  const beforeFiles = await walkFiles(baselineRoot, category === "source" ? SITE_EXCLUDES : new Set());
  const beforeMap = new Map(beforeFiles.map((file) => [file.path, file]));
  const afterPaths = new Set(afterFiles.map((file) => file.path));
  const rows: PendingRunFile[] = [];
  for (const file of afterFiles) {
    const before = beforeMap.get(file.path);
    const change: RunFileChange = !before ? "added" : before.sha256 === file.sha256 ? "unchanged" : "modified";
    let beforeKey: string | null = null;
    if (before && change === "modified") {
      const target = safeJoin(beforeRoot, file.path);
      await mkdir(path.dirname(target), { recursive: true });
      await copyFile(before.absPath, target);
      beforeKey = dataKey(target);
    }
    rows.push(makeRow(run, versionId, category, file, change, dataKey(file.absPath), beforeKey));
  }
  for (const before of beforeFiles) {
    if (afterPaths.has(before.path)) continue;
    const target = safeJoin(beforeRoot, before.path);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(before.absPath, target);
    rows.push(makeRow(run, versionId, category, before, "deleted", null, dataKey(target)));
  }
  return rows;
}

/** 发布前调用：先写不可变文件，再由 publishVersion 在同一 DB 事务里插版本和清单。 */
export async function persistRunFileSnapshots(
  run: RunRow,
  versionId: string,
  previewTarget: string,
): Promise<PendingRunFile[]> {
  const baseline = baselineDir(run.projectId);
  const runRoot = runStorageDir(run.projectId, run.id);
  const sourceTarget = versionSourceSnapshotDir(run.projectId, versionId);
  const artifactTarget = path.join(runRoot, "artifacts");
  const beforeRoot = path.join(runRoot, "before");
  await rm(beforeRoot, { recursive: true, force: true });

  const sourceFiles = await copySnapshot(siteDir(run.projectId), sourceTarget, SITE_EXCLUDES);
  const artifactFiles = await copySnapshot(artifactsDir(run.projectId), artifactTarget);
  const sourceRows = await changedRows(
    run,
    versionId,
    "source",
    path.join(baseline, "site"),
    sourceFiles,
    path.join(beforeRoot, "site"),
  );
  const artifactRows = await changedRows(
    run,
    versionId,
    "artifact",
    path.join(baseline, "artifacts"),
    artifactFiles,
    path.join(beforeRoot, "artifacts"),
  );
  const buildFiles = await walkFiles(previewTarget);
  const buildRows = buildFiles.map((file) =>
    makeRow(run, versionId, "build", file, "unchanged", dataKey(file.absPath)),
  );

  const materialRows = run.materialIds.length
    ? (await pool.query<{
        id: string;
        filename: string;
        ext: string;
        size_bytes: number;
        sha256: string;
        storage_key: string;
        md_key: string | null;
      }>(
        `SELECT id, filename, ext, size_bytes, sha256, storage_key, md_key
           FROM materials WHERE project_id = $1 AND id = ANY($2::uuid[])`,
        [run.projectId, run.materialIds],
      )).rows
    : [];
  const inputRows: PendingRunFile[] = materialRows.map((material) => {
    const preview = previewForPath(material.filename);
    return {
      runId: run.id,
      versionId,
      category: "input",
      path: material.filename,
      changeType: "unchanged",
      storageKey: `storage/${toPosix(material.storage_key)}`,
      beforeStorageKey: null,
      materialId: material.id,
      mime: preview.mime,
      sizeBytes: Number(material.size_bytes),
      sha256: material.sha256,
      previewKind: preview.previewKind,
      metadata: {
        ext: material.ext,
        ...(material.md_key ? { convertedStorageKey: `storage/${toPosix(material.md_key)}` } : {}),
      },
    };
  });
  return [...inputRows, ...sourceRows, ...artifactRows, ...buildRows];
}
