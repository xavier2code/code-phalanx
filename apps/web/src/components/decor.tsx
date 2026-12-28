import type { WeatherKind } from "@phalanx/shared";
import decorMarch from "@/assets/decor-march.gif";
import decorPhalanx from "@/assets/decor-phalanx.gif";
import decorPreview from "@/assets/decor-preview.gif";
import weatherClearDay from "@/assets/meteocons/fill/clear-day.svg";
import weatherCloudy from "@/assets/meteocons/fill/cloudy.svg";
import weatherDust from "@/assets/meteocons/fill/dust.svg";
import weatherExtremeRain from "@/assets/meteocons/fill/extreme-rain.svg";
import weatherFog from "@/assets/meteocons/fill/fog.svg";
import weatherHaze from "@/assets/meteocons/fill/haze.svg";
import weatherNotAvailable from "@/assets/meteocons/fill/not-available.svg";
import weatherOvercast from "@/assets/meteocons/fill/overcast.svg";
import weatherPartlyCloudyDay from "@/assets/meteocons/fill/partly-cloudy-day.svg";
import weatherRain from "@/assets/meteocons/fill/rain.svg";
import weatherSleet from "@/assets/meteocons/fill/sleet.svg";
import weatherSnow from "@/assets/meteocons/fill/snow.svg";
import weatherSunHot from "@/assets/meteocons/fill/sun-hot.svg";
import weatherThermometerColder from "@/assets/meteocons/fill/thermometer-colder.svg";
import weatherThunderstorms from "@/assets/meteocons/fill/thunderstorms.svg";
import weatherClearDayStatic from "@/assets/meteocons/fill-static/clear-day.svg";
import weatherCloudyStatic from "@/assets/meteocons/fill-static/cloudy.svg";
import weatherDustStatic from "@/assets/meteocons/fill-static/dust.svg";
import weatherExtremeRainStatic from "@/assets/meteocons/fill-static/extreme-rain.svg";
import weatherFogStatic from "@/assets/meteocons/fill-static/fog.svg";
import weatherHazeStatic from "@/assets/meteocons/fill-static/haze.svg";
import weatherNotAvailableStatic from "@/assets/meteocons/fill-static/not-available.svg";
import weatherOvercastStatic from "@/assets/meteocons/fill-static/overcast.svg";
import weatherPartlyCloudyDayStatic from "@/assets/meteocons/fill-static/partly-cloudy-day.svg";
import weatherRainStatic from "@/assets/meteocons/fill-static/rain.svg";
import weatherSleetStatic from "@/assets/meteocons/fill-static/sleet.svg";
import weatherSnowStatic from "@/assets/meteocons/fill-static/snow.svg";
import weatherSunHotStatic from "@/assets/meteocons/fill-static/sun-hot.svg";
import weatherThermometerColderStatic from "@/assets/meteocons/fill-static/thermometer-colder.svg";
import weatherThunderstormsStatic from "@/assets/meteocons/fill-static/thunderstorms.svg";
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

/** 现象 → Meteocons fill 图标（MIT，映射固定见 DESIGN.md）；动画版与 reduced-motion 静态降级版 */
const WEATHER_DECOR: Record<WeatherKind, { animated: string; still: string }> = {
  clear: { animated: weatherClearDay, still: weatherClearDayStatic },
  partly: { animated: weatherPartlyCloudyDay, still: weatherPartlyCloudyDayStatic },
  cloudy: { animated: weatherCloudy, still: weatherCloudyStatic },
  overcast: { animated: weatherOvercast, still: weatherOvercastStatic },
  rain: { animated: weatherRain, still: weatherRainStatic },
  "heavy-rain": { animated: weatherExtremeRain, still: weatherExtremeRainStatic },
  thunder: { animated: weatherThunderstorms, still: weatherThunderstormsStatic },
  snow: { animated: weatherSnow, still: weatherSnowStatic },
  sleet: { animated: weatherSleet, still: weatherSleetStatic },
  fog: { animated: weatherFog, still: weatherFogStatic },
  haze: { animated: weatherHaze, still: weatherHazeStatic },
  dust: { animated: weatherDust, still: weatherDustStatic },
  hot: { animated: weatherSunHot, still: weatherSunHotStatic },
  cold: { animated: weatherThermometerColder, still: weatherThermometerColderStatic },
  unknown: { animated: weatherNotAvailable, still: weatherNotAvailableStatic },
};

/** 顶栏天气与天气详情的现象图标（24px 托板 + 20px 图标）；reduced-motion 下经 picture 切到静态 SVG。 */
export function WeatherDecor({ kind }: { kind: WeatherKind }) {
  const { animated, still } = WEATHER_DECOR[kind] ?? WEATHER_DECOR.unknown;
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/10"
    >
      <picture>
        <source srcSet={still} media="(prefers-reduced-motion: reduce)" />
        <img
          src={animated}
          width={20}
          height={20}
          alt=""
          draggable={false}
          className="block size-5 select-none"
        />
      </picture>
    </span>
  );
}
