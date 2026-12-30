import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/empty-state";
import { EgressAllowlistCard } from "@/components/egress-allowlist-card";
import { DependencyMirrorsCard } from "@/components/dependency-mirrors-card";
import { DependencyRepositoriesCard } from "@/components/dependency-repositories-card";
import { PageHeader } from "@/components/page-header";
import { SettingsSection } from "@/components/settings-section";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { WeatherServiceCard } from "@/components/weather-service-card";
import { apiFetch, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";

interface PlatformSettings {
  concurrency: number;
  runTimeoutEnabled: boolean;
  runTimeoutSec: number;
  runMaxTokensEnabled: boolean;
  runMaxTokens: number;
  min: number;
  max: number;
}

export default function AdminSettings() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [concurrencyDraft, setConcurrencyDraft] = useState("");
  const [timeoutEnabled, setTimeoutEnabled] = useState<boolean | null>(null);
  const [timeoutDraft, setTimeoutDraft] = useState("");
  const [tokensEnabled, setTokensEnabled] = useState<boolean | null>(null);
  const [tokensDraft, setTokensDraft] = useState("");
  const platform = useQuery({
    queryKey: ["platform-settings"],
    queryFn: () => apiFetch<{ settings: PlatformSettings }>("/api/settings/platform"),
    enabled: user.role === "admin",
  });
  const updateSettings = useMutation({
    mutationFn: (patch: Partial<PlatformSettings>) => apiFetch<{ settings: PlatformSettings }>("/api/admin/settings", { method: "PATCH", json: patch }),
    onSuccess: ({ settings: next }, patch) => {
      qc.setQueryData<{ settings: PlatformSettings }>(["platform-settings"], (old) => old ? { settings: { ...old.settings, ...next } } : old);
      if (patch.concurrency !== undefined) {
        setConcurrencyDraft("");
        void qc.invalidateQueries({ queryKey: ["active-runs"] });
        toast.success(`并发数已设为 ${next.concurrency}，下一个调度周期生效`);
      } else {
        setTimeoutEnabled(null);
        setTokensEnabled(null);
        setTimeoutDraft("");
        setTokensDraft("");
        toast.success("生成限制已保存，仅对新开始的任务生效");
      }
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (user.role !== "admin") return <Card><ErrorState title="需要管理员权限" message="只有管理员可以修改平台设置。" /></Card>;
  const settings = platform.data?.settings;
  const concurrency = settings?.concurrency ?? 1;
  const concurrencyValue = Number(concurrencyDraft);
  const concurrencyValid = concurrencyDraft !== "" && Number.isInteger(concurrencyValue) && concurrencyValue >= (settings?.min ?? 1) && concurrencyValue <= (settings?.max ?? 8);
  const timeoutOn = timeoutEnabled ?? settings?.runTimeoutEnabled ?? false;
  const tokensOn = tokensEnabled ?? settings?.runMaxTokensEnabled ?? false;
  const timeoutValue = Number(timeoutDraft || settings?.runTimeoutSec || 900);
  const tokensValue = Number(tokensDraft || settings?.runMaxTokens || 3_000_000);
  const limitsValid = Number.isInteger(timeoutValue) && timeoutValue >= 60 && timeoutValue <= 86400 && Number.isInteger(tokensValue) && tokensValue >= 1000 && tokensValue <= 1_000_000_000;

  return (
    <div className="space-y-6">
      <PageHeader title="平台设置" description="按领域分组管理全平台参数；折叠只影响显示，不会清除未保存内容。" />

      <section className="space-y-3" aria-label="生成与执行">
        <h2 className="text-sm font-semibold text-muted-foreground">生成与执行</h2>
        <SettingsSection
          id="platform-concurrency"
          title="生成并发数"
          description="同时执行的生成或会话任务数，默认 1。调低不会中断正在执行的任务，只是不再接新任务。"
          summary={`当前并发 ${concurrency}`}
          defaultOpen
        >
          {platform.isLoading && <Skeleton className="h-10 w-56" />}
          {platform.isError && <ErrorState message={errorMessage(platform.error)} onRetry={() => void platform.refetch()} />}
          {settings && (
            <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); if (concurrencyValid && concurrencyValue !== concurrency) updateSettings.mutate({ concurrency: concurrencyValue }); }}>
              <div className="space-y-1.5"><Label htmlFor="platform-concurrency">并发数（当前 {concurrency}）</Label><Input id="platform-concurrency" type="number" min={settings.min} max={settings.max} value={concurrencyDraft || String(concurrency)} onChange={(e) => setConcurrencyDraft(e.target.value)} className="w-28" /></div>
              <Button type="submit" disabled={!concurrencyValid || concurrencyValue === concurrency || updateSettings.isPending}>保存并发数</Button>
            </form>
          )}
        </SettingsSection>

        {settings && (
          <SettingsSection
            id="run-limits"
            title="生成限制"
            description="两项默认都不启用。修改后不需要重启，但已经开始的任务继续使用启动时的规则；费用与轮次安全闸不受此设置影响。"
            summary={`超时${timeoutOn ? "已启用" : "不限"} · Token${tokensOn ? "已启用" : "不限"}`}
          >
            <div className="space-y-5">
              <section className="space-y-3 rounded-lg bg-muted/60 p-3">
                <div className="flex items-center gap-2"><Checkbox id="timeout-enabled" checked={timeoutOn} onCheckedChange={(v) => setTimeoutEnabled(v === true)} /><Label htmlFor="timeout-enabled" className="font-medium">启用生成超时</Label><span className="ml-auto text-xs text-muted-foreground">{timeoutOn ? "已启用" : "不限制"}</span></div>
                <div className="space-y-1.5"><Label htmlFor="timeout-seconds">最长运行时间（秒）</Label><Input id="timeout-seconds" type="number" min={60} max={86400} step={60} disabled={!timeoutOn} value={timeoutDraft || String(settings.runTimeoutSec)} onChange={(e) => setTimeoutDraft(e.target.value)} className="w-40" /></div>
                <p className="text-xs text-muted-foreground">关闭时 Agent 可以持续运行，不会因 15 分钟默认计时器被中止。</p>
              </section>
              <section className="space-y-3 rounded-lg bg-muted/60 p-3">
                <div className="flex items-center gap-2"><Checkbox id="tokens-enabled" checked={tokensOn} onCheckedChange={(v) => setTokensEnabled(v === true)} /><Label htmlFor="tokens-enabled" className="font-medium">启用 Token 上限</Label><span className="ml-auto text-xs text-muted-foreground">{tokensOn ? "已启用" : "不限制"}</span></div>
                <div className="space-y-1.5"><Label htmlFor="max-tokens">单次任务总 Token（输入 + 输出 + 缓存）</Label><Input id="max-tokens" type="number" min={1000} max={1000000000} step={1000} disabled={!tokensOn} value={tokensDraft || String(settings.runMaxTokens)} onChange={(e) => setTokensDraft(e.target.value)} className="w-48" /></div>
                <p className="text-xs text-muted-foreground">关闭时不因 Token 消耗中止任务；仍建议关注模型额度与费用。</p>
              </section>
              <Button type="button" disabled={!limitsValid || updateSettings.isPending} onClick={() => updateSettings.mutate({ runTimeoutEnabled: timeoutOn, runTimeoutSec: timeoutValue, runMaxTokensEnabled: tokensOn, runMaxTokens: tokensValue })}>{updateSettings.isPending ? "保存中…" : "保存生成限制"}</Button>
            </div>
          </SettingsSection>
        )}
      </section>

      <section className="space-y-3" aria-label="依赖与安全">
        <h2 className="text-sm font-semibold text-muted-foreground">依赖与安全</h2>
        <DependencyRepositoriesCard />
        <DependencyMirrorsCard />
        <EgressAllowlistCard />
      </section>

      <section className="space-y-3" aria-label="平台服务">
        <h2 className="text-sm font-semibold text-muted-foreground">平台服务</h2>
        <WeatherServiceCard />
      </section>
    </div>
  );
}
