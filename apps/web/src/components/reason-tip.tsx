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
        <span tabIndex={0} className="inline-flex">
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent>{reason}</TooltipContent>
    </Tooltip>
  );
}
