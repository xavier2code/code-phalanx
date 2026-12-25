import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/empty-state";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch, errorMessage } from "@/lib/api";
import type { ProjectMemory, ProjectMemorySuggestion } from "@/lib/types";

interface Props { projectId: string; canEdit: boolean; archived: boolean; onClose: () => void }

function SuggestionRow({ suggestion, canEdit, onAccept, onReject, pending }: {
  suggestion: ProjectMemorySuggestion;
  canEdit: boolean;
  onAccept: (id: string, content: string) => void;
  onReject: (id: string) => void;
  pending: boolean;
}) {
  const [content, setContent] = useState(suggestion.content);
  return (
    <li className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3">
      <div className="flex items-center gap-2"><Badge variant="outline">Agent 建议</Badge><span className="text-xs text-muted-foreground">{new Date(suggestion.createdAt).toLocaleString("zh-CN")}</span></div>
      <Textarea value={content} onChange={(e) => setContent(e.target.value)} readOnly={!canEdit} rows={2} maxLength={2000} className="bg-muted/60 text-xs" />
      {suggestion.reason && <p className="text-xs text-muted-foreground">理由：{suggestion.reason}</p>}
      {canEdit && <div className="flex gap-1.5"><Button type="button" size="xs" disabled={pending || !content.trim()} onClick={() => onAccept(suggestion.id, content.trim())}>采纳</Button><Button type="button" variant="ghost" size="xs" disabled={pending} onClick={() => onReject(suggestion.id)}>拒绝</Button></div>}
    </li>
  );
}

/** 项目长期记忆弹窗：团队确认后才生效；Agent 建议与正式记忆分开展示。 */
export function ProjectMemoryDialog({ projectId, canEdit, archived, onClose }: Props) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [content, setContent] = useState("");
  const query = useQuery({
    queryKey: ["memory", projectId],
    queryFn: () => apiFetch<{ memory: { enabled: boolean; memories: ProjectMemory[]; suggestions: ProjectMemorySuggestion[] } }>(`/api/projects/${projectId}/memory`),
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["memory", projectId] });
    void qc.invalidateQueries({ queryKey: ["project", projectId] });
  };
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => apiFetch(`/api/projects/${projectId}/memory`, { method: "PATCH", json: { enabled } }),
    onSuccess: refresh, onError: (e) => toast.error(errorMessage(e)),
  });
  const save = useMutation({
    mutationFn: () => apiFetch(editing && editing !== "new" ? `/api/projects/${projectId}/memory/${editing}` : `/api/projects/${projectId}/memory`, {
      method: editing && editing !== "new" ? "PATCH" : "POST", json: { content: content.trim() },
    }),
    onSuccess: () => { setEditing(null); setContent(""); refresh(); toast.success("项目记忆已保存"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/projects/${projectId}/memory/${id}`, { method: "DELETE" }),
    onSuccess: refresh, onError: (e) => toast.error(errorMessage(e)),
  });
  const accept = useMutation({
    mutationFn: ({ id, content }: { id: string; content: string }) => apiFetch(`/api/projects/${projectId}/memory/suggestions/${id}/accept`, { method: "POST", json: { content } }),
    onSuccess: () => { refresh(); toast.success("建议已采纳为项目记忆"); }, onError: (e) => toast.error(errorMessage(e)),
  });
  const reject = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/projects/${projectId}/memory/suggestions/${id}/reject`, { method: "POST", json: {} }),
    onSuccess: refresh, onError: (e) => toast.error(errorMessage(e)),
  });

  const data = query.data?.memory;
  const memories = data?.memories ?? [];
  const pendingSuggestions = (data?.suggestions ?? []).filter((s) => s.status === "pending");
  const canManage = canEdit && !archived;
  const editable = canManage && (data?.enabled ?? true);
  const busy = accept.isPending || reject.isPending;
  const startEdit = (memory?: ProjectMemory) => { setEditing(memory?.id ?? "new"); setContent(memory?.content ?? ""); };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>项目记忆</DialogTitle>
          <DialogDescription>团队共享 · 下一次任务生效；Agent 建议需要成员采纳后才会写入正式记忆。</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/60 px-3 py-2">
            <Checkbox id={`memory-enabled-${projectId}`} checked={data?.enabled ?? true} disabled={!canManage || toggle.isPending} onCheckedChange={(v) => toggle.mutate(v === true)} />
            <label htmlFor={`memory-enabled-${projectId}`} className="text-xs font-medium">启用项目记忆</label>
            <span className="text-xs text-muted-foreground">{data?.enabled ? "读取已确认记忆并接收建议" : "不读取，也不更新"}</span>
            {data && (
              <span className="ml-auto flex flex-wrap items-center gap-1.5">
                <Badge variant="outline">{memories.length} 条已确认</Badge>
                {!data.enabled && <Badge variant="secondary">已关闭</Badge>}
                {pendingSuggestions.length > 0 && <Badge variant="warning">{pendingSuggestions.length} 条待确认</Badge>}
              </span>
            )}
          </div>
          {query.isLoading && <p className="text-xs text-muted-foreground">加载记忆…</p>}
          {query.isError && <ErrorState className="py-4" message={errorMessage(query.error)} onRetry={() => void query.refetch()} />}
          {data && (
            <>
              {memories.length === 0 && <p className="text-xs text-muted-foreground">暂无长期记忆。可手动添加，或采纳 Agent 提出的建议。</p>}
              {memories.length > 0 && (
                <ul className="max-h-64 space-y-1.5 overflow-y-auto">
                  {memories.map((memory) => (
                    <li key={memory.id} className="rounded-lg bg-muted/60 p-3">
                      <div className="flex items-center gap-2"><Badge variant="outline">{memory.source === "agent" ? "Agent 建议" : "手动添加"}</Badge><span className="ml-auto text-xs text-muted-foreground">{new Date(memory.updatedAt).toLocaleDateString("zh-CN")}</span></div>
                      <p className="mt-1 whitespace-pre-wrap break-words text-xs">{memory.content}</p>
                      {editable && <div className="mt-1 flex gap-1"><Button type="button" variant="ghost" size="xs" onClick={() => startEdit(memory)}>编辑</Button><AlertDialog><AlertDialogTrigger asChild><Button type="button" variant="ghost" size="xs" className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive">删除</Button></AlertDialogTrigger><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>删除项目记忆</AlertDialogTitle><AlertDialogDescription>删除后后续任务不再读取这条记忆，历史运行不受影响。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => remove.mutate(memory.id)}>删除记忆</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog></div>}
                    </li>
                  ))}
                </ul>
              )}
              {editable && (
                <div className="space-y-2">
                  {editing ? (
                    <><Textarea value={content} onChange={(e) => setContent(e.target.value)} rows={3} maxLength={2000} placeholder="例如：所有业务日期统一使用北京时间；不要改动现有权限模型。" className="text-xs" /><div className="flex gap-1.5"><Button type="button" size="xs" disabled={save.isPending || !content.trim()} onClick={() => save.mutate()}>保存记忆</Button><Button type="button" variant="ghost" size="xs" onClick={() => setEditing(null)}>取消</Button></div></>
                  ) : <Button type="button" variant="outline" size="xs" onClick={() => startEdit()}>添加记忆</Button>}
                </div>
              )}
              {pendingSuggestions.length > 0 && (
                <section className="space-y-2"><h4 className="text-xs font-medium">待确认建议（{pendingSuggestions.length}）</h4><ul className="space-y-2">{pendingSuggestions.map((s) => <SuggestionRow key={s.id} suggestion={s} canEdit={editable && data.enabled} onAccept={(id, value) => accept.mutate({ id, content: value })} onReject={(id) => reject.mutate(id)} pending={busy} />)}</ul></section>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
