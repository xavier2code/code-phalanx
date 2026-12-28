import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { citySubtitle, type CityCandidate } from "@phalanx/shared";
import { SearchInput } from "@/components/search-input";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch, errorMessage } from "@/lib/api";

/**
 * 个人中心的「天气城市」行：管理员未开启天气服务时整行不渲染。
 * 城市选择用 Dialog + SearchInput 调 GeoAPI，选中即保存；只存这一个地点，不做城市列表缓存。
 */
export function WeatherCityField({ city }: { city: string | null }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [debounced, setDebounced] = useState("");

  const service = useQuery({
    queryKey: ["weather-service"],
    queryFn: () => apiFetch<{ weather: { ready: boolean } }>("/api/settings/weather"),
    meta: { silentError: true },
  });

  useEffect(() => {
    const t = setTimeout(() => setDebounced(term.trim()), 300);
    return () => clearTimeout(t);
  }, [term]);

  const search = useQuery({
    queryKey: ["weather-cities", debounced],
    queryFn: () =>
      apiFetch<{ cities: CityCandidate[] }>(`/api/weather/cities?q=${encodeURIComponent(debounced)}`),
    enabled: open && debounced.length >= 2,
    meta: { silentError: true },
  });

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ["profile"] });
    void qc.invalidateQueries({ queryKey: ["weather"] });
  };

  const pick = useMutation({
    mutationFn: (c: CityCandidate) =>
      apiFetch("/api/settings/weather-city", { method: "PUT", json: { name: c.name, lat: c.lat, lon: c.lon } }),
    onSuccess: () => {
      setOpen(false);
      setTerm("");
      setDebounced("");
      invalidate();
      toast.success("天气城市已更新");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const clear = useMutation({
    mutationFn: () => apiFetch("/api/settings/weather-city", { method: "DELETE" }),
    onSuccess: () => {
      invalidate();
      toast.success("已清除天气城市");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (!service.data?.weather.ready) return null;

  const cities = search.data?.cities ?? [];
  const busy = pick.isPending || clear.isPending;

  return (
    <div className="space-y-1.5">
      <Label>天气城市</Label>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm">{city ?? <span className="text-muted-foreground">未设置</span>}</span>
        <div className="ml-auto flex items-center gap-1">
          <Button type="button" variant="outline" size="xs" disabled={busy} onClick={() => setOpen(true)}>
            {city ? "更换" : "选择城市"}
          </Button>
          {city && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={busy}
              className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              onClick={() => clear.mutate()}
            >
              {clear.isPending && <Loader2 className="animate-spin" />}
              清除
            </Button>
          )}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">选定后顶栏会显示该城市的实时天气，仅自己可见。</p>

      <Dialog
        open={open}
        onOpenChange={(v) => {
          setOpen(v);
          if (!v) {
            setTerm("");
            setDebounced("");
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>选择城市</DialogTitle>
            <DialogDescription>搜索并选择一个城市，顶栏天气将显示该城市的实时天气。</DialogDescription>
          </DialogHeader>
          <SearchInput value={term} onChange={setTerm} placeholder="搜索城市，如：武汉" className="w-full sm:w-full" />
          <div className="max-h-72 min-h-24 overflow-y-auto">
            {debounced.length < 2 ? (
              <p className="px-1 py-6 text-center text-xs text-muted-foreground">输入至少 2 个字搜索城市</p>
            ) : search.isLoading ? (
              <div className="space-y-1.5 p-1">
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} className="h-12 w-full rounded-lg" />
                ))}
              </div>
            ) : search.isError ? (
              <p role="alert" className="px-1 py-6 text-center text-xs text-destructive">
                {errorMessage(search.error)}
              </p>
            ) : cities.length === 0 ? (
              <p className="px-1 py-6 text-center text-xs text-muted-foreground">没有找到匹配的城市</p>
            ) : (
              <ul className="space-y-0.5">
                {cities.map((c) => (
                  <li key={`${c.name}-${c.lat}-${c.lon}`}>
                    <button
                      type="button"
                      disabled={pick.isPending}
                      onClick={() => pick.mutate(c)}
                      className="flex w-full flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-60"
                    >
                      <span className="text-sm font-medium">{c.name}</span>
                      <span className="text-xs text-muted-foreground">{citySubtitle(c)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}