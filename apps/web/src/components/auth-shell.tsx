import {
  useEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";

import authBg from "@/assets/auth-bg.jpg";
import { BrandBadge } from "@/components/brand-mark";
import { MarchDecor } from "@/components/decor";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

/** 登录 / 注册品牌锁存：与顶栏一致，复用 BrandBadge + 白色字标。 */
function BrandLockup() {
  return (
    <div className="flex items-center gap-2.5">
      <BrandBadge />
      <span className="text-[15px] font-semibold tracking-tight text-white">Code Phalanx</span>
    </div>
  );
}

/** 登录 / 注册共用外壳：全屏靛蓝方阵品牌背景 + 左侧品牌与主标语 / 右侧暗色玻璃卡片；除单句主标语外不放说明文案。 */
export function AuthShell({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);

  // 指针视差：把指针相对视口中心的位置写进 CSS 变量，背景层据此做 ±14px 偏移
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    if (
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      window.matchMedia("(pointer: coarse)").matches
    ) {
      return;
    }

    let frame = 0;
    let x = 0;
    let y = 0;
    const apply = () => {
      frame = 0;
      el.style.setProperty("--auth-px", x.toFixed(3));
      el.style.setProperty("--auth-py", y.toFixed(3));
    };
    const onMove = (e: PointerEvent) => {
      if (!window.innerWidth || !window.innerHeight) return;
      x = (e.clientX / window.innerWidth) * 2 - 1;
      y = (e.clientY / window.innerHeight) * 2 - 1;
      if (!frame) frame = requestAnimationFrame(apply);
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div
      ref={rootRef}
      className="dark scheme-dark relative isolate min-h-svh overflow-hidden bg-brand-ink text-white"
    >
      {/* 全屏品牌背景：靛蓝方阵光纹，缓慢漂移 + 指针视差，叠暗色遮罩保证品牌与底部文字可读 */}
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
        <div className="auth-parallax">
          <div
            className="auth-backdrop-drift absolute inset-0 bg-cover bg-center"
            style={{ backgroundImage: `url(${authBg})` }}
          />
        </div>
        <div className="auth-overlay absolute inset-0" />
      </div>

      <div className="relative grid min-h-svh lg:grid-cols-[1.08fr_1fr]">
        <aside className="relative hidden flex-col p-12 lg:flex">
          <div className="auth-depth flex flex-1 flex-col">
            <div className="auth-appear" style={{ "--auth-delay": "40ms" } as CSSProperties}>
              <BrandLockup />
            </div>
            <div
              className="auth-appear my-auto max-w-md pr-6"
              style={{ "--auth-delay": "140ms" } as CSSProperties}
            >
              <p className="text-5xl leading-[1.14] font-semibold tracking-tight text-white xl:text-6xl">
                把 <span className="text-primary">Agent</span>
                <br />
                编入团队
              </p>
            </div>
            <div
              className="auth-appear flex items-center gap-3 text-xs text-white/70"
              style={{ "--auth-delay": "220ms" } as CSSProperties}
            >
              <MarchDecor className="opacity-80" />
              <span>仅限受邀成员</span>
            </div>
          </div>
        </aside>

        <main className="auth-main relative flex flex-col items-center justify-center gap-6 px-4 py-10 sm:px-8">
          <div
            className="auth-appear flex flex-col items-center gap-2 lg:hidden"
            style={{ "--auth-delay": "40ms" } as CSSProperties}
          >
            <BrandLockup />
            <p className="text-sm text-white/70">把 Agent 编入团队</p>
          </div>

          <div className="auth-depth w-full max-w-sm">
            <div
              className="auth-rise-in relative w-full"
              style={{ "--auth-delay": "140ms" } as CSSProperties}
            >
              <Card className="relative gap-5 rounded-xl border border-white/10 bg-card/85 py-6 shadow-(--shadow-lift) backdrop-blur-xl before:pointer-events-none before:absolute before:inset-x-6 before:top-0 before:h-px before:bg-gradient-to-r before:from-transparent before:via-white/20 before:to-transparent">
                <CardHeader>
                  <CardTitle className="text-xl font-semibold">{title}</CardTitle>
                </CardHeader>
                <CardContent>{children}</CardContent>
              </Card>
            </div>
          </div>

          <footer className="auth-footer flex flex-col items-center gap-2 text-center text-xs text-white/70 lg:hidden">
            <MarchDecor className="opacity-80" />
            <span>仅限受邀成员</span>
          </footer>
        </main>
      </div>
    </div>
  );
}
