/**
 * 孤儿产物规划器（apps/worker/src/housekeeping.ts planOrphanArtifacts）的纯函数测试。
 *
 *   pnpm --filter @phalanx/worker test:unit
 */
import assert from "node:assert/strict";
import { planOrphanArtifacts, UPLOAD_GRACE_MS, type ArtifactListing, type ValidRefs } from "../src/housekeeping";

const NOW = 1_000_000_000_000;
const refs: ValidRefs = {
  projects: new Set(["p1"]),
  versions: new Set(["p1/v1"]),
  materials: new Set(["p1/m1", "p1/m2"]), // m1 ready, m2 failed
  readyMaterials: new Set(["p1/m1"]),
  successfulRuns: new Set(["p1/r1"]),
};
const empty: ArtifactListing = { previews: [], versionDirs: [], materialMd: [], uploads: [], workspaces: [], runDirs: [] };

// 有引用的保留，没引用的删；项目不存在时整个项目的版本都删
let plan = planOrphanArtifacts(
  { ...empty, previews: [{ pid: "p1", vids: ["v1", "v2"] }, { pid: "pghost", vids: ["v9"] }], versionDirs: [{ pid: "p1", vids: ["v1", "v2"] }, { pid: "pghost", vids: ["v9"] }] },
  refs,
  { nowMs: NOW },
);
assert.deepEqual(plan.previews.sort(), ["p1/v2", "pghost/v9"]);
assert.deepEqual(plan.versionDirs.sort(), ["p1/v2", "pghost/v9"]);
console.log("✓ previews / versions：有 versions 行的保留，孤儿与幽灵项目的删除");

// 材料 md：只保留 ready 的；failed / 不存在的材料 / 幽灵项目 → 删（worker 写的，不等宽限）
plan = planOrphanArtifacts(
  { ...empty, materialMd: [{ pid: "p1", mid: "m1", mtimeMs: NOW }, { pid: "p1", mid: "m2", mtimeMs: NOW }, { pid: "p1", mid: "m3", mtimeMs: NOW }, { pid: "pghost", mid: "m4", mtimeMs: NOW }] },
  refs,
  { nowMs: NOW },
);
assert.deepEqual(plan.materialMd.sort(), ["p1/m2", "p1/m3", "pghost/m4"]);
console.log("✓ 材料 md：只保留 ready；failed / 无行 / 幽灵项目删除");

// uploads：api 可能正在写——宽限期内一律不删；宽限期外无行才删；任意状态的 materials 行都算有引用
plan = planOrphanArtifacts(
  { ...empty, uploads: [
    { pid: "p1", mid: "m1", mtimeMs: NOW - 60_000 }, // 有行（ready），保留
    { pid: "p1", mid: "m2", mtimeMs: NOW - 60_000 }, // 有行（failed），保留
    { pid: "p1", mid: "mX", mtimeMs: NOW - 1000 }, // 无行但刚写（正在上传）→ 保留
    { pid: "p1", mid: "mY", mtimeMs: NOW - UPLOAD_GRACE_MS - 1000 }, // 无行且早已写完 → 删
    { pid: "pghost", mid: "mZ", mtimeMs: NOW - UPLOAD_GRACE_MS - 1000 }, // 幽灵项目且过期 → 删
  ] },
  refs,
  { nowMs: NOW },
);
assert.deepEqual(plan.uploads.sort(), ["p1/mY", "pghost/mZ"]);
console.log("✓ uploads：宽限期内不删（防误删正在落盘的上传），过期无行才删");

// 自定义宽限为 0 时，刚写的无行上传也会被删——证明宽限参数真的生效
plan = planOrphanArtifacts({ ...empty, uploads: [{ pid: "p1", mid: "mX", mtimeMs: NOW - 1000 }] }, refs, { nowMs: NOW, uploadGraceMs: 0 });
assert.deepEqual(plan.uploads, ["p1/mX"]);
console.log("✓ uploadGraceMs 可配，宽限边界正确");

// workspaces：项目不存在才删
plan = planOrphanArtifacts({ ...empty, workspaces: [{ pid: "p1", mtimeMs: NOW }, { pid: "pghost", mtimeMs: NOW }] }, refs, { nowMs: NOW });
assert.deepEqual(plan.workspaces, ["pghost"]);
console.log("✓ workspaces：只删不存在项目的");

// Run 快照：成功 Run 保留；失败/无行/幽灵项目删除
plan = planOrphanArtifacts(
  { ...empty, runDirs: [{ pid: "p1", runIds: ["r1", "r2"] }, { pid: "pghost", runIds: ["r9"] }] },
  refs,
  { nowMs: NOW },
);
assert.deepEqual(plan.runDirs.sort(), ["p1/r2", "pghost/r9"]);
console.log("✓ Run 快照：只保留成功 Run，失败与孤儿目录删除");

// 什么都没有时什么都不删
plan = planOrphanArtifacts(empty, refs, { nowMs: NOW });
assert.deepEqual(plan, { previews: [], versionDirs: [], materialMd: [], uploads: [], workspaces: [], runDirs: [] });
console.log("✓ 空盘点 → 空计划");

console.log("ALL PASSED");
