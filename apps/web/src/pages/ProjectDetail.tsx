import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  COMPACTED_BADGE_REASON,
  isTerminalRunStatus,
  LIMITS,
  type ProviderPreset,
} from "@phalanx/shared";
import {
  ChevronDown,
  Loader2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { toast } from "sonner";
import { EmptyState, ErrorState } from "@/components/empty-state";
import { MaterialUploader } from "@/components/material-uploader";
import { PageHeader } from "@/components/page-header";
import { ProjectEditDialog } from "@/components/project-edit-dialog";
import { ProjectMembersDialog } from "@/components/project-members-dialog";
import { PromptLibraryDialog } from "@/components/prompt-library-dialog";
import { ReasonTip } from "@/components/reason-tip";
import { RunStream } from "@/components/run-stream";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { SessionDialog } from "@/components/session-dialog";
import { ShareDialog } from "@/components/share-dialog";
import { SkillDialog } from "@/components/skill-dialog";
import { SkillUploader } from "@/components/skill-uploader";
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
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useUrlState } from "@/hooks/use-url-state";
import { apiFetch, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { requestNotifyPermission } from "@/lib/notify";
import { runFailureAdvice } from "@/lib/run-advice";
import { materialStatusMeta, projectRoleMeta, runStatusMeta } from "@/lib/status";
import type { Material, Project, ProjectAccessRole, ProjectSkill, Run, Version } from "@/lib/types";
import { cn, formatRelativeTime } from "@/lib/utils";

interface ComposeDraft {
  prompt: string;
  materialIds: string[];
}

const draftKeyFor = (projectId: string) => `phalanx:project-draft:${projectId}`;
const DRAFT_TOAST_ID = "project-draft-restored";

function readDraft(projectId: string): ComposeDraft | null {
  try {
    const raw = localStorage.getItem(draftKeyFor(projectId));
    if (!raw) return null;
    const d = JSON.parse(raw) as Partial<ComposeDraft>;
    return {
      prompt: typeof d.prompt === "string" ? d.prompt : "",
      materialIds: Array.isArray(d.materialIds)
        ? d.materialIds.filter((m): m is string => typeof m === "string")
        : [],
    };
  } catch {
    return null;
  }
}

function clearDraft(projectId: string) {
  try {
    localStorage.removeItem(draftKeyFor(projectId));
  } catch {
    // 存储不可用时静默放弃草稿
  }
}

function ListSkeleton({ rows = 2 }: { rows?: number }) {
  return (
    <div className="space-y-4">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="space-y-2">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      ))}
    </div>
  );
}

export default function ProjectDetail() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const { user } = useAuth();

  const project = useQuery({
    queryKey: ["project", id],
    queryFn: () => apiFetch<{ project: Project; role: ProjectAccessRole }>(`/api/projects/${id}`),
    enabled: !!id,
  });
  const materials = useQuery({
    queryKey: ["materials", id],
    queryFn: () => apiFetch<{ materials: Material[] }>(`/api/projects/${id}/materials`),
    enabled: !!id,
    refetchInterval: (q) => {
      const list = q.state.data?.materials ?? [];
      return list.some((m) => m.status === "pending" || m.status === "converting") ? 3000 : false;
    },
  });
  const runs = useQuery({
    queryKey: ["runs", id],
    queryFn: () => apiFetch<{ runs: Run[] }>(`/api/projects/${id}/runs`),
    enabled: !!id,
    refetchInterval: (q) => {
      const list = q.state.data?.runs ?? [];
      return list.some((r) => !isTerminalRunStatus(r.status)) ? 4000 : false;
    },
  });
  const skills = useQuery({
    queryKey: ["skills", id],
    queryFn: () => apiFetch<{ skills: ProjectSkill[] }>(`/api/projects/${id}/skills`),
    enabled: !!id,
  });
  const versions = useQuery({
    queryKey: ["versions", id],
    queryFn: () => apiFetch<{ versions: Version[] }>(`/api/projects/${id}/versions`),
    enabled: !!id,
  });
  const credentials = useQuery({
    queryKey: ["credentials"],
    queryFn: () =>
      apiFetch<{ credentials: Array<{ id: string; provider: string; defaultModel: string | null; isDefault: boolean }> }>(
        "/api/settings/credentials",
      ),
  });
  const providers = useQuery({
    queryKey: ["providers"],
    queryFn: () => apiFetch<{ providers: ProviderPreset[] }>("/api/settings/providers"),
  });

  const [prompt, setPrompt] = useState("");
  const [credentialId, setCredentialId] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [materialsOpen, setMaterialsOpen] = useState(false);
  // null = 跟随默认（有技能时自动展开）
  const [skillsOpen, setSkillsOpen] = useState<boolean | null>(null);
  const [skillDialogId, setSkillDialogId] = useState<string | null>(null);
  const [historyTab, setHistoryTab] = useState<"versions" | "runs">("versions");
  const [editOpen, setEditOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  // null = 关闭；打开时 versionId 可空（弹窗默认选最新版本）
  const [shareTarget, setShareTarget] = useState<{ versionId: string | null } | null>(null);
  const [promptLibraryOpen, setPromptLibraryOpen] = useState(false);
  const [sessionOpen, setSessionOpen] = useState(false);
  const [previewVersionId, setPreviewVersionId] = useState<string | null>(null);
  const [viewingRunParam, setViewingRunParam] = useUrlState("run");
  const viewingRunId = viewingRunParam || null;
  const autoOpenedRef = useRef<string | null>(null);
  const lastProjectIdRef = useRef<string | null>(null);
  const composeRef = useRef<HTMLDivElement | null>(null);

  // 切换项目：重置本地状态并恢复该项目未提交的草稿（每个项目只恢复一次）
  useEffect(() => {
    if (!id || lastProjectIdRef.current === id) return;
    const switching = lastProjectIdRef.current !== null;
    lastProjectIdRef.current = id;
    setPrompt("");
    setSelected(new Set());
    if (switching) {
      setEditOpen(false);
      setMembersOpen(false);
      setShareTarget(null);
      setPromptLibraryOpen(false);
      setSessionOpen(false);
      setMaterialsOpen(false);
      setSkillsOpen(null);
      setSkillDialogId(null);
      autoOpenedRef.current = null;
      setViewingRunParam("");
      toast.dismiss(DRAFT_TOAST_ID);
    }
    const draft = readDraft(id);
    if (!draft) return;
    if (!draft.prompt.trim() && draft.materialIds.length === 0) {
      clearDraft(id);
      return;
    }
    if (draft.prompt) setPrompt(draft.prompt);
    if (draft.materialIds.length > 0) setSelected(new Set(draft.materialIds));
    toast.info("已恢复上次的内容", {
      id: DRAFT_TOAST_ID,
      action: {
        label: "丢弃",
        onClick: () => {
          clearDraft(id);
          setPrompt("");
          setSelected(new Set());
        },
      },
    });
  }, [id, setViewingRunParam]);

  // 草稿防丢：提示词与勾选材料防抖 500ms 写入 localStorage；清空时删除
  useEffect(() => {
    if (!id || lastProjectIdRef.current !== id) return;
    const timer = window.setTimeout(() => {
      const key = draftKeyFor(id);
      try {
        if (!prompt.trim() && selected.size === 0) localStorage.removeItem(key);
        else {
          localStorage.setItem(
            key,
            JSON.stringify({ prompt, materialIds: [...selected] } satisfies ComposeDraft),
          );
        }
      } catch {
        // 存储不可用时放弃草稿，不打断输入
      }
    }, 500);
    return () => window.clearTimeout(timer);
  }, [id, prompt, selected]);

  // 恢复的勾选可能指向已删除或尚未解析完成的材料：材料列表就绪后剔除无效项
  useEffect(() => {
    if (materials.isPlaceholderData) return;
    const list = materials.data?.materials;
    if (!list) return;
    const valid = new Set(list.filter((m) => m.status === "ready").map((m) => m.id));
    setSelected((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const mid of prev) {
        if (valid.has(mid)) next.add(mid);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [materials.data, materials.isPlaceholderData]);

  const liveRun = runs.isPlaceholderData
    ? undefined
    : runs.data?.runs.find((r) => !isTerminalRunStatus(r.status));

  // 默认使用用户的默认 Key；删除后自动回退到当前默认项
  useEffect(() => {
    const list = credentials.data?.credentials;
    if (!list) return;
    if (credentialId && list.some((c) => c.id === credentialId)) return;
    const def = list.find((c) => c.isDefault) ?? list[0];
    setCredentialId(def?.id ?? "");
  }, [credentials.data, credentialId]);

  // 有活跃任务时自动在创作区下方展示过程，但不滚动页面、不抢夺浏览位置
  useEffect(() => {
    if (liveRun && !viewingRunParam && autoOpenedRef.current !== liveRun.id) {
      autoOpenedRef.current = liveRun.id;
      setViewingRunParam(liveRun.id);
    }
  }, [liveRun, viewingRunParam, setViewingRunParam]);

  const viewedRun = viewingRunId
    ? runs.data?.runs.find((r) => r.id === viewingRunId)
    : undefined;

  useEffect(() => {
    if (viewingRunParam && runs.data && !runs.isPlaceholderData && !viewedRun) {
      setViewingRunParam("");
    }
  }, [viewingRunParam, runs.data, runs.isPlaceholderData, viewedRun, setViewingRunParam]);

  const handleRunDone = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["runs", id] });
    void qc.invalidateQueries({ queryKey: ["versions", id] });
    void qc.invalidateQueries({ queryKey: ["project", id] });
  }, [qc, id]);

  const startRun = useMutation({
    mutationFn: () =>
      apiFetch<{ run: Run }>(`/api/projects/${id}/runs`, {
        method: "POST",
        json: {
          prompt,
          materialIds: selected.size > 0 ? [...selected] : undefined,
          credentialId: credentialId || undefined,
        },
      }),
    onSuccess: ({ run }) => {
      // 提示词与勾选**故意不清空**：迭代就是在上一版提示词上改，失败时也不必重打一遍。
      // 草稿仍由防抖 effect 继续写回 localStorage；需要重来时用户点「清空」。
      toast.dismiss(DRAFT_TOAST_ID);
      autoOpenedRef.current = run.id;
      setViewingRunParam(run.id);
      qc.setQueryData<{ runs: Run[] }>(["runs", id], (old) =>
        old ? { runs: [run, ...old.runs.filter((r) => r.id !== run.id)] } : { runs: [run] },
      );
      void qc.invalidateQueries({ queryKey: ["runs", id] });
    },
  });

  const cancelRun = useMutation({
    mutationFn: (runId: string) =>
      apiFetch(`/api/runs/${runId}/cancel`, { method: "POST", json: {} }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["runs", id] }),
  });

  const activate = useMutation({
    mutationFn: (versionId: string) =>
      apiFetch(`/api/projects/${id}/versions/${versionId}/activate`, {
        method: "POST",
        json: {},
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["project", id] });
      void qc.invalidateQueries({ queryKey: ["versions", id] });
    },
  });

  /** 从历史版本继续创作：把该版本源码放回工作区并发布为新版本（不调模型，走 worker 队列） */
  const restoreVersion = useMutation({
    mutationFn: (versionId: string) =>
      apiFetch<{ run: Run }>(`/api/projects/${id}/versions/${versionId}/restore`, {
        method: "POST",
        json: {},
      }),
    onSuccess: ({ run }) => {
      qc.setQueryData<{ runs: Run[] }>(["runs", id], (old) =>
        old ? { runs: [run, ...old.runs.filter((r) => r.id !== run.id)] } : { runs: [run] },
      );
      autoOpenedRef.current = run.id;
      setViewingRunParam(run.id);
      toast.success("已加入队列：恢复完成后会发布为新版本");
      void qc.invalidateQueries({ queryKey: ["runs", id] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const setArchived = useMutation({
    mutationFn: (archived: boolean) =>
      apiFetch<{ project: Project }>(`/api/projects/${id}`, {
        method: "PATCH",
        json: { status: archived ? "archived" : "active" },
      }),
    onSuccess: (data) => {
      // PATCH 只返回 project，这里合并回缓存，避免把 GET 附带的 role 冲掉
      qc.setQueryData<{ project: Project; role: ProjectAccessRole }>(["project", id], (old) =>
        old ? { ...old, project: data.project } : old,
      );
      void qc.invalidateQueries({ queryKey: ["projects"] });
      toast.success(data.project.status === "archived" ? "项目已归档" : "项目已恢复");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const removeMaterial = useMutation({
    mutationFn: (materialId: string) =>
      apiFetch(`/api/projects/${id}/materials/${materialId}`, { method: "DELETE" }),
    onSuccess: (_data, materialId) => {
      setSelected((prev) => {
        if (!prev.has(materialId)) return prev;
        const next = new Set(prev);
        next.delete(materialId);
        return next;
      });
      void qc.invalidateQueries({ queryKey: ["materials", id] });
      void qc.invalidateQueries({ queryKey: ["project", id] });
    },
  });

  const removeSkill = useMutation({
    mutationFn: (skillId: string) =>
      apiFetch(`/api/projects/${id}/skills/${skillId}`, { method: "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["skills", id] });
      void qc.invalidateQueries({ queryKey: ["project", id] });
    },
  });

  const archived = project.data?.project.status === "archived";
  const currentVersionId = project.data?.project.currentVersionId ?? null;
  const role = project.data?.role;
  // 只读成员（viewer）不能上传/删除材料、发起或取消运行、切换版本；成员管理与归档仅 owner / admin
  const canEdit = role === "owner" || role === "editor" || role === "admin";
  const canManage = role === "owner" || role === "admin";

  // 当前版本变化时，预览跟随到最新当前版本；手动查看历史版本只影响本次预览，不改当前指针
  useEffect(() => {
    setPreviewVersionId(currentVersionId);
  }, [currentVersionId]);

  const onSubmitRun = (e: FormEvent) => {
    e.preventDefault();
    if (archived || !canEdit) return;
    // 必须在用户手势里申请通知权限；拒绝也没关系，结束时仍有站内 toast
    requestNotifyPermission();
    startRun.mutate();
  };

  const toggleMaterial = (mid: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(mid)) next.delete(mid);
      else next.add(mid);
      return next;
    });
  };

  const clearCompose = () => {
    setPrompt("");
    setSelected(new Set());
    clearDraft(id);
    toast.dismiss(DRAFT_TOAST_ID);
  };

  /** 把某次运行的提示词与材料回填到创作区：失败重试 / 基于上一版再改都不必重打 */
  const fillComposeFromRun = (r: Run) => {
    setPrompt(r.prompt);
    // 失效或已删除的材料由下面的「恢复勾选与就绪材料取交集」effect 剔除
    setSelected(new Set(r.materialIds ?? []));
    setMaterialsOpen(true);
    composeRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    toast.info("已填入创作区，可修改后重新生成");
  };

  if (project.isLoading) {
    return (
      <div className="space-y-6">
        <div className="space-y-2">
          <Skeleton className="h-7 w-56" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <div className="grid gap-4 xl:grid-cols-[minmax(0,0.95fr)_minmax(0,1.35fr)]">
          <Skeleton className="h-96 rounded-xl" />
          <Skeleton className="h-96 rounded-xl" />
        </div>
        <Skeleton className="h-40 rounded-xl" />
      </div>
    );
  }
  if (project.isError) {
    return (
      <Card>
        <ErrorState
          message={errorMessage(project.error)}
          onRetry={() => void project.refetch()}
        />
      </Card>
    );
  }
  if (!project.data) return null;

  const p = project.data.project;
  const allVersions = versions.data?.versions ?? [];
  const previewVersion =
    allVersions.find((v) => v.id === previewVersionId) ??
    allVersions.find((v) => v.id === p.currentVersionId);
  const latestRun = runs.data?.runs[0];
  const readyMaterialCount = materials.data?.materials.filter((m) => m.status === "ready").length ?? 0;
  const skillCount = skills.data?.skills.length ?? 0;
  const skillsExpanded = skillsOpen ?? skillCount > 0;

  const skillsSection = (
    <div className="rounded-lg border border-border/70">
      <button
        type="button"
        onClick={() => setSkillsOpen(!skillsExpanded)}
        aria-expanded={skillsExpanded}
        aria-controls="project-skills-panel"
        className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/60"
      >
        <span className="flex-1">
          项目技能{skillCount > 0 ? `（${skillCount} 个）` : canEdit ? "（可选）" : "（暂无）"}
        </span>
        <ChevronDown
          className={cn(
            "size-4 shrink-0 transition-transform duration-300 ease-spring",
            skillsExpanded && "rotate-180",
          )}
          aria-hidden="true"
        />
      </button>

      <div id="project-skills-panel" className="collapse-grid" data-open={skillsExpanded}>
        <div className="min-h-0 overflow-hidden" inert={!skillsExpanded || undefined}>
          <div className="border-t border-border/70 px-3 pb-3">
            {skills.isLoading && <div className="pt-3"><ListSkeleton rows={1} /></div>}
            {skills.isError && (
              <ErrorState
                className="py-6"
                message={errorMessage(skills.error)}
                onRetry={() => void skills.refetch()}
              />
            )}
            {skills.data && skills.data.skills.length === 0 && (
              <p className="pt-3 text-xs text-muted-foreground">
                {canEdit
                  ? "上传 SKILL.md 或含脚本、参考文档、素材的技能包（文件夹 / .zip），为模型补充领域做法；下一次生成生效"
                  : "项目还没有上传自定义技能"}
              </p>
            )}
            {skills.data && skills.data.skills.length > 0 && (
              <ul className="max-h-64 space-y-1 overflow-y-auto pt-2">
              {skills.data.skills.map((sk) => {
                const deleteButton = (disabled: boolean) => (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={disabled}
                    className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  >
                    删除
                  </Button>
                );
                return (
                  <li key={sk.id} className="flex items-start gap-2.5 rounded-lg px-2 py-2 hover:bg-muted/60">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2">
                        <p className="truncate font-mono text-sm font-medium">{sk.name}</p>
                        {sk.fileCount > 1 && (
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {sk.fileCount} 个文件
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                        {sk.description}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => setSkillDialogId(sk.id)}
                      >
                        {canEdit && !archived ? "编辑" : "查看"}
                      </Button>
                      {canEdit && (archived ? (
                        <ReasonTip reason="项目已归档，恢复后才能删除技能">
                          {deleteButton(true)}
                        </ReasonTip>
                      ) : (
                        <AlertDialog>
                          <AlertDialogTrigger asChild>
                            {deleteButton(removeSkill.isPending)}
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>删除技能</AlertDialogTitle>
                              <AlertDialogDescription>
                                确定删除技能「{sk.name}」？其附带文件也会一并删除，之后的生成将不再加载它。
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>取消</AlertDialogCancel>
                              <AlertDialogAction
                                variant="destructive"
                                onClick={() => removeSkill.mutate(sk.id)}
                              >
                                删除
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      ))}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {removeSkill.isError && (
            <p role="alert" className="mt-2 text-xs text-destructive">
              {errorMessage(removeSkill.error)}
            </p>
          )}
          {canEdit && <SkillUploader key={id} projectId={id} disabled={archived} />}
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={p.name}
        description={
          archived || p.goal || (role && role !== "owner") ? (
            <span className="inline-flex flex-wrap items-center gap-2">
              {role && role !== "owner" && (
                <Badge variant={projectRoleMeta(role).variant}>
                  {projectRoleMeta(role).label}
                </Badge>
              )}
              {archived && <Badge variant="outline">已归档</Badge>}
              {p.goal && <span>{p.goal}</span>}
            </span>
          ) : undefined
        }
        actions={
          <>
            {p.currentVersionId && (
              <Button asChild size="sm" rolling>
                <a
                  href={`/api/projects/${p.id}/versions/${p.currentVersionId}/preview`}
                  target="_blank"
                  rel="noreferrer"
                >
                  打开预览
                </a>
              </Button>
            )}
            <Button type="button" variant="outline" size="sm" onClick={() => setSessionOpen(true)}>
              会话{p.sessionStats?.contextUsage?.percent != null ? ` ${p.sessionStats.contextUsage.percent.toFixed(0)}%` : ""}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setShareTarget({ versionId: p.currentVersionId })}>
              分享
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setMembersOpen(true)}
            >
              成员
            </Button>
            {canEdit && (
              <Button type="button" variant="outline" size="sm" onClick={() => setEditOpen(true)}>
                编辑
              </Button>
            )}
            {canManage && (archived ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setArchived.mutate(false)}
                disabled={setArchived.isPending}
              >
                恢复
              </Button>
            ) : (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button type="button" variant="outline" size="sm" disabled={setArchived.isPending}>
                    归档
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>归档项目</AlertDialogTitle>
                    <AlertDialogDescription>
                      归档后所有成员都不能再上传材料或生成新版本；历史版本、预览与源码下载不受影响，随时可以恢复。
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>取消</AlertDialogCancel>
                    <AlertDialogAction onClick={() => setArchived.mutate(true)}>
                      归档
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ))}
          </>
        }
      />

      {editOpen && <ProjectEditDialog project={p} onClose={() => setEditOpen(false)} />}
      {membersOpen && (
        <ProjectMembersDialog
          projectId={p.id}
          canManage={canManage}
          currentUserId={user.id}
          onClose={() => setMembersOpen(false)}
        />
      )}

      {shareTarget && (
        <ShareDialog
          projectId={p.id}
          versions={allVersions}
          initialVersionId={shareTarget.versionId}
          canEdit={canEdit}
          archived={archived}
          onClose={() => setShareTarget(null)}
        />
      )}

      {promptLibraryOpen && (
        <PromptLibraryDialog
          projectId={p.id}
          currentPrompt={prompt}
          canEdit={canEdit}
          archived={archived}
          onApply={setPrompt}
          onClose={() => setPromptLibraryOpen(false)}
        />
      )}
      {sessionOpen && (
        <SessionDialog
          projectId={p.id}
          canEdit={canEdit}
          archived={archived}
          hasActiveRun={Boolean(liveRun)}
          hasCredential={(credentials.data?.credentials.length ?? 0) > 0}
          onClose={() => setSessionOpen(false)}
        />
      )}
      {skillDialogId && (
        <SkillDialog
          projectId={p.id}
          skillId={skillDialogId}
          canEdit={canEdit}
          archived={archived}
          onClose={() => setSkillDialogId(null)}
        />
      )}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {previewVersion ? (
          <span>当前 v{previewVersion.versionNo}</span>
        ) : (
          <span>尚未生成版本</span>
        )}
        {latestRun && (
          <>
            <span aria-hidden>·</span>
            <span className="inline-flex items-center gap-1.5">
              最近生成{runStatusMeta(latestRun.status).label} · {formatRelativeTime(latestRun.createdAt)}
              {latestRun.userName ? ` · ${latestRun.userName} 发起` : ""}
            </span>
          </>
        )}
        <span aria-hidden>·</span>
        <span>项目更新于 {formatRelativeTime(p.updatedAt)}</span>
      </div>

      <section className="grid items-start gap-4 xl:grid-cols-[minmax(0,0.95fr)_minmax(0,1.35fr)]">
        <div className="space-y-4" ref={composeRef}>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">创作区</CardTitle>
              <CardDescription>
                {canEdit
                  ? "描述需求即可生成；未勾选材料时使用全部已解析材料"
                  : "只读权限：可查看运行过程、历史版本与预览、下载源码"}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {!canEdit ? (
                <>
                  <div className="space-y-1 rounded-lg border border-border/70 bg-muted/40 px-3 py-3 text-sm">
                    <p className="font-medium">你是该项目的只读成员</p>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      如需上传材料、发起生成或切换当前版本，请联系项目所有者将你调整为可编辑。
                    </p>
                  </div>
                  {skillsSection}
                </>
              ) : (
              <form onSubmit={onSubmitRun} className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">提示词</span>
                  <Button type="button" variant="outline" size="xs" onClick={() => setPromptLibraryOpen(true)}>模板与向导</Button>
                </div>
                <Textarea
                  required
                  maxLength={LIMITS.maxPromptChars}
                  rows={5}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="例如：基于上传的材料构建一个客户服务数据看板，支持指标筛选、趋势对比与明细查看"
                  aria-label="生成提示词"
                  className="min-h-28"
                />

                {credentials.data && credentials.data.credentials.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <label htmlFor="run-credential" className="text-xs text-muted-foreground">
                      本次使用
                    </label>
                    <select
                      id="run-credential"
                      value={credentialId}
                      onChange={(e) => setCredentialId(e.target.value)}
                      className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none"
                    >
                      {credentials.data.credentials.map((c) => {
                        const name = providers.data?.providers.find((p) => p.id === c.provider)?.name ?? c.provider;
                        return (
                          <option key={c.id} value={c.id}>
                            {name} · {c.defaultModel ?? "未指定模型"}{c.isDefault ? "（默认）" : ""}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                )}
                {credentials.data && credentials.data.credentials.length === 0 && (
                  <p className="text-xs text-muted-foreground">
                    还没有模型 Key，请先到{" "}
                    <Link to="/account?tab=keys" className="text-primary hover:underline">个人中心 → 模型与 Key</Link>
                    {" "}完成配置。
                  </p>
                )}

                <div className="rounded-lg border border-border/70">
                  <button
                    type="button"
                    onClick={() => setMaterialsOpen((v) => !v)}
                    aria-expanded={materialsOpen}
                    aria-controls="project-materials-panel"
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/60"
                  >
                    <span className="flex-1">
                      参考材料{readyMaterialCount > 0 ? `（${readyMaterialCount} 份可用）` : "（可选）"}
                      {selected.size > 0 && (
                        <span className="ml-1 text-muted-foreground">已选 {selected.size} 份</span>
                      )}
                    </span>
                    <ChevronDown
                      className={cn(
                        "size-4 shrink-0 transition-transform duration-300 ease-spring",
                        materialsOpen && "rotate-180",
                      )}
                      aria-hidden="true"
                    />
                  </button>

                  <div id="project-materials-panel" className="collapse-grid" data-open={materialsOpen}>
                    <div className="min-h-0 overflow-hidden" inert={!materialsOpen || undefined}>
                      <div className="border-t border-border/70 px-3 pb-3">
                        {materials.isLoading && <div className="pt-3"><ListSkeleton /></div>}
                        {materials.isError && (
                          <ErrorState
                            className="py-6"
                            message={errorMessage(materials.error)}
                            onRetry={() => void materials.refetch()}
                          />
                        )}
                        {materials.data && materials.data.materials.length === 0 && (
                          <p className="pt-3 text-xs text-muted-foreground">
                            支持 .docx / .md / .pdf；不上传材料也可以直接描述需求生成
                          </p>
                        )}
                        {materials.data && materials.data.materials.length > 0 && (
                          <ul className="max-h-64 space-y-1 overflow-y-auto pt-2">
                          {materials.data.materials.map((m) => {
                            const st = materialStatusMeta(m.status);
                            const dlpHitCount = m.dlpHits?.reduce((n, h) => n + h.count, 0) ?? 0;
                            const dlpDetail = m.dlpHits?.map((h) => `${h.label}×${h.count}`).join("、") ?? "";
                            const busy = m.status === "converting" || removeMaterial.isPending;
                            const deleteButton = (disabled: boolean) => (
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                disabled={disabled}
                                className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                              >
                                删除
                              </Button>
                            );
                            return (
                              <li key={m.id} className="flex items-start gap-2.5 rounded-lg px-2 py-2 hover:bg-muted/60">
                                <Checkbox
                                  checked={selected.has(m.id)}
                                  disabled={m.status !== "ready"}
                                  onCheckedChange={() => toggleMaterial(m.id)}
                                  aria-label={`选择材料 ${m.filename}`}
                                  className="mt-0.5"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="truncate text-sm font-medium">{m.filename}</span>
                                    <Badge variant={st.variant}>{st.label}</Badge>
                                  </div>
                                  {m.dlpHits && m.dlpHits.length > 0 && (
                                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                                      <ReasonTip reason="原件未改动；提供给模型的材料中已替换为占位符，避免进入生成页面">
                                        <Badge variant="warning">已脱敏 {dlpHitCount} 处</Badge>
                                      </ReasonTip>
                                      <span className="text-xs text-muted-foreground">{dlpDetail}</span>
                                    </div>
                                  )}
                                </div>
                                {m.status === "converting" ? (
                                  <ReasonTip reason="材料正在解析，完成后才能删除">
                                    {deleteButton(true)}
                                  </ReasonTip>
                                ) : archived ? (
                                  <ReasonTip reason="项目已归档，恢复后才能删除材料">
                                    {deleteButton(true)}
                                  </ReasonTip>
                                ) : (
                                  <AlertDialog>
                                    <AlertDialogTrigger asChild>{deleteButton(busy)}</AlertDialogTrigger>
                                    <AlertDialogContent>
                                      <AlertDialogHeader>
                                        <AlertDialogTitle>删除材料</AlertDialogTitle>
                                        <AlertDialogDescription>
                                          确定删除材料「{m.filename}」？删除后需要重新上传。
                                        </AlertDialogDescription>
                                      </AlertDialogHeader>
                                      <AlertDialogFooter>
                                        <AlertDialogCancel>取消</AlertDialogCancel>
                                        <AlertDialogAction
                                          variant="destructive"
                                          onClick={() => removeMaterial.mutate(m.id)}
                                        >
                                          删除
                                        </AlertDialogAction>
                                      </AlertDialogFooter>
                                    </AlertDialogContent>
                                  </AlertDialog>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                      {removeMaterial.isError && (
                        <p role="alert" className="mt-2 text-xs text-destructive">
                          {errorMessage(removeMaterial.error)}
                        </p>
                      )}
                      <MaterialUploader key={id} projectId={id} disabled={archived} />
                      </div>
                    </div>
                  </div>
                </div>

                {skillsSection}

                <div className="flex flex-wrap items-center gap-3">
                  {archived ? (
                    <ReasonTip reason="项目已归档，恢复后才能生成新版本">
                      <Button type="submit" disabled>
                        开始生成
                      </Button>
                    </ReasonTip>
                  ) : liveRun ? (
                    <ReasonTip reason="当前已有运行中的任务，完成或取消后才能再次生成">
                      <Button type="submit" disabled>
                        <Loader2 className="animate-spin" />
                        已有任务进行中
                      </Button>
                    </ReasonTip>
                  ) : (
                    <Button
                      type="submit"
                      disabled={startRun.isPending || credentials.data?.credentials.length === 0}
                      rolling
                    >
                      {startRun.isPending && <Loader2 className="animate-spin" />}
                      {startRun.isPending ? "提交中…" : "开始生成"}
                    </Button>
                  )}
                  {canEdit && !archived && (prompt.trim() || selected.size > 0) && (
                    <Button type="button" variant="ghost" size="sm" onClick={clearCompose}>
                      清空
                    </Button>
                  )}
                  {startRun.isError && (
                    <p role="alert" className="text-sm text-destructive">
                      {errorMessage(startRun.error)}
                    </p>
                  )}
                </div>
              </form>
              )}
            </CardContent>
          </Card>

          {viewedRun && (
            <Card className="rise-in">
              <CardHeader>
                <CardTitle className="text-base">运行过程</CardTitle>
                <CardDescription className="line-clamp-2 min-w-0 break-words">
                  {viewedRun.userName && (
                    <span className="font-medium text-foreground">{viewedRun.userName} 发起 · </span>
                  )}
                  {viewedRun.prompt}
                </CardDescription>
                <CardAction>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label="关闭运行过程"
                    onClick={() => setViewingRunParam("")}
                  >
                    <X />
                  </Button>
                </CardAction>
              </CardHeader>
              <CardContent className="space-y-3">
                <RunStream key={viewedRun.id} run={viewedRun} onDone={handleRunDone} />
                {canEdit && !isTerminalRunStatus(viewedRun.status) && (
                  <div className="flex flex-wrap items-center gap-3">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => cancelRun.mutate(viewedRun.id)}
                      disabled={cancelRun.isPending}
                      className="text-muted-foreground hover:text-destructive"
                    >
                      取消当前运行
                    </Button>
                    {cancelRun.isError && (
                      <p role="alert" className="text-xs text-destructive">
                        {errorMessage(cancelRun.error)}
                      </p>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </div>

        <Card className="xl:sticky xl:top-20">
          <CardHeader>
            <CardTitle className="text-base">当前版本预览</CardTitle>
            {allVersions.length > 0 && (
              <CardAction>
                <select
                  aria-label="选择要预览的版本"
                  value={previewVersion?.id ?? ""}
                  onChange={(e) => setPreviewVersionId(e.target.value)}
                  className="h-8 rounded-md border border-input bg-background px-2 text-xs focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none"
                >
                  {allVersions.map((v) => (
                    <option key={v.id} value={v.id}>
                      v{v.versionNo}{v.id === p.currentVersionId ? "（当前）" : ""}
                    </option>
                  ))}
                </select>
              </CardAction>
            )}
          </CardHeader>
          <CardContent>
            {previewVersion ? (
              <div key={previewVersion.id} className="preview-enter space-y-3">
                <iframe
                  key={previewVersion.id}
                  title={`${p.name} v${previewVersion.versionNo} 预览`}
                  src={`/api/projects/${p.id}/versions/${previewVersion.id}/preview`}
                  sandbox="allow-scripts allow-same-origin allow-forms allow-downloads"
                  className="h-[560px] w-full rounded-lg border border-border/70 bg-white"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Button asChild variant="outline" size="sm">
                    <a
                      href={`/api/projects/${p.id}/versions/${previewVersion.id}/preview`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      新窗口打开
                    </a>
                  </Button>
                  <Button asChild variant="outline" size="sm">
                    <a href={`/api/projects/${p.id}/versions/${previewVersion.id}/source.zip`}>
                      下载源码
                    </a>
                  </Button>
                  {previewVersion.id !== p.currentVersionId && !archived && canEdit && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={activate.isPending}
                      onClick={() => activate.mutate(previewVersion.id)}
                    >
                      设为当前版本
                    </Button>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  v{previewVersion.versionNo} · 发布于 {formatRelativeTime(previewVersion.createdAt)}
                  {previewVersion.createdByName ? ` · ${previewVersion.createdByName}` : ""} · {previewVersion.prompt}
                </p>
              </div>
            ) : (
              <EmptyState
                className="py-16"
                decor="preview"
                title="完成第一次生成后，在这里预览"
                description="在左侧描述想构建的应用或工具，生成成功后可以直接查看、继续迭代或下载源码"
              />
            )}
          </CardContent>
        </Card>
      </section>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">版本与运行</CardTitle>
          <CardAction>
            <SegmentedTabs
              ariaLabel="历史类型"
              size="xs"
              value={historyTab}
              onChange={setHistoryTab}
              items={[
                { value: "versions", label: `版本（${allVersions.length}）` },
                { value: "runs", label: `运行记录（${runs.data?.runs.length ?? 0}）` },
              ]}
            />
          </CardAction>
        </CardHeader>
        <CardContent>
          <div key={historyTab} className="tab-panel">
          {historyTab === "versions" ? (
            versions.isLoading ? (
              <ListSkeleton />
            ) : versions.isError ? (
              <ErrorState
                className="py-8"
                message={errorMessage(versions.error)}
                onRetry={() => void versions.refetch()}
              />
            ) : allVersions.length === 0 ? (
              <EmptyState
                className="py-8"
                title="暂无版本"
                description="成功生成一次后，版本会出现在这里"
              />
            ) : (
              <ul className="divide-y divide-border/70">
                {allVersions.map((v) => (
                  <li key={v.id} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-medium tabular-nums">v{v.versionNo}</p>
                        {p.currentVersionId === v.id && <Badge>当前</Badge>}
                        {v.restoredFromVersionId && (
                          <ReasonTip reason="这一版是把更早的某个版本放回工作区后重新发布的，没有调用模型">
                            <Badge variant="outline">恢复自 {
                              allVersions.find((x) => x.id === v.restoredFromVersionId)
                                ? `v${allVersions.find((x) => x.id === v.restoredFromVersionId)!.versionNo}`
                                : "历史版本"
                            }</Badge>
                          </ReasonTip>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-xs text-muted-foreground" title={v.prompt}>{v.prompt}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {formatRelativeTime(v.createdAt)} · {v.fileCount} 个文件
                        {v.createdByName ? ` · ${v.createdByName} 生成` : ""}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => setPreviewVersionId(v.id)}
                      >
                        查看
                      </Button>
                      <Button asChild variant="outline" size="xs">
                        <a href={`/api/projects/${p.id}/versions/${v.id}/source.zip`}>
                          源码
                        </a>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => setShareTarget({ versionId: v.id })}
                      >
                        分享
                      </Button>
                      {p.currentVersionId !== v.id && !archived && canEdit && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={activate.isPending}
                          onClick={() => activate.mutate(v.id)}
                        >
                          设为当前
                        </Button>
                      )}
                      {!archived && canEdit && (
                        <ReasonTip
                          reason={
                            liveRun
                              ? "当前已有运行中的任务，完成或取消后才能恢复历史版本"
                              : "把这一版的源码放回工作区并发布为新版本，之后可以基于它继续修改；不会调用模型，不消耗额度。项目会换用新的对话，之前的迭代记忆不再带入"
                          }
                        >
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            disabled={!!liveRun || restoreVersion.isPending}
                            onClick={() => restoreVersion.mutate(v.id)}
                          >
                            从此版本继续
                          </Button>
                        </ReasonTip>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )
          ) : runs.isLoading ? (
            <ListSkeleton />
          ) : runs.isError ? (
            <ErrorState
              className="py-8"
              message={errorMessage(runs.error)}
              onRetry={() => void runs.refetch()}
            />
          ) : (runs.data?.runs.length ?? 0) === 0 ? (
            <EmptyState
              className="py-8"
              title="暂无运行记录"
              description="每次生成都会在这里留下状态与费用记录"
            />
          ) : (
            <ul className="divide-y divide-border/70">
              {runs.data?.runs.map((r) => {
                const st = runStatusMeta(r.status);
                const activeRun = !isTerminalRunStatus(r.status);
                const isViewed = viewingRunId === r.id;
                return (
                  <li key={r.id} className="space-y-1 py-3 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                      <div className="flex items-center gap-2">
                        <Badge variant={st.variant}>{st.label}</Badge>
                        {r.compacted && (
                          <ReasonTip reason={COMPACTED_BADGE_REASON}>
                            <Badge variant="warning">整理过历史</Badge>
                          </ReasonTip>
                        )}
                        <span className="text-xs text-muted-foreground">{formatRelativeTime(r.createdAt)}</span>
                      </div>
                      <Button
                        type="button"
                        variant={isViewed ? "secondary" : "ghost"}
                        size="xs"
                        aria-expanded={isViewed}
                        onClick={() => setViewingRunParam(isViewed ? "" : r.id)}
                      >
                        {isViewed ? "收起过程" : activeRun ? "查看进度" : "查看过程"}
                      </Button>
                      {!activeRun && canEdit && !archived && !r.restoreFromVersionId && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => fillComposeFromRun(r)}
                        >
                          {r.status === "succeeded" ? "以此为基础再改" : "重试"}
                        </Button>
                      )}
                    </div>
                    <p className="truncate text-xs text-muted-foreground" title={r.prompt}>{r.prompt}</p>
                    <p className="text-xs text-muted-foreground tabular-nums">
                      {r.userName ? `${r.userName} 发起 · ` : ""}
                      {r.kind === "restore"
                        ? "恢复历史版本 · 不消耗额度"
                        : `${r.model} · 费用 ${Number(r.costUsd).toFixed(4)}`}
                      {r.durationMs ? ` · ${(r.durationMs / 1000).toFixed(0)}s` : ""}
                    </p>
                    {r.errorMessage && (
                      <div className="space-y-0.5">
                        <p className="line-clamp-2 text-xs break-words text-destructive" title={r.errorMessage}>
                          {r.errorMessage}
                        </p>
                        <p className="text-xs text-muted-foreground">{runFailureAdvice(r.errorCode)}</p>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
