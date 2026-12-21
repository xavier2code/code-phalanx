import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { previewPath } from "@phalanx/shared";
import {
  Download,
  ExternalLink,
  Loader2,
  Square,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { EmptyState, ErrorState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { ReasonTip } from "@/components/reason-tip";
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
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { StepProgress } from "@/components/ui/step-progress";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch, errorMessage } from "@/lib/api";
import { runFailureAdvice } from "@/lib/run-advice";
import {
  RUN_STEPS,
  materialStatusMeta,
  runProgress,
  runStatusMeta,
  runStatusStep,
} from "@/lib/status";
import type { Material, Project, Run, Version } from "@/lib/types";

const PREVIEW_BASE = (
  import.meta.env.VITE_PREVIEW_BASE_URL ?? "https://preview.xavier2book.site"
).replace(/\/$/, "");

const TERMINAL: string[] = ["succeeded", "failed", "canceled", "timed_out"];

function RunStream({ runId, onDone }: { runId: string; onDone: (status: string) => void }) {
  const [text, setText] = useState("");
  const [stage, setStage] = useState<{ stage: string; label: string } | null>(null);
  const [activity, setActivity] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const [reachedStep, setReachedStep] = useState(0);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    setText("");
    setStage(null);
    setActivity([]);
    setStatus("");
    setReachedStep(0);
    setError(null);

    const es = new EventSource(`/api/runs/${runId}/events`);
    const parse = (e: Event): Record<string, any> => JSON.parse((e as MessageEvent).data);

    es.addEventListener("status", (e) => {
      const d = parse(e);
      if (!d.status) return;
      setStatus(d.status);
      const step = runStatusStep(d.status);
      if (step !== null) setReachedStep((prev) => Math.max(prev, step));
    });
    es.addEventListener("stage", (e) => {
      const d = parse(e);
      setStage({ stage: d.stage, label: d.label });
    });
    es.addEventListener("text_delta", (e) => {
      const d = parse(e);
      if (typeof d.delta === "string") setText((t) => (t + d.delta).slice(-20000));
    });
    es.addEventListener("tool_activity", (e) => {
      const d = parse(e);
      if (d.state === "start") setActivity((a) => [...a.slice(-5), d.label]);
    });
    es.addEventListener("error", (e) => {
      const data = (e as MessageEvent).data;
      if (typeof data === "string" && data) {
        const d = JSON.parse(data);
        setError({ code: d.code, message: d.message ?? "生成失败" });
      }
    });
    es.addEventListener("done", (e) => {
      const d = parse(e);
      es.close();
      onDoneRef.current(d.status);
    });
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) onDoneRef.current("disconnected");
    };
    return () => es.close();
  }, [runId]);

  const effectiveStatus = status || "queued";
  const st = runStatusMeta(effectiveStatus);
  const progress = runProgress(effectiveStatus, reachedStep);

  return (
    <Card className="py-4">
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Badge variant={st.variant}>{st.label}</Badge>
          {stage && <span className="text-xs text-muted-foreground">{stage.label}</span>}
        </div>
        <StepProgress steps={RUN_STEPS} current={progress.current} state={progress.state} />
        {activity.length > 0 && (
          <ul className="space-y-1 text-xs text-muted-foreground">
            {activity.map((label, i) => (
              <li key={i}>· {label}</li>
            ))}
          </ul>
        )}
        {text && (
          <pre className="max-h-72 overflow-y-auto rounded-lg bg-muted p-3 text-xs leading-relaxed whitespace-pre-wrap text-foreground">
            {text}
          </pre>
        )}
        {error && (
          <div className="space-y-1">
            <p className="text-sm text-destructive">{error.message}</p>
            <p className="text-xs text-muted-foreground">{runFailureAdvice(error.code)}</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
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
      return list.some((r) => !TERMINAL.includes(r.status)) ? 4000 : false;
    },
  });
  const versions = useQuery({
    queryKey: ["versions", id],
    queryFn: () => apiFetch<{ versions: Version[] }>(`/api/projects/${id}/versions`),
    enabled: !!id,
  });

  const [prompt, setPrompt] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [trackedRunId, setTrackedRunId] = useState<string | null>(null);

  const liveRun = runs.data?.runs.find((r) => !TERMINAL.includes(r.status));

  useEffect(() => {
    if (!trackedRunId && liveRun) setTrackedRunId(liveRun.id);
  }, [liveRun, trackedRunId]);

  const refreshAll = () => {
    setTrackedRunId(null);
    void qc.invalidateQueries({ queryKey: ["runs", id] });
    void qc.invalidateQueries({ queryKey: ["versions", id] });
    void qc.invalidateQueries({ queryKey: ["project", id] });
  };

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
      setTrackedRunId(run.id);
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

  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append("file", file);
      return apiFetch<{ material: Material }>(`/api/projects/${id}/materials`, {
        method: "POST",
        body: form,
      });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["materials", id] });
      void qc.invalidateQueries({ queryKey: ["project", id] });
    },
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

  const onSubmitRun = (e: FormEvent) => {
    e.preventDefault();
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
      <PageHeader title={p.name} description={p.goal || undefined} />

      <section className="grid items-start gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">材料</CardTitle>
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

            <div className="mt-4 space-y-2 border-t border-border/70 pt-4">
              <label className="block space-y-1.5 text-xs text-muted-foreground">
                <span>上传材料（支持 .docx / .md / .pdf，单个不超过 20MB，最多 10 份）</span>
                <Input
                  type="file"
                  accept=".docx,.md,.pdf"
                  disabled={upload.isPending}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) upload.mutate(f);
                  }}
                  className="cursor-pointer text-xs file:mr-3 file:cursor-pointer file:rounded-md file:bg-secondary file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-secondary-foreground hover:file:bg-secondary/80"
                />
              </label>
              {upload.isPending && (
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" />
                  上传中…
                </p>
              )}
              {upload.isError && (
                <p role="alert" className="text-xs text-destructive">
                  {errorMessage(upload.error)}
                </p>
              )}
              {removeMaterial.isError && (
                <p role="alert" className="text-xs text-destructive">
                  {errorMessage(removeMaterial.error)}
                </p>
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">当前版本</CardTitle>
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
          <CardTitle className="text-base">生成新版本</CardTitle>
          <CardDescription>
            使用「设置」中的默认模型 Key；未勾选材料时使用全部已解析材料
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={onSubmitRun} className="space-y-3">
            <Textarea
              required
              maxLength={4000}
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="描述你想要的演示，例如：基于上传的方案文档做一个面向连锁零售客户的会员运营方案演示，突出三个核心卖点"
              aria-label="生成提示词"
              className="min-h-24"
            />
            <div className="flex flex-wrap items-center gap-3">
              {liveRun ? (
                <ReasonTip reason="当前已有运行中的任务，完成或取消后才能再次生成">
                  <Button type="submit" disabled>
                    <Loader2 className="animate-spin" />
                    已有任务进行中
                  </Button>
                </ReasonTip>
              ) : (
                <Button type="submit" disabled={startRun.isPending} rolling>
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

          {trackedRunId && (
            <div className="space-y-3">
              <RunStream key={trackedRunId} runId={trackedRunId} onDone={refreshAll} />
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => cancelRun.mutate(trackedRunId)}
                  disabled={cancelRun.isPending}
                  className="text-muted-foreground hover:text-destructive"
                >
                  <Square className="size-3" />
                  取消当前运行
                </Button>
                {cancelRun.isError && (
                  <p className="text-xs text-destructive">{errorMessage(cancelRun.error)}</p>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <section className="grid items-start gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">版本历史</CardTitle>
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
                      {p.currentVersionId !== v.id && (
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
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">运行记录</CardTitle>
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
              <ul className="space-y-4">
                {runs.data?.runs.slice(0, 10).map((r) => {
                  const st = runStatusMeta(r.status);
                  return (
                    <li
                      key={r.id}
                      className="space-y-1 border-b border-border/70 pb-3 last:border-0 last:pb-0"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <Badge variant={st.variant}>{st.label}</Badge>
                        <span className="text-xs text-muted-foreground">
                          {new Date(r.createdAt).toLocaleString("zh-CN")}
                        </span>
                      </div>
                      <p className="truncate text-xs text-muted-foreground">{r.prompt}</p>
                      <p className="text-xs text-muted-foreground tabular-nums">
                        {r.model} · 费用 ${Number(r.costUsd).toFixed(4)}
                        {r.durationMs ? ` · ${(r.durationMs / 1000).toFixed(0)}s` : ""}
                      </p>
                      {r.errorMessage && (
                        <div className="space-y-0.5">
                          <p className="text-xs text-destructive">{r.errorMessage}</p>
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
