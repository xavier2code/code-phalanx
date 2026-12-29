import assert from "node:assert/strict";

const { selectIptablesBackend } = await import("../src/iptables-backend");

const legacyCalls: string[] = [];
const legacy = await selectIptablesBackend(async (command) => {
  legacyCalls.push(command);
  if (command === "iptables-legacy") return "-N DOCKER-USER\n";
  throw Object.assign(new Error("Command failed"), {
    stderr: "iptables: No chain/target/match by that name.",
  });
});
assert.deepEqual(legacy, { iptables: "iptables-legacy", ip6tables: "ip6tables-legacy" });
assert.deepEqual(legacyCalls, ["iptables-legacy"], "legacy 拥有 DOCKER-USER 时优先选择 legacy");

const nftCalls: string[] = [];
const nft = await selectIptablesBackend(async (command) => {
  nftCalls.push(command);
  if (command === "iptables-legacy") {
    throw Object.assign(new Error("Command failed"), { stderr: "iptables: No chain/target/match by that name." });
  }
  if (command === "iptables-nft") return "-N DOCKER-USER\n";
  throw new Error(`unexpected command: ${command}`);
});
assert.deepEqual(nft, { iptables: "iptables-nft", ip6tables: "ip6tables-nft" });
assert.deepEqual(nftCalls, ["iptables-legacy", "iptables-nft"], "legacy 不可用时回退到 nft");

await assert.rejects(
  () =>
    selectIptablesBackend(async (command) => {
      throw Object.assign(new Error("Command failed"), {
        stderr: `${command}: No chain/target/match by that name.`,
      });
    }),
  (error: Error) => {
    assert.match(error.message, /看不到宿主机 DOCKER-USER 链/);
    assert.match(error.message, /iptables-legacy/);
    assert.match(error.message, /iptables-nft/);
    return true;
  },
);

console.log("✓ iptables 后端按 legacy 优先探测，兼容 nft，缺失 DOCKER-USER 时清晰报错");
console.log("ALL PASSED");
