import assert from "node:assert/strict";
import { test } from "node:test";
import {
  collectSystemResources,
  cpuUsageFromDelta,
  parseMemInfo,
  usagePercent,
} from "../src/lib/system-resources";

test("parseMemInfo：解析 MemTotal / MemAvailable 与 Swap", () => {
  const text = [
    "MemTotal:       16384000 kB",
    "MemFree:         1000000 kB",
    "MemAvailable:    8192000 kB",
    "Buffers:          100000 kB",
    "Cached:          2000000 kB",
    "SwapTotal:       2097152 kB",
    "SwapFree:        1572864 kB",
  ].join("\n");
  assert.deepEqual(parseMemInfo(text), {
    totalBytes: 16384000 * 1024,
    availableBytes: 8192000 * 1024,
    swapTotalBytes: 2097152 * 1024,
    swapFreeBytes: 1572864 * 1024,
  });
});

test("parseMemInfo：没有 MemAvailable 时按 MemFree + Buffers + Cached + SReclaimable 估算", () => {
  const text = [
    "MemTotal: 1000 kB",
    "MemFree: 100 kB",
    "Buffers: 50 kB",
    "Cached: 200 kB",
    "SReclaimable: 50 kB",
  ].join("\n");
  assert.equal(parseMemInfo(text)?.availableBytes, 400 * 1024);
});

test("parseMemInfo：可用内存不超过总量，缺少 MemTotal 返回 null", () => {
  const over = "MemTotal: 1000 kB\nMemAvailable: 2000 kB\n";
  assert.equal(parseMemInfo(over)?.availableBytes, 1000 * 1024);
  assert.equal(parseMemInfo("MemFree: 100 kB\n"), null);
  assert.equal(parseMemInfo(""), null);
});

test("cpuUsageFromDelta：按 idle/total 差值计算占用，非法差值返回 null", () => {
  assert.equal(cpuUsageFromDelta({ idle: 800, total: 1000 }, { idle: 850, total: 1100 }), 50);
  assert.equal(cpuUsageFromDelta({ idle: 100, total: 100 }, { idle: 100, total: 100 }), null);
  assert.equal(cpuUsageFromDelta({ idle: 100, total: 200 }, { idle: 100, total: 100 }), null);
});

test("usagePercent：保留 1 位小数并夹在 0~100，总量为 0 返回 null", () => {
  assert.equal(usagePercent(1, 3), 33.3);
  assert.equal(usagePercent(2, 3), 66.7);
  assert.equal(usagePercent(5, 0), null);
  assert.equal(usagePercent(-1, 10), 0);
  assert.equal(usagePercent(12, 10), 100);
});

test("collectSystemResources：返回完整结构（本机采集）", async () => {
  const r = await collectSystemResources("/tmp/phalanx-api-test");
  assert.ok(!Number.isNaN(Date.parse(r.collectedAt)));
  assert.ok(r.cpu.cores > 0);
  assert.ok(r.cpu.usagePercent === null || (r.cpu.usagePercent >= 0 && r.cpu.usagePercent <= 100));
  assert.equal(r.cpu.loadAvg.length, 3);
  assert.ok(r.memory.totalBytes > 0);
  assert.ok(r.memory.usedBytes >= 0 && r.memory.usedBytes <= r.memory.totalBytes);
  assert.ok(r.uptimeSec >= 0);
  if (r.disk) {
    assert.ok(r.disk.totalBytes > 0);
    assert.ok(r.disk.usagePercent !== null && r.disk.usagePercent >= 0 && r.disk.usagePercent <= 100);
  }
});
