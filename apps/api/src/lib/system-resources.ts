import { readFile, statfs } from "node:fs/promises";
import os from "node:os";

export interface CpuTimes {
  idle: number;
  total: number;
}

export interface SystemResources {
  collectedAt: string;
  uptimeSec: number;
  cpu: {
    cores: number;
    usagePercent: number | null;
    loadAvg: [number, number, number];
  };
  memory: {
    totalBytes: number;
    usedBytes: number;
    availableBytes: number;
    usagePercent: number | null;
    swapTotalBytes: number;
    swapUsedBytes: number;
    swapUsagePercent: number | null;
  };
  disk: {
    totalBytes: number;
    usedBytes: number;
    availableBytes: number;
    usagePercent: number | null;
  } | null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

export function usagePercent(used: number, total: number): number | null {
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) return null;
  return round1(Math.min(1, Math.max(0, used / total)) * 100);
}

export function cpuUsageFromDelta(prev: CpuTimes, next: CpuTimes): number | null {
  const dTotal = next.total - prev.total;
  const dIdle = next.idle - prev.idle;
  if (dTotal <= 0) return null;
  return round1(Math.min(1, Math.max(0, 1 - dIdle / dTotal)) * 100);
}

export interface MemInfo {
  totalBytes: number;
  availableBytes: number;
  swapTotalBytes: number;
  swapFreeBytes: number;
}

/** 解析 /proc/meminfo；容器内读到的就是宿主机内存视图，缺少 MemTotal 时返回 null */
export function parseMemInfo(text: string): MemInfo | null {
  const kb = new Map<string, number>();
  for (const line of text.split("\n")) {
    const m = /^(\w+):\s+(\d+)\s*kB/.exec(line);
    if (m) kb.set(m[1]!, Number(m[2]) * 1024);
  }
  const totalBytes = kb.get("MemTotal") ?? 0;
  if (totalBytes <= 0) return null;
  const availableBytes =
    kb.get("MemAvailable") ??
    (kb.get("MemFree") ?? 0) +
      (kb.get("Buffers") ?? 0) +
      (kb.get("Cached") ?? 0) +
      (kb.get("SReclaimable") ?? 0);
  return {
    totalBytes,
    availableBytes: Math.min(availableBytes, totalBytes),
    swapTotalBytes: kb.get("SwapTotal") ?? 0,
    swapFreeBytes: kb.get("SwapFree") ?? 0,
  };
}

function cpuSnapshot(): CpuTimes | null {
  const cpus = os.cpus();
  if (cpus.length === 0) return null;
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.irq + t.idle;
  }
  return { idle, total };
}

// 前端每 5 秒轮询一次，用上次快照做差值即可得到区间平均；首次调用或快照过期时做一次短窗口采样
const FRESH_WINDOW_MS = 150;
const MIN_GAP_MS = 500;
const MAX_GAP_MS = 60_000;
let lastCpuSample: { times: CpuTimes; at: number } | null = null;

async function sampleCpuUsage(): Promise<number | null> {
  const cur = cpuSnapshot();
  if (!cur) return null;
  const now = Date.now();
  const last = lastCpuSample;
  if (last && now - last.at >= MIN_GAP_MS && now - last.at <= MAX_GAP_MS) {
    lastCpuSample = { times: cur, at: now };
    return cpuUsageFromDelta(last.times, cur);
  }
  await new Promise((resolve) => setTimeout(resolve, FRESH_WINDOW_MS));
  const next = cpuSnapshot();
  if (!next) return null;
  const usage = cpuUsageFromDelta(cur, next);
  lastCpuSample = { times: next, at: Date.now() };
  return usage;
}

async function readMemory(): Promise<SystemResources["memory"]> {
  let info: MemInfo | null = null;
  try {
    info = parseMemInfo(await readFile("/proc/meminfo", "utf8"));
  } catch {
    // 非 Linux（如 macOS 本地开发）没有 /proc/meminfo，退回 os 模块
  }
  const totalBytes = info?.totalBytes ?? os.totalmem();
  const availableBytes = Math.min(totalBytes, info?.availableBytes ?? os.freemem());
  const usedBytes = Math.max(0, totalBytes - availableBytes);
  const swapTotalBytes = info?.swapTotalBytes ?? 0;
  const swapUsedBytes = Math.max(0, swapTotalBytes - (info?.swapFreeBytes ?? swapTotalBytes));
  return {
    totalBytes,
    usedBytes,
    availableBytes,
    usagePercent: usagePercent(usedBytes, totalBytes),
    swapTotalBytes,
    swapUsedBytes,
    swapUsagePercent: usagePercent(swapUsedBytes, swapTotalBytes),
  };
}

async function readDisk(dataDir: string): Promise<SystemResources["disk"]> {
  const candidates = [...new Set([dataDir, "/"])].filter(Boolean);
  for (const dir of candidates) {
    try {
      const s = await statfs(dir);
      const totalBytes = s.blocks * s.bsize;
      if (totalBytes <= 0) continue;
      const freeBytes = s.bfree * s.bsize;
      const availableBytes = s.bavail * s.bsize;
      const usedBytes = Math.max(0, totalBytes - freeBytes);
      return {
        totalBytes,
        usedBytes,
        availableBytes,
        usagePercent: usagePercent(usedBytes, totalBytes),
      };
    } catch {
      // DATA_DIR 尚未创建（如本地开发）时退回根文件系统
    }
  }
  return null;
}

export async function collectSystemResources(dataDir: string): Promise<SystemResources> {
  const [usage, memory, disk] = await Promise.all([
    sampleCpuUsage(),
    readMemory(),
    readDisk(dataDir),
  ]);
  const loadAvg = os.loadavg();
  return {
    collectedAt: new Date().toISOString(),
    uptimeSec: Math.round(os.uptime()),
    cpu: {
      cores: os.cpus().length,
      usagePercent: usage,
      loadAvg: [round2(loadAvg[0] ?? 0), round2(loadAvg[1] ?? 0), round2(loadAvg[2] ?? 0)],
    },
    memory,
    disk,
  };
}
