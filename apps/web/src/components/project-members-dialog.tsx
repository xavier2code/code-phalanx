import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Trash2, UserPlus, Users } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/empty-state";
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
import { apiFetch, errorMessage } from "@/lib/api";
import { projectRoleMeta } from "@/lib/status";
import type { ProjectMember, ProjectRole } from "@/lib/types";

interface ProjectMembersDialogProps {
  projectId: string;
  /** owner / admin 可添加、改角色、移除成员；其余成员只能查看 */
  canManage: boolean;
  currentUserId: string;
  onClose: () => void;
}

type EditableRole = Exclude<ProjectRole, "owner">;

/** 项目成员弹窗：按已注册邮箱添加，所有者可改角色 / 移除；由父组件打开时挂载，关闭即卸载。 */
export function ProjectMembersDialog({
  projectId,
  canManage,
  currentUserId,
  onClose,
}: ProjectMembersDialogProps) {
  const qc = useQueryClient();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<EditableRole>("editor");

  const members = useQuery({
    queryKey: ["members", projectId],
    queryFn: () => apiFetch<{ members: ProjectMember[] }>(`/api/projects/${projectId}/members`),
  });

  const add = useMutation({
    mutationFn: () =>
      apiFetch<{ member: ProjectMember }>(`/api/projects/${projectId}/members`, {
        method: "POST",
        json: { email: email.trim(), role },
      }),
    onSuccess: () => {
      setEmail("");
      toast.success("已添加成员");
      void qc.invalidateQueries({ queryKey: ["members", projectId] });
    },
  });

  const changeRole = useMutation({
    mutationFn: ({ userId, role: nextRole }: { userId: string; role: EditableRole }) =>
      apiFetch(`/api/projects/${projectId}/members/${userId}`, {
        method: "PATCH",
        json: { role: nextRole },
      }),
    onSuccess: () => {
      toast.success("已更新成员角色");
      void qc.invalidateQueries({ queryKey: ["members", projectId] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const remove = useMutation({
    mutationFn: ({ userId }: { userId: string; name: string }) =>
      apiFetch(`/api/projects/${projectId}/members/${userId}`, { method: "DELETE" }),
    onSuccess: (_data, { name }) => {
      toast.success(`已移除成员「${name}」`);
      void qc.invalidateQueries({ queryKey: ["members", projectId] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const onAddSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim() || add.isPending) return;
    add.mutate();
  };

  const list = members.data?.members ?? [];

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Users className="size-4 text-muted-foreground" aria-hidden="true" />
            项目成员
          </DialogTitle>
          <DialogDescription>
            所有者可管理成员与归档项目；可编辑成员能上传材料、发起生成、切换版本；只读成员仅可查看。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {canManage && (
            <form onSubmit={onAddSubmit} className="space-y-1.5">
              <Label htmlFor="member-email">按注册邮箱添加</Label>
              <div className="flex flex-wrap items-start gap-2">
                <Input
                  id="member-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="输入对方注册邮箱"
                  className="min-w-40 flex-1"
                />
                <Select value={role} onValueChange={(v) => setRole(v as EditableRole)}>
                  <SelectTrigger aria-label="新成员角色" className="w-28">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="editor">可编辑</SelectItem>
                    <SelectItem value="viewer">只读</SelectItem>
                  </SelectContent>
                </Select>
                <Button type="submit" disabled={add.isPending || !email.trim()}>
                  {add.isPending ? <Loader2 className="animate-spin" /> : <UserPlus />}
                  {add.isPending ? "添加中…" : "添加"}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">对方需先通过邀请码注册账号。</p>
              {add.isError && (
                <p role="alert" className="text-sm text-destructive">
                  {errorMessage(add.error)}
                </p>
              )}
            </form>
          )}

          {members.isLoading ? (
            <div className="space-y-3">
              {Array.from({ length: 2 }).map((_, i) => (
                <div key={i} className="flex items-center gap-3">
                  <Skeleton className="size-8 rounded-full" />
                  <div className="flex-1 space-y-1.5">
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-3 w-48 max-w-full" />
                  </div>
                </div>
              ))}
            </div>
          ) : members.isError ? (
            <ErrorState
              className="py-6"
              message={errorMessage(members.error)}
              onRetry={() => void members.refetch()}
            />
          ) : list.length === 0 ? (
            <p className="text-sm text-muted-foreground">暂无成员</p>
          ) : (
            <ul className="divide-y divide-border/70">
              {list.map((m) => {
                const isOwner = m.role === "owner";
                const isSelf = m.userId === currentUserId;
                const roleMeta = projectRoleMeta(m.role);
                return (
                  <li key={m.userId} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                    <span
                      className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground"
                      aria-hidden="true"
                    >
                      {m.name.slice(0, 1).toUpperCase()}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                        <span className="truncate">{m.name}</span>
                        {isSelf && (
                          <span className="text-xs font-normal text-muted-foreground">（我）</span>
                        )}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">{m.email}</p>
                    </div>
                    {canManage && !isOwner ? (
                      <div className="flex shrink-0 items-center gap-1">
                        <Select
                          value={m.role}
                          onValueChange={(v) =>
                            changeRole.mutate({ userId: m.userId, role: v as EditableRole })
                          }
                          disabled={changeRole.isPending && changeRole.variables?.userId === m.userId}
                        >
                          <SelectTrigger size="sm" aria-label={`${m.name} 的角色`} className="w-24">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="editor">可编辑</SelectItem>
                            <SelectItem value="viewer">只读</SelectItem>
                          </SelectContent>
                        </Select>
                        <AlertDialog>
                          <AlertDialogTrigger asChild>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              aria-label={`移除成员 ${m.name}`}
                              className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                            >
                              <Trash2 />
                            </Button>
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>移除成员</AlertDialogTitle>
                              <AlertDialogDescription>
                                移除后，{m.name} 将无法查看或参与这个项目；已有版本与运行记录不受影响。
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>取消</AlertDialogCancel>
                              <AlertDialogAction
                                variant="destructive"
                                onClick={() => remove.mutate({ userId: m.userId, name: m.name })}
                              >
                                <Trash2 />
                                移除
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      </div>
                    ) : (
                      <Badge variant={roleMeta.variant}>{roleMeta.label}</Badge>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
