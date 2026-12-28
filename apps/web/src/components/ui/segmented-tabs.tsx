import { useId, type ReactNode } from "react";
import { motion } from "motion/react";
import { ReducedMotionConfig, spring, useTempoTransition } from "@animate-ui/react/utils/motion";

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

/** 分段切换：一个共享高亮在选项之间滑动；首次渲染直接落位，键盘与指针同一动效。 */
export function SegmentedTabs<T extends string>({
  value,
  onChange,
  items,
  ariaLabel,
  size = "sm",
  className,
}: SegmentedTabsProps<T>) {
  const highlightId = useId();
  const selection = useTempoTransition(spring.selection);

  return (
    <ReducedMotionConfig>
      <fieldset
        aria-label={ariaLabel}
        className={cn(
          "relative inline-flex min-w-0 flex-wrap items-center gap-1 rounded-lg border-0 bg-muted p-1 shadow-(--shadow-inset)",
          className,
        )}
      >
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
                "relative isolate inline-flex items-center gap-1.5 rounded-md font-medium transition-colors duration-200 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
                size === "xs" ? "px-3 py-1 text-xs" : "px-3 py-1.5 text-sm",
                active
                  ? "text-foreground dark:text-accent-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {active && (
                <motion.span
                  aria-hidden="true"
                  layoutId={highlightId}
                  initial={false}
                  transition={selection}
                  className="absolute inset-0 rounded-md bg-card shadow-(--shadow-soft-sm) dark:bg-accent"
                />
              )}
              <span className="relative z-10 inline-flex items-center gap-1.5">
                {item.label}
                {item.count != null && (
                  <span className="text-muted-foreground tabular-nums">{item.count}</span>
                )}
              </span>
            </button>
          );
        })}
      </fieldset>
    </ReducedMotionConfig>
  );
}
