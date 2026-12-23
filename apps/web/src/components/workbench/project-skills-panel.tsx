import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/empty-state";
import { SkillRepoImportDialog } from "@/components/skill-repo-import-dialog";
import { SkillUploader } from "@/components/skill-uploader";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { apiFetch, errorMessage } from "@/lib/api";
import type { ProjectSkill } from "@/lib/types";

interface Props {
  projectId: string;
  canEdit: boolean;
  archived: boolean;
  onView: (skillId: string) => void;
}

/** main 的项目技能能力，嵌入现有运行区滚动容器，避免占用固定创作区。 */
export function ProjectSkillsPanel({ projectId, canEdit, archived, onView }: Props) {
  const qc = useQueryClient();
  const [repoOpen, setRepoOpen] = useState(false);
  const skills = useQuery({
    queryKey: ["skills", projectId],
    queryFn: () => apiFetch<{ skills: ProjectSkill[] }>(`/api/projects/${projectId}/skills`),
  });
  const remove = useMutation({
    mutationFn: (skillId: string) => apiFetch(`/api/projects/${projectId}/skills/${skillId}`, { method: "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["skills", projectId] });
      void qc.invalidateQueries({ queryKey: ["project", projectId] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const list = skills.data?.skills ?? [];
  return (
    <details className="rounded-lg border border-border/70 bg-card">
      <summary className="flex cursor-pointer items-center gap-2 px-3 py-2 text-xs font-medium hover:bg-muted/50">
        项目技能{list.length > 0 ? `（${list.length}）` : "（可选）"}
        <span className="ml-auto text-[10px] font-normal text-muted-foreground">下一次生成生效</span>
      </summary>
      <div className="border-t border-border/70 px-3 pb-3">
        {skills.isLoading && <p className="pt-3 text-xs text-muted-foreground"><Loader2 className="inline size-3 animate-spin" /> 加载技能…</p>}
        {skills.isError && <ErrorState className="py-4" message={errorMessage(skills.error)} onRetry={() => void skills.refetch()} />}
        {skills.data && list.length === 0 && <p className="pt-3 text-xs text-muted-foreground">上传 SKILL.md 或技能包，为模型补充领域做法。</p>}
        {list.length > 0 && (
          <ul className="max-h-56 space-y-1 overflow-y-auto py-2">
            {list.map((skill) => (
              <li key={skill.id} className="flex items-start gap-2 rounded-md px-2 py-2 hover:bg-muted/60">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-xs font-medium">{skill.name}</p>
                  <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{skill.description}</p>
                  <p className="mt-0.5 text-[10px] text-muted-foreground">{skill.fileCount} 个文件</p>
                  {skill.sourceUrl && <a href={skill.sourceUrl} target="_blank" rel="noreferrer" className="mt-0.5 block truncate text-[10px] text-primary hover:underline">仓库安装{skill.sourceCommit ? ` · ${skill.sourceCommit.slice(0, 8)}` : ""}</a>}
                </div>
                <Button type="button" variant="ghost" size="xs" onClick={() => onView(skill.id)}>{canEdit && !archived ? "编辑" : "查看"}</Button>
                {canEdit && (
                  <AlertDialog>
                    <AlertDialogTrigger asChild><Button type="button" variant="ghost" size="xs" disabled={archived || remove.isPending}>删除</Button></AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader><AlertDialogTitle>删除技能</AlertDialogTitle><AlertDialogDescription>确定删除「{skill.name}」及其附带文件？之后的生成不再加载。</AlertDialogDescription></AlertDialogHeader>
                      <AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => remove.mutate(skill.id)}>删除</AlertDialogAction></AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                )}
              </li>
            ))}
          </ul>
        )}
        {canEdit && !archived && (
          <div className="flex items-center justify-between gap-2 pt-3">
            <Button type="button" variant="outline" size="xs" onClick={() => setRepoOpen(true)}>从仓库安装</Button>
            <span className="text-[10px] text-muted-foreground">支持公开 GitHub 仓库</span>
          </div>
        )}
        {canEdit && <SkillUploader key={projectId} projectId={projectId} disabled={archived} />}
        {repoOpen && <SkillRepoImportDialog scope="project" projectId={projectId} onClose={() => setRepoOpen(false)} />}
      </div>
    </details>
  );
}
