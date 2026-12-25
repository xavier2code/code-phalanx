import type { DependencyWhitelistEntry } from "@phalanx/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Search, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch, errorMessage } from "@/lib/api";

export function DependencyWhitelistCard() {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [name, setName] = useState("");
  const [version, setVersion] = useState("");
  const [note, setNote] = useState("");
  const list = useQuery({
    queryKey: ["dependency-whitelist", q],
    queryFn: () => apiFetch<{ entries: DependencyWhitelistEntry[] }>(`/api/admin/dependency-whitelist?q=${encodeURIComponent(q)}`),
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["dependency-whitelist"] });
  const add = useMutation({
    mutationFn: () => apiFetch("/api/admin/dependency-whitelist", { method: "POST", json: { name, version, note: note || undefined } }),
    onSuccess: () => {
      setName(""); setVersion(""); setNote("");
      refresh();
      toast.success("已加入精确版本白名单");
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const toggle = useMutation({
    mutationFn: (entry: DependencyWhitelistEntry) => apiFetch(`/api/admin/dependency-whitelist/${entry.id}`, {
      method: "PATCH", json: { enabled: !entry.enabled },
    }),
    onSuccess: refresh,
    onError: (error) => toast.error(errorMessage(error)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/admin/dependency-whitelist/${id}`, { method: "DELETE" }),
    onSuccess: () => { refresh(); toast.success("白名单条目已删除"); },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() && version.trim()) add.mutate();
  };
  const entries = list.data?.entries ?? [];
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">依赖下载白名单</CardTitle>
        <CardDescription>系统级共享，按“包名 + 精确版本”匹配。初始为空；命中的 Agent 依赖申请可自动进入隔离安装。</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <form onSubmit={submit} className="grid items-end gap-3 lg:grid-cols-[1fr_180px_1fr_auto]">
          <div className="space-y-1.5"><Label htmlFor="dependency-name">包名</Label><Input id="dependency-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="lodash-es 或 @scope/pkg" /></div>
          <div className="space-y-1.5"><Label htmlFor="dependency-version">精确版本</Label><Input id="dependency-version" value={version} onChange={(e) => setVersion(e.target.value)} placeholder="4.17.21" /></div>
          <div className="space-y-1.5"><Label htmlFor="dependency-note">说明（可选）</Label><Input id="dependency-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="允许的业务用途" /></div>
          <Button type="submit" disabled={add.isPending || !name.trim() || !version.trim()}><Plus />添加</Button>
        </form>
        <div className="relative">
          <Search className="absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} className="pl-8" placeholder="搜索包名或版本" aria-label="搜索依赖白名单" />
        </div>
        {list.isLoading && <Skeleton className="h-28 w-full" />}
        {list.isError && <ErrorState message={errorMessage(list.error)} onRetry={() => void list.refetch()} />}
        {list.data && entries.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">{q ? "没有匹配条目" : "白名单为空，所有新增依赖都需要人工处理"}</p>}
        {entries.length > 0 && (
          <ul className="space-y-2">
            {entries.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 p-3">
                <code className="text-sm font-medium">{entry.name}@{entry.version}</code>
                <Badge variant={entry.enabled ? "success" : "outline"}>{entry.enabled ? "已启用" : "已停用"}</Badge>
                {entry.note && <span className="text-xs break-words text-muted-foreground">{entry.note}</span>}
                <div className="ml-auto flex gap-1">
                  <Button type="button" variant="ghost" size="xs" disabled={toggle.isPending} onClick={() => toggle.mutate(entry)}>{entry.enabled ? "停用" : "恢复"}</Button>
                  <Button type="button" variant="ghost" size="icon-xs" className="text-destructive" disabled={remove.isPending} onClick={() => remove.mutate(entry.id)} aria-label={`删除 ${entry.name}@${entry.version}`}><Trash2 /></Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
