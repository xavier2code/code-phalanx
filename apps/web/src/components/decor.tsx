import type { WeatherKind } from "@phalanx/shared";
import decorMarch from "@/assets/decor-march.gif";
import decorPhalanx from "@/assets/decor-phalanx.gif";
import decorPreview from "@/assets/decor-preview.gif";
import decorWeatherClear from "@/assets/decor-weather-clear.gif";
import decorWeatherCloudy from "@/assets/decor-weather-cloudy.gif";
import decorWeatherCold from "@/assets/decor-weather-cold.gif";
import decorWeatherDust from "@/assets/decor-weather-dust.gif";
import decorWeatherFog from "@/assets/decor-weather-fog.gif";
import decorWeatherHaze from "@/assets/decor-weather-haze.gif";
import decorWeatherHeavyRain from "@/assets/decor-weather-heavy-rain.gif";
import decorWeatherHot from "@/assets/decor-weather-hot.gif";
import decorWeatherOvercast from "@/assets/decor-weather-overcast.gif";
import decorWeatherPartly from "@/assets/decor-weather-partly.gif";
import decorWeatherRain from "@/assets/decor-weather-rain.gif";
import decorWeatherSleet from "@/assets/decor-weather-sleet.gif";
import decorWeatherSnow from "@/assets/decor-weather-snow.gif";
import decorWeatherThunder from "@/assets/decor-weather-thunder.gif";
import decorWeatherUnknown from "@/assets/decor-weather-unknown.gif";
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

/** 现象 → 素材与静态替代色；点缀色取中间调，浅色与暗色底上都可见 */
const WEATHER_DECOR: Record<WeatherKind, { src: string; color: string }> = {
  clear: { src: decorWeatherClear, color: "#F59E0B" },
  partly: { src: decorWeatherPartly, color: "#FCD34D" },
  cloudy: { src: decorWeatherCloudy, color: "#A5B4FC" },
  overcast: { src: decorWeatherOvercast, color: "#818CF8" },
  rain: { src: decorWeatherRain, color: "#38BDF8" },
  "heavy-rain": { src: decorWeatherHeavyRain, color: "#0EA5E9" },
  thunder: { src: decorWeatherThunder, color: "#FBBF24" },
  snow: { src: decorWeatherSnow, color: "#7DD3FC" },
  sleet: { src: decorWeatherSleet, color: "#C7D2FE" },
  fog: { src: decorWeatherFog, color: "#CBD5E1" },
  haze: { src: decorWeatherHaze, color: "#94A3B8" },
  dust: { src: decorWeatherDust, color: "#FB923C" },
  hot: { src: decorWeatherHot, color: "#F97316" },
  cold: { src: decorWeatherCold, color: "#0284C7" },
  unknown: { src: decorWeatherUnknown, color: "#6366F1" },
};

/** 顶栏天气与天气详情的现象像素 GIF（原生 20×20，1:1 不缩放）；reduced-motion 下退回同色静态像素块。 */
export function WeatherDecor({ kind, className }: { kind: WeatherKind; className?: string }) {
  const { src, color } = WEATHER_DECOR[kind] ?? WEATHER_DECOR.unknown;
  return (
    <>
      <img
        src={src}
        width={20}
        height={20}
        alt=""
        draggable={false}
        aria-hidden="true"
        className={cn("decor-gif block size-5 shrink-0 select-none", className)}
      />
      <span
        aria-hidden="true"
        className={cn("decor-static size-5 shrink-0 items-center justify-center", className)}
      >
        <span className="size-3 rounded-[3px]" style={{ backgroundColor: color }} />
      </span>
    </>
  );
}
