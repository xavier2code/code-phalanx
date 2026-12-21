import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { previewPath } from "@phalanx/shared";
import {
  Archive,
  ExternalLink,
  FolderKanban,
  Plus,
  Sparkles,
  X,
} from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { EmptyState, ErrorState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { SearchInput } from "@/components/search-input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useUrlState } from "@/hooks/use-url-state";
import { apiFetch, errorMessage } from "@/lib/api";
import type { Project } from "@/lib/types";
import { cn, formatRelativeTime } from "@/lib/utils";

const PREVIEW_BASE = (
  import.meta.env.VITE_PREVIEW_BASE_URL ?? "https://preview.xavier2book.site"
).replace(/\/$/, "");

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
  const navigate = useNavigate();
  const [createOpen, setCreateOpen] = useState(false);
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
          <div className="flex flex-wrap items-center gap-2">
            <SearchInput
              value={query}
              onChange={setQuery}
              placeholder="搜索项目名称或目标…"
            />
            <Dialog open={createOpen} onOpenChange={setCreateOpen}>
              <DialogTrigger asChild>
                <Button size="sm" rolling>
                  <Plus />
                  新建项目
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>新建演示项目</DialogTitle>
                  <DialogDescription>
                    创建后直接进入创作台，描述需求即可生成第一个版本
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
                      placeholder="例如：智能客服方案演示"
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
                      <Sparkles />
                      {create.isPending ? "创建中…" : "创建并开始创作"}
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
            title="从第一个演示项目开始"
            description="不需要上传材料，也可以只用一句提示词生成"
            steps={[
              "创建项目并说明目标或受众",
              "描述你想要的演示，或上传方案材料",
              "生成预览，继续迭代或分享",
            ]}
            action={
              <Button size="sm" onClick={() => setCreateOpen(true)} rolling>
                <Plus />
                新建项目
              </Button>
            }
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
            <Card key={p.id} className="group h-full gap-0 p-5 transition-shadow duration-200 hover:shadow-(--shadow-lift)">
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                    <FolderKanban className="size-4" aria-hidden="true" />
                  </span>
                  <Link
                    to={`/projects/${p.id}`}
                    className="min-w-0 truncate text-base font-semibold hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
                  >
                    {p.name}
                  </Link>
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
              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {p.currentVersionId ? (
                  <Badge variant="secondary">已有版本</Badge>
                ) : (
                  <Badge variant="outline">尚未生成</Badge>
                )}
                <span>更新于 {formatRelativeTime(p.updatedAt)}</span>
              </div>
              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
                <Button asChild size="xs" rolling>
                  <Link to={`/projects/${p.id}`}>
                    <Sparkles />
                    继续创作
                  </Link>
                </Button>
                {p.currentVersionId && (
                  <Button asChild variant="outline" size="xs">
                    <a
                      href={`${PREVIEW_BASE}${previewPath(p.id, p.currentVersionId)}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <ExternalLink />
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
