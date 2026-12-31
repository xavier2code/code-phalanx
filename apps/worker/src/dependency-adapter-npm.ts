import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  artifactUrlAllowed,
  repositoryNetworkTargets,
  repositoryWorkingUrl,
  writeCaBundles,
} from "./dependency-adapter-utils";
import type { DependencyAdapter, DependencyAdapterContext, DependencyResolution } from "./dependency-repositories";
import { runDependencyContainer } from "./sandbox";
import { assertSiteGateAt } from "./site-gate";
import { chownRecursive } from "./workspace";

export interface NpmScriptPolicy {
  configLine: string;
  installCommand: string[];
  env: Record<string, string>;
}

export function npmScriptPolicy(allowInstallScripts: boolean): NpmScriptPolicy {
  const value = allowInstallScripts ? "false" : "true";
  return {
    configLine: `ignore-scripts=${value}`,
    installCommand: allowInstallScripts
      ? ["npm", "ci", "--prefer-offline", "--loglevel=http"]
      : ["npm", "ci", "--prefer-offline", "--ignore-scripts", "--loglevel=http"],
    env: { NPM_CONFIG_IGNORE_SCRIPTS: value },
  };
}

const TEMPLATE_MIRROR_HOSTS = new Set(["registry.npmmirror.com"]);

/** 模板镜像构建时可能把镜像源地址写进 lockfile；审计前统一改回官方 npm 地址，保持路径与 integrity 不变。 */
export function normalizeNpmLockfileRegistryHosts(lock: any): number {
  let rewritten = 0;
  for (const entry of Object.values<any>(lock?.packages ?? {})) {
    if (!entry || typeof entry !== "object" || typeof entry.resolved !== "string") continue;
    let url: URL;
    try {
      url = new URL(entry.resolved);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" || !TEMPLATE_MIRROR_HOSTS.has(url.hostname) || url.port) continue;
    url.hostname = "registry.npmjs.org";
    entry.resolved = url.href;
    rewritten += 1;
  }
  return rewritten;
}

export function npmCredentialLines(
  repositoryUrl: string,
  credential: { authType: "basic" | "bearer"; username: string | null; secret: string },
): string[] {
  const url = new URL(repositoryUrl);
  const prefix = `//${url.host}${url.pathname.replace(/\/$/, "")}/`;
  if (credential.authType === "bearer") return [`${prefix}:_authToken=${credential.secret}`];
  const encoded = Buffer.from(`${credential.username ?? ""}:${credential.secret}`).toString("base64");
  return [`${prefix}:_auth=${encoded}`];
}

async function npmContext(context: DependencyAdapterContext, policy: NpmScriptPolicy) {
  const root = path.dirname(context.staging);
  const configDir = path.join(root, "config");
  await mkdir(configDir, { recursive: true });
  const defaultRepository = context.repositories[0];
  if (!defaultRepository) throw new Error("没有命中系统白名单的 npm 规则");
  const defaultWorkingUrl = repositoryWorkingUrl(defaultRepository, context.request);
  const lines = [
    `registry=${defaultWorkingUrl.replace(/\/$/, "")}/`,
    policy.configLine,
    "audit=false",
    "fund=false",
    "update-notifier=false",
  ];
  for (const repository of context.repositories) {
    for (const rule of repository.namespace_rules) {
      if (rule.startsWith("@"))
        lines.push(
          `${rule.replace(/\/$/, "")}:registry=${repositoryWorkingUrl(repository, context.request).replace(/\/$/, "")}/`,
        );
    }
    const credential = context.credentials.get(repository.id);
    if (!credential) continue;
    lines.push(...npmCredentialLines(repository.url, credential));
  }
  await writeFile(path.join(configDir, "npmrc"), `${lines.join("\n")}\n`, { mode: 0o644 });
  const ca = await writeCaBundles(root, context.credentials);
  await chownRecursive(configDir);
  if (ca.dir) await chownRecursive(ca.dir);
  return {
    configDir,
    secretDir: ca.dir,
    extraEnv: { ...ca.env, NPM_CONFIG_REGISTRY: defaultWorkingUrl, ...policy.env },
    networkTargets: repositoryNetworkTargets(context.downloadRepositories),
  };
}

async function runNpm(
  context: DependencyAdapterContext,
  command: string[],
  network: "registry" | "none",
  policy = npmScriptPolicy(false),
) {
  const options = await npmContext(context, policy);
  return runDependencyContainer({
    containerName: `phalanx-dependency-${context.request.id}-${network === "registry" ? "npm" : "build"}-${command[1] ?? "run"}`,
    stagingSiteDir: context.staging,
    cacheDir: context.cache,
    command,
    network,
    networkTargets: options.networkTargets,
    configDir: options.configDir,
    secretDir: options.secretDir,
    extraEnv: options.extraEnv,
    timeoutMs: network === "registry" ? 10 * 60 * 1000 : 5 * 60 * 1000,
    signal: context.signal,
  });
}

function readLock(lock: any, repositories: DependencyAdapterContext["repositories"]): DependencyResolution {
  const artifacts: Array<Record<string, unknown>> = [];
  const riskFlags = new Set<string>();
  for (const [packagePath, entry] of Object.entries<any>(lock.packages ?? {})) {
    if (!packagePath || entry.link === true) {
      if (entry.link === true) throw new Error(`${packagePath} 使用了未批准的本地链接依赖`);
      continue;
    }
    if (entry.inBundle || entry.bundled) continue;
    const inScope = typeof entry.resolved === "string" && artifactUrlAllowed(entry.resolved, repositories);
    if (typeof entry.resolved !== "string") throw new Error(`${packagePath} 缺少完整下载地址`);
    if (typeof entry.integrity !== "string" || !entry.integrity.startsWith("sha"))
      throw new Error(`${packagePath} 缺少有效 integrity`);
    if (entry.hasInstallScript) riskFlags.add("install_scripts");
    artifacts.push({
      path: packagePath,
      version: entry.version,
      resolved: entry.resolved,
      integrity: entry.integrity,
      ...(inScope ? {} : { outOfScope: true }),
    });
  }
  return {
    artifacts,
    riskFlags: [...riskFlags],
    lockDiff: { artifactCount: artifacts.length, directCount: 0 },
  };
}

export const npmAdapter: DependencyAdapter = {
  ecosystem: "npm",
  async resolve(context) {
    const specs = context.request.dependencies.map((dependency) => `${dependency.name}@${dependency.version}`);
    await runNpm(
      context,
      ["npm", "install", "--package-lock-only", "--ignore-scripts", "--save-exact", "--loglevel=http", ...specs],
      "registry",
    );
    const lockPath = path.join(context.staging, "package-lock.json");
    let lockText = await readFile(lockPath, "utf8");
    const lock = JSON.parse(lockText);
    const rewritten = normalizeNpmLockfileRegistryHosts(lock);
    if (rewritten > 0) {
      lockText = `${JSON.stringify(lock, null, 2)}\n`;
      await writeFile(lockPath, lockText);
    }
    const manifestText = await readFile(path.join(context.staging, "package.json"), "utf8");
    const result = readLock(lock, context.downloadRepositories);
    result.lockDiff = { ...result.lockDiff, directCount: specs.length, mirrorUrlsNormalized: rewritten };
    return { ...result, manifestText, lockText };
  },
  async install(context) {
    const policy = npmScriptPolicy(context.allowInstallScripts);
    await runNpm(context, policy.installCommand, "registry", policy);
    await runNpm(context, ["npm", "run", "build"], "none");
    await assertSiteGateAt(context.staging);
    return {
      artifacts: context.request.resolved_artifacts,
      riskFlags: context.request.risk_flags,
      lockDiff: context.request.lock_diff,
      manifestText: await readFile(path.join(context.staging, "package.json"), "utf8"),
      lockText: await readFile(path.join(context.staging, "package-lock.json"), "utf8"),
    };
  },
};
