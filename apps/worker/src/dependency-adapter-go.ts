import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { goModulePathForUrl } from "@phalanx/shared";
import { repositoryNetworkTargets, repositoryWorkingUrl, writeCaBundles } from "./dependency-adapter-utils";
import type { DependencyAdapter, DependencyAdapterContext } from "./dependency-repositories";
import { env } from "./env";
import { runDependencyContainer } from "./sandbox";
import { chownRecursive } from "./workspace";

async function goOptions(context: DependencyAdapterContext) {
  if (context.repositories.length === 0) throw new Error("没有命中系统白名单的 Go module proxy");
  const root = path.dirname(context.staging);
  const configDir = path.join(root, "config");
  await mkdir(configDir, { recursive: true });
  const authBlocks: string[] = [];
  for (const repository of context.repositories) {
    const credential = context.credentials.get(repository.id);
    if (!credential) continue;
    const header =
      credential.authType === "bearer"
        ? `Bearer ${credential.secret}`
        : `Basic ${Buffer.from(`${credential.username ?? ""}:${credential.secret}`).toString("base64")}`;
    authBlocks.push(`${repository.url.replace(/\/$/, "")}/\n\nAuthorization: ${header}\n`);
  }
  let goauth = "off";
  if (authBlocks.length > 0) {
    const script = `#!/bin/sh\ncat <<'EOF'\n${authBlocks.join("\n")}\nEOF\n`;
    await writeFile(path.join(configDir, "goauth.sh"), script, { mode: 0o644 });
    goauth = "/bin/sh /phalanx-config/goauth.sh";
  }
  const ca = await writeCaBundles(root, context.credentials);
  await chownRecursive(configDir);
  if (ca.dir) await chownRecursive(ca.dir);
  const privatePrefixes = context.repositories
    .filter((repository) => repository.repository_kind === "internal_private")
    .flatMap((repository) =>
      repository.namespace_rules.length > 0
        ? repository.namespace_rules
        : context.request.dependencies.map((dependency) => dependency.name),
    );
  return {
    configDir,
    secretDir: ca.dir,
    extraEnv: {
      ...ca.env,
      GOPROXY: context.repositories.map((repository) => repositoryWorkingUrl(repository, context.request)).join(","),
      GOSUMDB: "sum.golang.org",
      GONOPROXY: "none",
      GONOSUMDB: [...new Set(privatePrefixes)].join(","),
      GOPRIVATE: [...new Set(privatePrefixes)].join(","),
      GOVCS: "*:off",
      GOTOOLCHAIN: "local",
      GOAUTH: goauth,
      CGO_ENABLED: "0",
    },
  };
}

async function runGo(context: DependencyAdapterContext, command: string[], network: "registry" | "none") {
  const options = await goOptions(context);
  return runDependencyContainer({
    containerName: `phalanx-dependency-${context.request.id}-go-${network}`,
    stagingSiteDir: context.staging,
    cacheDir: context.cache,
    command,
    network,
    networkTargets: repositoryNetworkTargets(context.downloadRepositories, ["sum.golang.org"]),
    image: env.GO_RUNNER_IMAGE,
    configDir: options.configDir,
    secretDir: options.secretDir,
    extraEnv: { ...options.extraEnv, GOMODCACHE: "/cache/go/mod", GOCACHE: "/cache/go/build" },
    timeoutMs: 5 * 60 * 1000,
    signal: context.signal,
  });
}

function parseDownloadJson(output: string): Array<Record<string, unknown>> {
  const normalized = output.trim().replace(/}\s*{/g, "},{");
  return normalized ? JSON.parse(`[${normalized}]`) : [];
}

export const goAdapter: DependencyAdapter = {
  ecosystem: "go",
  async resolve(context) {
    const specs = context.request.dependencies.map((dependency) => `${dependency.name}@${dependency.version}`);
    await runGo(context, ["go", "get", ...specs], "registry");
    const downloaded = await runGo(context, ["go", "mod", "download", "-json", "all"], "registry");
    const modules = parseDownloadJson(downloaded.stdout);
    const workingUrl = repositoryWorkingUrl(context.repositories[0]!, context.request);
    const artifacts = modules
      .filter((module) => module.Path && module.Version)
      .map((module) => ({
        path: module.Path,
        version: module.Version,
        sum: module.Sum,
        goModSum: module.GoModSum,
        origin: module.Origin,
        downloadUrl: `${workingUrl}/${goModulePathForUrl(String(module.Path))}/@v/${String(module.Version)}.zip`,
      }));
    if (artifacts.some((artifact) => !artifact.sum)) throw new Error("Go module 缺少 go.sum 校验值");
    return {
      artifacts,
      riskFlags: [],
      lockDiff: { artifactCount: artifacts.length, directCount: specs.length },
      manifestText: await readFile(path.join(context.staging, "go.mod"), "utf8"),
      lockText: await readFile(path.join(context.staging, "go.sum"), "utf8"),
    };
  },
  async install(context) {
    await runGo(context, ["go", "build", "./..."], "none");
    return {
      artifacts: context.request.resolved_artifacts,
      riskFlags: context.request.risk_flags,
      lockDiff: context.request.lock_diff,
      manifestText: await readFile(path.join(context.staging, "go.mod"), "utf8"),
      lockText: await readFile(path.join(context.staging, "go.sum"), "utf8"),
    };
  },
};
