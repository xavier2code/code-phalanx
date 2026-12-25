import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileUp, FolderGit2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { LIMITS } from "@phalanx/shared";
import { EmptyState, ErrorState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { SkillDialog } from "@/components/skill-dialog";
import { SkillRepoImportDialog } from "@/components/skill-repo-import-dialog";
import { SkillUploadDialog } from "@/components/skill-upload-dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { apiFetch, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import type { ProjectSkill } from "@/lib/types";

export default function PlatformSkills() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const isAdmin = user.role === "admin";
  const [selected, setSelected] = useState<string | null>(null);
  const [repoOpen, setRepoOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const custom = useQuery({
    queryKey: ["platform-skills"],
    queryFn: () => apiFetch<{ skills: ProjectSkill[] }>("/api/platform/skills"),
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/platform/skills/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["platform-skills"] });
      toast.success("平台技能已删除，下一次生成生效");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const list = custom.data?.skills ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="技能"
        description="查看和配置平台技能，对所有项目生效；项目自己的技能在项目详情内管理。平台技能变更从下一次生成开始生效。"
        actions={
          isAdmin ? (
            <>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" variant="outline" size="icon-sm" aria-label="上传技能文件" onClick={() => setUploadOpen(true)}>
                    <FileUp />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>上传技能文件</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" variant="outline" size="icon-sm" aria-label="从仓库安装" onClick={() => setRepoOpen(true)}>
                    <FolderGit2 />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>从仓库安装</TooltipContent>
              </Tooltip>
            </>
          ) : (
            <Badge variant="outline">只读</Badge>
          )
        }
      />

      <section className="space-y-3">
        {custom.isLoading && <Skeleton className="h-32 w-full" />}
        {custom.isError && <ErrorState message={errorMessage(custom.error)} onRetry={() => void custom.refetch()} />}
        {custom.data && list.length === 0 && <EmptyState className="py-10" decor="none" title="还没有平台自定义技能" description={isAdmin ? "点右上角上传 SKILL.md、技能文件夹或 zip，为所有项目补充通用能力；也可以从公开仓库安装" : "管理员上传后，这里会显示对所有项目生效的技能"} />}
        <div className="grid gap-3 md:grid-cols-2">
          {list.map((skill) => (
            <Card key={skill.id}>
              <CardHeader>
                <div className="flex flex-wrap items-center gap-2"><CardTitle className="font-mono text-base">{skill.name}</CardTitle><Badge variant="outline">全平台</Badge><Badge variant="secondary">{skill.fileCount} 个文件</Badge></div>
                <CardDescription>{skill.description}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-xs text-muted-foreground">更新于 {new Date(skill.updatedAt).toLocaleString("zh-CN")}</p>
                {skill.sourceUrl && <a href={skill.sourceUrl} target="_blank" rel="noreferrer" className="block truncate font-mono text-[11px] text-primary hover:underline" title={skill.sourceCommit ? `${skill.sourceUrl}@${skill.sourceCommit}` : skill.sourceUrl}>仓库安装{skill.sourceCommit ? ` · ${skill.sourceCommit.slice(0, 8)}` : ""}</a>}
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => setSelected(skill.id)}>{isAdmin ? "查看 / 编辑" : "查看"}</Button>
                  {isAdmin && (
                    <AlertDialog>
                      <AlertDialogTrigger asChild><Button type="button" variant="ghost" size="sm" className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive">删除</Button></AlertDialogTrigger>
                      <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>删除平台技能</AlertDialogTitle><AlertDialogDescription>删除「{skill.name}」后，所有项目从下一次生成开始都不会再加载它，附带文件也会一并删除。项目自己的同名技能将恢复生效。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => remove.mutate(skill.id)}>删除平台技能</AlertDialogAction></AlertDialogFooter></AlertDialogContent>
                    </AlertDialog>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>

      {uploadOpen && <SkillUploadDialog projectId="platform" endpoint="/api/platform/skills" listQueryKey={["platform-skills"]} maxSkills={LIMITS.maxPlatformSkills} scopeLabel="平台" onClose={() => setUploadOpen(false)} />}
      {repoOpen && <SkillRepoImportDialog scope="platform" onClose={() => setRepoOpen(false)} />}
      {selected && <SkillDialog projectId="platform" skillId={selected} endpoint={`/api/platform/skills/${selected}`} listQueryKey={["platform-skills"]} platform canEdit={isAdmin} archived={false} onClose={() => setSelected(null)} />}
    </div>
  );
}
