import { FileText, LayoutTemplate, Sparkles } from "lucide-react";
import type { ReactNode } from "react";

import { BrandBadge, BrandMark } from "@/components/brand-mark";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const FEATURES = [
  { icon: FileText, text: "上传 Word / Markdown / PDF 材料，自动解析并脱敏" },
  { icon: Sparkles, text: "用一句提示词描述目标，由 Agent 自动生成页面" },
  { icon: LayoutTemplate, text: "在线预览、持续迭代，随时下载源码" },
] as const;

/** 登录 / 注册共用外壳：宽屏左侧品牌面板，右侧表单卡片。 */
export function AuthShell({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="grid min-h-svh bg-background lg:grid-cols-[1.05fr_1fr]">
      <aside className="relative hidden overflow-hidden bg-primary p-12 text-primary-foreground lg:flex lg:flex-col lg:justify-between">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-[0.12]"
          style={{
            backgroundImage:
              "radial-gradient(circle at 1px 1px, currentColor 1px, transparent 0)",
            backgroundSize: "24px 24px",
          }}
        />
        <div
          aria-hidden
          className="pointer-events-none absolute -top-24 -right-24 size-[420px] rounded-full bg-primary-foreground/10 blur-3xl"
        />

        <div className="relative flex items-center gap-3">
          <span className="flex size-9 items-center justify-center rounded-xl bg-primary-foreground/15">
            <BrandMark className="size-5" />
          </span>
          <div>
            <div className="text-lg leading-tight font-semibold">Code Phalanx</div>
            <div className="text-xs text-primary-foreground/80">产品演示生成平台</div>
          </div>
        </div>

        <div className="relative max-w-md space-y-6">
          <h2 className="text-3xl leading-snug font-semibold">
            把方案材料
            <br />
            变成可交互的产品演示
          </h2>
          <p className="text-sm leading-relaxed text-primary-foreground/90">
            上传文档、描述目标，由隔离容器里的编码 Agent 生成可直接分享的演示站。
          </p>
          <ul className="space-y-3">
            {FEATURES.map((f) => (
              <li
                key={f.text}
                className="flex items-center gap-3 text-sm text-primary-foreground/90"
              >
                <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary-foreground/10">
                  <f.icon className="size-3.5" />
                </span>
                {f.text}
              </li>
            ))}
          </ul>
        </div>

        <p className="relative text-xs text-primary-foreground/75">
          Code Phalanx · 云端演示站生成平台
        </p>
      </aside>

      <main className="flex flex-col items-center justify-center gap-6 px-4 py-10">
        <div className="flex items-center gap-3 lg:hidden">
          <BrandBadge className="size-9 rounded-xl" />
          <div>
            <div className="text-base leading-tight font-semibold">Code Phalanx</div>
            <div className="text-xs text-muted-foreground">产品演示生成平台</div>
          </div>
        </div>

        <Card className="w-full max-w-sm">
          <CardHeader>
            <CardTitle className="text-xl">{title}</CardTitle>
            <CardDescription>{description}</CardDescription>
          </CardHeader>
          <CardContent>{children}</CardContent>
        </Card>

        <p className="text-xs text-muted-foreground">内部使用 · 账号由管理员发放邀请注册</p>
      </main>
    </div>
  );
}
