import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LIMITS } from "@phalanx/shared";
import { Loader2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch, errorMessage } from "@/lib/api";
import type { ProjectSkillDetail } from "@/lib/types";

const MAX_KB = Math.round(LIMITS.maxSkillBytes / 1024);

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    const mb = bytes / (1024 * 1024);
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)}MB`;
  }
  if (bytes >= 1024) {
    const kb = bytes / 1024;
    return `${Number.isInteger(kb) ? kb : kb.toFixed(1)}KB`;
  }
  return `${bytes}B`;
}

interface SkillDialogProps {
  projectId: string;
  skillId: string;
  endpoint?: string;
  listQueryKey?: readonly unknown[];
  platform?: boolean;
  /** 是否具备编辑权限（editor+ / admin）；归档时即使有权限也只读 */
  canEdit: boolean;
  archived: boolean;
  onClose: () => void;
}

/** 查看 / 编辑单个项目或平台技能。由父组件在打开时挂载，关闭即卸载。 */
export function SkillDialog({ projectId, skillId, endpoint, listQueryKey, platform = false, canEdit, archived, onClose }: SkillDialogProps) {
  const detailEndpoint = endpoint ?? `/api/projects/${projectId}/skills/${skillId}`;
  const detail = useQuery({
    queryKey: ["skill", detailEndpoint, skillId],
    queryFn: () =>
      apiFetch<{ skill: ProjectSkillDetail }>(detailEndpoint),
  });
  const editable = canEdit && !archived;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{editable ? "编辑技能" : "查看技能"}</DialogTitle>
          <DialogDescription>
            {editable
              ? "修改 SKILL.md 全文，保存后下一次生成生效。frontmatter 里的 name 与 description 会进入模型技能索引。"
              : archived
                ? "项目已归档，恢复后才能编辑技能；当前为只读查看。"
                : "只读权限：可查看 SKILL.md 全文，编辑需要项目所有者或可编辑成员。"}
          </DialogDescription>
        </DialogHeader>
        {detail.isLoading && (
          <div className="space-y-2">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-64 w-full rounded-lg" />
          </div>
        )}
        {detail.isError && (
          <ErrorState
            message={errorMessage(detail.error)}
            onRetry={() => void detail.refetch()}
          />
        )}
        {detail.data && (
          <SkillEditor
            key={`${skillId}:${detail.data.skill.updatedAt}`}
            projectId={projectId}
            endpoint={detailEndpoint}
            listQueryKey={listQueryKey}
            platform={platform}
            skill={detail.data.skill}
            editable={editable}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

interface SkillEditorProps {
  projectId: string;
  endpoint: string;
  listQueryKey?: readonly unknown[];
  platform: boolean;
  skill: ProjectSkillDetail;
  editable: boolean;
  onClose: () => void;
}

function SkillEditor({ projectId, endpoint, listQueryKey, platform, skill, editable, onClose }: SkillEditorProps) {
  const qc = useQueryClient();
  const [content, setContent] = useState(skill.content);

  const save = useMutation({
    mutationFn: () =>
      apiFetch<{ skill: ProjectSkillDetail }>(endpoint, { method: "PATCH", json: { content } }),
    onSuccess: (data) => {
      void qc.invalidateQueries({ queryKey: listQueryKey ?? ["skills", projectId] });
      void qc.invalidateQueries({ queryKey: ["skill", endpoint, skill.id] });
      if (!platform) void qc.invalidateQueries({ queryKey: ["project", projectId] });
      toast.success(`技能「${data.skill.name}」已保存，下一次生成生效`);
      onClose();
    },
  });

  const dirty = content !== skill.content;
  const byteLength = new TextEncoder().encode(content).length;
  const tooLarge = byteLength > LIMITS.maxSkillBytes;

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!editable || !dirty || tooLarge || !content.trim()) return;
    save.mutate();
  };

  return (
    <form onSubmit={onSubmit} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="truncate font-mono text-foreground">{skill.name}</span>
        <span className={tooLarge ? "text-destructive tabular-nums" : "tabular-nums"}>
          {byteLength} / {MAX_KB}KB
        </span>
      </div>
      <Textarea
        aria-label="SKILL.md 内容"
        value={content}
        onChange={(e) => setContent(e.target.value)}
        readOnly={!editable}
        spellCheck={false}
        rows={18}
        className="max-h-[55vh] min-h-72 resize-y overflow-y-auto bg-muted/30 font-mono text-xs leading-relaxed"
      />
      <p className="text-xs leading-relaxed text-muted-foreground">
        开头必须是 --- 包起来的 frontmatter（含 name 与 description），后面是技能正文；name 只能包含小写字母、数字和连字符。
      </p>
      {skill.files.length > 0 && (
        <div className="rounded-lg border border-border/70">
          <p className="border-b border-border/70 px-3 py-2 text-xs text-muted-foreground">
            附带文件（{skill.files.length} 个，随技能目录提供给模型；当前仅支持上传与查看清单）
          </p>
          <ul aria-label="技能附带文件" className="max-h-32 overflow-y-auto px-3 py-1.5">
            {skill.files.map((file) => (
              <li
                key={file.path}
                className="flex items-center justify-between gap-3 py-1 font-mono text-xs"
              >
                <span className="truncate text-foreground" title={file.path}>
                  {file.path}
                </span>
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {formatBytes(file.sizeBytes)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {save.isError && (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(save.error)}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>
          {editable ? "取消" : "关闭"}
        </Button>
        {editable && (
          <Button
            type="submit"
            disabled={save.isPending || !dirty || !content.trim() || tooLarge}
          >
            {save.isPending && <Loader2 className="animate-spin" />}
            {save.isPending ? "保存中…" : "保存修改"}
          </Button>
        )}
      </DialogFooter>
    </form>
  );
}
