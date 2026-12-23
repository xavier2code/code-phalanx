import type { DailyUsage } from "./types";

export type UsageHeatmapRange = "3m" | "year";

/** 近 3 个月视图展示的周列数（含当前未走完的一周），约 92–98 天 */
export const HEATMAP_3M_WEEKS = 14;
export const HEATMAP_MAX_LEVEL = 4;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface UsageHeatmapDay {
  date: string;
  tokens: number;
  costUsd: number;
  /** false = 仅用于补齐周列的占位格（早于 range.from 或晚于 range.to） */
  inRange: boolean;
}

export interface UsageHeatmapColumn {
  weekStart: string;
  days: UsageHeatmapDay[];
}

export interface UsageHeatmapMonthLabel {
  col: number;
  label: string;
}

export interface UsageHeatmapModel {
  columns: UsageHeatmapColumn[];
  months: UsageHeatmapMonthLabel[];
  /** 可见列中最早 / 最晚的有效日期 */
  firstDate: string;
  lastDate: string;
  maxTokens: number;
  totalTokens: number;
  activeDays: number;
}

function parseDay(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

function formatDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function shiftDay(date: string, delta: number): string {
  return formatDay(parseDay(date) + delta * DAY_MS);
}

/** 周一 = 0 … 周日 = 6 */
export function weekdayIndex(date: string): number {
  return (new Date(parseDay(date)).getUTCDay() + 6) % 7;
}

/** 0 = 无消耗；1–4 按当前范围峰值开方分档（tokens/max 开方后四等分） */
export function heatLevel(tokens: number, maxTokens: number): number {
  if (tokens <= 0 || maxTokens <= 0) return 0;
  const ratio = Math.min(1, tokens / maxTokens);
  return Math.min(HEATMAP_MAX_LEVEL, Math.max(1, Math.ceil(Math.sqrt(ratio) * HEATMAP_MAX_LEVEL)));
}

export function buildUsageHeatmap(
  daily: ReadonlyArray<DailyUsage>,
  from: string,
  to: string,
  range: UsageHeatmapRange,
): UsageHeatmapModel {
  const byDate = new Map(daily.map((entry) => [entry.date, entry]));
  const fromMs = parseDay(from);
  const toMs = parseDay(to);
  const gridStartMs = fromMs - weekdayIndex(from) * DAY_MS;
  const gridEndMs = toMs + (6 - weekdayIndex(to)) * DAY_MS;
  const totalCols = Math.round((gridEndMs - gridStartMs + DAY_MS) / (7 * DAY_MS));
  const visibleCols = range === "3m" ? Math.min(HEATMAP_3M_WEEKS, totalCols) : totalCols;
  const firstCol = totalCols - visibleCols;

  const columns: UsageHeatmapColumn[] = [];
  const colMonths: Array<string | null> = [];
  let maxTokens = 0;
  let totalTokens = 0;
  let activeDays = 0;
  let firstDate: string | null = null;
  let lastDate: string | null = null;

  for (let col = 0; col < visibleCols; col += 1) {
    const weekStartMs = gridStartMs + (firstCol + col) * 7 * DAY_MS;
    const days: UsageHeatmapDay[] = [];
    let anchorMonth: string | null = null;
    for (let weekday = 0; weekday < 7; weekday += 1) {
      const ms = weekStartMs + weekday * DAY_MS;
      const date = formatDay(ms);
      const inRange = ms >= fromMs && ms <= toMs;
      if (!inRange) {
        days.push({ date, tokens: 0, costUsd: 0, inRange: false });
        continue;
      }
      const entry = byDate.get(date);
      const tokens = entry?.tokens ?? 0;
      const costUsd = entry?.costUsd ?? 0;
      days.push({ date, tokens, costUsd, inRange: true });
      if (anchorMonth === null) anchorMonth = date.slice(5, 7);
      if (firstDate === null) firstDate = date;
      lastDate = date;
      if (tokens > 0) {
        activeDays += 1;
        totalTokens += tokens;
        if (tokens > maxTokens) maxTokens = tokens;
      }
    }
    columns.push({ weekStart: formatDay(weekStartMs), days });
    colMonths.push(anchorMonth);
  }

  const runs: Array<{ month: string; start: number; span: number }> = [];
  for (let col = 0; col < colMonths.length; col += 1) {
    const month = colMonths[col];
    if (!month) continue;
    const last = runs.at(-1);
    if (last && last.month === month) last.span += 1;
    else runs.push({ month, start: col, span: 1 });
  }
  const months: UsageHeatmapMonthLabel[] = [];
  for (const [index, run] of runs.entries()) {
    // 左端残月不足 2 列时不标，把位置让给下个月；相邻标签至少隔 2 列，避免文字重叠
    if (runs.length > 1 && index === 0 && run.span < 2) continue;
    const prev = months.at(-1);
    if (prev && run.start - prev.col < 2) continue;
    months.push({ col: run.start, label: `${Number(run.month)}月` });
  }

  return {
    columns,
    months,
    firstDate: firstDate ?? from,
    lastDate: lastDate ?? to,
    maxTokens,
    totalTokens,
    activeDays,
  };
}
