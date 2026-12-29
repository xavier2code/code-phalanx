/** 折叠面板：高度展开 + 淡入 + 轻模糊，退出同样播放；reduced-motion 下不移动高度。
 * keepMounted=true 时内容常驻，关闭只折叠并 inert，适合保留未保存草稿的设置表单。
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
  /** 关闭后仍保留组件与草稿，仅视觉折叠 */
  keepMounted?: boolean;
}

export function AnimatedDisclosure({ open, children, id, className, keepMounted = false }: AnimatedDisclosureProps) {
  const disclosure = useTempoTransition(transition.disclosure);
  const collapsed = { height: 0, opacity: 0, filter: "blur(2px)" };
  const expanded = {
    height: "auto",
    opacity: 1,
    filter: "blur(0px)",
    transitionEnd: { filter: "none" },
  };
  const motionProps = {
    id,
    transition: disclosure,
    // 只裁切展开中的内容；给焦点环留 4px 余量
    style: { overflow: "clip", overflowClipMargin: 4 },
    className: cn(className),
  } as const;

  return (
    <ReducedMotionConfig>
      {keepMounted ? (
        <motion.div
          {...motionProps}
          initial={open ? expanded : collapsed}
          animate={open ? expanded : collapsed}
          inert={!open}
          aria-hidden={!open}
        >
          {children}
        </motion.div>
      ) : (
        <AnimatePresence>
          {open && (
            <motion.div
              {...motionProps}
              initial={collapsed}
              animate={expanded}
              exit={{ ...collapsed, transition: disclosure }}
              // 退出动画期间不再接受焦点
              inert={!open}
            >
              {children}
            </motion.div>
          )}
        </AnimatePresence>
      )}
    </ReducedMotionConfig>
  );
}
