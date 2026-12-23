import assert from "node:assert/strict";
import { buildEgressHosts, isPrivateOrLocalIp, mergeResolvedIps, normalizeEgressHost } from "@phalanx/shared";

assert.deepEqual(normalizeEgressHost("API.OpenAI.com."), { host: "api.openai.com", kind: "domain" });
assert.deepEqual(normalizeEgressHost("10.0.0.5"), { host: "10.0.0.5", kind: "ip" });
assert.deepEqual(normalizeEgressHost("10.0.0.0/8"), { host: "10.0.0.0/8", kind: "cidr" });
for (const bad of ["https://api.openai.com", "host:8443", "a/b", "*.example.com", "localhost", "x.local", "10.0.0.0/33", "10.0.0.0/abc", "", "a b", "999.1.1.1"]) {
  assert.equal(normalizeEgressHost(bad), null, `应拒绝：${bad}`);
}
console.log("✓ 域名规范化：接受主机名 / IPv4 / 网段，拒绝 URL、端口、通配符、本地与非法网段");

for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.1.1", "169.254.169.254", "0.0.0.0", "224.0.0.1", "::1", "fd00::1", "fe80::1", "not-an-ip"]) {
  assert.equal(isPrivateOrLocalIp(ip), true, `应视为私网 / 保留：${ip}`);
}
for (const ip of ["1.1.1.1", "8.8.8.8", "172.32.0.1", "172.15.0.1", "100.64.0.1"]) {
  assert.equal(isPrivateOrLocalIp(ip), false, `应视为公网：${ip}`);
}
console.log("✓ 私网判定：云元数据、回环、RFC1918 与保留段都拦截，防 DNS 重绑定转向内网");

const hosts = buildEgressHosts(["Internal.Example.com", "api.openai.com", "bad host"], ["https://models.corp.example/v1", "not a url"]);
const bySource = Object.fromEntries(hosts.map((h) => [h.host, h.source]));
assert.equal(bySource["api.openai.com"], "builtin", "重复的内置域名不被覆盖为 admin");
assert.equal(bySource["internal.example.com"], "admin");
assert.equal(bySource["models.corp.example"], "provider", "自定义供应商 Base URL 主机名自动加入");
assert.equal(hosts.find((h) => h.host === "github.com")?.source, "builtin");
assert.ok(hosts.some((h) => h.host === "registry.npmjs.org"));
assert.ok(!hosts.some((h) => h.host.startsWith("bad")));
console.log("✓ 内置供应商 / GitHub / npm / pypi + 管理员 + 自定义供应商去重合并");

assert.deepEqual(mergeResolvedIps(["1.1.1.1"], ["2.2.2.2"], ["x: ENOTFOUND"]), ["1.1.1.1"], "解析失败时保持现有规则");
assert.deepEqual(mergeResolvedIps(["1.1.1.1"], ["2.2.2.2"], []), ["2.2.2.2"], "全部成功才替换");
assert.deepEqual(mergeResolvedIps([], ["2.2.2.2"], ["x: ENOTFOUND"]), ["2.2.2.2"], "首次解析没有旧规则时，用能解析出的部分");
console.log("✓ 合并策略：解析失败保持现有规则，不会把正在使用的模型 API 从白名单移除");
console.log("ALL PASSED");
