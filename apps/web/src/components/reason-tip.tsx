import type { ReactNode } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** 禁用态原因提示：disabled 按钮不派发指针事件，用包裹 span 承接悬浮与键盘聚焦。
 * reason 传空（可用状态）时原样渲染子节点，不引入额外 DOM。 */
export function ReasonTip({
  reason,
  children,
}: {
  reason?: string | null;
  children: ReactNode;
}) {
  if (!reason) return <>{children}</>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: disabled 按钮不聚焦，用可聚焦容器让原因说明支持键盘访问 */}
        <span tabIndex={0} className="inline-flex">
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent>{reason}</TooltipContent>
    </Tooltip>
  );
}
