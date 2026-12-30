import assert from "node:assert/strict";
import {
  dependencyMatchesNamespace,
  dependencyUrlMatches,
  findDependencyRepositoryRule,
  ipv4InCidr,
  mapDependencyUrlByMirror,
  normalizeDependencyRepositoryUrl,
  packageManagerWorkingUrl,
  parseDependencyChangeInput,
  resolveDependencyMirrorMapping,
  reverseDependencyUrlByMirror,
} from "@phalanx/shared";

process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.CREDENTIALS_ENC_KEY ??= "0".repeat(64);
const { upsertMavenDependencies } = await import("../src/dependency-adapter-maven");
const { normalizeNpmLockfileRegistryHosts, npmCredentialLines, npmScriptPolicy } = await import(
  "../src/dependency-adapter-npm"
);
const {
  deserializeRepository,
  exactOneTimeArtifactRule,
  installScriptsApproved,
  matchResolutionArtifacts,
  requiresApproval,
  selectRepositories,
} = await import("../src/dependency-repositories");

const repository = { name: "候选仓库", repositoryKind: "remote", trustMode: "allow_all" } as const;
const npmInput = {
  ecosystem: "npm",
  dependencies: [
    {
      name: "lodash-es",
      version: "4.17.21",
      dependencyUrl: "https://registry.npmjs.org/lodash-es",
      downloadUrl: "https://registry.npmjs.org/lodash-es/-/lodash-es-4.17.21.tgz",
    },
  ],
  repository,
  reason: "数据处理",
};
const npm = parseDependencyChangeInput(npmInput);
assert.equal(npm.dependencies.length, 1);
assert.equal(packageManagerWorkingUrl(npm.dependencies[0]!, "npm"), "https://registry.npmjs.org");
const scopedNpm = parseDependencyChangeInput({
  ...npmInput,
  dependencies: [{
    name: "@types/three",
    version: "0.180.0",
    dependencyUrl: "https://registry.npmjs.org/@types%2fthree",
    downloadUrl: "https://registry.npmjs.org/@types/three/-/three-0.180.0.tgz",
  }],
});
assert.equal(scopedNpm.dependencies[0]!.dependencyUrl, "https://registry.npmjs.org/@types/three");
assert.equal(dependencyUrlMatches(scopedNpm.dependencies[0]!.downloadUrl, scopedNpm.dependencies[0]!.dependencyUrl), true);
console.log("✓ npm scoped 包的 %2f 依赖级 URL 规范化为真实 scope 路径");

const mavenInput = {
  ecosystem: "maven",
  dependencies: [
    {
      name: "org.springframework.boot:spring-boot-starter-web",
      version: "3.4.5",
      dependencyUrl: "https://repo.maven.apache.org/maven2/org/springframework/boot",
      downloadUrl:
        "https://repo.maven.apache.org/maven2/org/springframework/boot/spring-boot-starter-web/3.4.5/spring-boot-starter-web-3.4.5.pom",
    },
  ],
  repository,
  reason: "Web API",
};
const maven = parseDependencyChangeInput(mavenInput);
assert.equal(maven.dependencies[0]!.name, "org.springframework.boot:spring-boot-starter-web");
assert.equal(packageManagerWorkingUrl(maven.dependencies[0]!, "maven"), "https://repo.maven.apache.org/maven2");

const goInput = {
  ecosystem: "go",
  dependencies: [
    {
      name: "github.com/gin-gonic/gin",
      version: "v1.10.0",
      dependencyUrl: "https://proxy.golang.org/github.com/gin-gonic",
      downloadUrl: "https://proxy.golang.org/github.com/gin-gonic/gin/@v/v1.10.0.zip",
    },
  ],
  repository,
  reason: "HTTP 服务",
};
const go = parseDependencyChangeInput(goInput);
assert.equal(go.ecosystem, "go");
assert.equal(packageManagerWorkingUrl(go.dependencies[0]!, "go"), "https://proxy.golang.org");
assert.throws(() =>
  parseDependencyChangeInput({ ...goInput, dependencies: [{ ...goInput.dependencies[0], version: "latest" }] }),
);
assert.throws(() =>
  parseDependencyChangeInput({
    ...mavenInput,
    dependencies: [{ ...mavenInput.dependencies[0], name: "bad", version: "[1,2)" }],
  }),
);
assert.throws(() =>
  parseDependencyChangeInput({
    ...npmInput,
    dependencies: [
      { ...npmInput.dependencies[0], dependencyUrl: "https://registry.npmjs.org/lodash-es/-/lodash-es-4.17.21.tgz" },
    ],
  }),
);
assert.throws(() =>
  parseDependencyChangeInput({
    ...mavenInput,
    dependencies: [
      {
        ...mavenInput.dependencies[0],
        dependencyUrl: "https://repo.maven.apache.org/maven2/org/springframework/boot/3.4.5",
      },
    ],
  }),
);
console.log("✓ 四种生态坐标、双 URL、版本边界与包管理器内部工作地址");

assert.equal(
  normalizeDependencyRepositoryUrl("https://nexus.company.example/repository/maven-group/"),
  "https://nexus.company.example/repository/maven-group",
);
assert.throws(() => normalizeDependencyRepositoryUrl("https://registry.npmjs.org/"));
assert.throws(() => normalizeDependencyRepositoryUrl("http://nexus.company.example/repository"));
assert.throws(() => normalizeDependencyRepositoryUrl("https://user:pass@nexus.company.example/repository"));
assert.equal(
  dependencyUrlMatches(
    "https://repo.maven.apache.org/maven2/axis/axis/1.4/axis-1.4.jar",
    "https://repo.maven.apache.org/maven2/axis/",
  ),
  true,
);
assert.equal(
  dependencyUrlMatches(
    "https://repo.maven.apache.org/maven2/axis2/axis2/1.0/axis2-1.0.jar",
    "https://repo.maven.apache.org/maven2/axis/",
  ),
  false,
);
assert.equal(
  dependencyUrlMatches(
    "https://repo.maven.apache.org/maven2/axis%2f..%2faxis2/x",
    "https://repo.maven.apache.org/maven2/axis/",
  ),
  false,
);
assert.equal(dependencyMatchesNamespace("npm", "@company/pkg", "@company"), true);
assert.equal(dependencyMatchesNamespace("maven", "com.company.lib:core", "com.company"), true);
assert.equal(dependencyMatchesNamespace("go", "git.company.example/team/module", "git.company.example/team"), true);
assert.equal(dependencyMatchesNamespace("go", "github.com/other/module", "git.company.example/team"), false);
assert.equal(ipv4InCidr("10.20.3.4", "10.20.0.0/16"), true);
assert.equal(ipv4InCidr("10.21.3.4", "10.20.0.0/16"), false);
console.log("✓ URL 规范化、path segment 边界、namespace 与私有 CIDR");

const officialMaven = "https://repo.maven.apache.org/maven2";
const mirrorMaven = "https://maven.aliyun.com/repository/public";
assert.equal(
  mapDependencyUrlByMirror(
    "https://repo.maven.apache.org/maven2/com/google/code/gson/gson-2.11.0.jar",
    officialMaven,
    mirrorMaven,
  ),
  "https://maven.aliyun.com/repository/public/com/google/code/gson/gson-2.11.0.jar",
);
assert.equal(
  mapDependencyUrlByMirror("https://repo.maven.apache.org/maven20/com/google/gson.jar", officialMaven, mirrorMaven),
  null,
  "根地址映射必须按 path segment 边界匹配",
);
assert.equal(
  reverseDependencyUrlByMirror(
    "https://maven.aliyun.com/repository/public/com/google/code/gson/gson-2.11.0.jar",
    officialMaven,
    mirrorMaven,
  ),
  "https://repo.maven.apache.org/maven2/com/google/code/gson/gson-2.11.0.jar",
);
const mirrorMapping = resolveDependencyMirrorMapping(officialMaven, [
  { sourceUrl: officialMaven, mirrorUrl: mirrorMaven, enabled: true },
]);
assert.equal(mirrorMapping.workingUrl, mirrorMaven);
assert.equal(mirrorMapping.plan.used, true);
assert.equal(
  resolveDependencyMirrorMapping(officialMaven, [
    { sourceUrl: "https://repo.maven.apache.org", mirrorUrl: "https://short.example", enabled: true },
    { sourceUrl: officialMaven, mirrorUrl: mirrorMaven, enabled: true },
  ]).workingUrl,
  mirrorMaven,
  "多个前缀映射命中时按最长源地址优先",
);
console.log("✓ 镜像根地址正向/反向映射、路径边界与 fallback 计划");

const axisDependency = parseDependencyChangeInput({
  ecosystem: "maven",
  dependencies: [
    {
      name: "axis:axis",
      version: "1.4",
      dependencyUrl: "https://repo.maven.apache.org/maven2/axis/axis",
      downloadUrl: "https://repo.maven.apache.org/maven2/axis/axis/1.4/axis-1.4.jar",
    },
  ],
  repository,
  reason: "Axis 调用",
}).dependencies[0]!;
const broad = { url: "https://repo.maven.apache.org/maven2", trustMode: "allow_all", namespaceRules: [] };
const axis = { url: "https://repo.maven.apache.org/maven2/axis", trustMode: "allow_all", namespaceRules: [] };
assert.equal(findDependencyRepositoryRule([broad, axis], axisDependency, "maven"), axis);
assert.equal(findDependencyRepositoryRule([{ ...axis, enabled: false }, broad], axisDependency, "maven"), broad);
assert.equal(
  findDependencyRepositoryRule(
    [{ ...axis, trustMode: "namespace_only", namespaceRules: ["com.other"] }, broad],
    axisDependency,
    "maven",
  ),
  broad,
);
const axisRow = deserializeRepository({ id: "axis", ecosystem: "maven", name: "Axis", ...axis });
assert.equal(selectRepositories([axisRow], [axisDependency])[0]?.id, "axis");
assert.throws(() => selectRepositories([axisRow], [npm.dependencies[0]!]), /没有系统白名单规则/);
assert.equal(await requiresApproval({} as any, [axisRow], []), false);
assert.equal(await requiresApproval({} as any, [axisRow], ["out_of_scope_artifacts"]), true);
assert.throws(() =>
  parseDependencyChangeInput({
    ...npmInput,
    repository: { name: "旧信任模式", repositoryKind: "remote", trustMode: "source_only" },
  }),
);
console.log("✓ 已移除 source_only 信任模式；无风险时 allow_all / namespace_only 不再强制人工审批");
const oneTimeRow = deserializeRepository({
  id: "one-time:npm",
  ecosystem: "npm",
  name: "一次",
  url: npm.dependencies[0]!.dependencyUrl,
  repositoryKind: "remote",
  trustMode: "allow_all",
  namespaceRules: [],
});
assert.equal(selectRepositories([], [npm.dependencies[0]!], [oneTimeRow])[0]?.id, "one-time:npm");
const outside = "https://repo.maven.apache.org/maven2/commons-logging/commons-logging/1.2/commons-logging-1.2.jar";
const resolutionMatch = matchResolutionArtifacts(
  [{ downloadUrl: axisDependency.downloadUrl }, { downloadUrl: outside }],
  [axisRow],
);
assert.equal(resolutionMatch.repositories[0]?.id, "axis");
assert.deepEqual(resolutionMatch.outOfScopeUrls, [outside]);
const exact = exactOneTimeArtifactRule(outside, "maven");
assert.deepEqual(matchResolutionArtifacts([{ downloadUrl: outside }], [axisRow, exact]).outOfScopeUrls, []);
const mirroredInside = "https://maven.aliyun.com/repository/public/axis/axis/1.4/axis-1.4.jar";
const mirroredAudit = matchResolutionArtifacts([{ downloadUrl: mirroredInside }], [axisRow], {
  sourceUrl: officialMaven,
  mirrorUrl: mirrorMaven,
});
assert.equal(mirroredAudit.repositories[0]?.id, "axis", "镜像构件 URL 反向映射后继续命中官方白名单规则");
assert.deepEqual(mirroredAudit.outOfScopeUrls, []);
const mirroredOutside = "https://maven.aliyun.com/repository/public/commons-logging/commons-logging/1.2/commons-logging-1.2.jar";
assert.deepEqual(
  matchResolutionArtifacts([{ downloadUrl: mirroredOutside }], [axisRow], {
    sourceUrl: officialMaven,
    mirrorUrl: mirrorMaven,
  }).outOfScopeUrls,
  [outside],
  "镜像范围外构件按逻辑官方 URL 进入审批",
);
console.log("✓ Worker 全局选择、一次性候选、范围外构件与精确一次性授权");
console.log("✓ 镜像实际 URL 反向映射后仍按原白名单规则审计，不要求镜像白名单规则");
console.log("✓ 系统规则最长前缀优先、停用规则跳过、namespace_only 叠加坐标限制");

assert.throws(() =>
  parseDependencyChangeInput({
    ...npmInput,
    repository: { name: "内部", repositoryKind: "internal_private", trustMode: "allow_all" },
  }),
);
console.log("✓ 内部私有候选必须提供显式内网 CIDR");

assert.equal(installScriptsApproved({ decision: null, risk_flags: ["install_scripts"] }), false);
assert.equal(installScriptsApproved({ decision: "allow", risk_flags: [] }), false);
assert.equal(installScriptsApproved({ decision: "deny", risk_flags: ["install_scripts"] }), false);
assert.equal(installScriptsApproved({ decision: "allow", risk_flags: ["install_scripts"] }), true);
assert.equal(installScriptsApproved({ decision: "allow_whitelist", risk_flags: ["install_scripts"] }), true);
const blockedScripts = npmScriptPolicy(false);
assert.deepEqual(blockedScripts, {
  configLine: "ignore-scripts=true",
  installCommand: ["npm", "ci", "--prefer-offline", "--ignore-scripts", "--loglevel=http"],
  env: { NPM_CONFIG_IGNORE_SCRIPTS: "true" },
});
const allowedScripts = npmScriptPolicy(true);
assert.deepEqual(allowedScripts, {
  configLine: "ignore-scripts=false",
  installCommand: ["npm", "ci", "--prefer-offline", "--loglevel=http"],
  env: { NPM_CONFIG_IGNORE_SCRIPTS: "false" },
});
console.log("✓ 仅人工审批通过且存在 install_scripts 风险时放开 npm 安装脚本");

assert.deepEqual(
  npmCredentialLines("https://registry.npmjs.org/three", {
    authType: "basic",
    username: "user",
    secret: "pass",
  }),
  ["//registry.npmjs.org/three/:_auth=dXNlcjpwYXNz"],
);
assert.deepEqual(
  npmCredentialLines("https://npm.internal.example/team", {
    authType: "bearer",
    username: null,
    secret: "token-1",
  }),
  ["//npm.internal.example/team/:_authToken=token-1"],
);
console.log("✓ npm 凭据只输出受支持的 _auth / _authToken，不写已废弃的 always-auth");

const mirrorLock = {
  packages: {
    "node_modules/three": {
      resolved: "https://registry.npmmirror.com/three/-/three-0.180.0.tgz",
      integrity: "sha512-mirror",
    },
    "node_modules/other": {
      resolved: "https://registry.npmjs.org/other/-/other-1.0.0.tgz",
      integrity: "sha512-official",
    },
    "node_modules/local": {
      resolved: "https://example.com/local.tgz",
      integrity: "sha512-local",
    },
  },
};
assert.equal(normalizeNpmLockfileRegistryHosts(mirrorLock), 1);
assert.equal(
  mirrorLock.packages["node_modules/three"]!.resolved,
  "https://registry.npmjs.org/three/-/three-0.180.0.tgz",
);
assert.equal(mirrorLock.packages["node_modules/three"]!.integrity, "sha512-mirror");
assert.equal(
  mirrorLock.packages["node_modules/other"]!.resolved,
  "https://registry.npmjs.org/other/-/other-1.0.0.tgz",
);
assert.equal(mirrorLock.packages["node_modules/local"]!.resolved, "https://example.com/local.tgz");
console.log("✓ 旧项目 lockfile 的镜像源地址归一化为官方 npm 地址，保留路径与 integrity");

const pom = `<project><dependencyManagement><dependencies><dependency><groupId>com.company</groupId><artifactId>managed</artifactId><version>1.0.0</version></dependency></dependencies></dependencyManagement><dependencies><dependency><groupId>com.company</groupId><artifactId>core</artifactId><version>1.0.0</version></dependency></dependencies></project>`;
const updated = upsertMavenDependencies(pom, [
  { name: "com.company:core", version: "2.0.0" },
  { name: "com.company:new-lib", version: "1.2.3" },
]);
assert.ok(updated.includes("<artifactId>core</artifactId><version>2.0.0</version>"));
assert.ok(updated.includes("<artifactId>managed</artifactId><version>1.0.0</version>"));
assert.ok(updated.includes("<artifactId>new-lib</artifactId>"));
console.log("✓ Maven 仅更新项目级 dependencies，不修改 dependencyManagement");
console.log("ALL PASSED");
