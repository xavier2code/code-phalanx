import type { DependencyMirrorPlan } from "@phalanx/shared";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { repositoryNetworkTargets, repositoryWorkingUrl, writeCaBundles } from "./dependency-adapter-utils";
import type { DependencyAdapter, DependencyAdapterContext } from "./dependency-repositories";
import { env } from "./env";
import { runDependencyContainer } from "./sandbox";
import { chownRecursive } from "./workspace";

const xml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
const shell = (value: string) => `'${value.replace(/'/g, `'"'"'`)}'`;

function projectDependenciesRange(pom: string): { start: number; close: number } | null {
  const tags = /<\s*(\/)?\s*([A-Za-z_][\w.-]*)(?:\s[^<>]*?)?\/?\s*>/g;
  const stack: string[] = [];
  let start = -1;
  for (const match of pom.matchAll(tags)) {
    const closing = match[1] === "/";
    const name = match[2]!;
    if (closing) {
      if (name === "dependencies" && start >= 0 && stack.length === 2) return { start, close: match.index! };
      stack.pop();
    } else {
      if (name === "dependencies" && stack.length === 1 && stack[0] === "project")
        start = match.index! + match[0].length;
      if (!match[0].endsWith("/>")) stack.push(name);
    }
  }
  return null;
}

/** 更新 POM 的项目级 dependencies，不触碰 dependencyManagement / profiles。 */
export function upsertMavenDependencies(pom: string, dependencies: Array<{ name: string; version: string }>): string {
  let output = pom;
  for (const dependency of dependencies) {
    const [groupId, artifactId] = dependency.name.split(":");
    if (!groupId || !artifactId) throw new Error(`无效 Maven 坐标：${dependency.name}`);
    const declaration = `    <dependency>\n      <groupId>${xml(groupId)}</groupId>\n      <artifactId>${xml(artifactId)}</artifactId>\n      <version>${xml(dependency.version)}</version>\n    </dependency>`;
    const range = projectDependenciesRange(output);
    if (!range) {
      const projectClose = output.lastIndexOf("</project>");
      if (projectClose < 0) throw new Error("pom.xml 缺少 </project>");
      output = `${output.slice(0, projectClose)}  <dependencies>\n${declaration}\n  </dependencies>\n${output.slice(projectClose)}`;
      continue;
    }
    let block = output.slice(range.start, range.close);
    const dependencyRe = /<dependency\b[^>]*>[\s\S]*?<\/dependency>/g;
    let replaced = false;
    block = block.replace(dependencyRe, (candidate) => {
      if (
        replaced ||
        !candidate.includes(`<groupId>${groupId}</groupId>`) ||
        !candidate.includes(`<artifactId>${artifactId}</artifactId>`)
      )
        return candidate;
      replaced = true;
      if (/<version>[\s\S]*?<\/version>/.test(candidate))
        return candidate.replace(/<version>[\s\S]*?<\/version>/, `<version>${xml(dependency.version)}</version>`);
      return candidate.replace("</dependency>", `  <version>${xml(dependency.version)}</version>\n    </dependency>`);
    });
    if (!replaced) block += `${declaration}\n  `;
    output = `${output.slice(0, range.start)}${block}${output.slice(range.close)}`;
  }
  return output;
}

async function mavenOptions(context: DependencyAdapterContext, workingUrlOverride?: string) {
  if (context.repositories.length !== 1)
    throw new Error("Maven ChangeSet 暂只支持一个受信聚合仓库，避免多仓库同名构件歧义");
  const repository = context.repositories[0]!;
  const workingUrl =
    workingUrlOverride ?? context.effectiveWorkingUrl ?? repositoryWorkingUrl(repository, context.request);
  const root = path.dirname(context.staging);
  const configDir = path.join(root, "config");
  await mkdir(configDir, { recursive: true });
  const credential = context.credentials.get(repository.id);
  const server = credential
    ? `<server><id>phalanx-repository</id><username>${xml(credential.username ?? "")}</username><password>${xml(credential.secret)}</password></server>`
    : "";
  const settings = `<settings><servers>${server}</servers><mirrors><mirror><id>phalanx-repository</id><url>${xml(workingUrl)}</url><mirrorOf>*</mirrorOf></mirror></mirrors><profiles><profile><id>phalanx</id><repositories><repository><id>phalanx-repository</id><url>${xml(workingUrl)}</url><releases><checksumPolicy>fail</checksumPolicy></releases><snapshots><enabled>${repository.allow_snapshots}</enabled></snapshots></repository></repositories><pluginRepositories><pluginRepository><id>phalanx-repository</id><url>${xml(workingUrl)}</url></pluginRepository></pluginRepositories></profile></profiles><activeProfiles><activeProfile>phalanx</activeProfile></activeProfiles></settings>`;
  await writeFile(path.join(configDir, "settings.xml"), settings, { mode: 0o644 });
  const ca = await writeCaBundles(root, context.credentials);
  await chownRecursive(configDir);
  if (ca.dir) await chownRecursive(ca.dir);
  return { repository, configDir, secretDir: ca.dir, caEnv: ca.env, hasCa: Boolean(ca.dir) };
}

async function runMaven(
  context: DependencyAdapterContext,
  args: string[],
  network: "registry" | "none",
  workingUrlOverride?: string,
) {
  const options = await mavenOptions(context, workingUrlOverride);
  const activeWorkingUrl = workingUrlOverride ?? context.effectiveWorkingUrl;
  const mirrorActive = Boolean(
    context.mirrorPlan?.used && context.effectiveWorkingUrl && activeWorkingUrl === context.effectiveWorkingUrl,
  );
  let command = ["mvn", "-s", "/phalanx-config/settings.xml", `-Dmaven.repo.local=/cache/m2`, ...args];
  if (options.hasCa) {
    const invocation = command.map(shell).join(" ");
    command = [
      "sh",
      "-lc",
      `keytool -importcert -noprompt -alias phalanx -file /phalanx-secrets/ca.pem -keystore /tmp/phalanx-truststore.p12 -storepass changeit >/dev/null 2>&1 && ${invocation} -Djavax.net.ssl.trustStore=/tmp/phalanx-truststore.p12`,
    ];
  }
  return runDependencyContainer({
    containerName: `phalanx-dependency-${context.request.id}-maven-${network}`,
    stagingSiteDir: context.staging,
    cacheDir: context.cache,
    command,
    network,
    networkTargets: mirrorActive
      ? (context.extraNetworkTargets ?? [])
      : repositoryNetworkTargets(context.downloadRepositories),
    image: env.MAVEN_RUNNER_IMAGE,
    configDir: options.configDir,
    secretDir: options.secretDir,
    extraEnv: options.caEnv,
    timeoutMs: 5 * 60 * 1000,
    signal: context.signal,
  });
}

export const mavenAdapter: DependencyAdapter = {
  ecosystem: "maven",
  async resolve(context) {
    const pomPath = path.join(context.staging, "pom.xml");
    const pom = upsertMavenDependencies(await readFile(pomPath, "utf8"), context.request.dependencies);
    await writeFile(pomPath, pom);
    const output = path.join(context.staging, ".phalanx-maven-deps.txt");
    const repository = context.repositories[0]!;
    const officialWorkingUrl = repositoryWorkingUrl(repository, context.request);
    let effectiveWorkingUrl = context.effectiveWorkingUrl ?? officialWorkingUrl;
    let mirror: DependencyMirrorPlan | undefined = context.mirrorPlan;
    const resolveArgs = [
      "-DskipTests",
      "dependency:go-offline",
      "dependency:list",
      "-DoutputFile=/workspace/site/.phalanx-maven-deps.txt",
    ];
    try {
      await runMaven(context, resolveArgs, "registry", effectiveWorkingUrl);
    } catch (error) {
      if (context.signal?.aborted || !context.mirrorPlan?.used) throw error;
      effectiveWorkingUrl = officialWorkingUrl;
      mirror = { ...context.mirrorPlan, used: false, fallbackReason: "镜像下载失败，已回退官方地址" };
      await runMaven(context, resolveArgs, "registry", effectiveWorkingUrl);
    }
    const lockText = await readFile(output, "utf8");
    const artifacts = [
      ...lockText.matchAll(
        /^\s*([A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+(?::[A-Za-z0-9_.-]+)?)/gm,
      ),
    ].map((match) => {
      const coordinate = match[1]!;
      const [group, artifact, packaging, ...rest] = coordinate.split(":");
      const version = rest.at(-1)!;
      const classifier = rest.length > 1 ? rest[0] : "";
      const filename = `${artifact}-${version}${classifier ? `-${classifier}` : ""}.${packaging}`;
      const downloadUrl = `${effectiveWorkingUrl}/${group!.replace(/\./g, "/")}/${artifact}/${version}/${filename}`;
      return { coordinate, downloadUrl };
    });
    const riskFlags = [];
    if (/<plugins?>|<plugin>/.test(pom)) riskFlags.push("build_plugins");
    if (/<annotationProcessorPaths>/.test(pom)) riskFlags.push("annotation_processors");
    return {
      artifacts,
      riskFlags,
      lockDiff: { artifactCount: artifacts.length, directCount: context.request.dependencies.length },
      manifestText: pom,
      lockText,
      ...(mirror ? { mirror } : {}),
    };
  },
  async install(context) {
    await runMaven(context, ["-DskipTests", "package"], "none");
    return {
      artifacts: context.request.resolved_artifacts,
      riskFlags: context.request.risk_flags,
      lockDiff: context.request.lock_diff,
      manifestText: await readFile(path.join(context.staging, "pom.xml"), "utf8"),
      lockText: await readFile(path.join(context.staging, ".phalanx-maven-deps.txt"), "utf8"),
    };
  },
};
