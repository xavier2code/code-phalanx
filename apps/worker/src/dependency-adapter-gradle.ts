import type { DependencyMirrorPlan } from "@phalanx/shared";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { repositoryNetworkTargets, repositoryWorkingUrl, writeCaBundles } from "./dependency-adapter-utils";
import type { DependencyAdapter, DependencyAdapterContext } from "./dependency-repositories";
import { env } from "./env";
import { runDependencyContainer } from "./sandbox";
import { chownRecursive } from "./workspace";

const groovy = (value: string) => value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
const shell = (value: string) => `'${value.replace(/'/g, `'"'"'`)}'`;

export function upsertGradleDependencies(
  manifest: string,
  kotlin: boolean,
  dependencies: Array<{ name: string; version: string }>,
): string {
  const declarations = dependencies
    .map((dependency) =>
      kotlin
        ? `    implementation("${dependency.name}:${dependency.version}")`
        : `    implementation '${dependency.name}:${dependency.version}'`,
    )
    .join("\n");
  return `${manifest.trimEnd()}\n\ndependencies {\n${declarations}\n}\n`;
}

async function gradleOptions(context: DependencyAdapterContext, workingUrlOverride?: string) {
  if (context.repositories.length !== 1)
    throw new Error("Gradle ChangeSet 暂只支持一个受信聚合仓库，避免多仓库同名构件歧义");
  const repository = context.repositories[0]!;
  const workingUrl =
    workingUrlOverride ?? context.effectiveWorkingUrl ?? repositoryWorkingUrl(repository, context.request);
  const root = path.dirname(context.staging);
  const configDir = path.join(root, "config");
  await mkdir(configDir, { recursive: true });
  const credential = context.credentials.get(repository.id);
  const credentials = credential
    ? `credentials { username = '${groovy(credential.username ?? "")}'; password = '${groovy(credential.secret)}' }`
    : "";
  const script = `beforeSettings { settings ->
  settings.pluginManagement.repositories { clear(); maven { url = uri('${groovy(workingUrl)}'); ${credentials} } }
  settings.dependencyResolutionManagement.repositories { clear(); maven { url = uri('${groovy(workingUrl)}'); ${credentials} } }
}
allprojects { repositories { clear(); maven { url = uri('${groovy(workingUrl)}'); ${credentials} } } }
`;
  await writeFile(path.join(configDir, "init.gradle"), script, { mode: 0o644 });
  const ca = await writeCaBundles(root, context.credentials);
  await chownRecursive(configDir);
  if (ca.dir) await chownRecursive(ca.dir);
  return { configDir, secretDir: ca.dir, caEnv: ca.env, hasCa: Boolean(ca.dir) };
}

async function runGradle(
  context: DependencyAdapterContext,
  args: string[],
  network: "registry" | "none",
  workingUrlOverride?: string,
) {
  const options = await gradleOptions(context, workingUrlOverride);
  const activeWorkingUrl = workingUrlOverride ?? context.effectiveWorkingUrl;
  const mirrorActive = Boolean(
    context.mirrorPlan?.used && context.effectiveWorkingUrl && activeWorkingUrl === context.effectiveWorkingUrl,
  );
  let command = ["gradle", "--no-daemon", "--init-script", "/phalanx-config/init.gradle", ...args];
  if (options.hasCa) {
    const invocation = command.map(shell).join(" ");
    command = [
      "sh",
      "-lc",
      `keytool -importcert -noprompt -alias phalanx -file /phalanx-secrets/ca.pem -keystore /tmp/phalanx-truststore.p12 -storepass changeit >/dev/null 2>&1 && ${invocation} -Djavax.net.ssl.trustStore=/tmp/phalanx-truststore.p12`,
    ];
  }
  return runDependencyContainer({
    containerName: `phalanx-dependency-${context.request.id}-gradle-${network}`,
    stagingSiteDir: context.staging,
    cacheDir: context.cache,
    command,
    network,
    networkTargets: mirrorActive
      ? (context.extraNetworkTargets ?? [])
      : repositoryNetworkTargets(context.downloadRepositories),
    image: env.GRADLE_RUNNER_IMAGE,
    configDir: options.configDir,
    secretDir: options.secretDir,
    extraEnv: { ...options.caEnv, GRADLE_USER_HOME: "/cache/gradle" },
    timeoutMs: 5 * 60 * 1000,
    signal: context.signal,
  });
}

async function gradleManifestPath(staging: string): Promise<string> {
  try {
    await readFile(path.join(staging, "build.gradle.kts"));
    return path.join(staging, "build.gradle.kts");
  } catch {
    return path.join(staging, "build.gradle");
  }
}

export const gradleAdapter: DependencyAdapter = {
  ecosystem: "gradle",
  async resolve(context) {
    const manifestPath = await gradleManifestPath(context.staging);
    const manifest = upsertGradleDependencies(
      await readFile(manifestPath, "utf8"),
      manifestPath.endsWith(".kts"),
      context.request.dependencies,
    );
    await writeFile(manifestPath, manifest);
    const repository = context.repositories[0]!;
    const officialWorkingUrl = repositoryWorkingUrl(repository, context.request);
    let effectiveWorkingUrl = context.effectiveWorkingUrl ?? officialWorkingUrl;
    let mirror: DependencyMirrorPlan | undefined = context.mirrorPlan;
    const resolveArgs = ["dependencies", "--write-locks", "--write-verification-metadata", "sha256"];
    let result: { stdout: string; stderr: string };
    try {
      result = await runGradle(context, resolveArgs, "registry", effectiveWorkingUrl);
    } catch (error) {
      if (context.signal?.aborted || !context.mirrorPlan?.used) throw error;
      effectiveWorkingUrl = officialWorkingUrl;
      mirror = { ...context.mirrorPlan, used: false, fallbackReason: "镜像下载失败，已回退官方地址" };
      result = await runGradle(context, resolveArgs, "registry", effectiveWorkingUrl);
    }
    const lockText = result.stdout;
    const artifacts = [...lockText.matchAll(/[+|\\]---\s+([A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+)/g)].map(
      (match) => {
        const coordinate = match[1]!;
        const [group, artifact, version] = coordinate.split(":");
        return {
          coordinate,
          downloadUrl: `${effectiveWorkingUrl}/${group!.replace(/\./g, "/")}/${artifact}/${version}/${artifact}-${version}.jar`,
        };
      },
    );
    const riskFlags = [];
    if (/\bbuildscript\b|\bplugins\s*\{/.test(manifest)) riskFlags.push("build_plugins");
    if (/annotationProcessor/.test(manifest)) riskFlags.push("annotation_processors");
    return {
      artifacts,
      riskFlags,
      lockDiff: { artifactCount: artifacts.length, directCount: context.request.dependencies.length },
      manifestText: manifest,
      lockText,
      ...(mirror ? { mirror } : {}),
    };
  },
  async install(context) {
    const result = await runGradle(context, ["build", "-x", "test"], "none");
    return {
      artifacts: context.request.resolved_artifacts,
      riskFlags: context.request.risk_flags,
      lockDiff: context.request.lock_diff,
      manifestText: await readFile(await gradleManifestPath(context.staging), "utf8"),
      lockText: result.stdout,
    };
  },
};
