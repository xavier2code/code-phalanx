import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isTerminalRunStatus, LIMITS, previewPath } from "@phalanx/shared";
import {
  Activity,
  Archive,
  ArchiveRestore,
  Check,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  History,
  ListChecks,
  Loader2,
  PackageCheck,
  Pencil,
  Sparkles,
  Square,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { toast } from "sonner";
import { EmptyState, ErrorState } from "@/components/empty-state";
import { MaterialUploader } from "@/components/material-uploader";
import { PageHeader } from "@/components/page-header";
import { ProjectEditDialog } from "@/components/project-edit-dialog";
import { ReasonTip } from "@/components/reason-tip";
import { RunStream } from "@/components/run-stream";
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
import { runFailureAdvice } from "@/lib/run-advice";
import { materialStatusMeta, runStatusMeta } from "@/lib/status";
import type { Material, Project, Run, Version } from "@/lib/types";
import { cn } from "@/lib/utils";

const PREVIEW_BASE = (
  import.meta.env.VITE_PREVIEW_BASE_URL ?? "https://preview.xavier2book.site"
).replace(/\/$/, "");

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
    // 存储不可用（隐私模式 / 配额）时静默放弃草稿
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

  const project = useQuery({
    queryKey: ["project", id],
    queryFn: () => apiFetch<{ project: Project }>(`/api/projects/${id}`),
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
  const versions = useQuery({
    queryKey: ["versions", id],
    queryFn: () => apiFetch<{ versions: Version[] }>(`/api/projects/${id}/versions`),
    enabled: !!id,
  });

  const [prompt, setPrompt] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editOpen, setEditOpen] = useState(false);
  // 正在查看过程的运行写进 URL（?run=id），刷新或分享链接可直接回到同一回放
  const [viewingRunParam, setViewingRunParam] = useUrlState("run");
  const viewingRunId = viewingRunParam || null;
  const autoOpenedRef = useRef<string | null>(null);
  const lastProjectIdRef = useRef<string | null>(null);
  const runPanelRef = useRef<HTMLDivElement>(null);

  // 切换项目：重置本地状态并恢复该项目未提交的草稿（每个项目只恢复一次）
  useEffect(() => {
    if (!id || lastProjectIdRef.current === id) return;
    const switching = lastProjectIdRef.current !== null;
    lastProjectIdRef.current = id;
    setPrompt("");
    setSelected(new Set());
    if (switching) {
      setEditOpen(false);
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
    toast.info("已恢复上次未提交的内容", {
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

  // 恢复的勾选可能指向已删除或尚未解析完成的材料：材料列表就绪后剔除无效项。
  // 切换项目时 placeholderData 还是上一个项目的材料，必须等真实数据到了再剔除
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

  // 进入页面或新任务开始后自动展开实时运行过程；URL 已指定回放时先不抢占
  useEffect(() => {
    if (liveRun && !viewingRunParam && autoOpenedRef.current !== liveRun.id) {
      autoOpenedRef.current = liveRun.id;
      setViewingRunParam(liveRun.id);
    }
  }, [liveRun, viewingRunParam, setViewingRunParam]);

  useEffect(() => {
    if (!viewingRunId) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    runPanelRef.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "nearest" });
  }, [viewingRunId]);

  const viewedRun = viewingRunId
    ? runs.data?.runs.find((r) => r.id === viewingRunId)
    : undefined;

  // URL 里的 ?run= 指向不存在的运行时去掉参数，避免空挂；placeholderData 阶段先不判断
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
        },
      }),
    onSuccess: ({ run }) => {
      setPrompt("");
      setSelected(new Set());
      clearDraft(id);
      toast.dismiss(DRAFT_TOAST_ID);
      autoOpenedRef.current = run.id;
      setViewingRunParam(run.id);
      qc.setQueryData<{ runs: Run[] }>(["runs", id], (old) =>
        old
          ? { runs: [run, ...old.runs.filter((r) => r.id !== run.id)] }
          : { runs: [run] },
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

  const setArchived = useMutation({
    mutationFn: (archived: boolean) =>
      apiFetch<{ project: Project }>(`/api/projects/${id}`, {
        method: "PATCH",
        json: { status: archived ? "archived" : "active" },
      }),
    onSuccess: (data) => {
      qc.setQueryData(["project", id], data);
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

  const archived = project.data?.project.status === "archived";

  const onSubmitRun = (e: FormEvent) => {
    e.preventDefault();
    if (archived) return;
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

  const toggleRunPanel = (runId: string) => {
    setViewingRunParam(viewingRunId === runId ? "" : runId);
  };

  if (project.isLoading) {
    return (
      <div className="space-y-5">
        <div className="space-y-2">
          <Skeleton className="h-7 w-56" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <Skeleton className="h-56 rounded-xl" />
          <Skeleton className="h-56 rounded-xl" />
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
  const currentVersion = versions.data?.versions.find((v) => v.id === p.currentVersionId);

  return (
    <div className="space-y-5">
      <PageHeader
        title={p.name}
        description={
          archived || p.goal ? (
            <span className="inline-flex flex-wrap items-center gap-2">
              {archived && (
                <Badge variant="outline">
                  <Archive aria-hidden="true" />
                  已归档
                </Badge>
              )}
              {p.goal && <span>{p.goal}</span>}
            </span>
          ) : undefined
        }
        actions={
          <>
            <Button type="button" variant="outline" size="sm" onClick={() => setEditOpen(true)}>
              <Pencil />
              编辑
            </Button>
            {archived ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setArchived.mutate(false)}
                disabled={setArchived.isPending}
              >
                <ArchiveRestore />
                恢复
              </Button>
            ) : (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={setArchived.isPending}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <Archive />
                    归档
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>归档项目</AlertDialogTitle>
                    <AlertDialogDescription>
                      归档后项目会移到「已归档」，不能再上传材料或生成新版本；历史版本、预览与源码下载不受影响，随时可以恢复。
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>取消</AlertDialogCancel>
                    <AlertDialogAction onClick={() => setArchived.mutate(true)}>
                      <Archive />
                      归档
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
          </>
        }
      />

      {editOpen && <ProjectEditDialog project={p} onClose={() => setEditOpen(false)} />}

      <section className="grid items-start gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <FileText className="size-4 text-muted-foreground" aria-hidden="true" />
              材料
            </CardTitle>
          </CardHeader>
          <CardContent>
            {materials.isLoading && <ListSkeleton />}
            {materials.isError && (
              <ErrorState
                className="py-8"
                message={errorMessage(materials.error)}
                onRetry={() => void materials.refetch()}
              />
            )}
            {materials.data && materials.data.materials.length === 0 && (
              <EmptyState
                className="py-6"
                title="暂无材料"
                description="支持 .docx / .md / .pdf；不上传材料也可以直接描述需求生成"
              />
            )}
            {materials.data && materials.data.materials.length > 0 && (
              <ul className="space-y-1">
                {materials.data.materials.map((m) => {
                  const st = materialStatusMeta(m.status);
                  const dlpHitCount =
                    m.dlpHits?.reduce((n, h) => n + h.count, 0) ?? 0;
                  const dlpDetail =
                    m.dlpHits?.map((h) => `${h.label}×${h.count}`).join("、") ?? "";
                  const busy = m.status === "converting" || removeMaterial.isPending;
                  const deleteButton = (disabled: boolean) => (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={disabled}
                      className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                    >
                      <Trash2 />
                      删除
                    </Button>
                  );
                  return (
                    <li
                      key={m.id}
                      className="flex items-start gap-2.5 rounded-lg px-2 py-2 transition-colors hover:bg-muted/60"
                    >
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
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                            <ReasonTip reason="原件未改动；提供给模型的材料中已替换为占位符，避免进入生成页面">
                              <Badge variant="warning">
                                <TriangleAlert />
                                已脱敏 {dlpHitCount} 处疑似密钥
                              </Badge>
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
                                <Trash2 />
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
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <PackageCheck className="size-4 text-muted-foreground" aria-hidden="true" />
              当前版本
            </CardTitle>
          </CardHeader>
          <CardContent>
            {p.currentVersionId ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-2xl font-semibold tabular-nums">
                    {currentVersion ? `v${currentVersion.versionNo}` : "…"}
                  </span>
                  <Badge>当前</Badge>
                </div>
                {currentVersion && (
                  <p className="text-xs text-muted-foreground">
                    发布于 {new Date(currentVersion.createdAt).toLocaleString("zh-CN")}
                  </p>
                )}
                <Button asChild variant="outline" size="sm">
                  <a
                    href={`${PREVIEW_BASE}${previewPath(p.id, p.currentVersionId)}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <ExternalLink />
                    打开预览
                  </a>
                </Button>
              </div>
            ) : (
              <EmptyState
                className="py-6"
                title="还没有生成过版本"
                description="在下方描述你想要的演示，生成完成后即可在这里打开预览"
              />
            )}
          </CardContent>
        </Card>
      </section>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Sparkles className="size-4 text-muted-foreground" aria-hidden="true" />
            生成新版本
          </CardTitle>
          <CardDescription>
            使用「设置」中的默认模型 Key；未勾选材料时使用全部已解析材料
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={onSubmitRun} className="space-y-3">
            <Textarea
              required
              maxLength={LIMITS.maxPromptChars}
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="描述你想要的演示，例如：基于上传的方案文档做一个面向连锁零售客户的会员运营方案演示，突出三个核心卖点"
              aria-label="生成提示词"
              className="min-h-24"
            />
            <div className="flex flex-wrap items-center gap-3">
              {archived ? (
                <ReasonTip reason="项目已归档，恢复后才能生成新版本">
                  <Button type="submit" disabled>
                    <Sparkles />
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
                <Button type="submit" disabled={startRun.isPending} rolling>
                  {startRun.isPending ? <Loader2 className="animate-spin" /> : <Sparkles />}
                  {startRun.isPending ? "提交中…" : "开始生成"}
                </Button>
              )}
              {startRun.isError && (
                <p role="alert" className="text-sm text-destructive">
                  {errorMessage(startRun.error)}
                </p>
              )}
            </div>
          </form>
        </CardContent>
      </Card>

      {viewedRun && (
        <div ref={runPanelRef}>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Activity className="size-4 text-muted-foreground" aria-hidden="true" />
                运行过程
              </CardTitle>
              <CardDescription className="line-clamp-2 min-w-0 break-words">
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
              {!isTerminalRunStatus(viewedRun.status) && (
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => cancelRun.mutate(viewedRun.id)}
                    disabled={cancelRun.isPending}
                    className="text-muted-foreground hover:text-destructive"
                  >
                    <Square className="size-3" />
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
        </div>
      )}

      <section className="grid items-start gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <History className="size-4 text-muted-foreground" aria-hidden="true" />
              版本历史
            </CardTitle>
          </CardHeader>
          <CardContent>
            {versions.isLoading ? (
              <ListSkeleton />
            ) : versions.isError ? (
              <ErrorState
                className="py-8"
                message={errorMessage(versions.error)}
                onRetry={() => void versions.refetch()}
              />
            ) : (versions.data?.versions.length ?? 0) === 0 ? (
              <EmptyState
                className="py-8"
                title="暂无版本"
                description="成功生成一次后，版本会出现在这里"
              />
            ) : (
              <ul className="space-y-4">
                {versions.data?.versions.map((v) => (
                  <li key={v.id} className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-medium tabular-nums">v{v.versionNo}</p>
                        {p.currentVersionId === v.id && <Badge>当前</Badge>}
                      </div>
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">{v.prompt}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {new Date(v.createdAt).toLocaleString("zh-CN")}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
                      <Button asChild variant="outline" size="xs">
                        <a
                          href={`${PREVIEW_BASE}${previewPath(p.id, v.id)}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <ExternalLink />
                          预览
                        </a>
                      </Button>
                      <Button asChild variant="outline" size="xs">
                        <a href={`/api/projects/${p.id}/versions/${v.id}/source.zip`}>
                          <Download />
                          源码
                        </a>
                      </Button>
                      {p.currentVersionId !== v.id &&
                        (archived ? (
                          <ReasonTip reason="项目已归档，恢复后才能切换当前版本">
                            <Button type="button" variant="ghost" size="xs" disabled>
                              <Check />
                              设为当前
                            </Button>
                          </ReasonTip>
                        ) : (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={activate.isPending}
                            onClick={() => activate.mutate(v.id)}
                          >
                            <Check />
                            设为当前
                          </Button>
                        ))}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ListChecks className="size-4 text-muted-foreground" aria-hidden="true" />
              运行记录
            </CardTitle>
          </CardHeader>
          <CardContent>
            {runs.isLoading ? (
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
              <ul className="-mx-2 space-y-1">
                {runs.data?.runs.slice(0, 10).map((r) => {
                  const st = runStatusMeta(r.status);
                  const activeRun = !isTerminalRunStatus(r.status);
                  const isViewed = viewingRunId === r.id;
                  return (
                    <li
                      key={r.id}
                      className={cn(
                        "space-y-1 rounded-lg px-2 py-2.5 transition-colors",
                        isViewed ? "bg-accent/60" : "hover:bg-muted/50",
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                        <Badge variant={st.variant}>{st.label}</Badge>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <span className="text-xs text-muted-foreground tabular-nums">
                            {new Date(r.createdAt).toLocaleString("zh-CN")}
                          </span>
                          <Button
                            type="button"
                            variant={isViewed ? "secondary" : "ghost"}
                            size="xs"
                            aria-expanded={isViewed}
                            onClick={() => toggleRunPanel(r.id)}
                          >
                            {isViewed ? <EyeOff /> : <Eye />}
                            {isViewed ? "收起过程" : activeRun ? "查看进度" : "查看过程"}
                          </Button>
                        </div>
                      </div>
                      <p className="truncate text-xs text-muted-foreground" title={r.prompt}>
                        {r.prompt}
                      </p>
                      <p className="text-xs text-muted-foreground tabular-nums">
                        {r.model} · 费用 ${Number(r.costUsd).toFixed(4)}
                        {r.durationMs ? ` · ${(r.durationMs / 1000).toFixed(0)}s` : ""}
                      </p>
                      {r.errorMessage && (
                        <div className="space-y-0.5">
                          <p
                            className="line-clamp-2 text-xs break-words text-destructive"
                            title={r.errorMessage}
                          >
                            {r.errorMessage}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {runFailureAdvice(r.errorCode)}
                          </p>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
