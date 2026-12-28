import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ErrorState, TableEmptyRow } from "@/components/empty-state";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PendingLabel, TextSwap } from "@/components/ui/text-swap";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowsSkeleton } from "@/components/ui/table";
import { apiFetch, errorMessage } from "@/lib/api";
import { useCopyFeedback } from "@/hooks/use-copy-feedback";
import { inviteState } from "@/lib/status";
import type { Invite } from "@/lib/types";

/** 管理页：创建邀请与邀请记录。 */
export function AdminInvitesPanel() {
  const qc = useQueryClient();
  const [invitePage, setInvitePage] = useState(1);
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [expiresInDays, setExpiresInDays] = useState(7);
  const [lastUrl, setLastUrl] = useState<string | null>(null);
  const { copiedKey, copy } = useCopyFeedback();
  const invites = useQuery({
    queryKey: ["admin-invites", invitePage],
    queryFn: () => apiFetch<{ invites: Invite[]; pagination: { page: number; pageSize: number; total: number; totalPages: number } }>(`/api/admin/invites?page=${invitePage}&pageSize=20`),
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["admin-invites"] });
  const create = useMutation({
    mutationFn: () => apiFetch<{ invite: Invite; registerUrl: string }>("/api/admin/invites", {
      method: "POST",
      json: { email: email.trim() || undefined, note: note.trim() || undefined, expiresInDays },
    }),
    onSuccess: (res) => {
      setLastUrl(res.registerUrl);
      setEmail("");
      setNote("");
      setInvitePage(1);
      refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/admin/invites/${id}/revoke`, { method: "POST", json: {} }),
    onSuccess: refresh,
  });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  const copyUrl = (url: string) => {
    void copy(url, url).then((ok) => {
      if (ok) toast.success("已复制邀请链接");
      else toast.error("复制失败，请手动复制链接");
    });
  };

  return (
    <div className="tab-panel space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">创建邀请</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <form
            onSubmit={onSubmit}
            className="grid gap-3 sm:grid-cols-[1.2fr_1.2fr_auto_auto]"
          >
            <Input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="限定邮箱（可选）"
              aria-label="限定邮箱（可选）"
            />
            <Input
              value={note}
              maxLength={120}
              onChange={(e) => setNote(e.target.value)}
              placeholder="备注（可选），例如：销售部小王"
              aria-label="备注（可选）"
            />
            <Select
              value={String(expiresInDays)}
              onValueChange={(value) => setExpiresInDays(Number(value))}
            >
              <SelectTrigger className="w-full sm:w-[132px]" aria-label="有效期">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[1, 3, 7, 14, 30].map((d) => (
                  <SelectItem key={d} value={String(d)}>
                    {d} 天内有效
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button type="submit" disabled={create.isPending} rolling>
              <PendingLabel pending={create.isPending} idle="生成邀请链接" pendingText="生成中…" />
            </Button>
            {create.isError && (
              <p role="alert" className="text-sm text-destructive sm:col-span-4">
                {errorMessage(create.error)}
              </p>
            )}
          </form>

          {lastUrl && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm">
              <span className="flex shrink-0 items-center gap-1.5 font-medium">
                <CircleCheck className="size-4 text-success" />
                新邀请链接：
              </span>
              <code className="min-w-0 flex-1 truncate font-mono text-xs">{lastUrl}</code>
              <Button type="button" variant="outline" size="xs" onClick={() => copyUrl(lastUrl)}>
                <TextSwap stateKey={copiedKey === lastUrl ? "copied" : "idle"}>{copiedKey === lastUrl ? "已复制" : "复制"}</TextSwap>
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">邀请记录</CardTitle>
        </CardHeader>
        <CardContent>
          {invites.isLoading && (
            <Table>
              <TableBody>
                <TableRowsSkeleton cols={5} rows={3} />
              </TableBody>
            </Table>
          )}
          {invites.isError && (
            <ErrorState
              className="py-8"
              message={errorMessage(invites.error)}
              onRetry={() => void invites.refetch()}
            />
          )}
          {invites.data && (
            <Table className="min-w-[680px]">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>备注 / 邮箱</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>过期时间</TableHead>
                  <TableHead>链接</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invites.data.invites.length === 0 ? (
                  <TableEmptyRow
                    cols={5}
                    title="还没有邀请记录"
                    description="生成邀请链接后会显示在这里"
                  />
                ) : (
                  invites.data.invites.map((inv) => {
                    const st = inviteState(inv);
                    return (
                      <TableRow key={inv.id}>
                        <TableCell className="py-2.5">
                          <p className="text-sm">{inv.note || "—"}</p>
                          {inv.email && (
                            <p className="text-xs text-muted-foreground">{inv.email}</p>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge variant={st.variant}>{st.label}</Badge>
                        </TableCell>
                        <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                          {new Date(inv.expiresAt).toLocaleString("zh-CN")}
                        </TableCell>
                        <TableCell
                          className="max-w-[220px] truncate font-mono text-xs text-muted-foreground"
                          title={inv.registerUrl}
                        >
                          {inv.registerUrl}
                        </TableCell>
                        <TableCell className="text-right">
                          {st.key === "active" && (
                            <AlertDialog>
                              <AlertDialogTrigger asChild>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  disabled={revoke.isPending}
                                  className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                >
                                  撤销
                                </Button>
                              </AlertDialogTrigger>
                              <AlertDialogContent>
                                <AlertDialogHeader>
                                  <AlertDialogTitle>撤销邀请链接</AlertDialogTitle>
                                  <AlertDialogDescription>
                                    撤销后该链接将立即失效
                                    {inv.note ? `（${inv.note}）` : ""}，且无法恢复。
                                  </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                  <AlertDialogCancel>取消</AlertDialogCancel>
                                  <AlertDialogAction
                                    variant="destructive"
                                    onClick={() => revoke.mutate(inv.id)}
                                  >
                                    撤销
                                  </AlertDialogAction>
                                </AlertDialogFooter>
                              </AlertDialogContent>
                            </AlertDialog>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          )}
          {invites.data && invites.data.pagination.total > 0 && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3">
              <span className="text-xs text-muted-foreground tabular-nums">
                共 {invites.data.pagination.total} 条 · 第 {invites.data.pagination.page} / {invites.data.pagination.totalPages} 页
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={invitePage <= 1 || invites.isFetching}
                  onClick={() => setInvitePage((p) => Math.max(1, p - 1))}
                >
                  上一页
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={invitePage >= invites.data.pagination.totalPages || invites.isFetching}
                  onClick={() => setInvitePage((p) => p + 1)}
                >
                  下一页
                </Button>
              </div>
            </div>
          )}
          {revoke.isError && (
            <p role="alert" className="mt-2 text-xs text-destructive">
              {errorMessage(revoke.error)}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
