/**
 * 加固 flag 单一来源的两条断言（零依赖，node:assert + tsx）：
 *   1. 策略：每个用途都带不可妥协的 flag；只有 pi / skillImport / dependencyInstall 允许出网
 *   2. 一致：TS 侧 hardenedArgs() 与 Python 侧 smoke_runner.hardened() 逐字节相同
 *
 *   pnpm --filter @phalanx/worker test:unit
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { HARDENING_SPEC, REQUIRED_FLAGS, RUNNER_GID, RUNNER_UID, hardenedArgs, type HardeningPurpose } from "../src/hardening";

const purposes = Object.keys(HARDENING_SPEC.purposes) as HardeningPurpose[];

// 1) 策略
for (const p of purposes) {
  const args = hardenedArgs(p);
  for (const flag of REQUIRED_FLAGS) {
    assert.ok(args.includes(flag), `${p} 缺少 ${flag}`);
  }
  const hasNetworkNone = args.includes("--network") && args[args.indexOf("--network") + 1] === "none";
  const allowsNetwork = HARDENING_SPEC.purposes[p].network === null;
  assert.equal(hasNetworkNone, !allowsNetwork, `${p}: network=${HARDENING_SPEC.purposes[p].network} 与参数不一致`);
  if (allowsNetwork) {
    assert.ok(["pi", "skillImport", "dependencyInstall"].includes(p), `只有 pi / skillImport / dependencyInstall 允许出网，${p} 必须 --network none`);
  }
}
console.log("✓ 策略：每个用途都有 --read-only / --cap-drop ALL / no-new-privileges / --pids-limit，且只有 pi / skillImport / dependencyInstall 出网");

// 2) TS 与 Python 逐字节一致
const repo = path.resolve(import.meta.dirname, "../../..");
const pythonBin = process.env.PYTHON_BIN ?? "python3";
const py = spawnSync(pythonBin, ["-c", `
import json, os, sys
sys.path.insert(0, ${JSON.stringify(path.join(repo, "deploy"))})
import smoke_runner as s
print(json.dumps({p: s.hardened(p) for p in s.HARDENING["purposes"]}))
`], { encoding: "utf8", cwd: repo });

if (py.error?.code === "ENOENT") {
  console.log("• 跳过 Python 一致性检查（本机没有 python3）");
} else {
  assert.equal(py.status, 0, `python3 执行失败:\n${py.stderr}`);
  const fromPython = JSON.parse(py.stdout) as Record<string, string[]>;
  assert.deepEqual(Object.keys(fromPython).sort(), [...purposes].sort(), "两侧用途集合不同");
  for (const p of purposes) {
    assert.deepEqual(hardenedArgs(p), fromPython[p], `${p}: TS 与 Python 拼装结果不同`);
  }
  console.log(`✓ 一致：TS 与 Python 对 ${purposes.length} 个用途的拼装结果逐字节相同`);
  const uidGid = spawnSync(pythonBin, ["-c", `import sys; sys.path.insert(0, ${JSON.stringify(path.join(repo, "deploy"))}); import smoke_runner as s; print(s.RUNNER_UID, s.RUNNER_GID)`], { encoding: "utf8", cwd: repo });
  const [uid, gid] = uidGid.stdout.trim().split(" ").map(Number);
  assert.deepEqual([RUNNER_UID, RUNNER_GID], [uid, gid], "uid/gid 两侧不同");
  console.log(`✓ 一致：runner uid/gid = ${uid}:${gid}`);
}
console.log("ALL PASSED");
