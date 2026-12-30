import assert from "node:assert/strict";

process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.CREDENTIALS_ENC_KEY ??= "0".repeat(64);
const { resolveDependencyMirror } = await import("../src/dependency-mirrors");

const official = "https://repo.maven.apache.org/maven2";
const mirrorUrl = "https://maven.aliyun.com/repository/public";
const rows = [
  {
    id: "mirror-1",
    name: "Maven Central 国内镜像",
    source_url: official,
    mirror_url: mirrorUrl,
    enabled: true,
    note: null,
  },
];

const used = await resolveDependencyMirror(official, {
  load: async () => rows,
  checkNetwork: async () => null,
});
assert.equal(used.workingUrl, mirrorUrl);
assert.deepEqual(used.plan, {
  used: true,
  sourceUrl: official,
  mirrorUrl,
  fallbackReason: null,
});
assert.deepEqual(used.networkTarget, { host: "maven.aliyun.com", port: 443 });

const disabled = await resolveDependencyMirror(official, {
  load: async () => [{ ...rows[0]!, enabled: false }],
  checkNetwork: async () => null,
});
assert.equal(disabled.workingUrl, official);
assert.equal(disabled.plan.used, false);
assert.equal(disabled.plan.fallbackReason, "未配置启用的镜像映射");

const noMatch = await resolveDependencyMirror("https://repo1.maven.org/maven2", {
  load: async () => rows,
  checkNetwork: async () => null,
});
assert.equal(noMatch.workingUrl, "https://repo1.maven.org/maven2");
assert.equal(noMatch.plan.used, false);
assert.equal(noMatch.plan.fallbackReason, "当前根地址没有匹配的镜像映射");

const networkFailed = await resolveDependencyMirror(official, {
  load: async () => rows,
  checkNetwork: async () => "DNS 解析失败",
});
assert.equal(networkFailed.workingUrl, official);
assert.equal(networkFailed.plan.used, false);
assert.match(networkFailed.plan.fallbackReason ?? "", /镜像网络不可用：DNS 解析失败/);

console.log("✓ 镜像映射按根地址启用、禁停、未匹配与网络预检失败均正确回退官方源");
console.log("ALL PASSED");
