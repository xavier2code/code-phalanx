import type { DependencyMirror } from "@phalanx/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Pencil, Plus, Power } from "lucide-react";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/empty-state";
import { SettingsSection } from "@/components/settings-section";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch, errorMessage } from "@/lib/api";

interface MirrorForm {
  name: string;
  sourceUrl: string;
  mirrorUrl: string;
  enabled: boolean;
  note: string;
}

const emptyMirrorForm = (): MirrorForm => ({
  name: "",
  sourceUrl: "",
  mirrorUrl: "",
  enabled: true,
  note: "",
});

export function DependencyMirrorsCard() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<MirrorForm>(emptyMirrorForm);

  const mirrors = useQuery({
    queryKey: ["dependency-mirrors"],
    queryFn: () => apiFetch<{ mirrors: DependencyMirror[] }>("/api/admin/dependency-mirrors"),
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["dependency-mirrors"] });
  const saveMirror = useMutation({
    mutationFn: () => {
      const payload = {
        name: form.name,
        sourceUrl: form.sourceUrl,
        mirrorUrl: form.mirrorUrl,
        enabled: form.enabled,
        note: form.note.trim(),
      };
      return editingId
        ? apiFetch(`/api/admin/dependency-mirrors/${editingId}`, { method: "PATCH", json: payload })
        : apiFetch("/api/admin/dependency-mirrors", { method: "POST", json: payload });
    },
    onSuccess: () => {
      const updated = Boolean(editingId);
      setEditingId(null);
      setForm(emptyMirrorForm());
      setOpen(false);
      refresh();
      toast.success(updated ? "镜像映射已更新" : "镜像映射已保存");
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const toggleMirror = useMutation({
    mutationFn: (mirror: DependencyMirror) =>
      apiFetch(`/api/admin/dependency-mirrors/${mirror.id}`, {
        method: "PATCH",
        json: { enabled: !mirror.enabled },
      }),
    onSuccess: refresh,
    onError: (error) => toast.error(errorMessage(error)),
  });
  const removeMirror = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/admin/dependency-mirrors/${id}`, { method: "DELETE" }),
    onSuccess: refresh,
    onError: (error) => toast.error(errorMessage(error)),
  });

  const openCreate = () => {
    setEditingId(null);
    setForm(emptyMirrorForm());
    setOpen(true);
  };
  const openEdit = (mirror: DependencyMirror) => {
    setEditingId(mirror.id);
    setForm({
      name: mirror.name,
      sourceUrl: mirror.sourceUrl,
      mirrorUrl: mirror.mirrorUrl,
      enabled: mirror.enabled,
      note: mirror.note ?? "",
    });
    setOpen(true);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    saveMirror.mutate();
  };

  const rows = mirrors.data?.mirrors ?? [];
  return (
    <>
      <SettingsSection
        id="dependency-mirrors"
        title="依赖镜像映射"
        description="把白名单中的官方仓库根地址映射到国内镜像下载。映射只替换下载根地址，不改变白名单规则、Namespace 或审批策略。"
        summary={`${rows.length} 条映射`}
        action={
          <Button type="button" onClick={openCreate}>
            <Plus />
            新增映射
          </Button>
        }
      >
        <div className="space-y-3">
          <p className="rounded-lg border border-border/60 bg-muted/25 px-3 py-2 text-xs text-muted-foreground">
            映射在下次 Maven / Gradle 依赖解析时生效；未配置、停用或镜像不可用时自动回退官方地址。
          </p>
          <section
            className="subtle-scrollbar max-h-80 overflow-y-auto rounded-xl border border-border/60 bg-muted/10 p-2"
            aria-label="依赖镜像映射列表"
          >
            {mirrors.isLoading ? (
              <Skeleton className="h-28 w-full" />
            ) : mirrors.isError ? (
              <ErrorState message={errorMessage(mirrors.error)} onRetry={() => void mirrors.refetch()} />
            ) : rows.length === 0 ? (
              <div className="flex h-28 items-center justify-center text-sm text-muted-foreground">暂无镜像映射</div>
            ) : (
              <ul className="space-y-2">
                {rows.map((mirror) => (
                  <li key={mirror.id} className="space-y-2 rounded-lg border border-border/70 bg-card p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium">{mirror.name}</span>
                      <Badge variant={mirror.enabled ? "success" : "outline"}>
                        {mirror.enabled ? "启用" : "停用"}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted/40 px-2.5 py-2 text-xs">
                      <code className="min-w-0 break-all text-muted-foreground">{mirror.sourceUrl}</code>
                      <ArrowRight className="size-3.5 shrink-0 text-muted-foreground/70" />
                      <code className="min-w-0 break-all font-medium">{mirror.mirrorUrl}</code>
                    </div>
                    {mirror.note && <p className="text-xs text-muted-foreground">{mirror.note}</p>}
                    <div className="flex flex-wrap gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={toggleMirror.isPending}
                        onClick={() => toggleMirror.mutate(mirror)}
                      >
                        <Power />
                        {mirror.enabled ? "停用" : "启用"}
                      </Button>
                      <Button type="button" variant="ghost" size="xs" onClick={() => openEdit(mirror)}>
                        <Pencil />
                        编辑
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="text-destructive"
                        disabled={removeMirror.isPending}
                        onClick={() => removeMirror.mutate(mirror.id)}
                      >
                        删除
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </SettingsSection>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="subtle-scrollbar max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{editingId ? "编辑镜像映射" : "新增镜像映射"}</DialogTitle>
            <DialogDescription>
              配置根地址映射后，命中该源地址的 Maven / Gradle 依赖会改从镜像地址下载。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={submit} className="grid gap-4">
            <div className="space-y-1.5">
              <Label>名称</Label>
              <Input
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder="Maven Central 国内镜像"
              />
            </div>
            <div className="space-y-1.5">
              <Label>源根地址</Label>
              <Input
                value={form.sourceUrl}
                onChange={(event) => setForm({ ...form, sourceUrl: event.target.value })}
                placeholder="https://repo.maven.apache.org/maven2"
              />
            </div>
            <div className="space-y-1.5">
              <Label>镜像根地址</Label>
              <Input
                value={form.mirrorUrl}
                onChange={(event) => setForm({ ...form, mirrorUrl: event.target.value })}
                placeholder="https://maven.aliyun.com/repository/public"
              />
            </div>
            <div className="flex items-center gap-2 text-sm">
              <Checkbox
                id="dependency-mirror-enabled"
                checked={form.enabled}
                onCheckedChange={(value) => setForm({ ...form, enabled: value === true })}
              />
              <Label htmlFor="dependency-mirror-enabled" className="font-medium">
                启用此映射
              </Label>
            </div>
            <div className="space-y-1.5">
              <Label>备注（可选）</Label>
              <Input
                value={form.note}
                onChange={(event) => setForm({ ...form, note: event.target.value })}
                placeholder="镜像用途或维护说明"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                取消
              </Button>
              <Button
                type="submit"
                disabled={
                  saveMirror.isPending ||
                  !form.name.trim() ||
                  !form.sourceUrl.trim() ||
                  !form.mirrorUrl.trim()
                }
              >
                {saveMirror.isPending ? "保存中…" : editingId ? "保存修改" : "保存映射"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
