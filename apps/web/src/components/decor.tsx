import decorMarch from "@/assets/decor-march.gif";
import decorPhalanx from "@/assets/decor-phalanx.gif";
import decorPreview from "@/assets/decor-preview.gif";
import { BrandMark } from "@/components/brand-mark";
import { cn } from "@/lib/utils";

const EMPTY_DECOR = {
  phalanx: { src: decorPhalanx, width: 128, height: 96 },
  preview: { src: decorPreview, width: 192, height: 128 },
} as const;

export type EmptyDecorVariant = keyof typeof EMPTY_DECOR;

/** 空态 / 占位用的像素风 GIF 装饰；reduced-motion 下由 CSS 隐藏 GIF 并显示静态品牌标记。 */
export function EmptyDecor({
  variant = "phalanx",
  className,
}: {
  variant?: EmptyDecorVariant;
  className?: string;
}) {
  const { src, width, height } = EMPTY_DECOR[variant];
  return (
    <div
      aria-hidden="true"
      className={cn(
        "decor-plate relative flex items-center justify-center overflow-hidden rounded-2xl p-1.5",
        className,
      )}
    >
      <img
        src={src}
        width={width}
        height={height}
        alt=""
        draggable={false}
        className="decor-gif decor-float block h-auto max-w-full select-none"
      />
      <span className="decor-static size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
        <BrandMark className="size-6" />
      </span>
    </div>
  );
}

/** 运行中 / 活跃任务的紧凑行进方块 GIF；reduced-motion 下退回静态方块。 */
export function MarchDecor({ className }: { className?: string }) {
  return (
    <>
      <img
        src={decorMarch}
        width={48}
        height={12}
        alt=""
        draggable={false}
        aria-hidden="true"
        className={cn("decor-gif block h-3 w-auto max-w-none shrink-0 select-none", className)}
      />
      <span aria-hidden="true" className={cn("decor-static shrink-0 items-center gap-0.5", className)}>
        <span className="size-1.5 rounded-[2px] bg-primary" />
        <span className="size-1.5 rounded-[2px] bg-primary/70" />
        <span className="size-1.5 rounded-[2px] bg-primary/45" />
        <span className="size-1.5 rounded-[2px] bg-primary/25" />
      </span>
    </>
  );
}
