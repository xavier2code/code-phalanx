import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { previewPath, type RunStatus } from "@phalanx/shared";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { apiFetch, errorMessage } from "../lib/api";
import { runFailureAdvice } from "../lib/run-advice";
import type { Material, Project, Run, Version } from "../lib/types";

const PREVIEW_BASE = (import.meta.env.VITE_PREVIEW_BASE_URL ?? "https://preview.xavier2code.site").replace(/\/$/, "");

const TERMINAL: string[] = ["succeeded", "failed", "canceled", "timed_out"];

const STATUS_TEXT: Record<string, string> = {
  queued: "排队中",
  preparing: "准备中",
  running: "生成中",
  publishing: "正在发布",
  succeeded: "已完成",
  failed: "失败",
  canceled: "已取消",
  timed_out: "超时",
  aborted: "已中止",
  settled: "生成结束",
};

function statusLabel(status: string): string {
  return STATUS_TEXT[status] ?? status;
}

function RunStream({ runId, onDone }: { runId: string; onDone: (status: string) => void }) {
  const [text, setText] = useState("");
  const [stage, setStage] = useState<{ stage: string; label: string } | null>(null);
  const [activity, setActivity] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    setText("");
    setStage(null);
    setActivity([]);
    setStatus("");
    setError(null);

    const es = new EventSource(`/api/runs/${runId}/events`);
    const parse = (e: Event): Record<string, any> => JSON.parse((e as MessageEvent).data);

    es.addEventListener("status", (e) => {
      const d = parse(e);
      if (d.status) setStatus(d.status);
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

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex items-center gap-3 text-sm">
        <span className="font-medium">{statusLabel(status || "queued")}</span>
        {stage && <span className="text-slate-500">· {stage.label}</span>}
      </div>
      {activity.length > 0 && (
        <ul className="space-y-1 text-xs text-slate-500">
          {activity.map((label, i) => (
            <li key={i}>· {label}</li>
          ))}
        </ul>
      )}
      {text && (
        <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-md bg-slate-50 p-3 text-xs text-slate-700">
          {text}
        </pre>
      )}
      {error && (
        <div className="space-y-1">
          <p className="text-sm text-red-600">{error.message}</p>
          <p className="text-xs text-slate-500">{runFailureAdvice(error.code)}</p>
        </div>
      )}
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
    mutationFn: (runId: string) => apiFetch(`/api/runs/${runId}/cancel`, { method: "POST", json: {} }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["runs", id] }),
  });

  const activate = useMutation({
    mutationFn: (versionId: string) =>
      apiFetch(`/api/projects/${id}/versions/${versionId}/activate`, { method: "POST", json: {} }),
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

  if (project.isLoading) return <p className="text-sm text-slate-500">加载中…</p>;
  if (project.isError) return <p className="text-sm text-red-600">{errorMessage(project.error)}</p>;
  if (!project.data) return null;
  const p = project.data.project;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">{p.name}</h1>
        {p.goal && <p className="mt-1 text-sm text-slate-500">{p.goal}</p>}
      </div>

      <section className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-3">
          <h2 className="font-medium">材料</h2>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            {(materials.data?.materials.length ?? 0) === 0 ? (
              <p className="text-sm text-slate-500">暂无材料（支持 .docx / .md / .pdf）</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {materials.data?.materials.map((m) => (
                  <li key={m.id} className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      disabled={m.status !== "ready"}
                      checked={selected.has(m.id)}
                      onChange={() => toggleMaterial(m.id)}
                      className="mt-0.5"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{m.filename}</span>
                      {m.dlpHits && m.dlpHits.length > 0 && (
                        <span
                          className="mt-0.5 block text-xs text-amber-700"
                          title="原件未改动；提供给模型的材料中已替换为占位符，避免进入生成页面"
                        >
                          ⚠ 已脱敏 {m.dlpHits.reduce((n, h) => n + h.count, 0)} 处疑似密钥：
                          {m.dlpHits.map((h) => `${h.label}×${h.count}`).join("、")}
                        </span>
                      )}
                    </span>
                    <span className="text-xs text-slate-400">
                      {m.status === "ready" ? "已解析" : m.status === "failed" ? "解析失败" : "解析中"}
                    </span>
                    <button
                      onClick={() => {
                        if (window.confirm(`确定删除材料「${m.filename}」？`)) {
                          removeMaterial.mutate(m.id);
                        }
                      }}
                      disabled={m.status === "converting" || removeMaterial.isPending}
                      className="text-xs text-slate-400 hover:text-red-600 disabled:opacity-40"
                    >
                      删除
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-3 space-y-2 border-t border-dashed border-slate-200 pt-3">
              <label className="block text-xs text-slate-500">
                <span>上传材料（支持 .docx / .md / .pdf，单个不超过 20MB，最多 10 份）</span>
                <input
                  type="file"
                  accept=".docx,.md,.pdf"
                  disabled={upload.isPending}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) upload.mutate(f);
                  }}
                  className="mt-1 block w-full text-xs text-slate-600 file:mr-3 file:rounded-md file:border-0 file:bg-slate-900 file:px-3 file:py-1.5 file:text-xs file:text-white hover:file:bg-slate-800 disabled:opacity-50"
                />
              </label>
              {upload.isPending && <p className="text-xs text-slate-500">上传中…</p>}
              {upload.isError && <p className="text-xs text-red-600">{errorMessage(upload.error)}</p>}
              {removeMaterial.isError && (
                <p className="text-xs text-red-600">{errorMessage(removeMaterial.error)}</p>
              )}
            </div>
          </div>
        </div>

        <div className="space-y-3">
          <h2 className="font-medium">当前版本</h2>
          <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
            {p.currentVersionId ? (
              <div className="space-y-2">
                <p className="text-slate-600">
                  版本 v{versions.data?.versions.find((v) => v.id === p.currentVersionId)?.versionNo ?? "?"}
                </p>
                <a
                  href={`${PREVIEW_BASE}${previewPath(p.id, p.currentVersionId)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-block rounded-md bg-slate-900 px-3 py-1.5 text-white hover:bg-slate-800"
                >
                  打开预览
                </a>
              </div>
            ) : (
              <p className="text-slate-500">还没有生成过版本</p>
            )}
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="font-medium">生成新版本</h2>
        <form onSubmit={onSubmitRun} className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
          <textarea
            required
            maxLength={4000}
            rows={4}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="描述你想要的演示，例如：基于上传的方案文档做一个面向连锁零售客户的会员运营方案演示，突出三个核心卖点"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-500"
          />
          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={startRun.isPending || !!liveRun}
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {liveRun ? "已有任务进行中" : startRun.isPending ? "提交中…" : "开始生成"}
            </button>
            <span className="text-xs text-slate-400">使用「设置」中的默认模型 Key；未勾选材料时使用全部已解析材料</span>
          </div>
          {startRun.isError && <p className="text-sm text-red-600">{errorMessage(startRun.error)}</p>}
        </form>

        {trackedRunId && <RunStream key={trackedRunId} runId={trackedRunId} onDone={refreshAll} />}
        {trackedRunId && (
          <button
            onClick={() => cancelRun.mutate(trackedRunId)}
            className="text-sm text-slate-500 underline hover:text-slate-900"
          >
            取消当前运行
          </button>
        )}
        {cancelRun.isError && (
          <p className="text-xs text-amber-700">{errorMessage(cancelRun.error)}</p>
        )}
      </section>

      <section className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-3">
          <h2 className="font-medium">版本历史</h2>
          <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
            {(versions.data?.versions.length ?? 0) === 0 ? (
              <p className="text-slate-500">暂无版本</p>
            ) : (
              <ul className="space-y-3">
                {versions.data?.versions.map((v) => (
                  <li key={v.id} className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium">
                        v{v.versionNo}
                        {p.currentVersionId === v.id && (
                          <span className="ml-2 rounded bg-emerald-50 px-1.5 py-0.5 text-xs text-emerald-700">当前</span>
                        )}
                      </p>
                      <p className="truncate text-xs text-slate-500">{v.prompt}</p>
                      <p className="text-xs text-slate-400">{new Date(v.createdAt).toLocaleString("zh-CN")}</p>
                    </div>
                    <div className="flex shrink-0 gap-2 text-xs">
                      <a
                        href={`${PREVIEW_BASE}${previewPath(p.id, v.id)}`}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded border border-slate-300 px-2 py-1 hover:bg-slate-50"
                      >
                        预览
                      </a>
                      <a
                        href={`/api/projects/${p.id}/versions/${v.id}/source.zip`}
                        className="rounded border border-slate-300 px-2 py-1 hover:bg-slate-50"
                      >
                        源码
                      </a>
                      {p.currentVersionId !== v.id && (
                        <button
                          onClick={() => activate.mutate(v.id)}
                          className="rounded border border-slate-300 px-2 py-1 hover:bg-slate-50"
                        >
                          设为当前
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="space-y-3">
          <h2 className="font-medium">运行记录</h2>
          <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
            {(runs.data?.runs.length ?? 0) === 0 ? (
              <p className="text-slate-500">暂无运行记录</p>
            ) : (
              <ul className="space-y-3">
                {runs.data?.runs.slice(0, 10).map((r) => (
                  <li key={r.id} className="space-y-1 border-b border-slate-100 pb-2 last:border-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{statusLabel(r.status as RunStatus | string)}</span>
                      <span className="text-xs text-slate-400">
                        {new Date(r.createdAt).toLocaleString("zh-CN")}
                      </span>
                    </div>
                    <p className="truncate text-xs text-slate-500">{r.prompt}</p>
                    <p className="text-xs text-slate-400">
                      {r.model} · 费用 ${Number(r.costUsd).toFixed(4)}
                      {r.durationMs ? ` · ${(r.durationMs / 1000).toFixed(0)}s` : ""}
                    </p>
                    {r.errorMessage && (
                      <div className="space-y-0.5">
                        <p className="text-xs text-red-600">{r.errorMessage}</p>
                        <p className="text-xs text-slate-500">{runFailureAdvice(r.errorCode)}</p>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
