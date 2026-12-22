import {
  useEffect,
  useRef,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import authHero from "@/assets/auth-hero.jpg";
import { BrandMark } from "@/components/brand-mark";
import { MarchDecor } from "@/components/decor";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const HERO_LINES = ["上传材料", "描述目标", "生成演示"] as const;
const CAPABILITIES = ["Word / Markdown / PDF", "自动脱敏", "在线预览", "源码下载"] as const;

/** 灯光里的浮尘：left / top 百分比、size 像素、周期（秒）、delay 负值代表已在半途。 */
const DUST = [
  { left: "9%", top: "68%", size: 3, duration: 21, delay: -3, dx: 22, opacity: 0.5 },
  { left: "17%", top: "52%", size: 2, duration: 17, delay: -11, dx: -14, opacity: 0.4 },
  { left: "24%", top: "74%", size: 2, duration: 24, delay: -7, dx: 18, opacity: 0.35 },
  { left: "31%", top: "44%", size: 3, duration: 19, delay: -15, dx: -10, opacity: 0.45 },
  { left: "44%", top: "30%", size: 2, duration: 26, delay: -12, dx: -12, opacity: 0.3 },
  { left: "55%", top: "78%", size: 2, duration: 22, delay: -2, dx: 14, opacity: 0.3 },
  { left: "64%", top: "58%", size: 2, duration: 23, delay: -5, dx: 16, opacity: 0.35 },
  { left: "72%", top: "70%", size: 3, duration: 18, delay: -13, dx: -18, opacity: 0.45 },
  { left: "81%", top: "46%", size: 2, duration: 25, delay: -9, dx: 12, opacity: 0.3 },
  { left: "88%", top: "64%", size: 2, duration: 20, delay: -17, dx: -16, opacity: 0.4 },
] as const;

/** 登录 / 注册共用外壳：全屏电影感 hero（恒定暗色）+ 居中玻璃表单卡片。 */
export function AuthShell({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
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

  const handleCardMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--auth-mx", `${(((e.clientX - rect.left) / rect.width) * 100).toFixed(1)}%`);
    el.style.setProperty("--auth-my", `${(((e.clientY - rect.top) / rect.height) * 100).toFixed(1)}%`);
  };

  return (
    <div
      ref={rootRef}
      className="dark scheme-dark relative isolate flex min-h-svh flex-col overflow-hidden bg-brand-ink text-foreground"
    >
      {/* 全屏背景：缓慢漂移 + 指针视差，上面叠暗色遮罩保证文字与卡片可读 */}
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
        <div className="auth-parallax">
          <div
            className="auth-backdrop-drift absolute inset-0 bg-cover bg-center"
            style={{ backgroundImage: `url(${authHero})` }}
          />
        </div>
        <div className="absolute inset-0 bg-gradient-to-b from-brand-ink/85 via-brand-ink/30 to-brand-ink/90" />
        <div className="auth-vignette absolute inset-0" />
        <div className="auth-glow -top-40 -right-32 size-152" />
        <div className="auth-glow auth-glow-b -bottom-24 -left-24 size-136" />
        {DUST.map((d, i) => (
          <span
            key={i}
            className="auth-dust absolute rounded-full bg-white"
            style={
              {
                left: d.left,
                top: d.top,
                width: d.size,
                height: d.size,
                "--auth-dust-duration": `${d.duration}s`,
                "--auth-dust-delay": `${d.delay}s`,
                "--auth-dust-x": `${d.dx}px`,
                "--auth-dust-opacity": d.opacity,
              } as CSSProperties
            }
          />
        ))}
      </div>

      <header
        className="auth-appear relative z-10 flex h-16 shrink-0 items-center justify-between px-6 sm:px-10"
        style={{ "--auth-delay": "40ms" } as CSSProperties}
      >
        <div className="flex items-center gap-2.5">
          <BrandMark className="size-6 text-white" />
          <span className="text-[15px] font-semibold tracking-tight text-white">Code Phalanx</span>
        </div>
        <span className="hidden text-xs text-white/65 sm:inline">产品演示生成平台</span>
      </header>

      <main className="auth-main relative z-10 flex flex-1 flex-col items-center justify-center px-4 pt-4 pb-10 sm:pt-6">
        <div className="w-full max-w-2xl text-center">
          <h1 className="auth-hero-title">
            {HERO_LINES.map((line, i) => (
              <span key={line} className="auth-hero-line">
                <span style={{ "--auth-delay": `${140 + i * 130}ms` } as CSSProperties}>
                  {i === HERO_LINES.length - 1 ? <span className="auth-sheen">{line}</span> : line}
                </span>
              </span>
            ))}
          </h1>
          <p
            className="auth-hero-copy auth-appear mx-auto mt-5 max-w-2xl text-balance text-sm leading-relaxed text-white/80 sm:text-base"
            style={{ "--auth-delay": "560ms" } as CSSProperties}
          >
            上传文档、描述目标，由隔离容器里的编码 Agent 生成可直接分享的可交互演示站。
          </p>
          <ul
            className="auth-hero-capabilities auth-appear mt-4 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-xs text-white/65 sm:text-sm"
            style={{ "--auth-delay": "640ms" } as CSSProperties}
          >
            {CAPABILITIES.map((item, i) => (
              <li key={item} className="flex items-center gap-2.5">
                {i > 0 && <span aria-hidden className="size-1 rounded-full bg-white/40" />}
                {item}
              </li>
            ))}
          </ul>
        </div>

        <div
          className="auth-card-wrap auth-rise-in relative mt-7 w-full max-w-sm sm:mt-9"
          style={{ "--auth-delay": "740ms" } as CSSProperties}
        >
          <div aria-hidden className="absolute -inset-5 -z-10 rounded-3xl bg-primary/15 blur-2xl" />
          <div className="auth-card relative" onPointerMove={handleCardMove}>
            <Card className="relative gap-5 rounded-xl border border-white/12 bg-card/45 py-6 shadow-(--shadow-lift) backdrop-blur-2xl backdrop-saturate-150 before:pointer-events-none before:absolute before:inset-x-6 before:top-0 before:h-px before:bg-gradient-to-r before:from-transparent before:via-white/25 before:to-transparent">
              <CardHeader>
                <CardTitle className="text-xl font-semibold">{title}</CardTitle>
                <CardDescription>{description}</CardDescription>
              </CardHeader>
              <CardContent>{children}</CardContent>
            </Card>
            <div aria-hidden className="auth-spotlight pointer-events-none absolute inset-0 rounded-xl" />
          </div>
        </div>
      </main>

      <footer className="auth-footer relative z-10 flex flex-col items-center gap-2 pb-6 text-center text-xs text-white/60">
        <MarchDecor className="opacity-80" />
        <span>内部使用 · 账号由管理员发放邀请注册</span>
      </footer>
    </div>
  );
}
