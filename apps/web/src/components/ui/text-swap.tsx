/** 文本 / 状态的原地切换：淡入淡出 + 轻模糊，不缩放文字；保留布局与焦点。 */
import { AnimatePresence, motion } from "motion/react";
import type { Key, ReactNode } from "react";
import { ReducedMotionConfig, transition, useTempoTransition } from "@animate-ui/react/utils/motion";
import { cn } from "@/lib/utils";

interface TextSwapProps {
  /** 内容变化时用于识别切换的稳定 key（通常就是文案或状态） */
  stateKey: Key;
  children: ReactNode;
  className?: string;
}

export function TextSwap({ stateKey, children, className }: TextSwapProps) {
  const swap = useTempoTransition(transition.swap);
  return (
    <ReducedMotionConfig>
      <span className={cn("relative inline-flex", className)}>
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={stateKey}
            layout="position"
            initial={{ opacity: 0, filter: "blur(2px)" }}
            animate={{ opacity: 1, filter: "blur(0px)" }}
            exit={{ opacity: 0, filter: "blur(2px)", transition: swap }}
            transition={swap}
          >
            {children}
          </motion.span>
        </AnimatePresence>
      </span>
    </ReducedMotionConfig>
  );
}

/** 异步按钮文案：pending 与默认文案之间原地切换。 */
export function PendingLabel({ pending, idle, pendingText }: { pending: boolean; idle: ReactNode; pendingText: ReactNode }) {
  return <TextSwap stateKey={pending ? "pending" : "idle"}>{pending ? pendingText : idle}</TextSwap>;
}
