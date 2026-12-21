import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Clock3, FolderKanban, Plus, X } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { EmptyState, ErrorState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { SearchInput } from "@/components/search-input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useUrlState } from "@/hooks/use-url-state";
import { apiFetch, errorMessage } from "@/lib/api";
import type { Project } from "@/lib/types";
import { cn } from "@/lib/utils";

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

function FilterTab({
  active,
  count,
  onClick,
  children,
}: {
  active: boolean;
  count: number;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
        active
          ? "bg-card text-foreground shadow-xs"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
      <span className="text-muted-foreground tabular-nums">{count}</span>
    </button>
  );
}

export default function Projects() {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [query, setQuery] = useUrlState("q");
  const [statusParam, setStatusParam] = useUrlState("status");
  const [, setSearchParams] = useSearchParams();
  const statusFilter = statusParam === "archived" ? "archived" : "active";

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
      // 新建的项目一定是进行中：清掉筛选，确保创建后立刻可见。
      // 两个 useUrlState 各调一次 setSearchParams 会基于同一旧快照互相覆盖，这里一次删掉
      setSearchParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          p.delete("q");
          p.delete("status");
          return p;
        },
        { replace: true },
      );
      void qc.invalidateQueries({ queryKey: ["projects"] });
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  const allProjects = projects.data?.projects ?? [];
  const activeProjects = allProjects.filter((p) => p.status !== "archived");
  const archivedProjects = allProjects.filter((p) => p.status === "archived");
  const scoped = statusFilter === "archived" ? archivedProjects : activeProjects;
  const keyword = query.trim().toLowerCase();
  const filtered = keyword
    ? scoped.filter(
        (p) =>
          p.name.toLowerCase().includes(keyword) ||
          (p.goal ?? "").toLowerCase().includes(keyword),
      )
    : scoped;
  const scopeLabel = statusFilter === "archived" ? "已归档" : "进行中";

  return (
    <div className="space-y-5">
      <PageHeader
        title="我的项目"
        description="每个项目对应一个可以持续迭代的产品演示"
        actions={
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder="搜索项目名称或目标…"
          />
        }
      />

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

      {projects.data && allProjects.length === 0 && (
        <Card>
          <EmptyState
            title="还没有项目"
            description="在上方填写项目名称与目标，创建第一个演示项目"
          />
        </Card>
      )}

      {projects.data && allProjects.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div
            role="group"
            aria-label="按状态筛选"
            className="inline-flex items-center gap-1 rounded-lg bg-muted p-1"
          >
            <FilterTab
              active={statusFilter === "active"}
              count={activeProjects.length}
              onClick={() => setStatusParam("")}
            >
              <FolderKanban className="size-3.5" aria-hidden="true" />
              进行中
            </FilterTab>
            <FilterTab
              active={statusFilter === "archived"}
              count={archivedProjects.length}
              onClick={() => setStatusParam("archived")}
            >
              <Archive className="size-3.5" aria-hidden="true" />
              已归档
            </FilterTab>
          </div>
          {keyword && (
            <span className="text-xs text-muted-foreground">
              在「{scopeLabel}」中找到 {filtered.length} 个匹配项目
            </span>
          )}
        </div>
      )}

      {projects.data && allProjects.length > 0 && filtered.length === 0 && (
        <Card>
          {keyword ? (
            <EmptyState
              title="没有匹配的项目"
              description={`在「${scopeLabel}」里没有找到包含「${query.trim()}」的项目，可以换个关键词或切换状态查看`}
              action={
                <Button type="button" variant="outline" size="sm" onClick={() => setQuery("")}>
                  <X />
                  清除搜索
                </Button>
              }
            />
          ) : statusFilter === "archived" ? (
            <EmptyState
              title="暂无已归档项目"
              description="归档后的项目会出现在这里，可随时恢复"
            />
          ) : (
            <EmptyState
              title="没有进行中的项目"
              description="已归档的项目可以在「已归档」里查看并恢复"
              action={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setStatusParam("archived")}
                >
                  <Archive />
                  查看已归档（{archivedProjects.length}）
                </Button>
              }
            />
          )}
        </Card>
      )}

      {filtered.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((p) => (
            <Link
              key={p.id}
              to={`/projects/${p.id}`}
              className="group block rounded-xl focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              <Card className="h-full gap-0 p-5 transition-shadow duration-200 group-hover:shadow-(--shadow-lift)">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                      <FolderKanban className="size-4" aria-hidden="true" />
                    </span>
                    <h2 className="min-w-0 truncate text-base font-semibold">{p.name}</h2>
                  </div>
                  {p.status === "archived" && (
                    <Badge variant="outline">
                      <Archive aria-hidden="true" />
                      已归档
                    </Badge>
                  )}
                </div>
                <p className="mt-2 line-clamp-2 min-h-10 text-sm text-muted-foreground">
                  {p.goal || "未填写目标"}
                </p>
                <p className="mt-3 flex items-center gap-1 text-xs text-muted-foreground">
                  <Clock3 className="size-3" aria-hidden="true" />
                  更新于 {new Date(p.updatedAt).toLocaleString("zh-CN")}
                </p>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
