import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isTerminalRunStatus, type ProjectTree, type ProviderPreset, type RunFile, type RunTreeNode, type VersionTreeNode } from "@phalanx/shared";
import { Activity, Archive, ArchiveRestore, Brain, LibraryBig, Loader2, MessageSquare, MoreHorizontal, Pencil, Share2, Square, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { DropdownMenu } from "radix-ui";
import { toast } from "sonner";
import { ErrorState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { ProjectEditDialog } from "@/components/project-edit-dialog";
import { ProjectMemoryDialog } from "@/components/project-memory-dialog";
import { ProjectMembersDialog } from "@/components/project-members-dialog";
import { ProjectSkillsDialog } from "@/components/project-skills-dialog";
import { PromptLibraryDialog } from "@/components/prompt-library-dialog";
import { SessionDialog } from "@/components/session-dialog";
import { ShareDialog } from "@/components/share-dialog";
import { SkillDialog } from "@/components/skill-dialog";
import { RunStream } from "@/components/run-stream";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Composer, type CreateRunInput, type ComposerPreset } from "@/components/workbench/composer";
import { PreviewPanel } from "@/components/workbench/preview-panel";
import { ResizableWorkbench, type WorkbenchPanel } from "@/components/workbench/resizable-workbench";
import { VersionRunTree } from "@/components/workbench/version-run-tree";
import { RunFilesPanel } from "@/components/workbench/run-files-panel";
import { apiFetch, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { requestNotifyPermission } from "@/lib/notify";
import { projectRoleMeta } from "@/lib/status";
import type { Material, Project, ProjectAccessRole, Run, RunDetails, Version } from "@/lib/types";

interface CredentialOption { id: string; provider: string; defaultModel: string | null; isDefault: boolean }

function runForStream(summary: RunTreeNode, full?: Run): Run {
  if (full) return full;
  return {
    id: summary.id,
    projectId: summary.projectId,
    status: summary.status,
    prompt: summary.prompt,
    provider: "",
    model: summary.model,
    errorCode: null,
    errorMessage: summary.errorMessage,
    versionId: summary.versionId,
    parentRunId: summary.parentRunId,
    parentEntryId: summary.parentEntryId,
    startEntryId: summary.startEntryId,
    endEntryId: summary.endEntryId,
    baseVersionId: summary.baseVersionId,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: "0",
    durationMs: summary.durationMs,
    createdAt: summary.createdAt,
    startedAt: null,
    finishedAt: null,
  };
}

export default function ProjectDetail() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const { user } = useAuth();
  const [editOpen, setEditOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [sessionOpen, setSessionOpen] = useState(false);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [shareTarget, setShareTarget] = useState<{ versionId: string | null } | null>(null);
  const [promptLibraryOpen, setPromptLibraryOpen] = useState(false);
  const [skillDialogId, setSkillDialogId] = useState<string | null>(null);
  const [promptPreset, setPromptPreset] = useState<ComposerPreset | null>(null);
  const [currentPrompt, setCurrentPrompt] = useState("");
  const runScrollRef = useRef<HTMLDivElement>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const updateUrl = useCallback((patch: Partial<Record<"run" | "version" | "file" | "base" | "panel" | "continue", string>>) => {
    // 一次交互只 navigate 一次，避免多个独立 setter 从同一 render 闭包互相覆盖。
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      for (const [key, value] of Object.entries(patch)) {
        if (value) next.set(key, value); else next.delete(key);
      }
      return next;
    }, { replace: true });
  }, [setSearchParams]);
  const runParam = searchParams.get("run") ?? "";
  const versionParam = searchParams.get("version") ?? "";
  const fileParam = searchParams.get("file") ?? "";
  const baseParam = searchParams.get("base") ?? "";
  const continueParam = searchParams.get("continue") ?? "";
  const panelParam = searchParams.get("panel") ?? "create";
  const setRunParam = useCallback((value: string) => updateUrl({ run: value }), [updateUrl]);
  const setVersionParam = useCallback((value: string) => updateUrl({ version: value }), [updateUrl]);
  const setFileParam = useCallback((value: string) => updateUrl({ file: value }), [updateUrl]);
  const setBaseParam = useCallback((value: string) => updateUrl({ base: value }), [updateUrl]);
  const setContinueParam = useCallback((value: string) => updateUrl({ continue: value }), [updateUrl]);
  const setPanelParam = useCallback((value: string) => updateUrl({ panel: value }), [updateUrl]);

  const project = useQuery({
    queryKey: ["project", id],
    queryFn: () => apiFetch<{ project: Project; role: ProjectAccessRole }>(`/api/projects/${id}`),
    enabled: !!id,
    placeholderData: () => undefined,
  });
  const tree = useQuery({
    queryKey: ["tree", id],
    queryFn: () => apiFetch<ProjectTree>(`/api/projects/${id}/tree`),
    enabled: !!id,
    placeholderData: () => undefined,
    refetchInterval: (query) => query.state.data?.runs.some((run) => !isTerminalRunStatus(run.status)) ? 4000 : false,
  });
  const materials = useQuery({
    queryKey: ["materials", id],
    queryFn: () => apiFetch<{ materials: Material[] }>(`/api/projects/${id}/materials`),
    enabled: !!id,
    placeholderData: () => undefined,
    refetchInterval: (query) => query.state.data?.materials.some((material) => ["pending", "converting"].includes(material.status)) ? 3000 : false,
  });
  const versions = useQuery({
    queryKey: ["versions", id],
    queryFn: () => apiFetch<{ versions: Version[] }>(`/api/projects/${id}/versions`),
    enabled: !!id,
    placeholderData: () => undefined,
  });
  const credentials = useQuery({
    queryKey: ["credentials"],
    queryFn: () => apiFetch<{ credentials: CredentialOption[] }>("/api/settings/credentials"),
  });
  const providers = useQuery({
    queryKey: ["providers"],
    queryFn: () => apiFetch<{ providers: ProviderPreset[] }>("/api/settings/providers"),
  });

  const selectedRun = tree.data?.runs.find((run) => run.id === runParam) ?? null;
  const liveRun = tree.data?.runs.find((run) => !isTerminalRunStatus(run.status));
  const selectedVersionId = versionParam || selectedRun?.versionId || project.data?.project.currentVersionId || versions.data?.versions[0]?.id || null;
  const baseVersion = tree.data?.versions.find((version) => version.id === baseParam && version.canContinue) ?? null;

  const details = useQuery({
    queryKey: ["run-details", selectedRun?.id],
    queryFn: () => apiFetch<RunDetails>(`/api/runs/${selectedRun!.id}/details`),
    enabled: !!selectedRun,
    placeholderData: () => undefined,
  });
  const versionFiles = useQuery({
    queryKey: ["version-files", selectedVersionId],
    queryFn: () => apiFetch<{ files: RunFile[] }>(`/api/projects/${id}/versions/${selectedVersionId}/files`),
    enabled: !!selectedVersionId,
    placeholderData: () => undefined,
    retry: false,
  });
  const runDetails = details.data?.run.id === selectedRun?.id && !details.isPlaceholderData ? details.data : undefined;
  const currentVersionFiles = versionFiles.isPlaceholderData ? undefined : versionFiles.data;
  const selectedFile = fileParam
    ? runDetails?.files.find((file) => file.id === fileParam) ?? currentVersionFiles?.files.find((file) => file.id === fileParam) ?? null
    : null;

  useEffect(() => {
    if (continueParam && !runParam) setRunParam(continueParam);
    else if (liveRun && !runParam) setRunParam(liveRun.id);
  }, [liveRun, runParam, continueParam, setRunParam]);
  useEffect(() => {
    if (continueParam && tree.data && !tree.data.runs.some((run) => run.id === continueParam)) {
      setContinueParam("");
    }
  }, [continueParam, tree.data, setContinueParam]);
  useEffect(() => {
    if (runParam && tree.data && !selectedRun) setRunParam("");
  }, [runParam, selectedRun, tree.data, setRunParam]);
  useEffect(() => {
    if (baseParam && tree.data && !baseVersion) setBaseParam("");
  }, [baseParam, baseVersion, tree.data, setBaseParam]);
  useEffect(() => {
    if (versionParam && versions.data && !versions.isPlaceholderData && !versions.data.versions.some((version) => version.id === versionParam)) {
      setVersionParam("");
    }
  }, [versionParam, versions.data, versions.isPlaceholderData, setVersionParam]);

  const invalidateWorkbench = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["tree", id] });
    void qc.invalidateQueries({ queryKey: ["versions", id] });
    void qc.invalidateQueries({ queryKey: ["project", id] });
    if (selectedRun) void qc.invalidateQueries({ queryKey: ["run-details", selectedRun.id] });
  }, [qc, id, selectedRun]);

  const continueRun = useMutation({
    mutationFn: (input: CreateRunInput) => {
      requestNotifyPermission();
      return apiFetch<{ run: Run; message: unknown }>(`/api/runs/${continueParam}/messages`, { method: "POST", json: input });
    },
    onSuccess: () => invalidateWorkbench(),
  });
  const startRun = useMutation({
    mutationFn: (input: CreateRunInput) => {
      requestNotifyPermission();
      return apiFetch<{ run: Run }>(`/api/projects/${id}/runs`, { method: "POST", json: input });
    },
    onSuccess: ({ run }) => {
      setContinueParam(run.id);
      updateUrl({ run: run.id, version: "", base: "", file: "", panel: "create", continue: run.id });
      invalidateWorkbench();
    },
  });
  const cancelRun = useMutation({
    mutationFn: (runId: string) => apiFetch(`/api/runs/${runId}/cancel`, { method: "POST", json: {} }),
    onSuccess: invalidateWorkbench,
  });
  const activate = useMutation({
    mutationFn: (versionId: string) => apiFetch<{ project: Project }>(`/api/projects/${id}/versions/${versionId}/activate`, { method: "POST", json: {} }),
    onSuccess: () => {
      invalidateWorkbench();
      toast.success("当前预览版本已更新");
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const restoreVersion = useMutation({
    mutationFn: (versionId: string) => apiFetch<{ run: Run }>(`/api/projects/${id}/versions/${versionId}/restore`, { method: "POST", json: {} }),
    onSuccess: ({ run }) => {
      setContinueParam("");
      updateUrl({ run: run.id, file: "", base: "", panel: "create", continue: "" });
      invalidateWorkbench();
      toast.success("已加入恢复队列，完成后发布为新版本");
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const setArchived = useMutation({
    mutationFn: (archived: boolean) => apiFetch<{ project: Project }>(`/api/projects/${id}`, { method: "PATCH", json: { status: archived ? "archived" : "active" } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["project", id] });
      void qc.invalidateQueries({ queryKey: ["projects"] });
      toast.success("项目状态已更新");
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const selectRun = (run: RunTreeNode) => {
    if (continueParam !== run.id) setContinueParam("");
    updateUrl({ run: run.id, ...(run.versionId ? { version: run.versionId } : {}), file: "", panel: "create" });
  };
  const selectVersion = (version: VersionTreeNode) => {
    if (version.runId && continueParam !== version.runId) setContinueParam("");
    updateUrl({ version: version.id, ...(version.runId ? { run: version.runId } : {}), file: "", panel: "preview" });
  };
  const continueVersion = (versionId: string) => {
    updateUrl({ base: versionId, file: "", panel: "create" });
    toast.info("已设置分支基线，请输入新的生成需求");
  };
  const selectFile = (file: RunFile) => {
    updateUrl({ file: file.id, panel: "preview" });
  };
  const startOrContinue = (input: CreateRunInput) => {
    if (continueParam && selectedRun?.id === continueParam) {
      return continueRun.mutateAsync(input);
    }
    return startRun.mutateAsync({ ...input, parentRunId: selectedRun?.id ?? undefined });
  };

  if (project.isLoading) {
    return <div className="space-y-4"><Skeleton className="h-16 w-full" /><Skeleton className="h-[70vh] w-full rounded-xl" /></div>;
  }
  if (project.isError) return <Card><ErrorState message={errorMessage(project.error)} onRetry={() => void project.refetch()} /></Card>;
  if (!project.data) return null;
  const p = project.data.project;
  const archived = p.status === "archived";
  const role = project.data.role;
  const canEdit = role === "owner" || role === "editor" || role === "admin";
  const canManage = role === "owner" || role === "admin";
  const sessionPercent = p.sessionStats?.contextUsage?.percent;
  const sessionLabel = sessionPercent != null ? `会话 · 上下文已用 ${sessionPercent.toFixed(0)}%` : "会话";
  const currentRun = selectedRun ? runForStream(selectedRun, runDetails?.run) : null;
  const applyPrompt = (prompt: string, materialIds?: string[]) => {
    setPromptPreset({ prompt, materialIds, nonce: Date.now() });
    setPanelParam("create");
  };

  const left = tree.isLoading ? (
    <div className="space-y-2 p-3"><Skeleton className="h-10 w-full" /><Skeleton className="h-32 w-full" /></div>
  ) : tree.isError ? (
    <ErrorState className="py-10" message={errorMessage(tree.error)} onRetry={() => void tree.refetch()} />
  ) : tree.data ? (
    <VersionRunTree
      tree={tree.data}
      selectedRunId={selectedRun?.id ?? null}
      selectedVersionId={selectedVersionId}
      onSelectRun={selectRun}
      onSelectVersion={selectVersion}
      onContinueVersion={continueVersion}
      canEdit={canEdit}
    />
  ) : null;

  const center = (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-hidden p-3">
      {currentRun && selectedRun ? (
        <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border/70 bg-card" aria-label="运行过程">
          <header className="shrink-0 border-b border-border/70 px-4 py-3">
            <div className="flex items-center gap-2">
              <Activity className="size-4 text-muted-foreground" />
              <h2 className="text-sm font-semibold">运行过程</h2>
              {selectedRun.legacy && <Badge variant="outline">旧版记录</Badge>}
              {canEdit && <Button type="button" variant="ghost" size="xs" onClick={() => applyPrompt(selectedRun.prompt, runDetails?.run.materialIds)}><Pencil />修改需求</Button>}
              {!isTerminalRunStatus(selectedRun.status) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="ml-auto text-muted-foreground hover:text-destructive"
                  disabled={cancelRun.isPending}
                  onClick={() => cancelRun.mutate(selectedRun.id)}
                >
                  {cancelRun.isPending ? <Loader2 className="animate-spin" /> : <Square />}取消运行
                </Button>
              )}
            </div>
            <p className="mt-1 line-clamp-2 text-xs break-words text-muted-foreground">{selectedRun.prompt}</p>
          </header>
          <div ref={runScrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
            <div className="p-4">
              <RunStream key={currentRun.id} run={currentRun} onDone={invalidateWorkbench} scrollRef={runScrollRef} />
            </div>
            {cancelRun.isError && <p className="px-4 pb-3 text-xs text-destructive">{errorMessage(cancelRun.error)}</p>}
            {runDetails && <RunFilesPanel files={runDetails.files} onSelectFile={selectFile} />}
            {details.isError && <p className="px-4 pb-4 text-xs text-muted-foreground">详细文件清单暂不可用：{errorMessage(details.error)}</p>}
          </div>
        </section>
      ) : (
        <div className="min-h-0 flex-1" aria-hidden="true" />
      )}
      <div className="no-scrollbar max-h-full min-h-0 shrink-0 overflow-y-auto overscroll-contain">
        <Composer
          project={p}
          materials={materials.data?.materials ?? []}
          credentials={credentials.data?.credentials ?? []}
          providers={providers.data?.providers ?? []}
          active={Boolean(liveRun)}
          pending={startRun.isPending || continueRun.isPending}
          error={startRun.error ?? continueRun.error}
          baseVersion={baseVersion}
          onClearBase={() => setBaseParam("")}
          onStart={startOrContinue}
          canEdit={canEdit}
          onOpenPromptLibrary={() => setPromptLibraryOpen(true)}
          preset={promptPreset}
          onPromptChange={setCurrentPrompt}
        />
      </div>
    </div>
  );

  const right = (
    <PreviewPanel
      project={p}
      versions={versions.data?.versions ?? []}
      treeVersions={tree.data?.versions ?? []}
      selectedVersionId={selectedVersionId}
      selectedFile={selectedFile}
      versionFiles={currentVersionFiles?.files ?? []}
      activatePending={activate.isPending}
      canEdit={canEdit}
      restorePending={restoreVersion.isPending}
      onSelectVersion={(versionId) => {
        const selected = tree.data?.versions.find((version) => version.id === versionId);
        if (selected) selectVersion(selected);
        else {
          setVersionParam(versionId);
          setFileParam("");
        }
      }}
      onCloseFile={() => setFileParam("")}
      onSelectFile={selectFile}
      onContinue={continueVersion}
      onRestore={(versionId) => restoreVersion.mutate(versionId)}
      onActivate={(versionId) => activate.mutate(versionId)}
    />
  );

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <PageHeader
        title={p.name}
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            {role !== "owner" && <Badge variant={projectRoleMeta(role).variant}>{projectRoleMeta(role).label}</Badge>}
            {archived && <Badge variant="outline">已归档</Badge>}
            {p.goal && <span>{p.goal}</span>}
          </span>
        }
        actions={
          <>
            <div className="hidden gap-2 xl:flex">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" variant="outline" size="icon-sm" aria-label={sessionLabel} onClick={() => setSessionOpen(true)}>
                    <MessageSquare />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{sessionLabel}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" variant="outline" size="icon-sm" aria-label="分享" onClick={() => setShareTarget({ versionId: selectedVersionId })}>
                    <Share2 />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>分享</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" variant="outline" size="icon-sm" aria-label="成员" onClick={() => setMembersOpen(true)}>
                    <Users />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>成员</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" variant="outline" size="icon-sm" aria-label="项目技能" onClick={() => setSkillsOpen(true)}>
                    <LibraryBig />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>项目技能</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" variant="outline" size="icon-sm" aria-label="项目记忆" onClick={() => setMemoryOpen(true)}>
                    <Brain />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>项目记忆</TooltipContent>
              </Tooltip>
            </div>
            <DropdownMenu.Root>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenu.Trigger asChild>
                    <Button type="button" variant="outline" size="icon-sm" className="xl:hidden" aria-label="更多操作">
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenu.Trigger>
                </TooltipTrigger>
                <TooltipContent>更多操作</TooltipContent>
              </Tooltip>
              <DropdownMenu.Portal>
                <DropdownMenu.Content align="end" sideOffset={6} className="z-50 min-w-36 rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md">
                  <DropdownMenu.Item className="cursor-pointer rounded-sm px-2 py-1.5 text-sm outline-none focus:bg-accent" onSelect={() => setSessionOpen(true)}>会话</DropdownMenu.Item>
                  <DropdownMenu.Item className="cursor-pointer rounded-sm px-2 py-1.5 text-sm outline-none focus:bg-accent" onSelect={() => setShareTarget({ versionId: selectedVersionId })}>分享</DropdownMenu.Item>
                  <DropdownMenu.Item className="cursor-pointer rounded-sm px-2 py-1.5 text-sm outline-none focus:bg-accent" onSelect={() => setMembersOpen(true)}>成员</DropdownMenu.Item>
                  <DropdownMenu.Item className="cursor-pointer rounded-sm px-2 py-1.5 text-sm outline-none focus:bg-accent" onSelect={() => setSkillsOpen(true)}>项目技能</DropdownMenu.Item>
                  <DropdownMenu.Item className="cursor-pointer rounded-sm px-2 py-1.5 text-sm outline-none focus:bg-accent" onSelect={() => setMemoryOpen(true)}>项目记忆</DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            {canEdit && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" variant="outline" size="icon-sm" aria-label="编辑" onClick={() => setEditOpen(true)}>
                    <Pencil />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>编辑</TooltipContent>
              </Tooltip>
            )}
            {canManage && (archived ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" variant="outline" size="icon-sm" aria-label="恢复项目" disabled={setArchived.isPending} onClick={() => setArchived.mutate(false)}>
                    <ArchiveRestore />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>恢复项目</TooltipContent>
              </Tooltip>
            ) : (
              <AlertDialog>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <AlertDialogTrigger asChild>
                      <Button type="button" variant="outline" size="icon-sm" aria-label="归档项目">
                        <Archive />
                      </Button>
                    </AlertDialogTrigger>
                  </TooltipTrigger>
                  <TooltipContent>归档项目</TooltipContent>
                </Tooltip>
                <AlertDialogContent>
                  <AlertDialogHeader><AlertDialogTitle>归档项目</AlertDialogTitle><AlertDialogDescription>归档后所有成员都不能上传或生成；历史版本、预览与源码下载仍保留。</AlertDialogDescription></AlertDialogHeader>
                  <AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel><AlertDialogAction onClick={() => setArchived.mutate(true)}>归档</AlertDialogAction></AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ))}
          </>
        }
      />
      {editOpen && canEdit && <ProjectEditDialog project={p} onClose={() => setEditOpen(false)} />}
      {membersOpen && <ProjectMembersDialog projectId={p.id} canManage={canManage} currentUserId={user.id} onClose={() => setMembersOpen(false)} />}
      {sessionOpen && <SessionDialog projectId={p.id} canEdit={canEdit} archived={archived} hasActiveRun={Boolean(liveRun)} hasCredential={(credentials.data?.credentials.length ?? 0) > 0} onClose={() => setSessionOpen(false)} />}
      {skillsOpen && <ProjectSkillsDialog projectId={p.id} canEdit={canEdit} archived={archived} onView={setSkillDialogId} onClose={() => setSkillsOpen(false)} />}
      {memoryOpen && <ProjectMemoryDialog projectId={p.id} canEdit={canEdit} archived={archived} onClose={() => setMemoryOpen(false)} />}
      {shareTarget && <ShareDialog projectId={p.id} versions={versions.data?.versions ?? []} initialVersionId={shareTarget.versionId} canEdit={canEdit} archived={archived} onClose={() => setShareTarget(null)} />}
      {promptLibraryOpen && <PromptLibraryDialog projectId={p.id} currentPrompt={currentPrompt} canEdit={canEdit} archived={archived} onApply={applyPrompt} onClose={() => setPromptLibraryOpen(false)} />}
      {skillDialogId && <SkillDialog projectId={p.id} skillId={skillDialogId} canEdit={canEdit} archived={archived} onClose={() => setSkillDialogId(null)} />}
      <div className="min-h-0 flex-1">
        <ResizableWorkbench
          projectId={id}
          left={left}
          center={center}
          right={right}
          activePanel={(["tree", "create", "preview"].includes(panelParam) ? panelParam : "create") as WorkbenchPanel}
          onPanelChange={setPanelParam}
        />
      </div>
    </div>
  );
}
