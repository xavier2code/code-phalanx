import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ReasonTip } from "@/components/reason-tip";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState } from "@/components/empty-state";
import { apiFetch, errorMessage } from "@/lib/api";
import type { SessionOperation, SessionStats } from "@/lib/types";

const fmtNum = (n: number) => n >= 10000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : n.toLocaleString("zh-CN");
const fmtTime = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleString("zh-CN") : "—";

interface SessionDialogProps {
  conversationId: string;
  canEdit: boolean;
  archived: boolean;
  hasActiveRun: boolean;
  hasCredential: boolean;
  onClose: () => void;
}

export function SessionDialog({ conversationId, canEdit, archived, hasActiveRun, hasCredential, onClose }: SessionDialogProps) {
  const qc = useQueryClient();
  const [instructions, setInstructions] = useState("");
  const session = useQuery({
    queryKey: ["session", conversationId],
    queryFn: () => apiFetch<{ session: { stats: SessionStats | null; statsUpdatedAt: string | null; operations: SessionOperation[] } }>(`/api/conversations/${conversationId}/session`),
    refetchInterval: (q) => q.state.data?.session.operations.some((o) => o.status === "queued" || o.status === "running") ? 2000 : false,
  });
  const statsUpdatedAt = session.data?.session.statsUpdatedAt;
  useEffect(() => {
    if (statsUpdatedAt) void qc.invalidateQueries({ queryKey: ["conversations"] });
  }, [qc, statsUpdatedAt]);

  const compact = useMutation({
    mutationFn: () => apiFetch(`/api/conversations/${conversationId}/session/compact`, { method: "POST", json: { customInstructions: instructions.trim() || undefined } }),
    onSuccess: () => {
      setInstructions("");
      void qc.invalidateQueries({ queryKey: ["session", conversationId] });
      toast.success("已加入会话整理队列");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const reset = useMutation({
    mutationFn: () => apiFetch(`/api/conversations/${conversationId}/session/reset`, { method: "POST", json: {} }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["session", conversationId] });
      toast.success("已加入会话重置队列");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const data = session.data?.session;
  const stats = data?.stats;
  const operations = data?.operations ?? [];
  const active = operations.find((o) => o.status === "queued" || o.status === "running");
  const disabledReason = hasActiveRun
    ? "生成任务进行中，结束后才能管理会话"
    : archived
      ? "项目已归档，恢复后才能管理会话"
      : !hasCredential
        ? "请先在「设置 → 模型与 Key」里配置默认 Key"
        : active
          ? "已有一项会话操作正在进行"
          : undefined;
  const context = stats?.contextUsage;
  const percent = context?.percent == null ? null : Math.min(100, Math.max(0, context.percent));

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>会话与上下文</DialogTitle>
          <DialogDescription>同一会话通过连续运行迭代。整理会把早期对话总结成摘要；重置只清空当前会话上下文，不影响项目文件和运行记录。</DialogDescription>
        </DialogHeader>

        {session.isLoading && <Skeleton className="h-44 w-full" />}
        {session.isError && <ErrorState message={errorMessage(session.error)} onRetry={() => void session.refetch()} />}
        {data && (
          <div className="space-y-4">
            <section className="space-y-3 rounded-lg border border-border/70 p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-medium">当前上下文</h3>
                {stats?.contextEstimated && <Badge variant="outline">估算</Badge>}
              </div>
              {stats ? (
                <>
                  {context ? (
                    <div className="space-y-1.5">
                      <div className="flex items-end justify-between gap-2 text-sm">
                        <span>{context.tokens == null ? "等待下一次模型响应后更新" : `${fmtNum(context.tokens)} / ${fmtNum(context.contextWindow ?? 0)} tokens`}</span>
                        <span className="font-medium tabular-nums">{percent == null ? "—" : `${percent.toFixed(1)}%`}</span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-muted"><div className={`h-full rounded-full ${percent != null && percent >= 85 ? "bg-destructive" : "bg-primary"}`} style={{ width: `${percent ?? 0}%` }} /></div>
                      {stats.contextEstimated && <p className="text-xs text-muted-foreground">刚整理后会使用估算值，下一次生成后更新为模型实际用量。</p>}
                    </div>
                  ) : <p className="text-sm text-muted-foreground">当前模型未提供上下文窗口信息。</p>}
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-lg bg-muted/40 p-2"><p className="text-lg font-semibold tabular-nums">{stats.totalMessages}</p><p className="text-xs text-muted-foreground">消息</p></div>
                    <div className="rounded-lg bg-muted/40 p-2"><p className="text-lg font-semibold tabular-nums">{fmtNum(stats.tokens.total)}</p><p className="text-xs text-muted-foreground">累计 tokens</p></div>
                    <div className="rounded-lg bg-muted/40 p-2"><p className="text-lg font-semibold tabular-nums">${stats.cost.toFixed(4)}</p><p className="text-xs text-muted-foreground">会话累计费用</p></div>
                  </div>
                  {stats.lastCompaction && <p className="text-xs text-muted-foreground">最近整理：约 {fmtNum(stats.lastCompaction.tokensBefore)} → {fmtNum(stats.lastCompaction.estimatedTokensAfter)} tokens</p>}
                  <p className="text-xs text-muted-foreground">统计更新于 {fmtTime(data.statsUpdatedAt)}</p>
                </>
              ) : <p className="text-sm text-muted-foreground">完成一次生成后，这里会显示上下文占用与累计用量。</p>}
            </section>

            {active && (
              <div className="rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm">
                {active.kind === "compact" ? "正在整理会话" : "正在重置会话"} · {active.status === "queued" ? "等待执行" : "执行中"}
              </div>
            )}

            {canEdit && (
              <section className="space-y-3 rounded-lg border border-border/70 p-4">
                <div className="space-y-1.5">
                  <Label htmlFor="compact-instructions">整理重点（可选）</Label>
                  <Textarea id="compact-instructions" rows={2} maxLength={500} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="例如：保留页面结构、品牌要求和最近确认的修改意见" />
                </div>
                <div className="flex flex-wrap gap-2">
                  <ReasonTip reason={disabledReason ?? (!stats?.totalMessages ? "当前会话还没有可整理的历史" : undefined)}>
                    <Button type="button" variant="outline" size="sm" disabled={Boolean(disabledReason) || !stats?.totalMessages || compact.isPending} onClick={() => compact.mutate()}>{compact.isPending ? "提交中…" : "整理历史上下文"}</Button>
                  </ReasonTip>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <span><ReasonTip reason={disabledReason}><Button type="button" variant="outline" size="sm" disabled={Boolean(disabledReason)} className="text-destructive hover:bg-destructive/10 hover:text-destructive">重置对话</Button></ReasonTip></span>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader><AlertDialogTitle>重置当前会话</AlertDialogTitle><AlertDialogDescription>重置后，下一次生成不会记得当前会话之前的对话、修改意见或材料讨论。项目文件和运行记录不受影响；其他会话也不受影响。确定重置吗？</AlertDialogDescription></AlertDialogHeader>
                      <AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => reset.mutate()}>重置对话</AlertDialogAction></AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
                <p className="text-xs text-muted-foreground">整理会调用你的默认模型生成摘要，会产生少量 token 与费用；两者都不会改动项目文件。</p>
              </section>
            )}

            {operations.length > 0 && (
              <section className="space-y-2">
                <h3 className="text-sm font-medium">最近操作</h3>
                <ul className="space-y-1.5">
                  {operations.slice(0, 5).map((o) => (
                    <li key={o.id} className="rounded-lg bg-muted/30 px-3 py-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2"><span>{o.kind === "compact" ? "整理上下文" : "重置对话"}</span><Badge variant={o.status === "succeeded" ? "success" : o.status === "failed" ? "destructive" : "secondary"}>{o.status === "succeeded" ? "完成" : o.status === "failed" ? "失败" : o.status === "queued" ? "排队中" : "执行中"}</Badge><span className="ml-auto text-muted-foreground">{fmtTime(o.createdAt)}</span></div>
                      {o.error && <p className="mt-1 break-words text-destructive">{o.error}</p>}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
