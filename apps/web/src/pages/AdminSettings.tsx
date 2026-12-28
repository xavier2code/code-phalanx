import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/empty-state";
import { EgressAllowlistCard } from "@/components/egress-allowlist-card";
import { DependencyWhitelistCard } from "@/components/dependency-whitelist-card";
import { DependencyRepositoriesCard } from "@/components/dependency-repositories-card";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
      <PageHeader title="平台设置" description="管理全平台运行参数。生成超时与 Token 上限默认关闭，只有管理员显式开启后才限制新任务。" />
      <Card>
        <CardHeader><CardTitle className="text-base">生成并发数</CardTitle><CardDescription>同时执行的生成或会话任务数，默认 1。调低不会中断正在执行的任务，只是不再接新任务。</CardDescription></CardHeader>
        <CardContent>
          {platform.isLoading && <Skeleton className="h-10 w-56" />}
          {platform.isError && <ErrorState message={errorMessage(platform.error)} onRetry={() => void platform.refetch()} />}
          {settings && (
            <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); if (concurrencyValid && concurrencyValue !== concurrency) updateSettings.mutate({ concurrency: concurrencyValue }); }}>
              <div className="space-y-1.5"><Label htmlFor="platform-concurrency">并发数（当前 {concurrency}）</Label><Input id="platform-concurrency" type="number" min={settings.min} max={settings.max} value={concurrencyDraft || String(concurrency)} onChange={(e) => setConcurrencyDraft(e.target.value)} className="w-28" /></div>
              <Button type="submit" disabled={!concurrencyValid || concurrencyValue === concurrency || updateSettings.isPending}>保存并发数</Button>
            </form>
          )}
        </CardContent>
      </Card>

      {settings && (
        <Card>
          <CardHeader><CardTitle className="text-base">生成限制</CardTitle><CardDescription>两项默认都不启用。修改后不需要重启，但已经开始的任务继续使用启动时的规则；费用与轮次安全闸不受此设置影响。</CardDescription></CardHeader>
          <CardContent className="space-y-5">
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
          </CardContent>
        </Card>
      )}
      <DependencyRepositoriesCard />
      <details className="rounded-xl border border-border/70 bg-card p-4">
        <summary className="cursor-pointer text-sm font-medium">包级例外规则（可选）</summary>
        <div className="mt-4"><DependencyWhitelistCard /></div>
      </details>
      <EgressAllowlistCard />
      <WeatherServiceCard />
    </div>
  );
}
