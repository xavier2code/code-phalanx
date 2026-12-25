import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderKanban, Users } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { EmptyState, ErrorState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { SearchInput } from "@/components/search-input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PendingLabel } from "@/components/ui/text-swap";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useUrlState } from "@/hooks/use-url-state";
import { apiFetch, errorMessage } from "@/lib/api";
import { projectRoleMeta } from "@/lib/status";
import type { Project, ProjectWithRole } from "@/lib/types";
import { formatRelativeTime } from "@/lib/utils";

function ProjectCardSkeleton() {
  return (
    <Card className="gap-3 p-5">
      <div className="flex items-center gap-2.5">
        <Skeleton className="size-9 shrink-0 rounded-lg" />
        <Skeleton className="h-5 w-2/3" />
      </div>
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-4/5" />
      <Skeleton className="mt-2 h-3 w-1/2" />
    </Card>
  );
}

export default function Projects() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [query, setQuery] = useUrlState("q");
  const [statusParam, setStatusParam] = useUrlState("status");
  const [scopeParam, setScopeParam] = useUrlState("scope");
  const [, setSearchParams] = useSearchParams();
  const statusFilter = statusParam === "archived" ? "archived" : "active";
  const scopeFilter =
    scopeParam === "owned" || scopeParam === "shared" ? scopeParam : "all";

  const projects = useQuery({
    queryKey: ["projects"],
    queryFn: () => apiFetch<{ projects: ProjectWithRole[] }>("/api/projects"),
  });

  const create = useMutation({
    mutationFn: () =>
      apiFetch<{ project: Project }>("/api/projects", {
        method: "POST",
        json: { name: name.trim(), goal: goal.trim() || undefined },
      }),
    onSuccess: ({ project }) => {
      setName("");
      setGoal("");
      setCreateOpen(false);
      setSearchParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          p.delete("q");
          p.delete("status");
          p.delete("scope");
          return p;
        },
        { replace: true },
      );
      void qc.invalidateQueries({ queryKey: ["projects"] });
      // 创建后直接进入创作台，而不是让用户在列表里再找一次
      navigate(`/projects/${project.id}`);
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  const allProjects = projects.data?.projects ?? [];
  const ownedProjects = allProjects.filter((p) => p.role === "owner");
  const sharedProjects = allProjects.filter((p) => p.role !== "owner");
  const activeProjects = allProjects.filter((p) => p.status !== "archived");
  const archivedProjects = allProjects.filter((p) => p.status === "archived");
  const scoped = statusFilter === "archived" ? archivedProjects : activeProjects;
  const scopedByOwner =
    scopeFilter === "owned"
      ? scoped.filter((p) => p.role === "owner")
      : scopeFilter === "shared"
        ? scoped.filter((p) => p.role !== "owner")
        : scoped;
  const keyword = query.trim().toLowerCase();
  const filtered = keyword
    ? scopedByOwner.filter(
        (p) =>
          p.name.toLowerCase().includes(keyword) ||
          (p.goal ?? "").toLowerCase().includes(keyword),
      )
    : scopedByOwner;
  const scopedAll =
    scopeFilter === "owned" ? ownedProjects : scopeFilter === "shared" ? sharedProjects : allProjects;
  const scopedArchivedCount = scopedAll.filter((p) => p.status === "archived").length;
  const scopeWord = scopeFilter === "owned" ? "你创建" : "你参与";
  const scopeLabel =
    (scopeFilter === "owned" ? "我创建的" : scopeFilter === "shared" ? "我参与的" : "") +
    (statusFilter === "archived" ? "已归档" : "进行中");

  return (
    <div className="space-y-6">
      <PageHeader
        title="项目"
        description="每个项目都是一个可持续迭代的 Agent 工作区，支持团队协作、共享技能、独立会话与当前预览"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <SearchInput
              value={query}
              onChange={setQuery}
              placeholder="搜索项目名称或目标…"
            />
            <Dialog open={createOpen} onOpenChange={setCreateOpen}>
              <DialogTrigger asChild>
                <Button size="sm" rolling>
                  新建项目
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>新建 Agent 项目</DialogTitle>
                  <DialogDescription>
                    创建后直接进入创作台，描述需求即可生成第一份作品
                  </DialogDescription>
                </DialogHeader>
                <form onSubmit={onSubmit} className="space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="project-name">项目名称</Label>
                    <Input
                      id="project-name"
                      required
                      autoFocus
                      maxLength={80}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="例如：客户服务数据分析工具"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="project-goal">目标或受众（可选）</Label>
                    <Textarea
                      id="project-goal"
                      rows={3}
                      maxLength={500}
                      value={goal}
                      onChange={(e) => setGoal(e.target.value)}
                      placeholder="例如：给连锁零售客户讲解会员运营方案"
                    />
                  </div>
                  {create.isError && (
                    <p role="alert" className="text-sm text-destructive">
                      {errorMessage(create.error)}
                    </p>
                  )}
                  <DialogFooter>
                    <Button type="submit" disabled={create.isPending} rolling>
                      <PendingLabel pending={create.isPending} idle="创建并开始创作" pendingText="创建中…" />
                    </Button>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
          </div>
        }
      />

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
            title="从第一个 Agent 项目开始"
            description="不需要上传材料，也可以只用一句提示词生成"
            steps={[
              "创建项目并说明目标或受众",
              "描述开发任务，或上传需求与参考材料",
              "生成预览，继续迭代或分享",
            ]}
            action={
              <Button size="sm" onClick={() => setCreateOpen(true)} rolling>
                新建项目
              </Button>
            }
          />
        </Card>
      )}

      {projects.data && allProjects.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <SegmentedTabs
            ariaLabel="按归属筛选"
            size="xs"
            value={scopeFilter}
            onChange={(next) => setScopeParam(next === "all" ? "" : next)}
            items={[
              { value: "all", label: "全部", count: allProjects.length },
              { value: "owned", label: "我创建的", count: ownedProjects.length },
              { value: "shared", label: "我参与的", count: sharedProjects.length },
            ]}
          />
          <SegmentedTabs
            ariaLabel="按状态筛选"
            size="xs"
            value={statusFilter}
            onChange={(next) => setStatusParam(next === "active" ? "" : next)}
            items={[
              { value: "active", label: "进行中", count: activeProjects.length },
              { value: "archived", label: "已归档", count: archivedProjects.length },
            ]}
          />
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
                  清除搜索
                </Button>
              }
            />
          ) : scopedAll.length === 0 && scopeFilter === "shared" ? (
            <EmptyState
              title="还没有参与的项目"
              description="项目所有者按你的注册邮箱把你添加为成员后，共享项目会出现在这里"
              action={
                <Button type="button" variant="outline" size="sm" onClick={() => setScopeParam("")}>
                  查看全部项目
                </Button>
              }
            />
          ) : scopedAll.length === 0 && scopeFilter === "owned" ? (
            <EmptyState
              title="还没有自己创建的项目"
              description="新建的项目会归在「我创建的」下，可随时管理成员与归档"
              action={
                <Button type="button" variant="outline" size="sm" onClick={() => setScopeParam("")}>
                  查看全部项目
                </Button>
              }
            />
          ) : statusFilter === "archived" ? (
            <EmptyState
              title={scopeFilter === "all" ? "暂无已归档项目" : `没有${scopeWord}的已归档项目`}
              description={
                scopeFilter === "all"
                  ? "归档后的项目会出现在这里，可随时恢复"
                  : "切换「进行中」可以看到其余项目"
              }
              action={
                scopeFilter === "all" ? undefined : (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setStatusParam("")}
                  >
                    查看进行中
                  </Button>
                )
              }
            />
          ) : (
            <EmptyState
              title={scopeFilter === "all" ? "没有进行中的项目" : `没有${scopeWord}的进行中项目`}
              description={
                scopedArchivedCount > 0
                  ? "已归档的项目可以在「已归档」里查看并恢复"
                  : "新建或重新生成后会出现在这里"
              }
              action={
                scopedArchivedCount > 0 ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setStatusParam("archived")}
                  >
                    查看已归档（{scopedArchivedCount}）
                  </Button>
                ) : undefined
              }
            />
          )}
        </Card>
      )}

      {filtered.length > 0 && (
        <div
          key={`${scopeFilter}-${statusFilter}`}
          className="stagger-list grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
        >
          {filtered.map((p) => (
            <Card
              key={p.id}
              className="group h-full gap-0 p-5 transition-[translate,box-shadow] duration-300 ease-spring [@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-1 [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-(--shadow-lift)"
            >
              <div className="flex items-center gap-2.5">
                <span
                  className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"
                  aria-hidden="true"
                >
                  <FolderKanban className="size-4" />
                </span>
                <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
                  <Link
                    to={`/projects/${p.id}`}
                    className="min-w-0 truncate text-base font-semibold transition-colors duration-200 group-hover:text-primary hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
                  >
                    {p.name}
                  </Link>
                  <div className="flex shrink-0 items-center gap-2">
                    {p.status === "archived" && <Badge variant="outline">已归档</Badge>}
                    <span
                      className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums"
                      title="参与人数"
                    >
                      <Users className="size-3.5" aria-hidden="true" />
                      {p.memberCount}
                      <span className="sr-only"> 人参与</span>
                    </span>
                  </div>
                </div>
              </div>
              <p className="mt-2 line-clamp-2 min-h-10 text-sm text-muted-foreground">
                {p.goal || "未填写目标"}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {p.role !== "owner" && (
                  <Badge variant={projectRoleMeta(p.role).variant}>
                    {projectRoleMeta(p.role).label}
                  </Badge>
                )}
                {p.currentPreviewRunId ? (
                  <Badge variant="secondary">已有预览</Badge>
                ) : (
                  <Badge variant="outline">尚未生成</Badge>
                )}
                <span>更新于 {formatRelativeTime(p.updatedAt)}</span>
              </div>
              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border/70 pt-3">
                <Button asChild size="xs" rolling>
                  <Link to={`/projects/${p.id}`}>
                    {p.role === "viewer" ? "查看项目" : "继续创作"}
                  </Link>
                </Button>
                {p.currentPreviewRunId && (
                  <Button asChild variant="outline" size="xs">
                    <a
                      href={`/api/projects/${p.id}/preview`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      预览
                    </a>
                  </Button>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
