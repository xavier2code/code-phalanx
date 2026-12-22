import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ErrorState, TableEmptyRow } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { ReasonTip } from "@/components/reason-tip";
import { ServerResourcesPanel } from "@/components/server-resources";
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
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowsSkeleton,
} from "@/components/ui/table";
import { apiFetch, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { inviteState } from "@/lib/status";
import type { AdminUsage, AdminUser, Invite } from "@/lib/types";

const fmtNum = (n: number) => n.toLocaleString("en-US");
const fmtUsd = (n: number) => `$${n.toFixed(4)}`;
const fmtRate = (r: number | null) => (r == null ? "—" : `${(r * 100).toFixed(1)}%`);
const fmtDuration = (ms: number | null) => {
  if (ms == null) return "—";
  return ms >= 60000 ? `${(ms / 60000).toFixed(1)} 分钟` : `${(ms / 1000).toFixed(1)} 秒`;
};

export default function Admin() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [invitePage, setInvitePage] = useState(1);
  const [memberPage, setMemberPage] = useState(1);

  const invites = useQuery({
    queryKey: ["admin-invites", invitePage],
    queryFn: () =>
      apiFetch<{
        invites: Invite[];
        pagination: { page: number; pageSize: number; total: number; totalPages: number };
      }>(`/api/admin/invites?page=${invitePage}&pageSize=20`),
  });
  const users = useQuery({
    queryKey: ["admin-users", memberPage],
    queryFn: () =>
      apiFetch<{
        users: AdminUser[];
        pagination: { page: number; pageSize: number; total: number; totalPages: number };
      }>(`/api/admin/users?page=${memberPage}&pageSize=20`),
  });

  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [expiresInDays, setExpiresInDays] = useState(7);
  const [lastUrl, setLastUrl] = useState<string | null>(null);
  const [usageDays, setUsageDays] = useState(30);
  const [tab, setTab] = useState<"members" | "invites" | "usage" | "resources">("members");

  // 平台并发设置：管理员可改，改完 worker 下一个 tick 生效（无需重启）
  const platform = useQuery({
    queryKey: ["platform-settings"],
    queryFn: () =>
      apiFetch<{ settings: { concurrency: number; min: number; max: number } }>(
        "/api/settings/platform",
      ),
    enabled: user.role === "admin",
  });
  const [concurrencyDraft, setConcurrencyDraft] = useState("");
  const saveConcurrency = useMutation({
    mutationFn: (concurrency: number) =>
      apiFetch<{ settings: { concurrency: number } }>("/api/admin/settings", {
        method: "PATCH",
        json: { concurrency },
      }),
    onSuccess: ({ settings }) => {
      qc.setQueryData<{ settings: { concurrency: number; min: number; max: number } }>(
        ["platform-settings"],
        (old) => (old ? { settings: { ...old.settings, concurrency: settings.concurrency } } : old),
      );
      setConcurrencyDraft("");
      // 排队提示里的 ETA 依赖并发数，一起刷新
      void qc.invalidateQueries({ queryKey: ["active-runs"] });
      toast.success(`并发数已设为 ${settings.concurrency}，下一个调度周期生效`);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const usage = useQuery({
    queryKey: ["admin-usage", usageDays],
    queryFn: () => apiFetch<AdminUsage>(`/api/admin/usage?days=${usageDays}`),
    enabled: user.role === "admin",
  });

  const refresh = () => void qc.invalidateQueries({ queryKey: ["admin-invites"] });

  const create = useMutation({
    mutationFn: () =>
      apiFetch<{ invite: Invite; registerUrl: string }>("/api/admin/invites", {
        method: "POST",
        json: {
          email: email.trim() || undefined,
          note: note.trim() || undefined,
          expiresInDays,
        },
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
    mutationFn: (id: string) =>
      apiFetch(`/api/admin/invites/${id}/revoke`, { method: "POST", json: {} }),
    onSuccess: refresh,
  });

  const updateUser = useMutation({
    mutationFn: ({
      id,
      patch,
    }: {
      id: string;
      patch: { role?: "member" | "admin"; status?: "active" | "disabled" };
    }) => apiFetch<{ user: AdminUser }>(`/api/admin/users/${id}`, { method: "PATCH", json: patch }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["admin-users"] }),
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  const copyUrl = (url: string) => {
    if (!navigator.clipboard) {
      toast.error("复制失败，请手动复制链接");
      return;
    }
    navigator.clipboard
      .writeText(url)
      .then(() => toast.success("已复制邀请链接"))
      .catch(() => toast.error("复制失败，请手动复制链接"));
  };

  if (user.role !== "admin") {
    return (
      <Card>
        <ErrorState title="需要管理员权限" message="当前账号不是管理员，无法访问此页面。" />
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader title="管理" description="发放邀请链接、管理成员、查看用量统计、并发设置与服务器资源" />

      <div className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-muted p-1" role="group" aria-label="管理页面分区">
        <Button
          type="button"
          variant={tab === "members" ? "secondary" : "ghost"}
          size="sm"
          onClick={() => setTab("members")}
        >
          成员
        </Button>
        <Button
          type="button"
          variant={tab === "invites" ? "secondary" : "ghost"}
          size="sm"
          onClick={() => setTab("invites")}
        >
          邀请记录
        </Button>
        <Button
          type="button"
          variant={tab === "usage" ? "secondary" : "ghost"}
          size="sm"
          onClick={() => setTab("usage")}
        >
          用量统计
        </Button>
        <Button
          type="button"
          variant={tab === "resources" ? "secondary" : "ghost"}
          size="sm"
          onClick={() => setTab("resources")}
        >
          服务器资源
        </Button>
      </div>

      {tab === "invites" && (
        <>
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
              {create.isPending ? "生成中…" : "生成邀请链接"}
            </Button>
            {create.isError && (
              <p role="alert" className="text-sm text-destructive sm:col-span-4">
                {errorMessage(create.error)}
              </p>
            )}
          </form>

          {lastUrl && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-success/30 bg-success/10 p-3 text-sm">
              <span className="flex shrink-0 items-center gap-1.5 font-medium">
                <CircleCheck className="size-4 text-success" />
                新邀请链接：
              </span>
              <code className="min-w-0 flex-1 truncate font-mono text-xs">{lastUrl}</code>
              <Button type="button" variant="outline" size="xs" onClick={() => copyUrl(lastUrl)}>
                复制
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
        </>
      )}

      {tab === "members" && (
        <>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">成员</CardTitle>
        </CardHeader>
        <CardContent>
          {users.isLoading && (
            <Table>
              <TableBody>
                <TableRowsSkeleton cols={6} rows={3} />
              </TableBody>
            </Table>
          )}
          {users.isError && (
            <ErrorState
              className="py-8"
              message={errorMessage(users.error)}
              onRetry={() => void users.refetch()}
            />
          )}
          {users.data && (
            <Table className="min-w-[620px]">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>姓名</TableHead>
                  <TableHead>邮箱</TableHead>
                  <TableHead>角色</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>注册时间</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {users.data.users.length === 0 ? (
                  <TableEmptyRow cols={6} title="暂无成员" />
                ) : (
                  users.data.users.map((u) => {
                    const isSelf = u.id === user.id;
                    const isActive = u.status === "active";
                    const selfReason = isSelf ? "不能修改自己的角色或状态" : undefined;
                    return (
                      <TableRow key={u.id}>
                        <TableCell className="py-2.5 text-sm">{u.name}</TableCell>
                        <TableCell className="text-sm text-muted-foreground">{u.email}</TableCell>
                        <TableCell>
                          <Badge variant={u.role === "admin" ? "info" : "secondary"}>
                            {u.role === "admin" ? "管理员" : "成员"}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <Badge variant={isActive ? "success" : "secondary"}>
                            {isActive ? "正常" : "已禁用"}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                          {new Date(u.createdAt).toLocaleString("zh-CN")}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-1">
                            <ReasonTip reason={selfReason}>
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                disabled={isSelf || updateUser.isPending}
                                onClick={() =>
                                  updateUser.mutate({
                                    id: u.id,
                                    patch: { role: u.role === "admin" ? "member" : "admin" },
                                  })
                                }
                              >
                                {u.role === "admin" ? "设为成员" : "设为管理员"}
                              </Button>
                            </ReasonTip>
                            {isActive && !isSelf ? (
                              <AlertDialog>
                                <AlertDialogTrigger asChild>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="xs"
                                    disabled={updateUser.isPending}
                                    className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                                  >
                                    禁用
                                  </Button>
                                </AlertDialogTrigger>
                                <AlertDialogContent>
                                  <AlertDialogHeader>
                                    <AlertDialogTitle>禁用成员</AlertDialogTitle>
                                    <AlertDialogDescription>
                                      禁用后 {u.name}（{u.email}）将无法登录平台，之后可以随时重新启用。
                                    </AlertDialogDescription>
                                  </AlertDialogHeader>
                                  <AlertDialogFooter>
                                    <AlertDialogCancel>取消</AlertDialogCancel>
                                    <AlertDialogAction
                                      variant="destructive"
                                      onClick={() =>
                                        updateUser.mutate({ id: u.id, patch: { status: "disabled" } })
                                      }
                                    >
                                      禁用
                                    </AlertDialogAction>
                                  </AlertDialogFooter>
                                </AlertDialogContent>
                              </AlertDialog>
                            ) : (
                              <ReasonTip reason={selfReason}>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  disabled={isSelf || updateUser.isPending}
                                  className={isActive ? "text-muted-foreground" : undefined}
                                  onClick={() =>
                                    updateUser.mutate({ id: u.id, patch: { status: "active" } })
                                  }
                                >
                                  {isActive ? "禁用" : "启用"}
                                </Button>
                              </ReasonTip>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          )}
          {users.data && users.data.pagination.total > 0 && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3">
              <span className="text-xs text-muted-foreground tabular-nums">
                共 {users.data.pagination.total} 位成员 · 第 {users.data.pagination.page} / {users.data.pagination.totalPages} 页
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={memberPage <= 1 || users.isFetching}
                  onClick={() => setMemberPage((p) => Math.max(1, p - 1))}
                >
                  上一页
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={memberPage >= users.data.pagination.totalPages || users.isFetching}
                  onClick={() => setMemberPage((p) => p + 1)}
                >
                  下一页
                </Button>
              </div>
            </div>
          )}
          {updateUser.isError && (
            <p role="alert" className="mt-2 text-xs text-destructive">
              {errorMessage(updateUser.error)}
            </p>
          )}
          <p className="mt-3 text-xs text-muted-foreground">不能修改自己的角色或禁用自己</p>
        </CardContent>
      </Card>

        </>
      )}

      {tab === "usage" && (
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold">用量统计</h2>
          <Select
            value={String(usageDays)}
            onValueChange={(value) => setUsageDays(Number(value))}
          >
            <SelectTrigger size="sm" className="w-[120px]" aria-label="统计周期">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[7, 30, 90, 365].map((d) => (
                <SelectItem key={d} value={String(d)}>
                  近 {d} 天
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">生成并发数</CardTitle>
            <p className="text-sm text-muted-foreground">
              同时执行的生成任务数，默认 1。每个任务占用一个 runner 容器（内存上限由服务器 RUN_MEMORY_MB 决定），调高前确认服务器资源足够；调低不会中断正在执行的任务，只是不再接新任务，改完无需重启服务。
            </p>
          </CardHeader>
          <CardContent>
            {platform.isError ? (
              <ErrorState message={errorMessage(platform.error)} onRetry={() => void platform.refetch()} />
            ) : platform.data ? (
              (() => {
                const cur = platform.data.settings.concurrency;
                const min = platform.data.settings.min ?? 1;
                const max = platform.data.settings.max ?? 8;
                const draft = Number(concurrencyDraft);
                const draftValid =
                  concurrencyDraft !== "" && Number.isInteger(draft) && draft >= min && draft <= max;
                return (
                  <form
                    className="flex flex-wrap items-end gap-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (draftValid && draft !== cur) saveConcurrency.mutate(draft);
                    }}
                  >
                    <div className="space-y-1.5">
                      <label htmlFor="concurrency" className="text-xs text-muted-foreground">
                        并发数（当前 {cur}）
                      </label>
                      <Input
                        id="concurrency"
                        type="number"
                        min={min}
                        max={max}
                        step={1}
                        value={concurrencyDraft || String(cur)}
                        onChange={(e) => setConcurrencyDraft(e.target.value)}
                        className="w-24"
                      />
                    </div>
                    <Button type="submit" size="sm" disabled={!draftValid || draft === cur || saveConcurrency.isPending}>
                      {saveConcurrency.isPending ? "保存中…" : "保存"}
                    </Button>
                  </form>
                );
              })()
            ) : (
              <Skeleton className="h-10 w-48" />
            )}
          </CardContent>
        </Card>

        {usage.isLoading && (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-28 rounded-xl" />
              ))}
            </div>
            <Skeleton className="h-64 rounded-xl" />
          </div>
        )}
        {usage.isError && (
          <Card>
            <ErrorState
              message={errorMessage(usage.error)}
              onRetry={() => void usage.refetch()}
            />
          </Card>
        )}
        {usage.data &&
          (() => {
            const { summary: s, byUser, byDay } = usage.data;
            const activeDays = byDay.filter((d) => d.runs > 0);
            const maxCost = Math.max(...activeDays.map((d) => d.costUsd), 0);
            const maxRuns = Math.max(...activeDays.map((d) => d.runs), 1);
            return (
              <>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  <Card className="gap-0 py-4">
                    <CardContent>
                      <p className="text-xs text-muted-foreground">运行次数</p>
                      <p className="mt-1 text-2xl font-semibold tabular-nums">{s.runs}</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        成功 {s.succeeded} · 失败 {s.failed} · 取消 {s.canceled} · 超时{" "}
                        {s.timedOut}
                        {s.active > 0 ? ` · 进行中 ${s.active}` : ""}
                      </p>
                    </CardContent>
                  </Card>
                  <Card className="gap-0 py-4">
                    <CardContent>
                      <p className="text-xs text-muted-foreground">成功率（已结束运行）</p>
                      <p className="mt-1 text-2xl font-semibold tabular-nums">
                        {fmtRate(s.successRate)}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        平均耗时 {fmtDuration(s.avgDurationMs)}
                      </p>
                    </CardContent>
                  </Card>
                  <Card className="gap-0 py-4">
                    <CardContent>
                      <p className="text-xs text-muted-foreground">估算费用（BYOK）</p>
                      <p className="mt-1 text-2xl font-semibold tabular-nums">
                        {fmtUsd(s.costUsd)}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        按模型定价估算，实际以供应商账单为准
                      </p>
                    </CardContent>
                  </Card>
                </div>
                <p className="text-xs text-muted-foreground">
                  Token 总量 {fmtNum(s.totalTokens)}（输入 {fmtNum(s.inputTokens)} · 输出 {fmtNum(s.outputTokens)} · 缓存读 {fmtNum(s.cacheReadTokens)} · 缓存写 {fmtNum(s.cacheWriteTokens)}）
                </p>

                <Card>
                  <CardContent className="space-y-6">
                    <div>
                      <h3 className="mb-2 text-sm font-medium">按成员</h3>
                      {byUser.length === 0 ? (
                        <p className="text-sm text-muted-foreground">该时间段内暂无运行记录</p>
                      ) : (
                        <Table className="min-w-[820px]">
                          <TableHeader>
                            <TableRow className="hover:bg-transparent">
                              <TableHead>成员</TableHead>
                              <TableHead className="text-right">运行</TableHead>
                              <TableHead className="text-right">成功</TableHead>
                              <TableHead className="text-right">失败</TableHead>
                              <TableHead className="text-right">成功率</TableHead>
                              <TableHead className="text-right">费用</TableHead>
                              <TableHead className="text-right">最近运行</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {byUser.map((u) => (
                              <TableRow key={u.userId}>
                                <TableCell className="py-2.5">
                                  <p className="text-sm">{u.name || "—"}</p>
                                  <p className="text-xs text-muted-foreground">{u.email}</p>
                                </TableCell>
                                <TableCell className="text-right tabular-nums">{u.runs}</TableCell>
                                <TableCell className="text-right tabular-nums">{u.succeeded}</TableCell>
                                <TableCell className="text-right tabular-nums">{u.failed}</TableCell>
                                <TableCell className="text-right tabular-nums">
                                  {fmtRate(u.successRate)}
                                </TableCell>
                                <TableCell className="text-right tabular-nums">
                                  {fmtUsd(u.costUsd)}
                                </TableCell>
                                <TableCell className="text-right text-xs whitespace-nowrap text-muted-foreground">
                                  {u.lastRunAt
                                    ? new Date(u.lastRunAt).toLocaleString("zh-CN")
                                    : "—"}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      )}
                    </div>

                    <div>
                      <h3 className="mb-2 text-sm font-medium">
                        按日期（北京时间，仅有运行记录的日期）
                      </h3>
                      {activeDays.length === 0 ? (
                        <p className="text-sm text-muted-foreground">该时间段内暂无运行记录</p>
                      ) : (
                        <ul className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                          {[...activeDays].reverse().map((d) => {
                            const width =
                              maxCost > 0
                                ? (d.costUsd / maxCost) * 100
                                : (d.runs / maxRuns) * 100;
                            return (
                              <li
                                key={d.date}
                                className="grid grid-cols-[56px_1fr_auto] items-center gap-3 text-xs tabular-nums"
                              >
                                <span className="text-muted-foreground">{d.date.slice(5)}</span>
                                <span className="h-2 overflow-hidden rounded bg-muted">
                                  <span
                                    className="block h-full rounded bg-primary"
                                    style={{ width: `${Math.max(width, 2)}%` }}
                                  />
                                </span>
                                <span className="text-right text-muted-foreground">
                                  {d.runs} 次 · {fmtUsd(d.costUsd)}
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  </CardContent>
                </Card>
              </>
            );
          })()}
      </section>
      )}

      {tab === "resources" && <ServerResourcesPanel />}
    </div>
  );
}
