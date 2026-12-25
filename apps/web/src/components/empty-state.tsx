/** EmptyState / ErrorState：三态体验的「空 / 错」两态原语。
 * 空态：表格内嵌（TableBody 行）与区块两种形态；错态：查询失败展示 + 重试入口
 * （toast 由全局 QueryCache.onError 收口，本组件负责可见的错误态与重试）。 */

import { AlertCircle } from "lucide-react";
import type { ReactNode } from "react";

import { BrandMark } from "@/components/brand-mark";
import { EmptyDecor, type EmptyDecorVariant } from "@/components/decor";
import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";

function BrandEmptyMark() {
  return (
    <div className="flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
      <BrandMark className="size-6" />
    </div>
  );
}

interface EmptyStateProps {
  title?: string;
  description?: ReactNode;
  /** 引导动作（如「新建项目」按钮） */
  action?: ReactNode;
  /** 下一步的编号步骤（只解释「下一步」，不罗列全部功能） */
  steps?: string[];
  /** 顶部装饰：默认品牌像素动画；preview 为预览占位动画；none 仅显示静态标记 */
  decor?: EmptyDecorVariant | "none";
  className?: string;
}

export function EmptyState({
  title = "暂无数据",
  description,
  action,
  steps,
  decor = "phalanx",
  className,
}: EmptyStateProps) {
  return (
    <div
      className={`flex flex-col items-center justify-center gap-2 py-10 text-center ${className ?? ""}`}
    >
      {decor === "none" ? (
        <BrandEmptyMark />
      ) : (
        <EmptyDecor variant={decor} className="mb-1" />
      )}
      <p className="mt-1 text-sm text-muted-foreground">{title}</p>
      {description && <p className="max-w-sm text-xs text-muted-foreground">{description}</p>}
      {steps && steps.length > 0 && (
        <ol className="mt-1 max-w-sm space-y-1 text-left text-xs text-muted-foreground">
          {steps.map((step, i) => (
            <li key={step} className="flex gap-1.5">
              <span className="mt-px flex size-4 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs leading-none font-medium text-primary">
                {i + 1}
              </span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
      )}
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}

/** 表格空态：一行 colSpan 覆盖，配合 TableBody 使用。 */
export function TableEmptyRow({
  cols,
  title = "暂无数据",
  description,
}: {
  cols: number;
  title?: string;
  description?: ReactNode;
}) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell colSpan={cols} className="p-0">
        <EmptyState title={title} description={description} decor="none" />
      </TableCell>
    </TableRow>
  );
}

interface ErrorStateProps {
  title?: string;
  message?: ReactNode;
  onRetry?: () => void;
  className?: string;
}

export function ErrorState({ title = "加载失败", message, onRetry, className }: ErrorStateProps) {
  return (
    <div
      className={`flex flex-col items-center justify-center gap-3 py-12 text-center ${className ?? ""}`}
      role="alert"
    >
      <AlertCircle className="h-8 w-8 text-destructive/70" />
      <div className="space-y-1">
        <p className="text-sm font-medium">{title}</p>
        {message && <p className="max-w-md text-xs text-muted-foreground">{message}</p>}
      </div>
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry}>
          重试
        </Button>
      )}
    </div>
  );
}
