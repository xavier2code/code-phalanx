import assert from "node:assert/strict";
import {
  dependencyMatchesNamespace,
  ipv4InCidr,
  normalizeDependencyRepositoryUrl,
  parseDependencyChangeInput,
} from "@phalanx/shared";

process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.CREDENTIALS_ENC_KEY ??= "0".repeat(64);
const { upsertMavenDependencies } = await import("../src/dependency-adapter-maven");

const npm = parseDependencyChangeInput({ ecosystem: "npm", dependencies: [{ name: "lodash-es", version: "4.17.21" }], reason: "数据处理" });
assert.equal(npm.dependencies.length, 1);
const maven = parseDependencyChangeInput({ ecosystem: "maven", dependencies: [{ name: "org.springframework.boot:spring-boot-starter-web", version: "3.4.5" }], reason: "Web API" });
assert.equal(maven.dependencies[0]!.name, "org.springframework.boot:spring-boot-starter-web");
const go = parseDependencyChangeInput({ ecosystem: "go", dependencies: [{ name: "github.com/gin-gonic/gin", version: "v1.10.0" }], reason: "HTTP 服务" });
assert.equal(go.ecosystem, "go");
assert.throws(() => parseDependencyChangeInput({ ecosystem: "go", dependencies: [{ name: "github.com/gin-gonic/gin", version: "latest" }], reason: "bad" }));
assert.throws(() => parseDependencyChangeInput({ ecosystem: "maven", dependencies: [{ name: "bad", version: "[1,2)" }], reason: "bad" }));
console.log("✓ npm / Maven / Go 坐标与精确版本校验");

assert.equal(normalizeDependencyRepositoryUrl("https://nexus.company.example/repository/maven-group/"), "https://nexus.company.example/repository/maven-group");
assert.throws(() => normalizeDependencyRepositoryUrl("http://nexus.company.example/repository"));
assert.throws(() => normalizeDependencyRepositoryUrl("https://user:pass@nexus.company.example/repository"));
assert.equal(dependencyMatchesNamespace("npm", "@company/pkg", "@company"), true);
assert.equal(dependencyMatchesNamespace("maven", "com.company.lib:core", "com.company"), true);
assert.equal(dependencyMatchesNamespace("go", "git.company.example/team/module", "git.company.example/team"), true);
assert.equal(dependencyMatchesNamespace("go", "github.com/other/module", "git.company.example/team"), false);
assert.equal(ipv4InCidr("10.20.3.4", "10.20.0.0/16"), true);
assert.equal(ipv4InCidr("10.21.3.4", "10.20.0.0/16"), false);
console.log("✓ 仓库 URL、namespace 与私有 CIDR 策略");

const pom = `<project><dependencyManagement><dependencies><dependency><groupId>com.company</groupId><artifactId>managed</artifactId><version>1.0.0</version></dependency></dependencies></dependencyManagement><dependencies><dependency><groupId>com.company</groupId><artifactId>core</artifactId><version>1.0.0</version></dependency></dependencies></project>`;
const updated = upsertMavenDependencies(pom, [{ name: "com.company:core", version: "2.0.0" }, { name: "com.company:new-lib", version: "1.2.3" }]);
assert.ok(updated.includes("<artifactId>core</artifactId><version>2.0.0</version>"));
assert.ok(updated.includes("<artifactId>managed</artifactId><version>1.0.0</version>"));
assert.ok(updated.includes("<artifactId>new-lib</artifactId>"));
console.log("✓ Maven 仅更新项目级 dependencies，不修改 dependencyManagement");
console.log("ALL PASSED");
