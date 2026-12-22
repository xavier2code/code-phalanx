import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";

/** 平台级运行配置；与成员、邀请和只读用量统计分开。 */
export default function AdminSettings() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [draft, setDraft] = useState("");
  const platform = useQuery({
    queryKey: ["platform-settings"],
    queryFn: () => apiFetch<{ settings: { concurrency: number; min: number; max: number } }>("/api/settings/platform"),
    enabled: user.role === "admin",
  });
  const save = useMutation({
    mutationFn: (concurrency: number) => apiFetch<{ settings: { concurrency: number } }>("/api/admin/settings", { method: "PATCH", json: { concurrency } }),
    onSuccess: ({ settings }) => {
      qc.setQueryData<{ settings: { concurrency: number; min: number; max: number } }>(["platform-settings"], (old) => old ? { settings: { ...old.settings, concurrency: settings.concurrency } } : old);
      setDraft("");
      void qc.invalidateQueries({ queryKey: ["active-runs"] });
      toast.success(`并发数已设为 ${settings.concurrency}，下一个调度周期生效`);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (user.role !== "admin") {
    return <Card><ErrorState title="需要管理员权限" message="只有管理员可以修改平台设置。" /></Card>;
  }
  const settings = platform.data?.settings;
  const current = settings?.concurrency ?? 1;
  const min = settings?.min ?? 1;
  const max = settings?.max ?? 8;
  const value = Number(draft);
  const valid = draft !== "" && Number.isInteger(value) && value >= min && value <= max;

  return (
    <div className="space-y-5">
      <PageHeader title="平台设置" description="管理影响全平台运行的参数。此处修改不需要重启服务，与用量统计分开。" />
      <Card className="max-w-2xl">
        <CardHeader>
          <CardTitle className="text-base">生成并发数</CardTitle>
          <CardDescription>同时执行的生成或会话任务数，默认 1。每个任务占用一个 runner 容器；调高前确认服务器 CPU 与内存足够。调低不会中断正在执行的任务，只是不再接新任务。</CardDescription>
        </CardHeader>
        <CardContent>
          {platform.isLoading && <Skeleton className="h-10 w-56" />}
          {platform.isError && <ErrorState message={errorMessage(platform.error)} onRetry={() => void platform.refetch()} />}
          {settings && (
            <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); if (valid && value !== current) save.mutate(value); }}>
              <div className="space-y-1.5">
                <Label htmlFor="platform-concurrency">并发数（当前 {current}）</Label>
                <Input id="platform-concurrency" type="number" min={min} max={max} step={1} value={draft || String(current)} onChange={(e) => setDraft(e.target.value)} className="w-28" />
              </div>
              <Button type="submit" disabled={!valid || value === current || save.isPending}>{save.isPending ? "保存中…" : "保存设置"}</Button>
              <p className="w-full text-xs text-muted-foreground">允许范围 {min}–{max}；保存后 worker 在下一个调度周期读取，排队提示中的预计等待时间也会随之更新。</p>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
