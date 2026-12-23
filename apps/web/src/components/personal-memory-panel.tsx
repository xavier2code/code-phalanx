import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { EmptyState, ErrorState } from "@/components/empty-state";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch, errorMessage } from "@/lib/api";
import type { PersonalMemory } from "@/lib/types";

type Scope = "private" | "shared";

const SCOPE_LABEL: Record<Scope, string> = { private: "仅自己", shared: "所有项目" };

interface Draft {
  id?: string;
  content: string;
  scope: Scope;
}

/** 个人记忆面板：跨项目的个人偏好，只属于本人。 */
export function PersonalMemoryPanel() {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pendingShare, setPendingShare] = useState<Draft | null>(null);
  const query = useQuery({
    queryKey: ["personal-memory"],
    queryFn: () => apiFetch<{ memory: { enabled: boolean; max: number; memories: PersonalMemory[] } }>("/api/settings/memory"),
  });

  const refresh = () => void qc.invalidateQueries({ queryKey: ["personal-memory"] });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => apiFetch("/api/settings/memory", { method: "PATCH", json: { enabled } }),
    onSuccess: refresh,
    onError: (err) => toast.error(errorMessage(err)),
  });
  const save = useMutation({
    // confirmed=true 只在用户经过「用于所有项目」确认对话框后传入，后端据此放行 shared
    mutationFn: (input: Draft & { confirmed?: boolean }) =>
      apiFetch<{ memory: PersonalMemory }>(
        input.id ? `/api/settings/memory/${input.id}` : "/api/settings/memory",
        {
          method: input.id ? "PATCH" : "POST",
          json: { content: input.content.trim(), scope: input.scope, confirmShared: input.confirmed === true || undefined },
        },
      ),
    onSuccess: () => {
      setDraft(null);
      refresh();
      toast.success("个人记忆已保存，下一次任务生效");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/settings/memory/${id}`, { method: "DELETE" }),
    onSuccess: refresh,
    onError: (err) => toast.error(errorMessage(err)),
  });

  const data = query.data?.memory;
  const memories = data?.memories ?? [];
  const enabled = data?.enabled ?? false;
  const full = !draft?.id && memories.length >= (data?.max ?? 50);

  // 提交入口：设为「所有项目」需要先经过确认对话框，其他情况直接保存
  const submit = (next: Draft) => {
    const existing = memories.find((m) => m.id === next.id);
    const newlyShared = next.scope === "shared" && existing?.scope !== "shared";
    if (newlyShared) setPendingShare(next);
    else save.mutate(next);
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">个人记忆</CardTitle>
          <CardDescription>
            记录你在所有项目里希望 Agent 沿用的个人偏好与习惯，例如回答语言、偏好的技术栈、不喜欢的交互方式。
            只属于你自己，只能由你手动维护，Agent 不会自动写入。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-start gap-2">
            <Checkbox
              id="personal-memory-enabled"
              checked={enabled}
              disabled={toggle.isPending}
              onCheckedChange={(v) => toggle.mutate(v === true)}
              className="mt-0.5"
            />
            <div className="space-y-0.5">
              <Label htmlFor="personal-memory-enabled" className="font-medium">启用个人记忆</Label>
              <p className="text-xs text-muted-foreground">
                {enabled ? "已开启。标注为「仅自己」的条目只在你自己的项目里使用。" : "默认关闭。关闭时不会读取任何个人记忆，Agent 也不会假设你的偏好。"}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">我的记忆（{memories.length}{data ? ` / ${data.max}` : ""}）</CardTitle>
          <CardDescription>
            「仅自己」的条目只在你作为项目所有者的项目中生效；「所有项目」的条目也会用于你参与的其他成员的项目，
            并可能出现在他们可见的运行记录里。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {query.isLoading && <Skeleton className="h-24 w-full" />}
          {query.isError && <ErrorState message={errorMessage(query.error)} onRetry={() => void query.refetch()} />}
          {data && memories.length === 0 && draft === null && (
            <EmptyState className="py-8" title="还没有个人记忆" description={enabled ? "添加一条，让 Agent 在所有项目里记住你的偏好" : "启用个人记忆后即可添加"} />
          )}

          {memories.length > 0 && (
            <ul className="space-y-2">
              {memories.map((memory) => (
                <li key={memory.id} className="space-y-1.5 rounded-lg border border-border/70 bg-muted/20 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={memory.scope === "shared" ? "warning" : "secondary"}>{SCOPE_LABEL[memory.scope]}</Badge>
                    <span className="ml-auto text-[11px] text-muted-foreground">更新于 {new Date(memory.updatedAt).toLocaleDateString("zh-CN")}</span>
                  </div>
                  <p className="whitespace-pre-wrap break-words text-sm">{memory.content}</p>
                  <div className="flex gap-1">
                    <Button type="button" variant="ghost" size="xs" disabled={!enabled} onClick={() => setDraft({ id: memory.id, content: memory.content, scope: memory.scope })}>编辑</Button>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button type="button" variant="ghost" size="xs" disabled={remove.isPending} className="text-destructive hover:bg-destructive/10 hover:text-destructive">
                          删除
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>删除个人记忆</AlertDialogTitle>
                          <AlertDialogDescription>删除后，后续任务不再使用这条偏好。此操作不能恢复。</AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>取消</AlertDialogCancel>
                          <AlertDialogAction variant="destructive" onClick={() => remove.mutate(memory.id)}>删除记忆</AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {draft === null && (
            <Button type="button" variant="outline" size="sm" disabled={!enabled || full} onClick={() => setDraft({ content: "", scope: "private" })}>
              添加记忆
            </Button>
          )}
          {full && draft === null && <p className="text-xs text-muted-foreground">已达上限，请先删除不用的记忆。</p>}

          {draft && (
            <form
              className="space-y-3 rounded-lg border border-border/70 p-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (draft.content.trim()) submit(draft);
              }}
            >
              <Textarea
                value={draft.content}
                onChange={(e) => setDraft({ ...draft, content: e.target.value })}
                rows={3}
                maxLength={2000}
                placeholder="例如：回答和代码注释统一用简体中文；优先使用 Tailwind 而不是内联样式。"
                aria-label="记忆内容"
              />
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2">
                  <label htmlFor="memory-scope" className="text-xs text-muted-foreground">作用范围</label>
                  <Select value={draft.scope} onValueChange={(value) => setDraft({ ...draft, scope: value as Scope })}>
                    <SelectTrigger id="memory-scope" size="sm" className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="private">仅自己</SelectItem>
                      <SelectItem value="shared">所有项目</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <span className="text-[11px] text-muted-foreground">
                  {draft.scope === "shared" ? "会用于你参与的所有项目，团队成员可能在运行记录中看到" : "只在你作为所有者的项目中使用"}
                </span>
              </div>
              <div className="flex gap-2">
                <Button type="submit" size="sm" disabled={save.isPending || !draft.content.trim()}>{save.isPending ? "保存中…" : "保存记忆"}</Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(null)}>取消</Button>
              </div>
            </form>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={pendingShare !== null} onOpenChange={(open) => { if (!open) setPendingShare(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>将这条记忆用于所有项目？</AlertDialogTitle>
            <AlertDialogDescription>
              标注为「所有项目」的记忆会用于你参与的其他成员的项目。Agent 在这些项目里可能把它用在任务中，
              因此团队成员有可能在运行过程、上下文摘要或生成成果里看到这条内容。
              如果它包含不想让同事知道的信息，请改为「仅自己」。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (pendingShare) save.mutate({ ...pendingShare, confirmed: true }); setPendingShare(null); }}>
              确认用于所有项目
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
