import { pool } from "./db";
import type { SkillForRun } from "./workspace";

interface SkillRow { id: string; name: string; content: string }
interface FileRow { skill_id: string; path: string; data: Buffer }

function attachFiles(rows: SkillRow[], files: FileRow[]): SkillForRun[] {
  const filesBySkill = new Map<string, Array<{ path: string; data: Buffer }>>();
  for (const file of files) {
    const list = filesBySkill.get(file.skill_id) ?? [];
    list.push({ path: file.path, data: file.data });
    filesBySkill.set(file.skill_id, list);
  }
  return rows.map((row) => ({ name: row.name, content: row.content, files: filesBySkill.get(row.id) ?? [] }));
}

export async function loadProjectSkills(projectId: string): Promise<SkillForRun[]> {
  const { rows } = await pool.query<SkillRow>(
    "SELECT id, name, content FROM project_skills WHERE project_id = $1 ORDER BY created_at, id",
    [projectId],
  );
  if (rows.length === 0) return [];
  const { rows: files } = await pool.query<FileRow>(
    "SELECT skill_id, path, data FROM project_skill_files WHERE skill_id = ANY($1::uuid[]) ORDER BY path",
    [rows.map((r) => r.id)],
  );
  return attachFiles(rows, files);
}

/** 平台技能全局读取；每轮物化到各项目独立目录，不直接共享可写工作区。 */
export async function loadPlatformSkills(): Promise<SkillForRun[]> {
  const { rows } = await pool.query<SkillRow>(
    "SELECT id, name, content FROM platform_skills ORDER BY created_at, id",
  );
  if (rows.length === 0) return [];
  const { rows: files } = await pool.query<FileRow>(
    "SELECT skill_id, path, data FROM platform_skill_files WHERE skill_id = ANY($1::uuid[]) ORDER BY path",
    [rows.map((r) => r.id)],
  );
  return attachFiles(rows, files);
}
