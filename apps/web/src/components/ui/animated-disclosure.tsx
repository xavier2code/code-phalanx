/** 折叠面板：高度展开 + 淡入 + 轻模糊，退出同样播放；reduced-motion 下不移动高度。
 * 只负责内容容器；触发器保留原有 aria-expanded / aria-controls。
 */
import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";
import { ReducedMotionConfig, transition, useTempoTransition } from "@animate-ui/react/utils/motion";
import { cn } from "@/lib/utils";

interface AnimatedDisclosureProps {
  open: boolean;
  children: ReactNode;
  id?: string;
  className?: string;
}

export function AnimatedDisclosure({ open, children, id, className }: AnimatedDisclosureProps) {
  const disclosure = useTempoTransition(transition.disclosure);
  const collapsed = { height: 0, opacity: 0, filter: "blur(2px)" };
  return (
    <ReducedMotionConfig>
      <AnimatePresence>
        {open && (
          <motion.div
            id={id}
            initial={collapsed}
            animate={{
              height: "auto",
              opacity: 1,
              filter: "blur(0px)",
              transitionEnd: { filter: "none" },
            }}
            exit={{ ...collapsed, transition: disclosure }}
            transition={disclosure}
            // 只裁切展开中的内容；给焦点环留 4px 余量
            style={{ overflow: "clip", overflowClipMargin: 4 }}
            // 退出动画期间不再接受焦点
            inert={!open}
            className={cn(className)}
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </ReducedMotionConfig>
  );
}
