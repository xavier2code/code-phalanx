import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ErrorState, TableEmptyRow } from "@/components/empty-state";
import { ReasonTip } from "@/components/reason-tip";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowsSkeleton } from "@/components/ui/table";
import { apiFetch, errorMessage } from "@/lib/api";
import type { AdminUser } from "@/lib/types";

/** 管理页：成员角色与账号状态。 */
export function AdminMembersPanel({ currentUserId }: { currentUserId: string }) {
  const qc = useQueryClient();
  const [memberPage, setMemberPage] = useState(1);
  const users = useQuery({
    queryKey: ["admin-users", memberPage],
    queryFn: () => apiFetch<{ users: AdminUser[]; pagination: { page: number; pageSize: number; total: number; totalPages: number } }>(`/api/admin/users?page=${memberPage}&pageSize=20`),
  });
  const updateUser = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: { role?: "member" | "admin"; status?: "active" | "disabled" } }) =>
      apiFetch<{ user: AdminUser }>(`/api/admin/users/${id}`, { method: "PATCH", json: patch }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["admin-users"] }),
  });

  return (
    <div className="tab-panel space-y-6">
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
                    const isSelf = u.id === currentUserId;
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

    </div>
  );
}
