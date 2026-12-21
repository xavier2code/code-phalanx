import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { EmptyState, ErrorState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch, errorMessage } from "@/lib/api";
import type { Project } from "@/lib/types";

function ProjectCardSkeleton() {
  return (
    <Card className="gap-3 p-5">
      <Skeleton className="h-5 w-2/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-4/5" />
      <Skeleton className="mt-2 h-3 w-1/2" />
    </Card>
  );
}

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
    <div className="space-y-5">
      <PageHeader title="我的项目" description="每个项目对应一个可以持续迭代的产品演示" />

      <Card className="py-4">
        <CardContent>
          <form onSubmit={onSubmit} className="grid gap-3 sm:grid-cols-[1fr_2fr_auto]">
            <Input
              required
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="项目名称，例如：智能客服方案演示"
              aria-label="项目名称"
            />
            <Input
              maxLength={500}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="目标或受众（可选），例如：给连锁零售客户讲解会员运营方案"
              aria-label="项目目标或受众"
            />
            <Button type="submit" disabled={create.isPending} rolling>
              <Plus />
              {create.isPending ? "创建中…" : "新建项目"}
            </Button>
            {create.isError && (
              <p role="alert" className="text-sm text-destructive sm:col-span-3">
                {errorMessage(create.error)}
              </p>
            )}
          </form>
        </CardContent>
      </Card>

      {projects.isLoading && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <ProjectCardSkeleton key={i} />
          ))}
        </div>
      )}

      {projects.isError && (
        <Card>
          <ErrorState
            message={errorMessage(projects.error)}
            onRetry={() => void projects.refetch()}
          />
        </Card>
      )}

      {projects.data && projects.data.projects.length === 0 && (
        <Card>
          <EmptyState
            title="还没有项目"
            description="在上方填写项目名称与目标，创建第一个演示项目"
          />
        </Card>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {projects.data?.projects.map((p) => (
          <Link
            key={p.id}
            to={`/projects/${p.id}`}
            className="group block rounded-xl focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            <Card className="h-full gap-0 p-5 transition-shadow duration-200 group-hover:shadow-(--shadow-lift)">
              <div className="flex items-start justify-between gap-2">
                <h2 className="min-w-0 truncate text-base font-semibold">{p.name}</h2>
                {p.status === "archived" && <Badge variant="outline">已归档</Badge>}
              </div>
              <p className="mt-2 line-clamp-2 min-h-10 text-sm text-muted-foreground">
                {p.goal || "未填写目标"}
              </p>
              <p className="mt-3 text-xs text-muted-foreground">
                更新于 {new Date(p.updatedAt).toLocaleString("zh-CN")}
              </p>
            </Card>
          </Link>
        ))}
      </div>
    </div>
  );
}
