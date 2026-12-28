/**
 * 启动时盘点孤儿文件：发布预览与运行文件先写盘、后写库，中途失败需要清理。
 * uploads 由 API 写入，保留 10 分钟宽限期；worker 仅在启动时执行，避免与发布竞争。
 * 本模块顶层不 import ./db 与 ./paths，纯函数可独立单测。
 */
import { readdir, rm, stat } from "node:fs/promises";
import type { Dirent } from "node:fs";
import path from "node:path";

export interface ValidRefs {
  projects: Set<string>;
  materials: Set<string>;
  readyMaterials: Set<string>;
  /** "pid/runId"，成功或已经写入文件清单的 Run。 */
  successfulRuns: Set<string>;
}

export interface ArtifactListing {
  /** previews/<pid>/<runId>/ */
  previews: Array<{ pid: string; runIds: string[] }>;
  materialMd: Array<{ pid: string; mid: string; mtimeMs: number }>;
  uploads: Array<{ pid: string; mid: string; mtimeMs: number }>;
  workspaces: Array<{ pid: string; mtimeMs: number }>;
  /** storage/runs/<pid>/<runId>/ */
  runDirs: Array<{ pid: string; runIds: string[] }>;
}

export interface OrphanPlan {
  previews: string[];
  materialMd: string[];
  uploads: string[];
  workspaces: string[];
  runDirs: string[];
}

export const UPLOAD_GRACE_MS = 10 * 60 * 1000;

export function planOrphanArtifacts(listing: ArtifactListing, refs: ValidRefs, opts: { nowMs: number; uploadGraceMs?: number }): OrphanPlan {
  const grace = opts.uploadGraceMs ?? UPLOAD_GRACE_MS;
  const plan: OrphanPlan = { previews: [], materialMd: [], uploads: [], workspaces: [], runDirs: [] };
  const runOrphans = (groups: Array<{ pid: string; runIds: string[] }>): string[] => {
    const out: string[] = [];
    for (const group of groups) {
      for (const runId of group.runIds) {
        if (!refs.projects.has(group.pid) || !refs.successfulRuns.has(`${group.pid}/${runId}`)) out.push(`${group.pid}/${runId}`);
      }
    }
    return out;
  };
  plan.previews = runOrphans(listing.previews);
  plan.runDirs = runOrphans(listing.runDirs);

  for (const material of listing.materialMd) {
    if (!refs.projects.has(material.pid) || !refs.readyMaterials.has(`${material.pid}/${material.mid}`)) plan.materialMd.push(`${material.pid}/${material.mid}`);
  }
  for (const upload of listing.uploads) {
    if (opts.nowMs - upload.mtimeMs < grace) continue;
    if (!refs.projects.has(upload.pid) || !refs.materials.has(`${upload.pid}/${upload.mid}`)) plan.uploads.push(`${upload.pid}/${upload.mid}`);
  }
  for (const workspace of listing.workspaces) {
    if (!refs.projects.has(workspace.pid)) plan.workspaces.push(workspace.pid);
  }
  return plan;
}

async function listDirs(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

async function listGrouped(root: string): Promise<Array<{ pid: string; runIds: string[] }>> {
  const out: Array<{ pid: string; runIds: string[] }> = [];
  for (const pid of await listDirs(root)) out.push({ pid, runIds: await listDirs(path.join(root, pid)) });
  return out;
}

async function listLeafDirs(root: string): Promise<Array<{ pid: string; mid: string; mtimeMs: number }>> {
  const out: Array<{ pid: string; mid: string; mtimeMs: number }> = [];
  for (const pid of await listDirs(root)) {
    for (const mid of await listDirs(path.join(root, pid))) out.push({ pid, mid, mtimeMs: (await stat(path.join(root, pid, mid))).mtimeMs });
  }
  return out;
}

async function listMaterialMd(root: string): Promise<Array<{ pid: string; mid: string; mtimeMs: number }>> {
  const out: Array<{ pid: string; mid: string; mtimeMs: number }> = [];
  for (const pid of await listDirs(root)) {
    let entries: Dirent[];
    try {
      entries = await readdir(path.join(root, pid), { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      out.push({ pid, mid: entry.name.slice(0, -3), mtimeMs: (await stat(path.join(root, pid, entry.name))).mtimeMs });
    }
  }
  return out;
}

async function listWorkspaces(root: string): Promise<Array<{ pid: string; mtimeMs: number }>> {
  const out: Array<{ pid: string; mtimeMs: number }> = [];
  for (const pid of await listDirs(root)) out.push({ pid, mtimeMs: (await stat(path.join(root, pid))).mtimeMs });
  return out;
}

async function loadRefs(): Promise<ValidRefs> {
  const { pool } = await import("./db");
  const projects = new Set<string>((await pool.query<{ id: string }>("SELECT id FROM projects")).rows.map((row) => row.id));
  const materials = (await pool.query<{ id: string; project_id: string; status: string }>("SELECT id, project_id, status FROM materials")).rows;
  const successfulRuns = new Set(
    (await pool.query<{ id: string; project_id: string }>(
      `SELECT id, project_id FROM runs
        WHERE status IN ('succeeded', 'waiting_approval')
           OR EXISTS (SELECT 1 FROM run_files f WHERE f.run_id = runs.id)`,
    )).rows.map((row) => `${row.project_id}/${row.id}`),
  );
  return {
    projects,
    materials: new Set(materials.map((row) => `${row.project_id}/${row.id}`)),
    readyMaterials: new Set(materials.filter((row) => row.status === "ready").map((row) => `${row.project_id}/${row.id}`)),
    successfulRuns,
  };
}

async function removeUnder(root: string, relPaths: string[]): Promise<number> {
  const touchedProjects = new Set<string>();
  let removed = 0;
  for (const rel of relPaths) {
    await rm(path.join(root, rel), { recursive: true, force: true });
    touchedProjects.add(rel.split("/")[0]!);
    removed += 1;
  }
  for (const pid of touchedProjects) {
    const dir = path.join(root, pid);
    try {
      if ((await readdir(dir)).length === 0) await rm(dir, { recursive: true, force: true });
    } catch {
      // 目录已不存在
    }
  }
  return removed;
}

export async function cleanupOrphanArtifacts(opts: { nowMs?: number; uploadGraceMs?: number } = {}): Promise<OrphanPlan & { _counts: Record<string, number> }> {
  const { materialsMdDir, previewsDir, uploadsDir, workspacesDir, runsStorageDir } = await import("./paths");
  const refs = await loadRefs();
  const [previews, materialMd, uploads, workspaces, runDirs] = await Promise.all([
    listGrouped(previewsDir),
    listMaterialMd(materialsMdDir),
    listLeafDirs(uploadsDir),
    listWorkspaces(workspacesDir),
    listGrouped(runsStorageDir),
  ]);
  const plan = planOrphanArtifacts({ previews, materialMd, uploads, workspaces, runDirs }, refs, {
    nowMs: opts.nowMs ?? Date.now(),
    uploadGraceMs: opts.uploadGraceMs,
  });
  const counts = {
    previews: await removeUnder(previewsDir, plan.previews),
    materialMd: await removeUnder(materialsMdDir, plan.materialMd.map((item) => `${item}.md`)),
    uploads: await removeUnder(uploadsDir, plan.uploads),
    workspaces: await removeUnder(workspacesDir, plan.workspaces),
    runDirs: await removeUnder(runsStorageDir, plan.runDirs),
  };
  return { ...plan, _counts: counts };
}
