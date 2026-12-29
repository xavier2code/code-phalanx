import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { SettingsSection } from "@/components/settings-section";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { normalizeEgressHost } from "@phalanx/shared";
import { apiFetch, errorMessage } from "@/lib/api";

interface EgressState {
  enabled: boolean;
  customHosts: string[];
  builtinHosts: string[];
  effectiveHosts: string[];
  ipCount: number;
  syncedAt: string | null;
  lastError: string | null;
}

/** 出站白名单：默认关闭 = 不限制；开启后只允许访问白名单域名的 443 端口。 */
export function EgressAllowlistCard() {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const state = useQuery({
    queryKey: ["egress"],
    queryFn: () => apiFetch<{ egress: EgressState }>("/api/settings/egress"),
    // 同步由 worker 异步完成，保存后轮询直到生效
    refetchInterval: (q) => (q.state.data?.egress.syncedAt === null ? 2000 : false),
  });
  const save = useMutation({
    mutationFn: (payload: { enabled?: boolean; hosts?: string[] }) =>
      apiFetch<{ egress: { enabled: boolean; customHosts: string[] } }>("/api/admin/settings/egress", { method: "PATCH", json: payload }),
    onSuccess: () => {
      setDraft(null);
      setEnabled(null);
      void qc.invalidateQueries({ queryKey: ["egress"] });
      toast.success("出站白名单设置已保存，正在应用到容器网络");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const data = state.data?.egress;
  useEffect(() => {
    if (data && draft === null) setDraft(data.customHosts.join("\n"));
  }, [data, draft]);

  const draftHosts = (draft ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
  const invalid = draftHosts.filter((raw) => normalizeEgressHost(raw) === null);
  const current = data?.customHosts ?? [];
  const hostsChanged = draftHosts.length !== current.length || draftHosts.some((h) => !current.includes(normalizeEgressHost(h)?.host ?? h));
  const enabledNow = enabled ?? data?.enabled ?? false;
  const enabledChanged = enabled !== null && data !== undefined && enabled !== data.enabled;
  const canSave = data !== undefined && invalid.length === 0 && (hostsChanged || enabledChanged);

  return (
    <SettingsSection
      id="egress"
      title="出站网络白名单"
      description="默认关闭，Agent 容器可以访问任意外网。开启后只允许访问下方域名的 443 端口，其余出站一律拒绝；模型供应商、GitHub、npm / pypi 与自定义模型服务地址会自动包含。"
      summary={data ? (invalid.length > 0 ? "有未保存的格式错误" : canSave ? "有未保存修改" : `${data.enabled ? "已启用" : "未启用"} · ${data.customHosts.length} 条自定义域名`) : "加载中…"}
    >
      <div className="space-y-5">
        {state.isLoading && <Skeleton className="h-40 w-full" />}
        {state.isError && <ErrorState message={errorMessage(state.error)} onRetry={() => void state.refetch()} />}
        {data && (
          <>
            <div className="flex items-center gap-2">
              <Checkbox id="egress-enabled" checked={enabledNow} disabled={save.isPending} onCheckedChange={(v) => setEnabled(v === true)} />
              <Label htmlFor="egress-enabled" className="font-medium">启用出站白名单</Label>
              <span className="ml-auto text-xs text-muted-foreground">{enabledNow ? "仅白名单可访问" : "不限制"}</span>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="egress-hosts">额外允许的域名（每行一个）</Label>
              <Textarea id="egress-hosts" rows={4} value={draft ?? ""} onChange={(e) => setDraft(e.target.value)} placeholder={"内网模型服务或私有仓库，例如：\nmodels.internal.example.com\n10.0.0.0/8"} className="font-mono text-xs" />
              <p className="text-xs text-muted-foreground">只填主机名或 IPv4 / 网段，不要带协议、端口或路径。</p>
              {invalid.length > 0 && <p role="alert" className="text-xs text-destructive">格式无效：{invalid.join("、")}</p>}
            </div>
            <Button type="button" disabled={!canSave || save.isPending} onClick={() => save.mutate({ ...(enabledChanged ? { enabled: enabledNow } : {}), ...(hostsChanged ? { hosts: draftHosts } : {}) })}>
              {save.isPending ? "保存中…" : "保存白名单设置"}
            </Button>

            <section className="space-y-2 rounded-lg bg-muted/60 p-3 text-xs">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
                <span>当前状态：{data.syncedAt === null ? "等待应用" : data.enabled ? `已生效，${data.ipCount} 个 IP` : "未启用"}</span>
                {data.syncedAt && <span>最近同步 {new Date(data.syncedAt).toLocaleTimeString("zh-CN")}</span>}
              </div>
              {data.lastError && <p className="break-words text-warning-strong">部分域名解析失败，已保留上一次的规则：{data.lastError}</p>}
              {data.enabled && (
                <details>
                  <summary className="cursor-pointer text-muted-foreground">查看当前生效的 {data.effectiveHosts.length} 个域名</summary>
                  <ul className="mt-2 max-h-48 space-y-0.5 overflow-y-auto font-mono">
                    {data.effectiveHosts.map((host) => (
                      <li key={host} className={data.builtinHosts.includes(host) ? "text-muted-foreground" : ""}>{host}</li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
          </>
        )}
      </div>
    </SettingsSection>
  );
}
