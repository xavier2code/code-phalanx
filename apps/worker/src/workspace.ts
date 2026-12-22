import { createHash } from "node:crypto";
import {
  access,
  chown,
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { decryptSecret } from "@phalanx/shared/crypto";
import { env } from "./env";
import { RUNNER_GID, RUNNER_UID } from "./hardening";
import {
  agentDir,
  artifactsDir,
  inputsDir,
  runTmpDir,
  sessionsDir,
  siteDir,
  storageDir,
  workspaceDir,
} from "./paths";
import { seedSite } from "./sandbox";

export { RUNNER_UID, RUNNER_GID };

export interface RunRow {
  id: string;
  projectId: string;
  userId: string;
  prompt: string;
  materialIds: string[];
  agentSessionId: string;
  parentRunId: string | null;
  parentEntryId: string | null;
  startEntryId: string | null;
  endEntryId: string | null;
  baseVersionId: string | null;
  provider: string;
  model: string;
  thinkingLevel: string | null;
  credentialId: string | null;
}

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

export async function writeAgentDir(run: RunRow, credential: CredentialRow): Promise<void> {
  const dir = agentDir(run.projectId);
  await rm(dir, { recursive: true, force: true });
  await mkdir(path.join(dir, "skills", "build-site"), { recursive: true });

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

  await cp(
    path.join(env.RUNNER_ASSETS_DIR, "resources", "APPEND_SYSTEM.md"),
    path.join(dir, "APPEND_SYSTEM.md"),
  );
  await cp(
    path.join(env.RUNNER_ASSETS_DIR, "resources", "skills", "build-site", "SKILL.md"),
    path.join(dir, "skills", "build-site", "SKILL.md"),
  );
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
 * - .pi-sessions/：pi（uid 1000）要在里面建会话子目录
 * - .pi-run/：writeAgentDir 每轮重建，pi 要往 agent 目录写 models-store.json 等
 * site/ 在 seedSite 时已整体交给 1000，之后由 agent 自己写；再递归它要遍历数万个
 * node_modules 文件，每轮白花几十秒。
 */
export async function fixOwnership(projectId: string): Promise<void> {
  await chown(workspaceDir(projectId), RUNNER_UID, RUNNER_GID);
  for (const dir of [inputsDir(projectId), sessionsDir(projectId), artifactsDir(projectId), runTmpDir(projectId)]) {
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
