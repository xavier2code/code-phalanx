import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import {
  buildUsageHeatmap,
  heatLevel,
  HEATMAP_MAX_LEVEL,
  shiftDay,
  weekdayIndex,
  type UsageHeatmapDay,
  type UsageHeatmapRange,
} from "@/lib/usage-heatmap";
import type { DailyUsage } from "@/lib/types";

interface UsageHeatmapProps {
  daily: ReadonlyArray<DailyUsage>;
  from: string;
  to: string;
}

interface HotCell {
  date: string;
  left: number;
  top: number;
  below: boolean;
}

const WEEKDAY_LABELS = ["一", "", "三", "", "五", "", ""];
const WEEKDAY_NAMES = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const RANGE_LABELS: Record<UsageHeatmapRange, string> = { "3m": "近 3 个月", year: "近一年" };
const RANGE_ITEMS: ReadonlyArray<{ value: UsageHeatmapRange; label: string }> = [
  { value: "3m", label: "近 3 个月" },
  { value: "year", label: "近一年" },
];
const LEGEND_LEVELS = Array.from({ length: HEATMAP_MAX_LEVEL + 1 }, (_, level) => level);

const fmtNum = (n: number) => n.toLocaleString("en-US");
const fmtUsd = (n: number) => `$${n.toFixed(4)}`;

function formatDayTitle(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return `${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ${WEEKDAY_NAMES[weekdayIndex(date)]}`;
}

function anchorFor(date: string, rect: DOMRect): HotCell {
  const below = rect.top < 120;
  const half = Math.min(120, window.innerWidth / 2);
  const left = Math.min(Math.max(rect.left + rect.width / 2, half), window.innerWidth - half);
  return { date, left, top: below ? rect.bottom + 8 : rect.top - 8, below };
}

/** 个人中心「活跃与用量」的每日 Token 热力图：默认近 3 个月，可切换近一年。 */
export function UsageHeatmap({ daily, from, to }: UsageHeatmapProps) {
  const [range, setRange] = useState<UsageHeatmapRange>("3m");
  const [hot, setHot] = useState<HotCell | null>(null);
  const cellRefs = useRef(new Map<string, HTMLButtonElement>());

  const model = useMemo(() => buildUsageHeatmap(daily, from, to, range), [daily, from, to, range]);
  const dayByDate = useMemo(() => {
    const map = new Map<string, UsageHeatmapDay>();
    for (const column of model.columns) {
      for (const day of column.days) {
        if (day.inRange) map.set(day.date, day);
      }
    }
    return map;
  }, [model]);
  const hotDay = hot ? dayByDate.get(hot.date) : undefined;
  const hasHot = hot !== null;

  useEffect(() => {
    if (!hasHot) return;
    const follow = () => {
      setHot((prev) => {
        if (!prev) return prev;
        const el = cellRefs.current.get(prev.date);
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        if (rect.bottom <= 0 || rect.top >= window.innerHeight || rect.right <= 0 || rect.left >= window.innerWidth) {
          return null;
        }
        const next = anchorFor(prev.date, rect);
        return next.left === prev.left && next.top === prev.top && next.below === prev.below ? prev : next;
      });
    };
    const dismiss = () => setHot(null);
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.closest("[data-usage-heatmap-cell]")) dismiss();
    };
    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [hasHot]);

  const showDay = (date: string, element: HTMLElement) => {
    setHot(anchorFor(date, element.getBoundingClientRect()));
  };
  const hideDay = (date: string) => {
    setHot((prev) => (prev?.date === date ? null : prev));
  };

  const tabbableDate = hot && dayByDate.has(hot.date) ? hot.date : model.lastDate;

  const onCellKeyDown = (event: KeyboardEvent<HTMLButtonElement>, date: string) => {
    let target: string | null = null;
    const weekday = weekdayIndex(date);
    switch (event.key) {
      case "ArrowLeft":
        target = shiftDay(date, -7);
        break;
      case "ArrowRight":
        target = shiftDay(date, 7);
        break;
      case "ArrowUp":
        if (weekday > 0) target = shiftDay(date, -1);
        break;
      case "ArrowDown":
        if (weekday < 6) target = shiftDay(date, 1);
        break;
      case "Home":
        target = model.firstDate;
        break;
      case "End":
        target = model.lastDate;
        break;
      case "Escape":
        setHot(null);
        return;
      default:
        return;
    }
    event.preventDefault();
    if (!target || target < model.firstDate || target > model.lastDate) return;
    cellRefs.current.get(target)?.focus();
  };

  const cellLabel = (day: UsageHeatmapDay) => {
    const dateLabel = `${formatDayTitle(day.date)}${day.date === to ? "（今天）" : ""}`;
    if (day.tokens <= 0) return `${dateLabel}：无 Token 消耗`;
    const cost = day.costUsd > 0 ? `，估算费用 ${fmtUsd(day.costUsd)}` : "";
    return `${dateLabel}：${fmtNum(day.tokens)} tokens${cost}`;
  };

  const gridStyle: CSSProperties = {
    gridTemplateColumns: `24px repeat(${model.columns.length}, var(--heat-cell))`,
    columnGap: "var(--heat-gap)",
  };

  return (
    <>
      <Card>
        <CardHeader className="gap-2">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <CardTitle className="text-base">每日 Token 消耗</CardTitle>
              <CardDescription className="text-xs">
                每格一天（北京时间），颜色深浅按当前范围单日最高自适应；无消耗日不显色阶。
              </CardDescription>
            </div>
            <SegmentedTabs
              size="xs"
              ariaLabel="热力图时间范围"
              value={range}
              onChange={(next) => {
                setRange(next);
                setHot(null);
              }}
              items={RANGE_ITEMS}
            />
          </div>
        </CardHeader>
        <CardContent
          className={
            range === "3m"
              ? "[--heat-cell:15px] [--heat-gap:2px] max-[351px]:[--heat-cell:13px] sm:[--heat-cell:20px] sm:[--heat-gap:4px] xl:[--heat-cell:24px]"
              : "[--heat-cell:12px] [--heat-gap:3px] sm:[--heat-cell:13px] xl:[--heat-cell:17px] xl:[--heat-gap:4px]"
          }
        >
          <div className="overflow-x-auto pb-1.5">
            <div className="w-max sm:pr-5">
              <div className="grid" style={gridStyle} aria-hidden="true">
                <span style={{ gridRow: 1 }} />
                {model.months.map((month) => (
                  <span
                    key={`${month.col}-${month.label}`}
                    style={{ gridColumn: month.col + 2, gridRow: 1 }}
                    className="pb-1.5 text-xs leading-none whitespace-nowrap text-muted-foreground"
                  >
                    {month.label}
                  </span>
                ))}
              </div>
              <fieldset
                className="grid min-w-0 border-0"
                style={{ ...gridStyle, rowGap: "var(--heat-gap)" }}
                aria-label="每日 Token 消耗热力图"
              >
                {WEEKDAY_LABELS.map((label, weekday) => (
                  <Fragment key={weekday}>
                    <span
                      aria-hidden="true"
                      className="flex h-[var(--heat-cell)] items-center justify-end text-xs leading-none text-muted-foreground"
                    >
                      {label}
                    </span>
                    {model.columns.map((column) => {
                      const day = column.days[weekday];
                      if (!day.inRange) {
                        return (
                          <span
                            key={day.date}
                            aria-hidden="true"
                            className="h-[var(--heat-cell)] w-[var(--heat-cell)]"
                          />
                        );
                      }
                      const level = heatLevel(day.tokens, model.maxTokens);
                      return (
                        <button
                          key={day.date}
                          type="button"
                          ref={(el) => {
                            if (el) cellRefs.current.set(day.date, el);
                            else cellRefs.current.delete(day.date);
                          }}
                          data-usage-heatmap-cell=""
                          aria-label={cellLabel(day)}
                          aria-current={day.date === to ? "date" : undefined}
                          tabIndex={day.date === tabbableDate ? 0 : -1}
                          className="h-[var(--heat-cell)] w-[var(--heat-cell)] cursor-pointer rounded-[3px] p-0 transition-[filter] duration-150 hover:brightness-110 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
                          style={{ backgroundColor: `var(--heat-${level})` }}
                          onPointerEnter={(event) => {
                            if (event.pointerType === "mouse") showDay(day.date, event.currentTarget);
                          }}
                          onPointerLeave={(event) => {
                            if (event.pointerType === "mouse") hideDay(day.date);
                          }}
                          onFocus={(event) => showDay(day.date, event.currentTarget)}
                          onBlur={() => hideDay(day.date)}
                          onClick={(event) => showDay(day.date, event.currentTarget)}
                          onKeyDown={(event) => onCellKeyDown(event, day.date)}
                        />
                      );
                    })}
                  </Fragment>
                ))}
              </fieldset>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span>少</span>
              {LEGEND_LEVELS.map((level) => (
                <span
                  key={level}
                  aria-hidden="true"
                  className="size-3 rounded-[3px]"
                  style={{ backgroundColor: `var(--heat-${level})` }}
                />
              ))}
              <span>多</span>
            </div>
            <p className="text-xs text-muted-foreground tabular-nums">
              {range === "year" && <span className="lg:hidden">左右滑动查看 · </span>}
              {RANGE_LABELS[range]}合计{" "}
              <span className="font-medium text-foreground">{fmtNum(model.totalTokens)}</span> tokens · 有消耗{" "}
              {model.activeDays} 天
            </p>
          </div>
        </CardContent>
      </Card>
      {/* 日期浮层是指针跟踪的图表 hover（数百个格子共用一个 fixed 层，需随滚动 / 缩放重定位），
          刻意不走 Radix Tooltip：沿用同一玻璃配方、即时出现、不加入场动画。 */}
      {hot &&
        hotDay &&
        createPortal(
          <div
            aria-hidden="true"
            className="pointer-events-none fixed z-50 w-max max-w-[min(19rem,calc(100vw-1.5rem))] rounded-xl border border-border/80 bg-popover/95 px-3 py-2 text-xs text-popover-foreground shadow-(--shadow-overlay) backdrop-blur-xl dark:bg-popover/85"
            style={{
              left: hot.left,
              top: hot.top,
              transform: `translate(-50%, ${hot.below ? "0" : "-100%"})`,
            }}
          >
            <p className="font-medium tabular-nums">
              {formatDayTitle(hotDay.date)}
              {hotDay.date === to && (
                <span className="ml-1.5 font-normal text-muted-foreground">今天</span>
              )}
            </p>
            <p className="mt-0.5 tabular-nums text-muted-foreground">
              {hotDay.tokens > 0 ? (
                <>
                  <span className="font-medium text-foreground">{fmtNum(hotDay.tokens)}</span> tokens
                  {hotDay.costUsd > 0 && <> · 估算费用 {fmtUsd(hotDay.costUsd)}</>}
                </>
              ) : (
                "无 Token 消耗"
              )}
            </p>
          </div>,
          document.body,
        )}
    </>
  );
}
