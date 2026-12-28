import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import { useEffect, useState, type FormEvent } from "react";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { TextSwap, PendingLabel } from "@/components/ui/text-swap";
import { apiFetch, errorMessage } from "@/lib/api";
import { useCopyFeedback } from "@/hooks/use-copy-feedback";
import type { ProjectShare, ShareVisitDay } from "@/lib/types";

function fmtDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
}

function ShareQr({ url }: { url: string }) {
  const [dataUrl, setDataUrl] = useState("");
  useEffect(() => {
    let live = true;
    void QRCode.toDataURL(url, { width: 176, margin: 1, errorCorrectionLevel: "M" })
      .then((value) => {
        if (live) setDataUrl(value);
      })
      .catch(() => {
        if (live) setDataUrl("");
      });
    return () => {
      live = false;
    };
  }, [url]);
  return dataUrl ? (
    <img src={dataUrl} alt="分享链接二维码" className="size-44 rounded-lg border border-border/70 bg-white p-2" />
  ) : (
    <Skeleton className="size-44" />
  );
}

function VisitDetails({ projectId, shareId }: { projectId: string; shareId: string }) {
  const visits = useQuery({
    queryKey: ["share-visits", projectId, shareId],
    queryFn: () =>
      apiFetch<{ visits: ShareVisitDay[] }>(`/api/projects/${projectId}/shares/${shareId}/visits?days=30`),
  });
  if (visits.isLoading) return <Skeleton className="h-10 w-full" />;
  if (visits.isError) return <p className="text-xs text-destructive">{errorMessage(visits.error)}</p>;
  const rows = visits.data?.visits ?? [];
  if (rows.length === 0) return <p className="text-xs text-muted-foreground">还没有访问记录</p>;
  const max = Math.max(...rows.map((r) => r.visits), 1);
  return (
    <section className="space-y-1.5 rounded-lg bg-muted/60 p-3" aria-label="近 30 天访问统计">
      {rows.map((r) => (
        <div key={r.day} className="flex items-center gap-2 text-xs">
          <span className="w-20 shrink-0 tabular-nums text-muted-foreground">{r.day.slice(5)}</span>
          <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-primary" style={{ width: `${(r.visits / max) * 100}%` }} />
          </div>
          <span className="w-8 text-right tabular-nums">{r.visits}</span>
        </div>
      ))}
    </section>
  );
}

interface ShareRowProps {
  share: ProjectShare;
  projectId: string;
  canEdit: boolean;
  onRevoke: (id: string) => void;
  revoking: boolean;
  copied: boolean;
  onCopy: () => void;
}

function ShareRow({ share, projectId, canEdit, onRevoke, revoking, copied, onCopy }: ShareRowProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const active = share.status === "active";
  return (
    <li className="space-y-2 rounded-lg bg-muted/60 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">项目预览</span>
        <Badge variant={active ? "success" : share.status === "expired" ? "warning" : "secondary"}>
          {active ? "有效" : share.status === "expired" ? "已过期" : "已撤销"}
        </Badge>
        {share.hasPassword && <Badge variant="outline">有密码</Badge>}
        <span className="ml-auto text-xs text-muted-foreground">访问 {share.visitCount} 次</span>
      </div>
      <div className="flex min-w-0 items-center gap-2">
        <Input readOnly value={share.url} className="h-8 min-w-0 flex-1 font-mono text-xs" onFocus={(e) => e.target.select()} />
        <Button type="button" variant="outline" size="xs" onClick={onCopy}><TextSwap stateKey={copied ? "copied" : "idle"}>{copied ? "已复制" : "复制"}</TextSwap></Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {active ? `${fmtDate(share.expiresAt)} 到期` : `创建于 ${fmtDate(share.createdAt)}`}
        {share.lastVisitedAt ? ` · 最近访问 ${fmtDate(share.lastVisitedAt)}` : " · 还没有人打开"}
      </p>
      <div className="flex flex-wrap gap-1.5">
        <Button type="button" variant="ghost" size="xs" onClick={() => setQrOpen((v) => !v)} aria-expanded={qrOpen}>
          {qrOpen ? "收起二维码" : "二维码"}
        </Button>
        <Button type="button" variant="ghost" size="xs" onClick={() => setDetailsOpen((v) => !v)} aria-expanded={detailsOpen}>
          {detailsOpen ? "收起统计" : "按天统计"}
        </Button>
        {active && (
          <Button asChild variant="ghost" size="xs"><a href={share.url} target="_blank" rel="noreferrer">打开</a></Button>
        )}
        {canEdit && active && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button type="button" variant="ghost" size="xs" disabled={revoking} className="text-destructive hover:bg-destructive/10 hover:text-destructive">撤销</Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>撤销分享链接</AlertDialogTitle>
                <AlertDialogDescription>撤销后链接立即失效，已经打开的人也无法继续访问。此操作不能恢复。</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>取消</AlertDialogCancel>
                <AlertDialogAction variant="destructive" onClick={() => onRevoke(share.id)}>撤销链接</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </div>
      {qrOpen && <ShareQr url={share.url} />}
      {detailsOpen && <VisitDetails projectId={projectId} shareId={share.id} />}
    </li>
  );
}

interface ShareDialogProps {
  projectId: string;
  hasPreview: boolean;
  canEdit: boolean;
  archived: boolean;
  onClose: () => void;
}

export function ShareDialog({ projectId, hasPreview, canEdit, archived, onClose }: ShareDialogProps) {
  const { copiedKey, copy } = useCopyFeedback();
  const copyShare = async (url: string, key: string) => {
    if (await copy(url, key)) toast.success("链接已复制");
    else toast.error("复制失败，请选中链接手动复制");
  };
  const qc = useQueryClient();
  const [expiresInDays, setExpiresInDays] = useState("7");
  const [password, setPassword] = useState("");
  const [created, setCreated] = useState<ProjectShare | null>(null);

  const shares = useQuery({
    queryKey: ["shares", projectId],
    queryFn: () => apiFetch<{ shares: ProjectShare[] }>(`/api/projects/${projectId}/shares`),
  });
  const create = useMutation({
    mutationFn: () =>
      apiFetch<{ share: ProjectShare }>(`/api/projects/${projectId}/shares`, {
        method: "POST",
        json: { expiresInDays: Number(expiresInDays), password: password || undefined },
      }),
    onSuccess: ({ share }) => {
      setCreated(share);
      setPassword("");
      void qc.invalidateQueries({ queryKey: ["shares", projectId] });
      toast.success("分享链接已创建");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const revoke = useMutation({
    mutationFn: (shareId: string) => apiFetch(`/api/projects/${projectId}/shares/${shareId}/revoke`, { method: "POST", json: {} }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["shares", projectId] });
      toast.success("分享链接已撤销");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!hasPreview || create.isPending) return;
    create.mutate();
  };
  const list = shares.data?.shares ?? [];

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>分享成果</DialogTitle>
          <DialogDescription>生成一个可设密码与有效期的链接；撤销后立即失效。访问统计只记录次数与日期，不记录访客身份。</DialogDescription>
        </DialogHeader>

        {canEdit && !archived && hasPreview && (
          <form onSubmit={submit} className="space-y-3 rounded-lg bg-muted/60 p-3">
            <div className="space-y-1.5">
              <Label>分享当前项目预览 · 有效期</Label>
              <Select value={expiresInDays} onValueChange={setExpiresInDays}>
                <SelectTrigger aria-label="分享有效期"><SelectValue /></SelectTrigger>
                <SelectContent>{[1, 7, 30, 90].map((d) => <SelectItem key={d} value={String(d)}>{d} 天</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="share-password">访问密码（可选）</Label>
              <div className="flex gap-2">
                <Input id="share-password" value={password} onChange={(e) => setPassword(e.target.value.replace(/\D/g, "").slice(0, 8))} inputMode="numeric" pattern="[0-9]{4,8}" placeholder="4~8 位数字" className="w-40" />
                <Button type="submit" disabled={!hasPreview || create.isPending || (password.length > 0 && password.length < 4)}>
                  <PendingLabel pending={create.isPending} idle="创建链接" pendingText="创建中…" />
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">密码请另外发给客户；连续输错 5 次会锁定 10 分钟。</p>
            </div>
          </form>
        )}

        {created && (
          <div className="flex flex-col gap-3 rounded-lg border border-primary/30 bg-primary/5 p-3 sm:flex-row sm:items-center">
            <ShareQr url={created.url} />
            <div className="min-w-0 flex-1 space-y-2">
              <p className="text-sm font-medium">链接已就绪，可发给客户或让对方扫码</p>
              <Input readOnly value={created.url} className="font-mono text-xs" onFocus={(e) => e.target.select()} />
              <Button type="button" size="sm" onClick={() => void copyShare(created.url, "created")}><TextSwap stateKey={copiedKey === "created" ? "copied" : "idle"}>{copiedKey === "created" ? "已复制" : "复制链接"}</TextSwap></Button>
            </div>
          </div>
        )}

        <section className="space-y-2">
          <h3 className="text-sm font-medium">分享记录（{list.length}）</h3>
          {shares.isLoading && <Skeleton className="h-28 w-full" />}
          {shares.isError && <ErrorState message={errorMessage(shares.error)} onRetry={() => void shares.refetch()} />}
          {shares.data && list.length === 0 && <EmptyState className="py-8" title="还没有分享链接" description="设置有效期，为当前项目预览创建第一条链接" />}
          {list.length > 0 && (
            <ul className="space-y-2">{list.map((s) => <ShareRow key={s.id} share={s} projectId={projectId} canEdit={canEdit} copied={copiedKey === s.id} onCopy={() => void copyShare(s.url, s.id)} onRevoke={(id) => revoke.mutate(id)} revoking={revoke.isPending} />)}</ul>
          )}
        </section>
      </DialogContent>
    </Dialog>
  );
}
