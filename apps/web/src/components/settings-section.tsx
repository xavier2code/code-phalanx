import { ChevronDown } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { AnimatedDisclosure } from "@/components/ui/animated-disclosure";
import { Card, CardContent } from "@/components/ui/card";
import { useAuth } from "@/lib/auth-context";
import { cn } from "@/lib/utils";

interface SettingsSectionProps {
  /** 稳定的设置项 ID，同时用于本地展开状态与 aria-controls */
  id: string;
  title: string;
  description?: ReactNode;
  /** 折叠后也可见的状态摘要，例如「未启用」「3 个仓库」 */
  summary?: ReactNode;
  /** 头部右侧操作（例如「新增仓库」）；不会嵌套在折叠触发器里 */
  action?: ReactNode;
  /** 首次使用时的默认状态；之后以用户本地选择为准 */
  defaultOpen?: boolean;
  children: ReactNode;
}

/** 设置项卡片：标题 / 状态摘要 + 可折叠内容；多开、记住状态、关闭不丢草稿。 */
export function SettingsSection({
  id,
  title,
  description,
  summary,
  action,
  defaultOpen = false,
  children,
}: SettingsSectionProps) {
  const { user } = useAuth();
  const storageKey = `phalanx:settings-section:${user.id}:${id}`;
  const [open, setOpen] = useState(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      return saved === null ? defaultOpen : saved === "1";
    } catch {
      return defaultOpen;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, open ? "1" : "0");
    } catch {
      // 本地存储不可用时只影响记忆，不影响设置功能
    }
  }, [open, storageKey]);

  return (
    <Card className="gap-0 py-0">
      <div className="flex items-start gap-3 px-6 py-5">
        <button
          type="button"
          className="min-w-0 flex-1 rounded-lg text-left focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
          aria-expanded={open}
          aria-controls={`${id}-content`}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="flex items-center gap-2">
            <span className="text-base font-semibold">{title}</span>
            <ChevronDown
              aria-hidden="true"
              className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-200", open && "rotate-180")}
            />
          </span>
          {description && <span className="mt-1.5 block text-sm text-muted-foreground">{description}</span>}
          {summary && <span className="mt-1.5 block text-xs text-muted-foreground">{summary}</span>}
        </button>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      <AnimatedDisclosure open={open} id={`${id}-content`} keepMounted>
        <CardContent className="pb-6">{children}</CardContent>
      </AnimatedDisclosure>
    </Card>
  );
}
