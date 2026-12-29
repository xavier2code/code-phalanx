import { createHash } from "node:crypto";
import { access, chown, cp, lstat, mkdir, readdir, readFile, readlink, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { inspectSkillEntryPath, isValidSkillName, SKILL_MANIFEST_FILENAME } from "@phalanx/shared";
import { decryptSecret } from "@phalanx/shared/crypto";
import { env } from "./env";
import { RUNNER_GID, RUNNER_UID } from "./hardening";
import {
  agentDir,
  artifactsDir,
  inputsDir,
  platformSkillsDir,
  runTmpDir,
  sessionsDir,
  siteDir,
  skillsDir,
  storageDir,
  workspaceDir,
} from "./paths";
import { seedSite } from "./sandbox";

export { RUNNER_GID, RUNNER_UID };

export interface RunRow {
  id: string;
  projectId: string;
  userId: string;
  conversationId: string;
  prompt: string;
  materialIds: string[];
  /** 派生会话首次 clone 前为空，初始化后写回。 */
  agentSessionId: string | null;
  startEntryId?: string | null;
  endEntryId?: string | null;
  executionSeq: number;
  resumeDependencyRequestId: string | null;
  initialOutputHash: string | null;
  provider: string;
  model: string;
  thinkingLevel: string | null;
  credentialId: string | null;
}

export type GenerateRunRow = RunRow;

export interface CredentialRow {
  id: string;
  provider: string;
  baseUrl: string | null;
  apiKind: string | null;
  apiKeyEnc: Buffer;
  defaultModel: string | null;
}

export interface MaterialForRun {
  id: string;
  filename: string;
  mdKey: string;
}

export interface SkillFileForRun {
  /** 技能目录内的相对路径（不含根目录 SKILL.md） */
  path: string;
  data: Buffer;
}

export interface SkillForRun {
  name: string;
  content: string;
  files: SkillFileForRun[];
}

async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

export async function prepareProjectWorkspace(projectId: string): Promise<void> {
  await mkdir(inputsDir(projectId), { recursive: true });
  await mkdir(skillsDir(projectId), { recursive: true });
  await mkdir(platformSkillsDir(projectId), { recursive: true });
  await mkdir(sessionsDir(projectId), { recursive: true });
  await mkdir(siteDir(projectId), { recursive: true });
  await mkdir(artifactsDir(projectId), { recursive: true });
  if (!(await exists(path.join(siteDir(projectId), "package.json")))) {
    await seedSite(projectId);
  }
}

export async function syncInputs(projectId: string, materials: MaterialForRun[]): Promise<void> {
  const dir = inputsDir(projectId);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });

  let index = 1;
  for (const material of materials) {
    const src = path.join(storageDir, material.mdKey);
    if (!(await exists(src))) continue;
    const base =
      material.filename
        .replace(/\.[^.]+$/, "")
        .replace(/[^\p{L}\p{N}._-]+/gu, "_")
        .slice(0, 60) || "material";
    const dest = path.join(dir, `${String(index).padStart(2, "0")}-${base}.md`);
    await cp(src, dest);
    index += 1;
  }
}

/**
 * 把项目自定义技能写成 `<workspace>/skills/<name>/` 整棵目录（SKILL.md + 附带文件），
 * 交给 pi 的 --skill 整目录加载。每轮整体重建，避免已删除或改名的文件残留；
 * name 与文件相对路径已在 API 校验，这里写入前再防一次路径穿越。
 */
async function writeSkillTree(dir: string, skills: SkillForRun[], scope: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  for (const skill of skills) {
    if (!isValidSkillName(skill.name)) {
      throw new Error(`${scope}技能名称不合法：${skill.name}`);
    }
    const skillDir = path.join(dir, skill.name);
    const skillRoot = path.resolve(skillDir);
    await mkdir(skillDir, { recursive: true });
    await writeFile(path.join(skillDir, SKILL_MANIFEST_FILENAME), skill.content);
    for (const file of skill.files) {
      const checked = inspectSkillEntryPath(file.path);
      const base = file.path.split("/").pop()?.toLowerCase() ?? "";
      if (checked.kind !== "file" || checked.path !== file.path || base === SKILL_MANIFEST_FILENAME.toLowerCase()) {
        throw new Error(`${scope}技能「${skill.name}」包含不合法的文件路径：${file.path}`);
      }
      const target = path.resolve(skillRoot, ...file.path.split("/"));
      if (!target.startsWith(`${skillRoot}${path.sep}`)) {
        throw new Error(`${scope}技能「${skill.name}」的文件路径越界：${file.path}`);
      }
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, file.data);
    }
  }
}

/** 项目技能每轮整体重建，避免已删除或改名的文件残留。 */
export async function syncSkills(projectId: string, skills: SkillForRun[]): Promise<void> {
  await writeSkillTree(skillsDir(projectId), skills, "项目");
}

/** 平台技能写入各项目独立目录；与项目技能分目录传给 pi，平台 > 项目。 */
export async function syncPlatformSkills(projectId: string, skills: SkillForRun[]): Promise<void> {
  await writeSkillTree(platformSkillsDir(projectId), skills, "平台");
}

export async function writeAgentDir(run: GenerateRunRow, credential: CredentialRow, memoryPrompt = ""): Promise<void> {
  const dir = agentDir(run.projectId);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });

  const apiKey = decryptSecret(credential.apiKeyEnc, env.CREDENTIALS_ENC_KEY);

  await writeFile(
    path.join(dir, "settings.json"),
    JSON.stringify(
      {
        defaultProvider: run.provider,
        defaultModel: run.model,
        defaultThinkingLevel: run.thinkingLevel ?? "medium",
        defaultProjectTrust: "never",
        enableAnalytics: false,
        quietStartup: true,
      },
      null,
      2,
    ),
  );

  await writeFile(
    path.join(dir, "mcp.json"),
    JSON.stringify(
      {
        mcpServers: {
          phalanx_dependencies: {
            command: "node",
            args: ["/opt/dependency-mcp/server.mjs"],
            exposure: "direct",
            // 审批与安装可能超过默认的 60 秒；服务端会等待到流程结束或自身 24 小时上限
            timeout: 24 * 60 * 60,
            env: { PHALANX_DEPENDENCY_MCP_CHANNEL: "/workspace/.pi-run/mcp" },
            description: "平台同步依赖下载；系统 URL 白名单与审批完成后才返回结果",
          },
        },
      },
      null,
      2,
    ),
  );

  if (run.provider === "custom") {
    // 自定义端点走 models.json；新增 provider 的模型条目必须带 cost
    await writeFile(
      path.join(dir, "models.json"),
      JSON.stringify(
        {
          providers: {
            custom: {
              baseUrl: credential.baseUrl,
              api: credential.apiKind ?? "openai-completions",
              apiKey,
              models: [
                {
                  id: run.model,
                  name: run.model,
                  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                },
              ],
            },
          },
        },
        null,
        2,
      ),
    );
  } else {
    await writeFile(
      path.join(dir, "auth.json"),
      JSON.stringify({ [run.provider]: { type: "api_key", key: apiKey } }, null, 2),
    );
  }

  const appendSystem = await readFile(path.join(env.RUNNER_ASSETS_DIR, "resources", "APPEND_SYSTEM.md"), "utf8");
  await writeFile(path.join(dir, "APPEND_SYSTEM.md"), appendSystem + memoryPrompt);
}

export async function chownRecursive(target: string): Promise<void> {
  const stat = await lstat(target);
  if (stat.isSymbolicLink()) return;
  await chown(target, RUNNER_UID, RUNNER_GID);
  if (stat.isDirectory()) {
    for (const entry of await readdir(target)) {
      await chownRecursive(path.join(target, entry));
    }
  }
}

/**
 * 只把 worker（root）本轮新建的目录交给 runner 用户：
 * - 工作区根：只 chown 这一层，不递归
 * - inputs/：syncInputs 每轮 rm 后重建
 * - skills/ 与 platform-skills/：每轮 rm 后重建（agent 只读）
 * - .pi-sessions/：pi（uid 1000）要在里面建会话子目录
 * - .pi-run/：writeAgentDir 每轮重建，pi 要往 agent 目录写 models-store.json 等
 * site/ 在 seedSite 时已整体交给 1000，之后由 agent 自己写；再递归它要遍历数万个
 * node_modules 文件，每轮白花几十秒。
 */
export async function fixOwnership(projectId: string): Promise<void> {
  await chown(workspaceDir(projectId), RUNNER_UID, RUNNER_GID);
  for (const dir of [
    inputsDir(projectId),
    skillsDir(projectId),
    platformSkillsDir(projectId),
    sessionsDir(projectId),
    artifactsDir(projectId),
    runTmpDir(projectId),
  ]) {
    try {
      await chownRecursive(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }
}

const FINGERPRINT_IGNORE_DIRS = new Set(["node_modules", "dist", ".git", ".vite"]);

/**
 * 对 site/ 源码内容做 sha256 指纹（排除 node_modules、dist 等构建产物）。
 * 运行前后对比：指纹一致说明没有任何文件被改动，
 * 不论 agent 用的是 write/edit 还是 bash 重定向/sed。
 */
async function fingerprintDirectory(root: string): Promise<string> {
  const hash = createHash("sha256");
  const walk = async (dir: string, rel: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (FINGERPRINT_IGNORE_DIRS.has(entry.name)) continue;
      if (entry.name === ".DS_Store" || entry.name.endsWith(".tsbuildinfo")) continue;
      const full = path.join(dir, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        hash.update(`D:${relPath}\n`);
        await walk(full, relPath);
      } else if (entry.isFile()) {
        hash.update(`F:${relPath}\n`);
        hash.update(await readFile(full));
        hash.update("\n");
      } else if (entry.isSymbolicLink()) {
        hash.update(`L:${relPath}:${await readlink(full)}\n`);
      }
    }
  };
  await walk(root, "");
  return hash.digest("hex");
}

export async function fingerprintSite(projectId: string): Promise<string> {
  return fingerprintDirectory(siteDir(projectId));
}

/** 站点或持久附件任一发生变化都算本次运行有产出。 */
export async function fingerprintRunOutputs(projectId: string): Promise<string> {
  return createHash("sha256")
    .update(await fingerprintDirectory(siteDir(projectId)))
    .update("\nartifacts\n")
    .update(await fingerprintDirectory(artifactsDir(projectId)))
    .digest("hex");
}
