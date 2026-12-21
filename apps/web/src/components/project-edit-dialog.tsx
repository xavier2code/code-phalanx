import { useMutation, useQueryClient } from "@tanstack/react-query";
import { LIMITS } from "@phalanx/shared";
import { Loader2, Pencil, Save } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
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
import { Textarea } from "@/components/ui/textarea";
import { apiFetch, errorMessage } from "@/lib/api";
import type { Project } from "@/lib/types";

interface ProjectEditDialogProps {
  project: Project;
  onClose: () => void;
}

/** 编辑项目名称与目标。由父组件在打开时挂载，关闭即卸载，表单初值直接取自当前项目。 */
export function ProjectEditDialog({ project, onClose }: ProjectEditDialogProps) {
  const qc = useQueryClient();
  const [name, setName] = useState(project.name);
  const [goal, setGoal] = useState(project.goal ?? "");

  const save = useMutation({
    mutationFn: () =>
      apiFetch<{ project: Project }>(`/api/projects/${project.id}`, {
        method: "PATCH",
        json: { name: name.trim(), goal: goal.trim() || null },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["project", project.id] });
      void qc.invalidateQueries({ queryKey: ["projects"] });
      toast.success("项目信息已更新");
      onClose();
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) onClose();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Pencil className="size-4 text-muted-foreground" aria-hidden="true" />
            编辑项目信息
          </DialogTitle>
          <DialogDescription>
            修改名称与目标受众，不影响已生成的版本和运行记录。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="edit-project-name">项目名称</Label>
            <Input
              id="edit-project-name"
              required
              maxLength={LIMITS.maxNameChars}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：智能客服方案演示"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-project-goal">目标或受众（可选）</Label>
            <Textarea
              id="edit-project-goal"
              rows={3}
              maxLength={LIMITS.maxGoalChars}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="例如：给连锁零售客户讲解会员运营方案"
            />
          </div>
          {save.isError && (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage(save.error)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>
              取消
            </Button>
            <Button type="submit" disabled={save.isPending || !name.trim()}>
              {save.isPending ? <Loader2 className="animate-spin" /> : <Save />}
              {save.isPending ? "保存中…" : "保存修改"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
