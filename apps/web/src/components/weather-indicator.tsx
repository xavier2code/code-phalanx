import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import {
  ReducedMotionConfig,
  scale,
  spring,
  transition,
  useShouldReduceMotion,
  useTempoTransition,
} from "@animate-ui/react/utils/motion";
import { formatTemp, uvText, windText, type WeatherSnapshot } from "@phalanx/shared";
import { WeatherDecor } from "@/components/decor";
import { apiFetch } from "@/lib/api";

/** 上游 localTime=true 已把时间换成城市本地时间，直接取字符串里的时分，不再按浏览器时区重解释 */
function clockText(iso: string | null): string {
  return iso && iso.length >= 16 ? iso.slice(11, 16) : "";
}

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function dayLabel(date: string, index: number): string {
  if (index === 0) return "今天";
  if (index === 1) return "明天";
  const d = new Date(`${date}T00:00:00`);
  return Number.isNaN(d.getTime()) ? date.slice(5) : WEEKDAYS[d.getDay()];
}

/**
 * 顶栏天气指示器（活跃任务与头像之间）。
 *
 * 数据来自和风天气，由管理员在平台设置开启、成员在个人中心选定城市后才出现。
 * 未开启 / 未设城市 / 请求失败时接口返回 null，这里整块不渲染——不出错误态也不出骨架，
 * 所以查询必须静默（meta.silentError），失败不弹 toast。
 */
export function WeatherIndicator() {
  const { data } = useQuery({
    queryKey: ["weather"],
    queryFn: () => apiFetch<{ weather: WeatherSnapshot | null }>("/api/weather"),
    // 实时天气上游 5–10 分钟更新一次，服务端缓存 30 分钟；5 分钟轮询足够更快看到缓存刷新又不打爆上游
    refetchInterval: 5 * 60_000,
    meta: { silentError: true },
  });
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const reduce = useShouldReduceMotion();
  const pop = useTempoTransition(spring.pop);
  const dismiss = useTempoTransition(transition.dismiss);

  useEffect(() => {
    if (!open) return;
    const onDocPointer = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDocPointer);
    return () => document.removeEventListener("mousedown", onDocPointer);
  }, [open]);

  const weather = data?.weather;
  if (!weather) return null;
  const { place, now, days, alerts, attributions } = weather;
  const metrics = [
    { label: "体感", value: formatTemp(now.feelsLike) },
    { label: "湿度", value: `${now.humidity}%` },
    { label: "风", value: windText(now.windCompass, now.windScale) },
    { label: "降水", value: `${now.precipitation} mm` },
    { label: "紫外线", value: uvText(now.uvIndex) },
  ];

  return (
    <ReducedMotionConfig>
      <div className="relative" ref={boxRef}>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-label={`${place.name} ${formatTemp(now.temperature)} ${now.text}`}
          className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          <WeatherDecor kind={now.kind} />
          <span className="tabular-nums">{formatTemp(now.temperature)}</span>
          <span className="hidden sm:inline">{now.text}</span>
        </button>
        <AnimatePresence>
          {open && (
            <motion.div
              initial={{ opacity: 0, transform: reduce ? "scale(1)" : `scale(${scale.popover}) translateY(-4px)` }}
              animate={{ opacity: 1, transform: "scale(1) translateY(0)" }}
              exit={{ opacity: 0, transform: reduce ? "scale(1)" : `scale(${scale.popover}) translateY(-4px)`, transition: dismiss }}
              transition={pop}
              style={{ transformOrigin: "top right" }}
              inert={!open}
              className="fixed inset-x-4 top-18 z-50 rounded-xl border border-border/80 bg-popover/95 p-1.5 shadow-(--shadow-overlay) backdrop-blur-xl sm:absolute sm:inset-x-auto sm:top-auto sm:right-0 sm:mt-2 sm:w-80 sm:max-w-[calc(100vw-2rem)] dark:bg-popover/85"
            >
              {alerts.length > 0 && (
                <div className="mb-1.5 space-y-1.5 rounded-lg bg-warning/10 px-2.5 py-2">
                  {alerts.map((a, i) => (
                    <div key={`${a.headline}-${i}`}>
                      <p className="text-xs font-medium text-warning-strong">{a.headline}</p>
                      {a.description && (
                        <p className="mt-0.5 text-xs break-words text-muted-foreground">{a.description}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}
              <div className="flex items-baseline justify-between gap-2 px-2 py-1.5">
                <span className="min-w-0 truncate text-sm font-medium">{place.name}</span>
                {clockText(now.observedAt) && (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    观测 {clockText(now.observedAt)}
                  </span>
                )}
              </div>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-lg bg-muted/60 px-2.5 py-2">
                {metrics.map((m) => (
                  <div key={m.label} className="min-w-0">
                    <dt className="text-xs text-muted-foreground">{m.label}</dt>
                    <dd className="truncate text-sm font-medium tabular-nums">{m.value}</dd>
                  </div>
                ))}
              </dl>
              {days.length > 0 && (
                <ul className="mt-1.5 space-y-0.5">
                  {days.map((d, i) => (
                    <li key={d.date} className="flex items-center gap-2 rounded-lg px-2 py-1.5">
                      <span className="w-9 shrink-0 text-xs text-muted-foreground">{dayLabel(d.date, i)}</span>
                      <WeatherDecor kind={d.kind} />
                      <span className="min-w-0 flex-1 truncate text-xs">{d.text}</span>
                      <span className="shrink-0 text-xs tabular-nums">
                        {formatTemp(d.tempMax)}
                        <span className="text-muted-foreground"> / {formatTemp(d.tempMin)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {/* 和风许可要求：署名与数据同屏、逐条原文展示，不得移除或折叠 */}
              <div className="mt-1.5 space-y-0.5 border-t border-border/70 px-2 pt-2 pb-1 text-xs text-muted-foreground">
                <p>和风天气</p>
                {attributions.map((text) => (
                  <p key={text} className="break-words">{text}</p>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </ReducedMotionConfig>
  );
}