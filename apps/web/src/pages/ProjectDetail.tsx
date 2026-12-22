import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isTerminalRunStatus, type ProjectTree, type ProviderPreset, type RunFile, type RunTreeNode, type VersionTreeNode } from "@phalanx/shared";
import { Activity, Archive, ArchiveRestore, Loader2, Pencil, Square } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { ErrorState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { ProjectEditDialog } from "@/components/project-edit-dialog";
import { RunStream } from "@/components/run-stream";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Composer, type CreateRunInput } from "@/components/workbench/composer";
import { PreviewPanel } from "@/components/workbench/preview-panel";
import { ResizableWorkbench, type WorkbenchPanel } from "@/components/workbench/resizable-workbench";
import { VersionRunTree } from "@/components/workbench/version-run-tree";
import { RunFilesPanel } from "@/components/workbench/run-files-panel";
import { apiFetch, errorMessage } from "@/lib/api";
import type { Material, Project, Run, RunDetails, Version } from "@/lib/types";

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
  const [editOpen, setEditOpen] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const updateUrl = useCallback((patch: Partial<Record<"run" | "version" | "file" | "base" | "panel", string>>) => {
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
  const panelParam = searchParams.get("panel") ?? "create";
  const setRunParam = useCallback((value: string) => updateUrl({ run: value }), [updateUrl]);
  const setVersionParam = useCallback((value: string) => updateUrl({ version: value }), [updateUrl]);
  const setFileParam = useCallback((value: string) => updateUrl({ file: value }), [updateUrl]);
  const setBaseParam = useCallback((value: string) => updateUrl({ base: value }), [updateUrl]);
  const setPanelParam = useCallback((value: string) => updateUrl({ panel: value }), [updateUrl]);

  const project = useQuery({
    queryKey: ["project", id],
    queryFn: () => apiFetch<{ project: Project }>(`/api/projects/${id}`),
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
    if (liveRun && !runParam) setRunParam(liveRun.id);
  }, [liveRun, runParam, setRunParam]);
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

  const startRun = useMutation({
    mutationFn: (input: CreateRunInput) => apiFetch<{ run: Run }>(`/api/projects/${id}/runs`, { method: "POST", json: input }),
    onSuccess: ({ run }) => {
      updateUrl({ run: run.id, version: "", base: "", file: "", panel: "create" });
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
    updateUrl({ run: run.id, ...(run.versionId ? { version: run.versionId } : {}), file: "", panel: "create" });
  };
  const selectVersion = (version: VersionTreeNode) => {
    updateUrl({ version: version.id, ...(version.runId ? { run: version.runId } : {}), file: "", panel: "preview" });
  };
  const continueVersion = (versionId: string) => {
    updateUrl({ base: versionId, file: "", panel: "create" });
    toast.info("已设置分支基线，请输入新的生成需求");
  };
  const selectFile = (file: RunFile) => {
    updateUrl({ file: file.id, panel: "preview" });
  };

  if (project.isLoading) {
    return <div className="space-y-4"><Skeleton className="h-16 w-full" /><Skeleton className="h-[70vh] w-full rounded-xl" /></div>;
  }
  if (project.isError) return <Card><ErrorState message={errorMessage(project.error)} onRetry={() => void project.refetch()} /></Card>;
  if (!project.data) return null;
  const p = project.data.project;
  const archived = p.status === "archived";
  const currentRun = selectedRun ? runForStream(selectedRun, runDetails?.run) : null;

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
    />
  ) : null;

  const center = (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-hidden p-3">
      {currentRun && selectedRun ? (
        <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border/70 bg-card" aria-label="运行过程">
          <header className="shrink-0 border-b border-border/70 px-4 py-3">
            <div className="flex items-center gap-2">
              <Activity className="size-4 text-muted-foreground" />
              <h2 className="text-sm font-semibold">运行过程</h2>
              {selectedRun.legacy && <Badge variant="outline">旧版记录</Badge>}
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
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
            <div className="p-4">
              <RunStream key={currentRun.id} run={currentRun} onDone={invalidateWorkbench} />
            </div>
            {cancelRun.isError && <p className="px-4 pb-3 text-xs text-destructive">{errorMessage(cancelRun.error)}</p>}
            {runDetails && <RunFilesPanel files={runDetails.files} onSelectFile={selectFile} />}
            {details.isError && <p className="px-4 pb-4 text-xs text-muted-foreground">详细文件清单暂不可用：{errorMessage(details.error)}</p>}
          </div>
        </section>
      ) : null}
      <div className="mt-auto max-h-[80%] shrink-0 overflow-y-auto overscroll-contain">
        <Composer
          project={p}
          materials={materials.data?.materials ?? []}
          credentials={credentials.data?.credentials ?? []}
          providers={providers.data?.providers ?? []}
          active={Boolean(liveRun)}
          pending={startRun.isPending}
          error={startRun.error}
          baseVersion={baseVersion}
          onClearBase={() => setBaseParam("")}
          onStart={(input) => startRun.mutateAsync(input)}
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
      onActivate={(versionId) => activate.mutate(versionId)}
    />
  );

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <PageHeader
        title={p.name}
        description={p.goal || undefined}
        actions={
          <>
            {archived && <Badge variant="outline">已归档</Badge>}
            <Button type="button" variant="outline" size="sm" onClick={() => setEditOpen(true)}><Pencil />编辑</Button>
            {archived ? (
              <Button type="button" variant="outline" size="sm" disabled={setArchived.isPending} onClick={() => setArchived.mutate(false)}><ArchiveRestore />恢复</Button>
            ) : (
              <AlertDialog>
                <AlertDialogTrigger asChild><Button type="button" variant="outline" size="sm"><Archive />归档</Button></AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader><AlertDialogTitle>归档项目</AlertDialogTitle><AlertDialogDescription>归档后不能上传或生成；历史版本、预览与源码下载仍保留。</AlertDialogDescription></AlertDialogHeader>
                  <AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel><AlertDialogAction onClick={() => setArchived.mutate(true)}>归档</AlertDialogAction></AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
          </>
        }
      />
      {editOpen && <ProjectEditDialog project={p} onClose={() => setEditOpen(false)} />}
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
