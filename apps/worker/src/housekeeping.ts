/**
 * 启动时的产物盘点：删掉没有对应 DB 行的孤儿文件。
 *
 * 产物都是"先写盘、后写库"：
 *   - 发布：previews/<pid>/<vid>/ 与 storage/versions/<pid>/<vid>/source.zip 先落盘，再插 versions 行
 *   - 转换：storage/materials/<pid>/<mid>.md 先写，再把 materials 置 ready
 *   - 上传（api）：storage/uploads/<pid>/<mid>/ 先流式落盘，再插 materials 行
 * 中途崩溃或写库失败，就会留下没有 DB 行的目录——没人引用、没人清理、只占磁盘。
 *
 * 规则按"谁写的"区分：
 *   - worker 写的（previews / versions / 材料 md）：worker 启动时不可能有人在写，直接删
 *   - api 写的（uploads）：可能正有上传在落盘还没插行，必须按 mtime 留宽限期
 *   - workspaces/<pid>/：项目不存在才删（项目本身只归档不删除，正常不会出现）
 *
 * planOrphanArtifacts 是纯函数（test/housekeeping.test.ts），fs/DB 只在外面套一层薄壳。
 * 本模块顶层不 import ./db 与 ./paths（它们在加载时就解析 process.env），壳函数内动态 import。
 */
import { readdir, rm, stat } from "node:fs/promises";
import path from "node:path";

export interface ValidRefs {
  projects: Set<string>;
  /** "pid/vid" */
  versions: Set<string>;
  /** "pid/mid"，任意状态 */
  materials: Set<string>;
  /** "pid/mid"，仅 ready */
  readyMaterials: Set<string>;
  /** "pid/runId"，只有成功 Run 可以保留文件快照 */
  successfulRuns: Set<string>;
}

export interface ArtifactListing {
  /** previews/<pid>/ 下的 vid 子目录 */
  previews: Array<{ pid: string; vids: string[] }>;
  /** storage/versions/<pid>/ 下的 vid 子目录 */
  versionDirs: Array<{ pid: string; vids: string[] }>;
  /** storage/materials/<pid>/<mid>.md */
  materialMd: Array<{ pid: string; mid: string; mtimeMs: number }>;
  /** storage/uploads/<pid>/<mid>/ */
  uploads: Array<{ pid: string; mid: string; mtimeMs: number }>;
  /** workspaces/<pid>/ */
  workspaces: Array<{ pid: string; mtimeMs: number }>;
  /** storage/runs/<pid>/<runId>/ */
  runDirs: Array<{ pid: string; runIds: string[] }>;
}

export interface OrphanPlan {
  /** "pid/vid" */
  previews: string[];
  versionDirs: string[];
  /** "pid/mid" */
  materialMd: string[];
  uploads: string[];
  /** "pid" */
  workspaces: string[];
  runDirs: string[];
}

/** api 写的产物的宽限期：正有上传在落盘时不能被当成孤儿 */
export const UPLOAD_GRACE_MS = 10 * 60 * 1000;

export function planOrphanArtifacts(listing: ArtifactListing, refs: ValidRefs, opts: { nowMs: number; uploadGraceMs?: number }): OrphanPlan {
  const grace = opts.uploadGraceMs ?? UPLOAD_GRACE_MS;
  const plan: OrphanPlan = { previews: [], versionDirs: [], materialMd: [], uploads: [], workspaces: [], runDirs: [] };

  const versionOrphans = (groups: Array<{ pid: string; vids: string[] }>): string[] => {
    const out: string[] = [];
    for (const g of groups) {
      for (const vid of g.vids) {
        if (!refs.projects.has(g.pid) || !refs.versions.has(`${g.pid}/${vid}`)) out.push(`${g.pid}/${vid}`);
      }
    }
    return out;
  };
  plan.previews = versionOrphans(listing.previews);
  plan.versionDirs = versionOrphans(listing.versionDirs);

  for (const m of listing.materialMd) {
    if (!refs.projects.has(m.pid) || !refs.readyMaterials.has(`${m.pid}/${m.mid}`)) plan.materialMd.push(`${m.pid}/${m.mid}`);
  }

  for (const u of listing.uploads) {
    const recent = opts.nowMs - u.mtimeMs < grace;
    if (recent) continue; // api 可能正在写
    if (!refs.projects.has(u.pid) || !refs.materials.has(`${u.pid}/${u.mid}`)) plan.uploads.push(`${u.pid}/${u.mid}`);
  }

  for (const w of listing.workspaces) {
    if (!refs.projects.has(w.pid)) plan.workspaces.push(w.pid);
  }

  for (const group of listing.runDirs) {
    for (const runId of group.runIds) {
      if (!refs.projects.has(group.pid) || !refs.successfulRuns.has(`${group.pid}/${runId}`)) {
        plan.runDirs.push(`${group.pid}/${runId}`);
      }
    }
  }

  return plan;
}

// ---------- fs / DB 薄壳 ----------

async function listDirs(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

async function listGrouped(root: string): Promise<Array<{ pid: string; vids: string[] }>> {
  const out: Array<{ pid: string; vids: string[] }> = [];
  for (const pid of await listDirs(root)) {
    out.push({ pid, vids: await listDirs(path.join(root, pid)) });
  }
  return out;
}

async function listLeafDirs(root: string): Promise<Array<{ pid: string; mid: string; mtimeMs: number }>> {
  const out: Array<{ pid: string; mid: string; mtimeMs: number }> = [];
  for (const pid of await listDirs(root)) {
    for (const mid of await listDirs(path.join(root, pid))) {
      out.push({ pid, mid, mtimeMs: (await stat(path.join(root, pid, mid))).mtimeMs });
    }
  }
  return out;
}

async function listMaterialMd(root: string): Promise<Array<{ pid: string; mid: string; mtimeMs: number }>> {
  const out: Array<{ pid: string; mid: string; mtimeMs: number }> = [];
  for (const pid of await listDirs(root)) {
    let entries;
    try {
      entries = await readdir(path.join(root, pid), { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith(".md")) continue;
      out.push({ pid, mid: e.name.slice(0, -3), mtimeMs: (await stat(path.join(root, pid, e.name))).mtimeMs });
    }
  }
  return out;
}

async function listWorkspaces(root: string): Promise<Array<{ pid: string; mtimeMs: number }>> {
  const out: Array<{ pid: string; mtimeMs: number }> = [];
  for (const pid of await listDirs(root)) {
    out.push({ pid, mtimeMs: (await stat(path.join(root, pid))).mtimeMs });
  }
  return out;
}

async function loadRefs(): Promise<ValidRefs> {
  const { pool } = await import("./db");
  const projects = new Set<string>((await pool.query<{ id: string }>("SELECT id FROM projects")).rows.map((r) => r.id));
  const versions = new Set<string>(
    (await pool.query<{ id: string; project_id: string }>("SELECT id, project_id FROM versions")).rows.map((r) => `${r.project_id}/${r.id}`),
  );
  const mats = (await pool.query<{ id: string; project_id: string; status: string }>("SELECT id, project_id, status FROM materials")).rows;
  const successfulRuns = new Set(
    (await pool.query<{ id: string; project_id: string }>(
      `SELECT id, project_id FROM runs
        WHERE status = 'succeeded'
           OR EXISTS (SELECT 1 FROM run_files f WHERE f.run_id = runs.id)`,
    )).rows
      .map((r) => `${r.project_id}/${r.id}`),
  );
  return {
    projects,
    versions,
    materials: new Set(mats.map((r) => `${r.project_id}/${r.id}`)),
    readyMaterials: new Set(mats.filter((r) => r.status === "ready").map((r) => `${r.project_id}/${r.id}`)),
    successfulRuns,
  };
}

/** 删掉指定子路径后，顺手清掉空的项目级目录 */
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
  const { materialsMdDir, previewsDir, uploadsDir, versionsDir, workspacesDir, runsStorageDir } = await import("./paths");
  const refs = await loadRefs();
  const [previews, versionDirs, materialMd, uploads, workspaces, runGroups] = await Promise.all([
    listGrouped(previewsDir),
    listGrouped(versionsDir),
    listMaterialMd(materialsMdDir),
    listLeafDirs(uploadsDir),
    listWorkspaces(workspacesDir),
    listGrouped(runsStorageDir),
  ]);
  const runDirs = runGroups.map((group) => ({ pid: group.pid, runIds: group.vids }));
  const plan = planOrphanArtifacts({ previews, versionDirs, materialMd, uploads, workspaces, runDirs }, refs, {
    nowMs: opts.nowMs ?? Date.now(),
    uploadGraceMs: opts.uploadGraceMs,
  });
  const counts = {
    previews: await removeUnder(previewsDir, plan.previews),
    versionDirs: await removeUnder(versionsDir, plan.versionDirs),
    materialMd: await removeUnder(materialsMdDir, plan.materialMd.map((r) => `${r}.md`)),
    uploads: await removeUnder(uploadsDir, plan.uploads),
    workspaces: await removeUnder(workspacesDir, plan.workspaces),
    runDirs: await removeUnder(runsStorageDir, plan.runDirs),
  };
  return { ...plan, _counts: counts };
}
