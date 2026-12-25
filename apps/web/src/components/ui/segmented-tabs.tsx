import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface SegmentedTabItem<T extends string> {
  value: T;
  label: ReactNode;
  count?: number;
}

interface SegmentedTabsProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  items: ReadonlyArray<SegmentedTabItem<T>>;
  ariaLabel: string;
  size?: "xs" | "sm";
  className?: string;
}

interface IndicatorRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 胶囊分段切换：选中背景在选项之间平滑滑动；窄屏换行时按实际偏移定位。 */
export function SegmentedTabs<T extends string>({
  value,
  onChange,
  items,
  ariaLabel,
  size = "sm",
  className,
}: SegmentedTabsProps<T>) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [indicator, setIndicator] = useState<IndicatorRect | null>(null);
  const signature = `${value}|${items.map((item) => `${item.value}:${item.count ?? ""}`).join(",")}`;

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const active = wrap.querySelector<HTMLElement>('[data-active="true"]');
    if (!active) return;
    const update = () => {
      const next: IndicatorRect = {
        left: active.offsetLeft,
        top: active.offsetTop,
        width: active.offsetWidth,
        height: active.offsetHeight,
      };
      setIndicator((prev) =>
        prev &&
        prev.left === next.left &&
        prev.top === next.top &&
        prev.width === next.width &&
        prev.height === next.height
          ? prev
          : next,
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(wrap);
    observer.observe(active);
    return () => observer.disconnect();
  }, [signature]);

  return (
    <div
      ref={wrapRef}
      role="group"
      aria-label={ariaLabel}
      className={cn(
        "relative inline-flex flex-wrap items-center gap-1 rounded-lg bg-muted p-1 shadow-(--shadow-inset)",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-0 rounded-md bg-card shadow-(--shadow-soft-sm) transition-[transform,width,height] duration-300 ease-spring dark:bg-accent"
        style={
          indicator
            ? {
                transform: `translate(${indicator.left}px, ${indicator.top}px)`,
                width: indicator.width,
                height: indicator.height,
              }
            : { opacity: 0 }
        }
      />
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            data-active={active}
            aria-pressed={active}
            onClick={() => onChange(item.value)}
            className={cn(
              "relative z-10 inline-flex items-center gap-1.5 rounded-md font-medium transition-colors duration-200 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
              size === "xs" ? "px-3 py-1 text-xs" : "px-3 py-1.5 text-sm",
              active
                ? "text-foreground dark:text-accent-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {item.label}
            {item.count != null && (
              <span className="text-muted-foreground tabular-nums">{item.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
