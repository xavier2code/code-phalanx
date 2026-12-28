import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isTerminalRunStatus, type ConversationRun, type ProjectConversation, type ProviderPreset, type RunFile } from "@phalanx/shared";
import { Archive, ArchiveRestore, Brain, LibraryBig, Loader2, MessageSquare, MoreHorizontal, PackageOpen, Pencil, Share2, Target, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { ErrorState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { ProjectEditDialog } from "@/components/project-edit-dialog";
import { ProjectMemoryDialog } from "@/components/project-memory-dialog";
import { ProjectMembersDialog } from "@/components/project-members-dialog";
import { ProjectRepositoriesDialog } from "@/components/project-repositories-dialog";
import { ProjectSkillsDialog } from "@/components/project-skills-dialog";
import { PromptLibraryDialog } from "@/components/prompt-library-dialog";
import { SessionDialog } from "@/components/session-dialog";
import { ShareDialog } from "@/components/share-dialog";
import { SkillDialog } from "@/components/skill-dialog";
import { RunStream } from "@/components/run-stream";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { GoalsDialog } from "@/components/goals-dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Composer, type CreateRunInput, type ComposerPreset } from "@/components/workbench/composer";
import { PreviewPanel } from "@/components/workbench/preview-panel";
import { ResizableWorkbench, type WorkbenchPanel } from "@/components/workbench/resizable-workbench";
import { ConversationList } from "@/components/workbench/conversation-list";
import { RunFilesPanel } from "@/components/workbench/run-files-panel";
import { apiFetch, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { requestNotifyPermission } from "@/lib/notify";
import { projectRoleMeta } from "@/lib/status";
import type { Material, Project, ProjectAccessRole, Run, RunDetails } from "@/lib/types";

interface CredentialOption { id: string; provider: string; defaultModel: string | null; isDefault: boolean }
type ConversationResponse = { conversations: ProjectConversation[] };

function runForStream(summary: ConversationRun, full?: Run): Run {
  if (full) return full;
  return {
    id: summary.id,
    projectId: summary.projectId,
    conversationId: summary.conversationId,
    agentSessionId: null,
    status: summary.status,
    prompt: summary.prompt,
    provider: "",
    model: summary.model,
    errorCode: null,
    errorMessage: summary.errorMessage,
    startEntryId: null,
    endEntryId: summary.endEntryId,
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
  const [shareOpen, setShareOpen] = useState(false);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [goalsOpen, setGoalsOpen] = useState(false);
  const [repositoriesOpen, setRepositoriesOpen] = useState(false);
  const [promptLibraryOpen, setPromptLibraryOpen] = useState(false);
  const [skillDialogId, setSkillDialogId] = useState<string | null>(null);
  const [promptPreset, setPromptPreset] = useState<ComposerPreset | null>(null);
  const [currentPrompt, setCurrentPrompt] = useState("");
  const [conversationSearch, setConversationSearch] = useState("");
  const [expandedConversationId, setExpandedConversationId] = useState<string | null>(null);
  const runScrollRef = useRef<HTMLDivElement>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const updateUrl = useCallback((patch: Partial<Record<"conversation" | "run" | "file" | "panel", string>>) => {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      for (const key of ["version", "base", "continue"] as const) next.delete(key);
      for (const [key, value] of Object.entries(patch)) {
        if (value) next.set(key, value); else next.delete(key);
      }
      return next;
    }, { replace: true });
  }, [setSearchParams]);
  const conversationParam = searchParams.get("conversation") ?? "";
  const runParam = searchParams.get("run") ?? "";
  const fileParam = searchParams.get("file") ?? "";
  const panelParam = searchParams.get("panel") ?? "create";
  const setFileParam = useCallback((value: string) => updateUrl({ file: value }), [updateUrl]);
  const setPanelParam = useCallback((value: string) => updateUrl({ panel: value }), [updateUrl]);

  const project = useQuery({
    queryKey: ["project", id],
    queryFn: () => apiFetch<{ project: Project; role: ProjectAccessRole }>(`/api/projects/${id}`),
    enabled: !!id,
  });
  const conversations = useQuery({
    queryKey: ["conversations", id],
    queryFn: () => apiFetch<ConversationResponse>(`/api/projects/${id}/conversations`),
    enabled: !!id,
    refetchInterval: (query) => query.state.data?.conversations.some((conversation) => conversation.runs.some((run) => !isTerminalRunStatus(run.status))) ? 4000 : false,
  });
  const materials = useQuery({
    queryKey: ["materials", id],
    queryFn: () => apiFetch<{ materials: Material[] }>(`/api/projects/${id}/materials`),
    enabled: !!id,
    refetchInterval: (query) => query.state.data?.materials.some((material) => ["pending", "converting"].includes(material.status)) ? 3000 : false,
  });
  const credentials = useQuery({
    queryKey: ["credentials"],
    queryFn: () => apiFetch<{ credentials: CredentialOption[] }>("/api/settings/credentials"),
  });
  const providers = useQuery({
    queryKey: ["providers"],
    queryFn: () => apiFetch<{ providers: ProviderPreset[] }>("/api/settings/providers"),
  });
  const projectFiles = useQuery({
    queryKey: ["project-files", id, project.data?.project.currentPreviewRunId],
    queryFn: () => apiFetch<{ files: RunFile[] }>(`/api/projects/${id}/files`),
    enabled: !!id && !!project.data?.project.currentPreviewRunId,
    retry: false,
  });

  const allConversations = conversations.data?.conversations ?? [];
  const selectedConversation = allConversations.find((conversation) => conversation.id === conversationParam) ?? null;
  const selectedRun = selectedConversation?.runs.find((run) => run.id === runParam) ?? null;
  const liveRun = allConversations.flatMap((conversation) => conversation.runs).find((run) => !isTerminalRunStatus(run.status)) ?? null;
  const details = useQuery({
    queryKey: ["run-details", selectedRun?.id],
    queryFn: () => apiFetch<RunDetails>(`/api/runs/${selectedRun!.id}/details`),
    enabled: !!selectedRun,
  });
  const runDetails = details.data?.run.id === selectedRun?.id ? details.data : undefined;
  const selectedFile = fileParam
    ? runDetails?.files.find((file) => file.id === fileParam) ?? projectFiles.data?.files.find((file) => file.id === fileParam) ?? null
    : null;

  useEffect(() => {
    if (conversationParam || !conversations.data) return;
    if (liveRun) {
      updateUrl({ conversation: liveRun.conversationId, run: liveRun.id });
      return;
    }
    const latest = conversations.data.conversations[0];
    if (latest) updateUrl({ conversation: latest.id, run: latest.runs.at(-1)?.id ?? "" });
  }, [conversationParam, conversations.data, liveRun, updateUrl]);
  useEffect(() => {
    if (conversationParam && conversations.data && !selectedConversation) {
      updateUrl({ conversation: "", run: "", file: "" });
    }
  }, [conversationParam, conversations.data, selectedConversation, updateUrl]);
  useEffect(() => {
    if (runParam && selectedConversation && !selectedRun) updateUrl({ run: "", file: "" });
  }, [runParam, selectedConversation, selectedRun, updateUrl]);

  const invalidateWorkbench = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["conversations", id] });
    void qc.invalidateQueries({ queryKey: ["project", id] });
    void qc.invalidateQueries({ queryKey: ["project-files", id] });
    if (selectedRun) void qc.invalidateQueries({ queryKey: ["run-details", selectedRun.id] });
  }, [qc, id, selectedRun]);

  const createConversation = useMutation({
    mutationFn: () => apiFetch<{ conversation: ProjectConversation }>(`/api/projects/${id}/conversations`, { method: "POST", json: {} }),
    onSuccess: ({ conversation }) => {
      qc.setQueryData<ConversationResponse>(["conversations", id], (old) => ({
        conversations: [conversation, ...(old?.conversations ?? []).filter((item) => item.id !== conversation.id)],
      }));
      setExpandedConversationId(null);
      updateUrl({ conversation: conversation.id, run: "", file: "", panel: "create" });
      invalidateWorkbench();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const deriveConversation = useMutation({
    mutationFn: (conversationId: string) => apiFetch<{ conversation: ProjectConversation }>(`/api/conversations/${conversationId}/derive`, { method: "POST", json: {} }),
    onSuccess: ({ conversation }) => {
      qc.setQueryData<ConversationResponse>(["conversations", id], (old) => ({
        conversations: [conversation, ...(old?.conversations ?? []).filter((item) => item.id !== conversation.id)],
      }));
      setExpandedConversationId(conversation.id);
      updateUrl({ conversation: conversation.id, run: "", file: "", panel: "create" });
      requestAnimationFrame(() => document.getElementById(`conversation-${conversation.id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
      invalidateWorkbench();
      toast.success("已创建派生会话，请输入新任务");
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const renameConversation = useMutation({
    mutationFn: ({ conversationId, name }: { conversationId: string; name: string }) =>
      apiFetch<{ conversation: ProjectConversation }>(`/api/conversations/${conversationId}`, { method: "PATCH", json: { name } }),
    onSuccess: ({ conversation }) => {
      qc.setQueryData<ConversationResponse>(["conversations", id], (old) => ({
        conversations: (old?.conversations ?? []).map((item) => item.id === conversation.id ? { ...item, ...conversation, runs: item.runs } : item),
      }));
      invalidateWorkbench();
    },
  });
  const deleteConversation = useMutation({
    mutationFn: (conversationId: string) => apiFetch(`/api/conversations/${conversationId}`, { method: "DELETE" }),
    onSuccess: (_, conversationId) => {
      qc.setQueryData<ConversationResponse>(["conversations", id], (old) => ({
        conversations: (old?.conversations ?? []).filter((item) => item.id !== conversationId),
      }));
      if (expandedConversationId === conversationId) setExpandedConversationId(null);
      if (conversationParam === conversationId) updateUrl({ conversation: "", run: "", file: "" });
      invalidateWorkbench();
    },
  });
  const startRun = useMutation({
    mutationFn: (input: CreateRunInput) => {
      if (!selectedConversation) throw new Error("请先选择或新建会话");
      requestNotifyPermission();
      return apiFetch<{ run: Run }>(`/api/conversations/${selectedConversation.id}/runs`, { method: "POST", json: input });
    },
    onSuccess: ({ run }) => {
      qc.setQueryData<ConversationResponse>(["conversations", id], (old) => ({
        conversations: (old?.conversations ?? []).map((conversation) => conversation.id === run.conversationId
          ? { ...conversation, runs: [...conversation.runs, run] }
          : conversation),
      }));
      setExpandedConversationId(run.conversationId);
      updateUrl({ conversation: run.conversationId, run: run.id, file: "", panel: "create" });
      invalidateWorkbench();
    },
  });
  const cancelRun = useMutation({
    mutationFn: (runId: string) => apiFetch(`/api/runs/${runId}/cancel`, { method: "POST", json: {} }),
    onSuccess: invalidateWorkbench,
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

  const selectConversation = (conversation: ProjectConversation) => {
    updateUrl({ conversation: conversation.id, run: conversation.runs.at(-1)?.id ?? "", file: "", panel: "create" });
  };
  const selectRun = (conversation: ProjectConversation, run: ConversationRun) => {
    updateUrl({ conversation: conversation.id, run: run.id, file: "", panel: "create" });
  };
  const locateConversation = (conversationId: string) => {
    const target = allConversations.find((conversation) => conversation.id === conversationId);
    if (!target) return;
    setExpandedConversationId(target.id);
    setConversationSearch("");
    updateUrl({ conversation: target.id, run: target.runs.at(-1)?.id ?? "", file: "", panel: "create" });
    requestAnimationFrame(() => document.getElementById(`conversation-${target.id}`)?.scrollIntoView({ block: "center", behavior: "smooth" }));
  };
  const selectFile = (file: RunFile) => updateUrl({ file: file.id, panel: "preview" });
  const deriveFromConversation = (conversation: ProjectConversation) => deriveConversation.mutateAsync(conversation.id);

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
  const sessionPercent = selectedConversation?.sessionStats?.contextUsage?.percent;
  const sessionLabel = sessionPercent != null ? `会话 · 上下文已用 ${sessionPercent.toFixed(0)}%` : "会话";
  const currentRun = selectedRun ? runForStream(selectedRun, runDetails?.run) : null;
  const canDeriveCurrentConversation = Boolean(
    canEdit && !archived && selectedConversation?.agentSessionId && selectedConversation.currentEntryId
    && !selectedConversation.runs.some((run) => !isTerminalRunStatus(run.status)),
  );
  const applyPrompt = (prompt: string, materialIds?: string[]) => {
    setPromptPreset({ prompt, materialIds, nonce: Date.now() });
    setPanelParam("create");
  };
  // 追问建议：只填入创作区，不自动发起；已有草稿时追加而不是覆盖
  const withDraft = (text: string) => {
    const base = currentPrompt.trim();
    return base ? `${base}\n${text}` : text;
  };
  const useSuggestion = (text: string) => {
    const appended = currentPrompt.trim().length > 0;
    applyPrompt(withDraft(text));
    if (appended) toast.message("已追加到创作区现有内容之后");
  };
  const continueInNewConversation = (text: string) => {
    if (!selectedConversation) return;
    const prompt = withDraft(text);
    deriveConversation.mutate(selectedConversation.id, { onSuccess: () => setPromptPreset({ prompt, nonce: Date.now() }) });
  };

  const left = conversations.isLoading ? (
    <div className="space-y-2 p-3"><Skeleton className="h-10 w-full" /><Skeleton className="h-32 w-full" /></div>
  ) : conversations.isError ? (
    <ErrorState className="py-10" message={errorMessage(conversations.error)} onRetry={() => void conversations.refetch()} />
  ) : (
    <ConversationList
      conversations={allConversations}
      selectedConversationId={selectedConversation?.id ?? null}
      selectedRunId={selectedRun?.id ?? null}
      expandedConversationId={expandedConversationId}
      search={conversationSearch}
      canEdit={canEdit}
      archived={archived}
      derivingConversationId={deriveConversation.isPending ? deriveConversation.variables : null}
      onSearchChange={setConversationSearch}
      onNew={() => createConversation.mutate()}
      onToggle={(conversationId) => setExpandedConversationId((current) => current === conversationId ? null : conversationId)}
      onSelectConversation={selectConversation}
      onSelectRun={selectRun}
      onDerive={deriveFromConversation}
      onLocate={locateConversation}
      onRename={(conversationId, name) => renameConversation.mutateAsync({ conversationId, name })}
      onDelete={(conversationId) => deleteConversation.mutateAsync(conversationId)}
    />
  );

  const center = (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-hidden p-3">
      {currentRun && selectedRun ? (
        <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-card shadow-(--shadow-soft)" aria-label="运行过程">
          <header className="shrink-0 border-b border-border/70 px-4 py-3">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold">运行过程</h2>
              {canEdit && <Button type="button" variant="ghost" size="xs" onClick={() => applyPrompt(selectedRun.prompt, runDetails?.run.materialIds)}>修改需求</Button>}
              {!isTerminalRunStatus(selectedRun.status) && (
                <Button type="button" variant="ghost" size="xs" className="ml-auto text-muted-foreground hover:bg-destructive/10 hover:text-destructive" disabled={cancelRun.isPending} onClick={() => cancelRun.mutate(selectedRun.id)}>
                  {cancelRun.isPending && <Loader2 className="animate-spin" />}取消运行
                </Button>
              )}
            </div>
            <p className="mt-1 line-clamp-2 text-xs break-words text-muted-foreground">{selectedRun.prompt}</p>
          </header>
          <div ref={runScrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
            <div className="p-4"><RunStream
              key={currentRun.id}
              run={currentRun}
              onDone={invalidateWorkbench}
              scrollRef={runScrollRef}
              dependencyRequests={runDetails?.dependencyRequests ?? []}
              canApproveDependencies={canEdit}
              canWhitelistDependencies={role === "admin"}
              onDependencyChanged={invalidateWorkbench}
              suggestions={runDetails?.suggestions}
              onUseSuggestion={canEdit && !archived ? useSuggestion : undefined}
              onContinueInNewConversation={canDeriveCurrentConversation ? continueInNewConversation : undefined}
            /></div>
            {cancelRun.isError && <p className="px-4 pb-3 text-xs text-destructive">{errorMessage(cancelRun.error)}</p>}
            {runDetails && <RunFilesPanel files={runDetails.files} onSelectFile={selectFile} />}
            {details.isError && <p className="px-4 pb-4 text-xs text-muted-foreground">详细文件清单暂不可用：{errorMessage(details.error)}</p>}
          </div>
        </section>
      ) : (
        <section className="grid min-h-0 flex-1 place-items-center rounded-xl border border-dashed border-border/70 bg-muted/40 p-6 text-center">
          <div>
            <h2 className="text-sm font-semibold">{selectedConversation ? `在“${selectedConversation.name}”中开始新任务` : "新建或选择一个会话"}</h2>
            <p className="mt-1 text-xs text-muted-foreground">每次任务会形成一条运行记录，后续任务仍属于当前会话</p>
          </div>
        </section>
      )}
      <div className="no-scrollbar max-h-full min-h-0 shrink-0 overflow-y-auto overscroll-contain">
        <Composer
          project={p}
          materials={materials.data?.materials ?? []}
          credentials={credentials.data?.credentials ?? []}
          providers={providers.data?.providers ?? []}
          active={Boolean(liveRun)}
          pending={startRun.isPending}
          error={startRun.error}
          hasConversation={Boolean(selectedConversation)}
          onStart={(input) => startRun.mutateAsync(input)}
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
      selectedFile={selectedFile}
      files={projectFiles.data?.files ?? []}
      canDerive={canDeriveCurrentConversation}
      derivePending={deriveConversation.isPending}
      onDerive={() => { if (selectedConversation) void deriveFromConversation(selectedConversation).catch(() => {}); }}
      onCloseFile={() => setFileParam("")}
      onSelectFile={selectFile}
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
                  <Button type="button" variant="outline" size="icon-sm" aria-label={sessionLabel} disabled={!selectedConversation} onClick={() => setSessionOpen(true)}><MessageSquare /></Button>
                </TooltipTrigger>
                <TooltipContent>{selectedConversation ? sessionLabel : "请先选择会话"}</TooltipContent>
              </Tooltip>
              <Tooltip><TooltipTrigger asChild><Button type="button" variant="outline" size="icon-sm" aria-label="分享" onClick={() => setShareOpen(true)}><Share2 /></Button></TooltipTrigger><TooltipContent>分享</TooltipContent></Tooltip>
              <Tooltip><TooltipTrigger asChild><Button type="button" variant="outline" size="icon-sm" aria-label="成员" onClick={() => setMembersOpen(true)}><Users /></Button></TooltipTrigger><TooltipContent>成员</TooltipContent></Tooltip>
              <Tooltip><TooltipTrigger asChild><Button type="button" variant="outline" size="icon-sm" aria-label="项目技能" onClick={() => setSkillsOpen(true)}><LibraryBig /></Button></TooltipTrigger><TooltipContent>项目技能</TooltipContent></Tooltip>
              <Tooltip><TooltipTrigger asChild><Button type="button" variant="outline" size="icon-sm" aria-label="项目记忆" onClick={() => setMemoryOpen(true)}><Brain /></Button></TooltipTrigger><TooltipContent>项目记忆</TooltipContent></Tooltip>
              {canEdit && <Tooltip><TooltipTrigger asChild><Button type="button" variant="outline" size="icon-sm" aria-label="依赖仓库" onClick={() => setRepositoriesOpen(true)}><PackageOpen /></Button></TooltipTrigger><TooltipContent>依赖仓库</TooltipContent></Tooltip>}
              {canEdit && <Tooltip><TooltipTrigger asChild><Button type="button" variant="outline" size="icon-sm" aria-label="目标" onClick={() => setGoalsOpen(true)}><Target /></Button></TooltipTrigger><TooltipContent>目标</TooltipContent></Tooltip>}
            </div>
            <DropdownMenu>
              <Tooltip><TooltipTrigger asChild><DropdownMenuTrigger asChild><Button type="button" variant="outline" size="icon-sm" className="xl:hidden" aria-label="更多操作"><MoreHorizontal /></Button></DropdownMenuTrigger></TooltipTrigger><TooltipContent>更多操作</TooltipContent></Tooltip>
              <DropdownMenuContent>
                <DropdownMenuItem disabled={!selectedConversation} onSelect={() => setSessionOpen(true)}>会话</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setShareOpen(true)}>分享</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setMembersOpen(true)}>成员</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setSkillsOpen(true)}>项目技能</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setMemoryOpen(true)}>项目记忆</DropdownMenuItem>
                {canEdit && <DropdownMenuItem onSelect={() => setRepositoriesOpen(true)}>依赖仓库</DropdownMenuItem>}
                {canEdit && <DropdownMenuItem onSelect={() => setGoalsOpen(true)}>目标</DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
            {canEdit && <Tooltip><TooltipTrigger asChild><Button type="button" variant="outline" size="icon-sm" aria-label="编辑" onClick={() => setEditOpen(true)}><Pencil /></Button></TooltipTrigger><TooltipContent>编辑</TooltipContent></Tooltip>}
            {canManage && (archived ? (
              <Tooltip><TooltipTrigger asChild><Button type="button" variant="outline" size="icon-sm" aria-label="恢复项目" disabled={setArchived.isPending} onClick={() => setArchived.mutate(false)}><ArchiveRestore /></Button></TooltipTrigger><TooltipContent>恢复项目</TooltipContent></Tooltip>
            ) : (
              <AlertDialog>
                <Tooltip><TooltipTrigger asChild><AlertDialogTrigger asChild><Button type="button" variant="outline" size="icon-sm" aria-label="归档项目"><Archive /></Button></AlertDialogTrigger></TooltipTrigger><TooltipContent>归档项目</TooltipContent></Tooltip>
                <AlertDialogContent>
                  <AlertDialogHeader><AlertDialogTitle>归档项目</AlertDialogTitle><AlertDialogDescription>归档后所有成员都不能上传或生成；当前预览与源码下载仍保留。</AlertDialogDescription></AlertDialogHeader>
                  <AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => setArchived.mutate(true)}>归档</AlertDialogAction></AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ))}
          </>
        }
      />
      {editOpen && canEdit && <ProjectEditDialog project={p} onClose={() => setEditOpen(false)} />}
      {membersOpen && <ProjectMembersDialog projectId={p.id} canManage={canManage} currentUserId={user.id} onClose={() => setMembersOpen(false)} />}
      {sessionOpen && selectedConversation && <SessionDialog key={selectedConversation.id} conversationId={selectedConversation.id} canEdit={canEdit} archived={archived} hasActiveRun={Boolean(liveRun)} hasCredential={(credentials.data?.credentials.length ?? 0) > 0} onClose={() => setSessionOpen(false)} />}
      {skillsOpen && <ProjectSkillsDialog projectId={p.id} canEdit={canEdit} archived={archived} onView={setSkillDialogId} onClose={() => setSkillsOpen(false)} />}
      {memoryOpen && <ProjectMemoryDialog projectId={p.id} canEdit={canEdit} archived={archived} onClose={() => setMemoryOpen(false)} />}
      {goalsOpen && <GoalsDialog projectId={p.id} conversationId={selectedConversation?.id ?? null} onClose={() => setGoalsOpen(false)} />}
      {repositoriesOpen && <ProjectRepositoriesDialog projectId={p.id} onClose={() => setRepositoriesOpen(false)} />}
      {shareOpen && <ShareDialog projectId={p.id} hasPreview={Boolean(p.currentPreviewRunId)} canEdit={canEdit} archived={archived} onClose={() => setShareOpen(false)} />}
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
