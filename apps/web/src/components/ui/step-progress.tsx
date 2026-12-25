import { cn } from "@/lib/utils";
import { motion } from "motion/react";
import { ReducedMotionConfig, spring, useTempoTransition } from "@animate-ui/react/utils/motion";

export type StepProgressState = "pending" | "active" | "done" | "error";

interface StepProgressProps {
  steps: readonly string[];
  /** 当前步骤下标（从 0 开始）；state 为 done 时全部步骤视为完成 */
  current: number;
  /** 当前步骤的状态 */
  state: StepProgressState;
  className?: string;
}

const NUMBER_CLASS: Record<StepProgressState, string> = {
  pending: "text-muted-foreground",
  active: "text-foreground",
  done: "text-primary",
  error: "text-destructive",
};

const LABEL_CLASS: Record<StepProgressState, string> = {
  pending: "text-muted-foreground",
  active: "font-medium text-foreground",
  done: "text-muted-foreground",
  error: "text-destructive",
};

const STATE_LABEL: Record<StepProgressState, string> = {
  pending: "未开始",
  active: "进行中",
  done: "已完成",
  error: "失败",
};

/** 01/02/03 细分步进度条：已完成步骤整段点亮，进行中步骤用滑动光带提示。 */
export function StepProgress({ steps, current, state, className }: StepProgressProps) {
  const activeIndex = Math.min(Math.max(current, 0), steps.length - 1);
  const fill = useTempoTransition(spring.number);

  return (
    <ReducedMotionConfig>
    <ol
      aria-label="进度"
      className={cn("grid auto-cols-fr grid-flow-col gap-3", className)}
    >
      {steps.map((label, index) => {
        const stepState: StepProgressState =
          state === "done"
            ? "done"
            : index < activeIndex
              ? "done"
              : index === activeIndex
                ? state
                : "pending";

        return (
          <li
            key={`${index}-${label}`}
            aria-current={stepState === "active" || stepState === "error" ? "step" : undefined}
            className="min-w-0 space-y-2"
          >
            <div className="flex items-baseline gap-2">
              <span
                className={cn(
                  "text-2xl leading-none font-light tracking-tight tabular-nums transition-colors duration-200",
                  NUMBER_CLASS[stepState],
                )}
              >
                {String(index + 1).padStart(2, "0")}
              </span>
              <span
                className={cn(
                  "truncate text-xs transition-colors duration-200",
                  LABEL_CLASS[stepState],
                )}
              >
                {label}
              </span>
              <span className="sr-only">（{STATE_LABEL[stepState]}）</span>
            </div>
            <span className="relative block h-0.5 overflow-hidden rounded-full bg-border">
              {stepState === "done" && <motion.span initial={{ transform: "translateX(-100%)" }} animate={{ transform: "translateX(0)" }} transition={fill} style={{ transformOrigin: "left center" }} className="absolute inset-0 bg-primary" />}
              {stepState === "error" && (
                <motion.span initial={{ transform: "translateX(-100%)" }} animate={{ transform: "translateX(0)" }} transition={fill} style={{ transformOrigin: "left center" }} className="absolute inset-0 bg-destructive" />
              )}
              {stepState === "active" && (
                <>
                  <span className="absolute inset-0 bg-primary/15" />
                  <span className="absolute inset-y-0 left-0 w-1/2 animate-step-progress rounded-full bg-primary motion-reduce:hidden" />
                  <span className="absolute inset-y-0 left-0 hidden w-1/2 rounded-full bg-primary motion-reduce:block" />
                </>
              )}
            </span>
          </li>
        );
      })}
    </ol>
    </ReducedMotionConfig>
  );
}
