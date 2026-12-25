#!/usr/bin/env node
/** 在一次性容器里运行：公开仓库技能发现与安装。只输出 /workspace/result.json，不交互。 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { installSkills, resolveSource } from "skills";

const cwd = process.env.SKILL_IMPORT_WORKDIR ?? "/workspace";
const [command, sourceUrl, skillName] = process.argv.slice(2);

async function main() {
  if (!sourceUrl || (command !== "discover" && command !== "install")) {
    throw new Error("usage: import.mjs discover|install <source> [skillName]");
  }
  const source = await resolveSource(sourceUrl, { cwd });
  // skills CLI 的 SkillSource 形状是 { source: SourceInfo, skills, dispose() }：commit 在 source.source.commit，
  // 不在顶层（曾因读错路径导致 source_commit 落库为 null）。GitHub API 快速路径（白名单 owner）句柄上无 commit，
  // install 靠 lockfile 的 entry.commit。
  const sourceCommit = source.source?.commit ?? null;
  try {
    if (command === "discover") {
      const skills = source.skills.map((skill) => ({
        name: skill.name,
        description: skill.description,
        path: skill.path,
      }));
      await writeFile(path.join(cwd, "result.json"), JSON.stringify({ commit: sourceCommit, skills }));
      return;
    }
    if (!skillName) throw new Error("skillName is required for install");
    const result = await installSkills(source, {
      cwd,
      skills: [skillName],
      agents: ["universal"],
      mode: "copy",
      lockfile: true,
      telemetry: false,
      duplicates: "error",
      symlinks: "reject",
    });
    if (result.failed.length > 0 || result.installed.length !== 1) {
      throw new Error(result.failed.map((f) => f.message).join("; ") || "技能安装失败");
    }
    const lock = JSON.parse(await readFile(path.join(cwd, "skills-lock.json"), "utf8"));
    const entry = lock.skills?.[skillName] ?? {};
    await writeFile(path.join(cwd, "result.json"), JSON.stringify({
      name: skillName,
      path: result.installed[0].path,
      commit: entry.commit ?? sourceCommit,
      sourcePath: entry.skillPath ?? null,
      source: entry.source ?? sourceUrl,
    }));
  } finally {
    await source.dispose();
  }
}

main().catch((err) => {
  console.error(err?.message ?? String(err));
  process.exitCode = 1;
});
