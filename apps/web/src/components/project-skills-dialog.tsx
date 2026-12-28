import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/empty-state";
import { SkillRepoImportDialog } from "@/components/skill-repo-import-dialog";
import { SkillUploader } from "@/components/skill-uploader";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { AnimatedDisclosure } from "@/components/ui/animated-disclosure";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { apiFetch, errorMessage } from "@/lib/api";
import type { ProjectSkill } from "@/lib/types";

interface SkillSuggestion {
  id: string;
  name: string;
  description: string;
  reason: string;
  draft: string;
  status: "pending" | "accepted" | "dismissed" | "expired";
  createdAt: string;
  expiresAt: string;
}

interface Props {
  projectId: string;
  canEdit: boolean;
  archived: boolean;
  onView: (skillId: string) => void;
  onClose: () => void;
}

/** 项目技能弹窗：列表、查看 / 编辑入口、删除、仓库安装与上传。 */
export function ProjectSkillsDialog({ projectId, canEdit, archived, onView, onClose }: Props) {
  const qc = useQueryClient();
  const [repoOpen, setRepoOpen] = useState(false);
  const [evolutionEnabled, setEvolutionEnabled] = useState(false);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const skills = useQuery({
    queryKey: ["skills", projectId],
    queryFn: () => apiFetch<{ skills: ProjectSkill[] }>(`/api/projects/${projectId}/skills`),
  });
  const suggestions = useQuery({
    queryKey: ["skill-suggestions", projectId],
    queryFn: () => apiFetch<{ suggestions: SkillSuggestion[] }>(`/api/projects/${projectId}/skill-suggestions`),
    enabled: evolutionEnabled,
  });
  const acceptSuggestion = useMutation({
    mutationFn: (suggestionId: string) => apiFetch(`/api/projects/${projectId}/skill-suggestions/${suggestionId}/accept`, { method: "POST", json: {} }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["skill-suggestions", projectId] });
      toast.success("已采纳，将在新会话中起草完整方案");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const dismissSuggestion = useMutation({
    mutationFn: (suggestionId: string) => apiFetch(`/api/projects/${projectId}/skill-suggestions/${suggestionId}/dismiss`, { method: "POST", json: {} }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["skill-suggestions", projectId] });
      toast.success("已忽略");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const toggleEvolution = useMutation({
    mutationFn: (enabled: boolean) => apiFetch(`/api/projects/${projectId}/skill-evolution`, { method: "PATCH", json: { enabled } }),
    onSuccess: (_, enabled) => {
      setEvolutionEnabled(enabled);
      void qc.invalidateQueries({ queryKey: ["project", projectId] });
      toast.success("技能自进化设置已更新");
    },
    onError: (err) => toast.error(errorMessage(err)),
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
    <>
      <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <div className="flex flex-wrap items-center gap-2">
              <DialogTitle>项目技能</DialogTitle>
              {skills.data && <Badge variant="outline">{list.length} 个技能</Badge>}
            </div>
            <DialogDescription>为这个项目补充领域做法，下一次生成生效；平台同名技能优先于项目技能。</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {skills.isLoading && <p className="text-xs text-muted-foreground"><Loader2 className="inline size-3 animate-spin" /> 加载技能…</p>}
            {skills.isError && <ErrorState className="py-4" message={errorMessage(skills.error)} onRetry={() => void skills.refetch()} />}
            {skills.data && list.length === 0 && (
              <div className="rounded-lg border border-dashed border-border/70 bg-muted/40 px-4 py-8 text-center">
                <p className="text-sm text-muted-foreground">项目还没有自定义技能</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {archived ? "项目已归档，恢复后才能上传技能。" : canEdit ? "上传 SKILL.md 或技能包，为模型补充领域做法。" : "有编辑权限的成员上传后，技能会显示在这里。"}
                </p>
              </div>
            )}
            {list.length > 0 && (
              <ul className="max-h-80 space-y-1 overflow-y-auto">
                {list.map((skill) => (
                  <li key={skill.id} className="flex items-start gap-2 rounded-lg bg-muted/60 px-3 py-2 hover:bg-muted">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-mono text-xs font-medium">{skill.name}</p>
                      <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{skill.description}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">{skill.fileCount} 个文件</p>
                      {skill.sourceUrl && <a href={skill.sourceUrl} target="_blank" rel="noreferrer" className="mt-0.5 block truncate text-xs text-primary hover:underline">仓库安装{skill.sourceCommit ? ` · ${skill.sourceCommit.slice(0, 8)}` : ""}</a>}
                    </div>
                    <Button type="button" variant="ghost" size="xs" onClick={() => onView(skill.id)}>{canEdit && !archived ? "编辑" : "查看"}</Button>
                    {canEdit && (
                      <AlertDialog>
                        <AlertDialogTrigger asChild><Button type="button" variant="ghost" size="xs" disabled={archived || remove.isPending} className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive">删除</Button></AlertDialogTrigger>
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
              <div className="flex items-center justify-between gap-2">
                <Button type="button" variant="outline" size="xs" onClick={() => setRepoOpen(true)}>从仓库安装</Button>
                <span className="text-xs text-muted-foreground">支持公开 GitHub 仓库</span>
              </div>
            )}

            {/* Skill 自进化建议开关与建议列表 */}
            {canEdit && !archived && (
              <div className="rounded-lg bg-muted/60 p-3 space-y-3">
                <div className="flex items-start gap-2">
                  <Checkbox
                    id="skill-evolution-enabled"
                    checked={evolutionEnabled}
                    disabled={toggleEvolution.isPending}
                    onCheckedChange={(v) => toggleEvolution.mutate(v === true)}
                    className="mt-0.5"
                  />
                  <div className="space-y-0.5">
                    <Label htmlFor="skill-evolution-enabled" className="text-sm font-medium">技能自进化建议</Label>
                    <p className="text-xs text-muted-foreground">
                      {evolutionEnabled
                        ? "已开启。Agent 在任务收尾时分析可复用经验并推荐技能；采纳后在新会话中起草完整方案，校验后才入库。30 天未采纳自动过期。"
                        : "默认关闭。开启后 Agent 可以在任务收尾时推荐可复用的技能建议。"}
                    </p>
                  </div>
                </div>
                {evolutionEnabled && (
                  <div>
                    <Button type="button" variant="outline" size="xs" onClick={() => setSuggestionsOpen(!suggestionsOpen)}>
                      {suggestionsOpen ? "收起建议" : `查看建议（${suggestions.data?.suggestions.filter((s) => s.status === "pending").length ?? 0} 条待处理）`}
                    </Button>
                    <AnimatedDisclosure open={suggestionsOpen} id="skill-suggestions-list" className="mt-2 space-y-2">
                        {suggestions.isLoading && <p className="text-xs text-muted-foreground">加载建议…</p>}
                        {suggestions.isError && <p className="text-xs text-destructive">{errorMessage(suggestions.error)}</p>}
                        {suggestions.data && suggestions.data.suggestions.filter((s) => s.status === "pending").length === 0 && (
                          <p className="text-xs text-muted-foreground">暂无待处理建议</p>
                        )}
                        {suggestions.data?.suggestions.filter((s) => s.status === "pending").map((s) => (
                          <div key={s.id} className="rounded-lg bg-background p-3 space-y-2">
                            <div className="flex items-start gap-2">
                              <div className="min-w-0 flex-1">
                                <p className="font-mono text-xs font-medium">{s.name}</p>
                                <p className="mt-0.5 text-xs text-muted-foreground line-clamp-2">{s.description}</p>
                                <p className="mt-0.5 text-xs text-muted-foreground">{s.reason}</p>
                              </div>
                            </div>
                            <div className="flex gap-2">
                              <Button type="button" variant="outline" size="xs" disabled={acceptSuggestion.isPending} onClick={() => acceptSuggestion.mutate(s.id)}>采纳并起草</Button>
                              <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" disabled={dismissSuggestion.isPending} onClick={() => dismissSuggestion.mutate(s.id)}>忽略</Button>
                            </div>
                          </div>
                        ))}
                    </AnimatedDisclosure>
                  </div>
                )}
              </div>
            )}
            {canEdit && <SkillUploader key={projectId} projectId={projectId} disabled={archived} />}
          </div>
        </DialogContent>
      </Dialog>
      {repoOpen && <SkillRepoImportDialog scope="project" projectId={projectId} onClose={() => setRepoOpen(false)} />}
    </>
  );
}
