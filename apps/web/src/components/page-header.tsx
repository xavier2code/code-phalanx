/** PageHeader：页面头部规范（第一层 UI 原语）。
 * 标题左侧色条 + description / actions 槽位，全站页面标题统一走这里。 */

import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

interface PageHeaderProps {
  title: string;
  description?: ReactNode;
  /** 右侧操作区（按钮/筛选器等） */
  actions?: ReactNode;
  className?: string;
}

export function PageHeader({ title, description, actions, className }: PageHeaderProps) {
  return (
    <div className={cn("flex flex-wrap items-start justify-between gap-3", className)}>
      <div className="space-y-1.5">
        <h1 className="flex items-center gap-2.5 text-2xl font-semibold before:h-6 before:w-1 before:rounded-full before:bg-primary before:content-['']">
          {title}
        </h1>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
