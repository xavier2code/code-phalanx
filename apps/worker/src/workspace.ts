import {
  access,
  chown,
  cp,
  lstat,
  mkdir,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { decryptSecret } from "@phalanx/shared/crypto";
import { env } from "./env";
import {
  agentDir,
  inputsDir,
  sessionsDir,
  siteDir,
  storageDir,
  workspaceDir,
} from "./paths";
import { seedSite } from "./sandbox";

export const RUNNER_UID = 1000;
export const RUNNER_GID = 1000;

export interface RunRow {
  id: string;
  projectId: string;
  userId: string;
  prompt: string;
  materialIds: string[];
  agentSessionId: string;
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

async function chownRecursive(target: string): Promise<void> {
  const stat = await lstat(target);
  if (stat.isSymbolicLink()) return;
  await chown(target, RUNNER_UID, RUNNER_GID);
  if (stat.isDirectory()) {
    for (const entry of await readdir(target)) {
      await chownRecursive(path.join(target, entry));
    }
  }
}

export async function fixOwnership(projectId: string): Promise<void> {
  await chownRecursive(workspaceDir(projectId));
}
