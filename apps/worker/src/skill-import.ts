/** 公开仓库技能发现 / 安装：CLI 在一次性容器执行，平台校验后才写技能表。 */
import { execFile } from "node:child_process";
import { chown, mkdir, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { isValidSkillName, LIMITS, type RawSkillEntry } from "@phalanx/shared";
import { pool } from "./db";
import { allocateEgressIp, egressNetworkArgs } from "./egress-ip";
import { env } from "./env";
import { hardenedArgs, RUNNER_GID, RUNNER_UID } from "./hardening";
import { skillImportJobDir } from "./paths";
import { rmContainerForce } from "./sandbox";
import { validateSkillUpload } from "../../api/src/lib/skill-validation";
import { pgErrorCode } from "../../api/src/lib/errors";

const execFileAsync = promisify(execFile);
const CLI_VERSION = "1.12.2";
const MAX_CANDIDATES = 100;

export interface SkillImportJob {
  id: string;
  kind: "discover" | "install";
  scope: "platform" | "project";
  projectId: string | null;
  requestedBy: string;
  sourceUrl: string;
  skillName: string | null;
}

export async function claimNextSkillImport(): Promise<SkillImportJob | null> {
  const { rows } = await pool.query(
    `UPDATE skill_imports SET status = 'running', started_at = now(), updated_at = now()
      WHERE id = (SELECT id FROM skill_imports WHERE status = 'queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1)
        AND status = 'queued'
      RETURNING id, kind, scope, project_id, requested_by, source_url, skill_name`,
  );
  const row = rows[0];
  return row ? { id: row.id, kind: row.kind, scope: row.scope, projectId: row.project_id, requestedBy: row.requested_by, sourceUrl: row.source_url, skillName: row.skill_name } : null;
}

async function runContainer(job: SkillImportJob, dir: string): Promise<void> {
  // 固定 IP（172.18.251.x）：出站白名单开启时只放行 GitHub / npm 等白名单域名
  const ip = await allocateEgressIp("skillImport");
  const args = [
    "run", "--rm", "--name", `phalanx-skill-import-${job.id}`,
    ...egressNetworkArgs(ip),
    "--memory", "768m", "--cpus", "1",
    ...hardenedArgs("skillImport"),
    "--user", `${RUNNER_UID}:${RUNNER_GID}`,
    "-e", "DO_NOT_TRACK=1", "-e", "DISABLE_TELEMETRY=1", "-e", "CI=1",
    "-v", `${dir}:/workspace`, "-w", "/workspace",
    env.RUNNER_IMAGE,
    "node", "/opt/skills-cli/import.mjs", job.kind, job.sourceUrl,
    ...(job.kind === "install" ? [job.skillName ?? ""] : []),
  ];
  await execFileAsync("docker", args, { timeout: 3 * 60 * 1000, maxBuffer: 2 * 1024 * 1024 });
}

function validateCandidates(value: unknown): Array<{ name: string; description: string; path: string }> {
  const data = value as { commit?: string | null; skills?: unknown };
  if (!Array.isArray(data.skills) || data.skills.length === 0 || data.skills.length > MAX_CANDIDATES) {
    throw new Error(`仓库未发现可用技能，或技能数量超过 ${MAX_CANDIDATES} 个`);
  }
  return data.skills.map((raw) => {
    const s = raw as { name?: unknown; description?: unknown; path?: unknown };
    if (typeof s.name !== "string" || !isValidSkillName(s.name) || typeof s.description !== "string" || typeof s.path !== "string") {
      throw new Error("仓库返回了无效的技能信息");
    }
    if (s.description.length > 1024 || s.path.length > 200 || s.path.includes("..")) {
      throw new Error("技能描述或路径超出限制");
    }
    return { name: s.name, description: s.description, path: s.path };
  });
}

async function collectEntries(root: string): Promise<RawSkillEntry<Buffer>[]> {
  const out: RawSkillEntry<Buffer>[] = [];
  let total = 0;
  async function walk(dir: string, rel: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) throw new Error("技能包不允许符号链接");
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, next);
      } else if (entry.isFile()) {
        if (out.length >= LIMITS.maxSkillFiles) throw new Error("技能包文件数量超出限制");
        const data = await readFile(full);
        total += data.length;
        if (total > LIMITS.maxSkillArchiveBytes) throw new Error("技能包总大小超出限制");
        out.push({ path: next, data });
      }
    }
  }
  await walk(root, "");
  return out;
}

async function finish(id: string, status: "succeeded" | "failed", result?: unknown, error?: string): Promise<void> {
  await pool.query(
    `UPDATE skill_imports SET status = $2, result = $3::jsonb, error = $4, finished_at = now(), updated_at = now() WHERE id = $1`,
    [id, status, result === undefined ? null : JSON.stringify(result), error ?? null],
  );
}

async function persistSkill(
  job: SkillImportJob,
  validated: ReturnType<typeof validateSkillUpload>,
  source: { sourceUrl: string; sourceCommit: string | null; sourcePath: string | null; sourceCliVersion: string },
): Promise<string> {
  const client = await pool.connect();
  try {
    const platform = job.scope === "platform";
    const { rows: limits } = await client.query<{ count: number }>(
      platform ? "SELECT count(*)::int AS count FROM platform_skills" : "SELECT count(*)::int AS count FROM project_skills WHERE project_id = $1",
      platform ? [] : [job.projectId],
    );
    const max = platform ? LIMITS.maxPlatformSkills : LIMITS.maxSkillsPerProject;
    if ((limits[0]?.count ?? 0) >= max) throw new Error(`${platform ? "平台" : "项目"}技能数量已达到 ${max} 个上限`);
    await client.query("BEGIN");
    const { rows } = platform
      ? await client.query<{ id: string }>(
          `INSERT INTO platform_skills
             (name, description, content, uploaded_by, source_url, source_commit, source_path, source_cli_version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
          [validated.name, validated.description, validated.manifestContent, job.requestedBy, source.sourceUrl, source.sourceCommit, source.sourcePath, source.sourceCliVersion],
        )
      : await client.query<{ id: string }>(
          `INSERT INTO project_skills
             (project_id, name, description, content, uploaded_by, source_url, source_commit, source_path, source_cli_version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
          [job.projectId, validated.name, validated.description, validated.manifestContent, job.requestedBy, source.sourceUrl, source.sourceCommit, source.sourcePath, source.sourceCliVersion],
        );
    const skillId = rows[0]!.id;
    for (const file of validated.files) {
      await client.query(
        platform
          ? "INSERT INTO platform_skill_files (skill_id, path, data, size_bytes) VALUES ($1,$2,$3,$4)"
          : "INSERT INTO project_skill_files (skill_id, path, data, size_bytes) VALUES ($1,$2,$3,$4)",
        [skillId, file.path, file.data, file.data.length],
      );
    }
    if (!platform) await client.query("UPDATE projects SET updated_at = now() WHERE id = $1", [job.projectId]);
    await client.query("COMMIT");
    return skillId;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function executeSkillImport(job: SkillImportJob): Promise<void> {
  const dir = skillImportJobDir(job.id);
  const containerName = `phalanx-skill-import-${job.id}`;
  try {
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    await chown(dir, RUNNER_UID, RUNNER_GID);
    await runContainer(job, dir);
    const result = JSON.parse(await readFile(path.join(dir, "result.json"), "utf8"));

    if (job.kind === "discover") {
      const skills = validateCandidates(result);
      await finish(job.id, "succeeded", { skills, commit: typeof result.commit === "string" ? result.commit : null });
      return;
    }

    if (typeof result.path !== "string" || !result.path.startsWith("/workspace/.agents/skills/")) {
      throw new Error("CLI 返回了无效的安装路径");
    }
    const relative = path.relative("/workspace", result.path);
    const skillRoot = path.resolve(dir, relative);
    const expectedRoot = path.resolve(dir, ".agents/skills", job.skillName ?? "");
    if (skillRoot !== expectedRoot) throw new Error("安装路径与选中技能不一致");
    const entries = await collectEntries(skillRoot);
    // 与上传完全相同的 frontmatter / 文件结构 / 大小 / DLP 校验
    const validated = validateSkillUpload(entries);
    if (validated.name !== job.skillName) throw new Error("SKILL.md 名称与选中技能不一致");
    const source = {
      sourceUrl: job.sourceUrl,
      sourceCommit: typeof result.commit === "string" ? result.commit : null,
      sourcePath: typeof result.sourcePath === "string" ? result.sourcePath : null,
      sourceCliVersion: CLI_VERSION,
    };

    const skillId = await persistSkill(job, validated, source);
    await finish(job.id, "succeeded", { skillId, name: validated.name, description: validated.description, ...source });
  } catch (err) {
    const message = pgErrorCode(err) === "23505" ? "已有同名技能，请先删除旧技能或选择其他技能" : (err as Error).message;
    await finish(job.id, "failed", undefined, message?.slice(0, 1200) || "仓库导入失败");
  } finally {
    await rmContainerForce(containerName);
    await rm(dir, { recursive: true, force: true });
  }
}
