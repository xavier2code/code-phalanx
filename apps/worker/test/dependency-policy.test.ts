import assert from "node:assert/strict";
import {
  isOfficialNpmRegistryUrl,
  packageLockSourceIssues,
  parseDependencyRequestInput,
} from "@phalanx/shared";

assert.deepEqual(
  parseDependencyRequestInput({ name: "@scope/pkg", version: "1.2.3", reason: "处理业务数据" }),
  { name: "@scope/pkg", version: "1.2.3", reason: "处理业务数据" },
);
for (const input of [
  { name: "https://evil.example/pkg", version: "1.2.3", reason: "bad" },
  { name: "pkg", version: "latest", reason: "bad" },
  { name: "pkg", version: "^1.2.3", reason: "bad" },
  { name: "pkg", version: "1.2.3", reason: "" },
  { name: "pkg", version: "1.2.3 --registry=https://evil.example", reason: "bad" },
]) {
  assert.throws(() => parseDependencyRequestInput(input));
}
console.log("✓ 依赖申请只接受 npm 包名、精确版本和有效用途");

assert.equal(isOfficialNpmRegistryUrl("https://registry.npmjs.org/lodash/-/lodash-4.17.21.tgz"), true);
for (const url of [
  "http://registry.npmjs.org/pkg",
  "https://registry.npmjs.org.evil.example/pkg",
  "https://user:pass@registry.npmjs.org/pkg",
  "https://registry.npmjs.org:444/pkg",
]) assert.equal(isOfficialNpmRegistryUrl(url), false, url);
console.log("✓ 官方 registry 校验拒绝降级、伪造主机、凭据和非常规端口");

const validLock = {
  packages: {
    "": { name: "demo" },
    "node_modules/lodash-es": {
      resolved: "https://registry.npmjs.org/lodash-es/-/lodash-es-4.17.21.tgz",
      integrity: "sha512-example",
    },
  },
};
assert.deepEqual(packageLockSourceIssues(validLock), []);
const invalidLock = {
  packages: {
    "node_modules/evil": { resolved: "https://evil.example/evil.tgz", integrity: "sha512-x" },
    "node_modules/local": { link: true },
    "node_modules/no-integrity": { resolved: "https://registry.npmjs.org/no-integrity.tgz" },
  },
};
const issues = packageLockSourceIssues(invalidLock);
assert.equal(issues.length, 3);
assert.ok(issues.some((issue) => issue.includes("不是 npm 官方")));
assert.ok(issues.some((issue) => issue.includes("本地链接")));
assert.ok(issues.some((issue) => issue.includes("integrity")));
console.log("✓ lockfile 来源、链接依赖和 integrity 校验");
console.log("ALL PASSED");
