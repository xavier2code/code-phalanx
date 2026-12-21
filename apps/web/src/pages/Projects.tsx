import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { apiFetch, errorMessage } from "../lib/api";
import type { Project } from "../lib/types";

export default function Projects() {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");

  const projects = useQuery({
    queryKey: ["projects"],
    queryFn: () => apiFetch<{ projects: Project[] }>("/api/projects"),
  });

  const create = useMutation({
    mutationFn: () =>
      apiFetch<{ project: Project }>("/api/projects", {
        method: "POST",
        json: { name, goal: goal.trim() || undefined },
      }),
    onSuccess: () => {
      setName("");
      setGoal("");
      void qc.invalidateQueries({ queryKey: ["projects"] });
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">我的项目</h1>
        <p className="mt-1 text-sm text-slate-500">每个项目对应一个可以持续迭代的产品演示</p>
      </div>

      <form onSubmit={onSubmit} className="grid gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-[1fr_2fr_auto]">
        <input
          required
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="项目名称，例如：智能客服方案演示"
          className="rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-500"
        />
        <input
          maxLength={500}
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          placeholder="目标或受众（可选），例如：给连锁零售客户讲解会员运营方案"
          className="rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-500"
        />
        <button
          type="submit"
          disabled={create.isPending}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {create.isPending ? "创建中…" : "新建项目"}
        </button>
        {create.isError && <p className="text-sm text-red-600 sm:col-span-3">{errorMessage(create.error)}</p>}
      </form>

      {projects.isLoading && <p className="text-sm text-slate-500">加载中…</p>}
      {projects.isError && <p className="text-sm text-red-600">{errorMessage(projects.error)}</p>}
      {projects.data && projects.data.projects.length === 0 && (
        <p className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">
          还没有项目，先在上方新建一个吧
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {projects.data?.projects.map((p) => (
          <Link
            key={p.id}
            to={`/projects/${p.id}`}
            className="block rounded-xl border border-slate-200 bg-white p-4 transition hover:border-slate-400"
          >
            <div className="flex items-start justify-between gap-2">
              <h2 className="font-medium">{p.name}</h2>
              {p.status === "archived" && (
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-500">已归档</span>
              )}
            </div>
            <p className="mt-2 line-clamp-2 text-sm text-slate-500">{p.goal || "未填写目标"}</p>
            <p className="mt-3 text-xs text-slate-400">更新于 {new Date(p.updatedAt).toLocaleString("zh-CN")}</p>
          </Link>
        ))}
      </div>
    </div>
  );
}
