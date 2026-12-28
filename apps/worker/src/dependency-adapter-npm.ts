import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { runDependencyContainer } from "./sandbox";
import { assertSiteGateAt } from "./site-gate";
import { chownRecursive } from "./workspace";
import { artifactUrlAllowed, repositoryNetworkTargets, writeCaBundles } from "./dependency-adapter-utils";
import type { DependencyAdapter, DependencyAdapterContext, DependencyResolution } from "./dependency-repositories";

async function npmContext(context: DependencyAdapterContext) {
  const root = path.dirname(context.staging);
  const configDir = path.join(root, "config");
  await mkdir(configDir, { recursive: true });
  const defaultRepository = context.repositories[0];
  if (!defaultRepository) throw new Error("项目未绑定 npm 仓库");
  const lines = [
    `registry=${defaultRepository.base_url.replace(/\/$/, "")}/`,
    "ignore-scripts=true", "audit=false", "fund=false", "update-notifier=false",
  ];
  for (const repository of context.repositories) {
    for (const rule of repository.namespace_rules) {
      if (rule.startsWith("@")) lines.push(`${rule.replace(/\/$/, "")}:registry=${repository.base_url.replace(/\/$/, "")}/`);
    }
    const credential = context.credentials.get(repository.id);
    if (!credential) continue;
    const url = new URL(repository.base_url);
    const prefix = `//${url.host}${url.pathname.replace(/\/$/, "")}/`;
    if (credential.authType === "bearer") lines.push(`${prefix}:_token=${credential.secret}`, `${prefix}:always-auth=true`);
    else lines.push(`${prefix}:_auth=${Buffer.from(`${credential.username ?? ""}:${credential.secret}`).toString("base64")}`, `${prefix}:always-auth=true`);
  }
  await writeFile(path.join(configDir, "npmrc"), `${lines.join("\n")}\n`, { mode: 0o644 });
  const ca = await writeCaBundles(root, context.credentials);
  await chownRecursive(configDir);
  if (ca.dir) await chownRecursive(ca.dir);
  return {
    configDir,
    secretDir: ca.dir,
    extraEnv: { ...ca.env, NPM_CONFIG_REGISTRY: defaultRepository.base_url },
    networkTargets: repositoryNetworkTargets(context.repositories),
  };
}

async function runNpm(context: DependencyAdapterContext, command: string[], network: "registry" | "none") {
  const options = await npmContext(context);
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
    if (typeof entry.resolved !== "string" || !artifactUrlAllowed(entry.resolved, repositories)) {
      throw new Error(`${packagePath} 的下载地址不在项目绑定仓库中`);
    }
    if (typeof entry.integrity !== "string" || !entry.integrity.startsWith("sha")) throw new Error(`${packagePath} 缺少有效 integrity`);
    if (entry.hasInstallScript) riskFlags.add("install_scripts");
    artifacts.push({ path: packagePath, version: entry.version, resolved: entry.resolved, integrity: entry.integrity });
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
    await runNpm(context, ["npm", "install", "--package-lock-only", "--ignore-scripts", "--save-exact", ...specs], "registry");
    const lockText = await readFile(path.join(context.staging, "package-lock.json"), "utf8");
    const manifestText = await readFile(path.join(context.staging, "package.json"), "utf8");
    const result = readLock(JSON.parse(lockText), context.repositories);
    result.lockDiff = { ...result.lockDiff, directCount: specs.length };
    return { ...result, manifestText, lockText };
  },
  async install(context) {
    await runNpm(context, ["npm", "ci", "--ignore-scripts"], "registry");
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
