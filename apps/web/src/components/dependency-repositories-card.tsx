import { DEPENDENCY_TRUST_MODES, type DependencyRepository } from "@phalanx/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Braces, Hash, Pencil, Plus, RotateCcw, Search, X } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/empty-state";
import { NamespaceRulesEditor } from "@/components/namespace-rules-editor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SettingsSection } from "@/components/settings-section";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch, errorMessage } from "@/lib/api";
import { dependencyTrustModeLabel } from "@/lib/dependency-labels";

const csv = (value: string) =>
  value
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
const PAGE_SIZE = 5;

const REPOSITORY_KIND_HINTS: Record<string, string> = {
  remote: "远端仓库：公开或外部依赖来源，信任模式由管理员配置。",
  internal_private: "内部私有仓库：企业内部或需要认证的来源，必须配置允许访问的内网 CIDR。",
};

const TRUST_MODE_HINTS: Record<string, string> = {
  allow_all: "仓库内放行：无风险标记时可免人工审批。",
  namespace_only: "限定命名空间：只允许匹配 Namespace 规则的依赖，其他命名空间不可用。",
};

const ECOSYSTEM_FILTER_OPTIONS = [
  { value: "all", label: "全部生态" },
  { value: "npm", label: "npm" },
  { value: "maven", label: "Maven" },
  { value: "gradle", label: "Gradle" },
  { value: "go", label: "Go" },
];
const REPOSITORY_KIND_FILTER_OPTIONS = [
  { value: "all", label: "全部类型" },
  { value: "remote", label: "远端仓库" },
  { value: "internal_private", label: "内部私有仓库" },
];
const TRUST_MODE_FILTER_OPTIONS = [
  { value: "all", label: "全部信任模式" },
  ...DEPENDENCY_TRUST_MODES.map((value) => ({ value, label: dependencyTrustModeLabel(value) })),
];
const STATUS_FILTER_OPTIONS = [
  { value: "all", label: "全部状态" },
  { value: "enabled", label: "已启用" },
  { value: "disabled", label: "已停用" },
];

interface RepositoryForm {
  ecosystem: string;
  name: string;
  url: string;
  repositoryKind: string;
  trustMode: string;
  namespaceRules: string[];
  artifactHosts: string;
  networkCidrs: string;
  note: string;
}

const emptyRepositoryForm = (): RepositoryForm => ({
  ecosystem: "npm",
  name: "",
  url: "",
  repositoryKind: "remote",
  trustMode: "namespace_only",
  namespaceRules: [],
  artifactHosts: "",
  networkCidrs: "",
  note: "",
});

export function DependencyRepositoriesCard() {
  const qc = useQueryClient();
  const [repositoryOpen, setRepositoryOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<RepositoryForm>(emptyRepositoryForm);
  const [credentialRepo, setCredentialRepo] = useState<string | null>(null);
  const [credential, setCredential] = useState({ authType: "basic", username: "", secret: "", caBundle: "" });
  const [testId, setTestId] = useState("");
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [ecosystemFilter, setEcosystemFilter] = useState("all");
  const [repositoryKindFilter, setRepositoryKindFilter] = useState("all");
  const [trustModeFilter, setTrustModeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const listRef = useRef<HTMLDivElement>(null);

  const repositories = useQuery({
    queryKey: ["dependency-repositories"],
    queryFn: () => apiFetch<{ repositories: DependencyRepository[] }>("/api/admin/dependency-repositories"),
  });
  const test = useQuery({
    queryKey: ["dependency-repository-test", testId],
    queryFn: () =>
      apiFetch<{ test: { id: string; status: string; error: string | null } }>(
        `/api/admin/dependency-repository-tests/${testId}`,
      ),
    enabled: !!testId,
    refetchInterval: (query) => (["queued", "running"].includes(query.state.data?.test.status ?? "") ? 1500 : false),
  });

  const refresh = () => void qc.invalidateQueries({ queryKey: ["dependency-repositories"] });
  const saveRepository = useMutation({
    mutationFn: () => {
      const payload = {
        ecosystem: form.ecosystem,
        name: form.name,
        url: form.url,
        repositoryKind: form.repositoryKind,
        trustMode: form.trustMode,
        namespaceRules: form.namespaceRules,
        artifactHosts: csv(form.artifactHosts),
        networkCidrs: csv(form.networkCidrs),
        note: form.note.trim(),
      };
      return editingId
        ? apiFetch(`/api/admin/dependency-repositories/${editingId}`, { method: "PATCH", json: payload })
        : apiFetch("/api/admin/dependency-repositories", { method: "POST", json: payload });
    },
    onSuccess: () => {
      const updated = Boolean(editingId);
      setEditingId(null);
      setForm(emptyRepositoryForm());
      setRepositoryOpen(false);
      refresh();
      toast.success(updated ? "依赖仓库已更新" : "依赖仓库已保存");
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const patchRepository = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
      apiFetch(`/api/admin/dependency-repositories/${id}`, { method: "PATCH", json: body }),
    onSuccess: refresh,
    onError: (error) => toast.error(errorMessage(error)),
  });
  const removeRepository = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/admin/dependency-repositories/${id}`, { method: "DELETE" }),
    onSuccess: refresh,
    onError: (error) => toast.error(errorMessage(error)),
  });
  const saveCredential = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/admin/dependency-repositories/${id}/credentials`, {
        method: "PUT",
        json: { ...credential, caBundle: credential.caBundle || undefined },
      }),
    onSuccess: () => {
      setCredentialRepo(null);
      setCredential({ authType: "basic", username: "", secret: "", caBundle: "" });
      refresh();
      toast.success("仓库凭据已加密保存");
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const startTest = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ test: { id: string } }>(`/api/admin/dependency-repositories/${id}/test`, { method: "POST", json: {} }),
    onSuccess: ({ test: task }) => {
      setTestId(task.id);
      toast.info("测试任务已交由 Worker 执行");
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const openCreateRepository = () => {
    setEditingId(null);
    setForm(emptyRepositoryForm());
    setRepositoryOpen(true);
  };
  const openEditRepository = (repository: DependencyRepository) => {
    setEditingId(repository.id);
    setForm({
      ecosystem: repository.ecosystem,
      name: repository.name,
      url: repository.url,
      repositoryKind: repository.repositoryKind,
      trustMode: repository.trustMode,
      namespaceRules: [...repository.namespaceRules],
      artifactHosts: repository.artifactHosts.join(", "),
      networkCidrs: repository.networkCidrs.join(", "),
      note: repository.note ?? "",
    });
    setRepositoryOpen(true);
  };
  const submitRepository = (event: FormEvent) => {
    event.preventDefault();
    saveRepository.mutate();
  };
  const rows = repositories.data?.repositories ?? [];
  const keyword = search.trim().toLowerCase();
  const hasActiveFilters =
    Boolean(keyword) ||
    ecosystemFilter !== "all" ||
    repositoryKindFilter !== "all" ||
    trustModeFilter !== "all" ||
    statusFilter !== "all";
  const filteredRows = rows.filter((repository) => {
    const matchesKeyword =
      !keyword ||
      [
        repository.name,
        repository.url,
        repository.note ?? "",
        ...repository.namespaceRules,
        ...repository.artifactHosts,
      ]
        .join(" ")
        .toLowerCase()
        .includes(keyword);
    const matchesRepositoryKind = repositoryKindFilter === "all" || repository.repositoryKind === repositoryKindFilter;
    return (
      matchesKeyword &&
      matchesRepositoryKind &&
      (ecosystemFilter === "all" || repository.ecosystem === ecosystemFilter) &&
      (trustModeFilter === "all" || repository.trustMode === trustModeFilter) &&
      (statusFilter === "all" || repository.enabled === (statusFilter === "enabled"))
    );
  });
  const pageCount = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const visibleRows = filteredRows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const resetFilters = () => {
    setSearch("");
    setEcosystemFilter("all");
    setRepositoryKindFilter("all");
    setTrustModeFilter("all");
    setStatusFilter("all");
    setPage(1);
  };

  useEffect(() => {
    listRef.current?.scrollTo({ top: 0 });
  }, [currentPage, keyword, ecosystemFilter, repositoryKindFilter, trustModeFilter, statusFilter]);

  return (
    <>
      <SettingsSection
        id="dependency-repositories"
        title="依赖仓库白名单"
        description="统一维护受信仓库及其信任策略。仓库类型、信任模式与网络边界由管理员配置；私有凭据加密保存并按 origin 使用。"
        summary={`${rows.length} 个仓库`}
        action={
          <Button type="button" onClick={openCreateRepository}>
            <Plus />
            新增仓库
          </Button>
        }
      >
        <div className="space-y-4">
          <div className="space-y-3 rounded-xl border border-border/60 bg-muted/20 p-3 shadow-2xs">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground/75" />
              <Input
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setPage(1);
                }}
                className="h-10 rounded-lg border-border/70 bg-background/90 pr-10 pl-9 text-sm shadow-xs focus-visible:bg-background"
                placeholder="搜索名称、地址、Namespace 或备注"
                aria-label="搜索依赖仓库"
              />
              {search && (
                <button
                  type="button"
                  aria-label="清空搜索"
                  title="清空搜索"
                  className="absolute top-1/2 right-2.5 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  onClick={() => {
                    setSearch("");
                    setPage(1);
                  }}
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
                <RepositoryFilter
                  label="按生态筛选"
                  value={ecosystemFilter}
                  options={ECOSYSTEM_FILTER_OPTIONS}
                  onChange={(value) => {
                    setEcosystemFilter(value);
                    setPage(1);
                  }}
                />
                <RepositoryFilter
                  label="按仓库类型筛选"
                  value={repositoryKindFilter}
                  options={REPOSITORY_KIND_FILTER_OPTIONS}
                  hints={REPOSITORY_KIND_HINTS}
                  onChange={(value) => {
                    setRepositoryKindFilter(value);
                    setPage(1);
                  }}
                />
                <RepositoryFilter
                  label="按信任模式筛选"
                  value={trustModeFilter}
                  options={TRUST_MODE_FILTER_OPTIONS}
                  hints={TRUST_MODE_HINTS}
                  onChange={(value) => {
                    setTrustModeFilter(value);
                    setPage(1);
                  }}
                />
                <RepositoryFilter
                  label="按启用状态筛选"
                  value={statusFilter}
                  options={STATUS_FILTER_OPTIONS}
                  onChange={(value) => {
                    setStatusFilter(value);
                    setPage(1);
                  }}
                />
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9 shrink-0 bg-background/80 px-3 shadow-xs"
                disabled={!hasActiveFilters}
                onClick={resetFilters}
              >
                <RotateCcw className="size-3.5" />
                重置
              </Button>
            </div>
          </div>
          <section
            ref={listRef}
            className="subtle-scrollbar h-80 overflow-y-auto rounded-lg border border-border/60 bg-muted/10"
            aria-label="依赖仓库列表"
          >
            {repositories.isLoading ? (
              <div className="p-2">
                <Skeleton className="h-[296px] w-full" />
              </div>
            ) : repositories.isError ? (
              <ErrorState message={errorMessage(repositories.error)} onRetry={() => void repositories.refetch()} />
            ) : filteredRows.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
                <span>{hasActiveFilters ? "没有匹配仓库" : "暂无仓库"}</span>
                {hasActiveFilters && (
                  <Button type="button" variant="outline" size="xs" onClick={resetFilters}>
                    清除筛选
                  </Button>
                )}
              </div>
            ) : (
              <ul className="space-y-2 p-2">
                {visibleRows.map((repository) => (
                  <li key={repository.id} className="space-y-2 rounded-lg border border-border/70 bg-card p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge>{repository.ecosystem}</Badge>
                      <span className="text-sm font-medium">{repository.name}</span>
                      <Badge variant="outline">{dependencyTrustModeLabel(repository.trustMode)}</Badge>
                      <Badge variant={repository.enabled ? "success" : "outline"}>
                        {repository.enabled ? "启用" : "停用"}
                      </Badge>
                      {repository.credential && <Badge variant="secondary">有凭据</Badge>}
                      <code className="w-full text-xs break-all text-muted-foreground">{repository.url}</code>
                    </div>
                    {repository.trustMode === "namespace_only" && repository.namespaceRules.length > 0 && (
                      <div className="rounded-lg border border-border/50 bg-muted/25 px-3 py-2">
                        <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                          <Braces className="size-3.5 text-muted-foreground/80" />
                          <span>Namespace 规则</span>
                          <span className="font-normal text-muted-foreground/70">
                            · {repository.namespaceRules.length}
                          </span>
                        </div>
                        <div className="subtle-scrollbar max-h-28 overflow-y-auto pr-1">
                          <ul className="space-y-1" aria-label={`${repository.name} 的 Namespace 规则`}>
                            {repository.namespaceRules.map((rule) => (
                              <li
                                key={rule}
                                className="flex items-center gap-1.5 rounded-md border border-primary/10 bg-background/60 px-2 py-1"
                              >
                                <Hash className="size-3 shrink-0 text-primary/60" />
                                <code className="min-w-0 flex-1 break-all font-mono text-[11px] leading-none text-foreground/85">
                                  {rule}
                                </code>
                              </li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    )}
                    <div className="flex flex-wrap gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() =>
                          patchRepository.mutate({ id: repository.id, body: { enabled: !repository.enabled } })
                        }
                      >
                        {repository.enabled ? "停用" : "恢复"}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => {
                          setCredentialRepo(credentialRepo === repository.id ? null : repository.id);
                          setTestId("");
                        }}
                      >
                        配置凭据
                      </Button>
                      <Button type="button" variant="ghost" size="xs" onClick={() => startTest.mutate(repository.id)}>
                        测试连接
                      </Button>
                      <Button type="button" variant="ghost" size="xs" onClick={() => openEditRepository(repository)}>
                        <Pencil />
                        编辑
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="text-destructive"
                        onClick={() => removeRepository.mutate(repository.id)}
                      >
                        删除
                      </Button>
                    </div>
                    {credentialRepo === repository.id && (
                      <div className="grid gap-2 rounded-md bg-muted/40 p-3 sm:grid-cols-2">
                        <Select
                          value={credential.authType}
                          onValueChange={(value) => setCredential({ ...credential, authType: value })}
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="basic">Basic</SelectItem>
                            <SelectItem value="bearer">Bearer</SelectItem>
                          </SelectContent>
                        </Select>
                        <Input
                          value={credential.username}
                          onChange={(event) => setCredential({ ...credential, username: event.target.value })}
                          placeholder="用户名（Bearer 可空）"
                        />
                        <Input
                          type="password"
                          value={credential.secret}
                          onChange={(event) => setCredential({ ...credential, secret: event.target.value })}
                          placeholder="密码或 Token"
                        />
                        <Input
                          value={credential.caBundle}
                          onChange={(event) => setCredential({ ...credential, caBundle: event.target.value })}
                          placeholder="企业 CA PEM（可选）"
                        />
                        <Button
                          type="button"
                          size="sm"
                          disabled={saveCredential.isPending || !credential.secret}
                          onClick={() => saveCredential.mutate(repository.id)}
                        >
                          加密保存凭据
                        </Button>
                      </div>
                    )}
                    {test.data && credentialRepo !== repository.id && startTest.variables === repository.id && (
                      <p className="text-xs text-muted-foreground">
                        最近测试：{test.data.test.status}
                        {test.data.test.error ? ` · ${test.data.test.error}` : ""}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              {hasActiveFilters
                ? `筛选出 ${filteredRows.length} / ${rows.length} 个仓库`
                : `共 ${filteredRows.length} 个仓库`}{" "}
              · 第 {currentPage} / {pageCount} 页
            </span>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={currentPage <= 1}
                onClick={() => setPage(currentPage - 1)}
              >
                上一页
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={currentPage >= pageCount}
                onClick={() => setPage(currentPage + 1)}
              >
                下一页
              </Button>
            </div>
          </div>
        </div>
      </SettingsSection>

      <Dialog open={repositoryOpen} onOpenChange={setRepositoryOpen}>
        <DialogContent className="subtle-scrollbar max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editingId ? "编辑依赖仓库" : "新增依赖仓库"}</DialogTitle>
            <DialogDescription>
              {editingId ? "修改系统级依赖 URL 范围、信任模式、Namespace 与网络边界。" : "配置系统级依赖 URL 范围、信任模式与网络边界。"}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={submitRepository} className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>生态</Label>
              <Select
                value={form.ecosystem}
                disabled={Boolean(editingId)}
                onValueChange={(value) => setForm({ ...form, ecosystem: value })}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {["npm", "maven", "gradle", "go"].map((item) => (
                    <SelectItem key={item} value={item}>
                      {item}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>名称</Label>
              <Input
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder="公司 Nexus / 企业 Go proxy"
              />
            </div>
            <div className="space-y-1.5">
              <Label>类型</Label>
              <Select
                value={form.repositoryKind}
                onValueChange={(value) => setForm({ ...form, repositoryKind: value })}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {["remote", "internal_private"].map((item) => (
                    <SelectItem key={item} value={item} title={REPOSITORY_KIND_HINTS[item]}>
                      {item === "remote" ? "远端仓库" : "内部私有仓库"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>信任模式</Label>
              <Select value={form.trustMode} onValueChange={(value) => setForm({ ...form, trustMode: value })}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DEPENDENCY_TRUST_MODES.map((item) => (
                    <SelectItem key={item} value={item} title={TRUST_MODE_HINTS[item]}>
                      {dependencyTrustModeLabel(item)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label>白名单 URL</Label>
              <Input
                value={form.url}
                onChange={(event) => setForm({ ...form, url: event.target.value })}
                placeholder={
                  form.ecosystem === "npm"
                    ? "https://registry.npmjs.org/@company"
                    : form.ecosystem === "go"
                      ? "https://proxy.golang.org/git.company.com/team"
                      : "https://repo.maven.apache.org/maven2/axis/"
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label>内网 CIDR（内部私有仓库必填）</Label>
              <Input
                value={form.networkCidrs}
                onChange={(event) => setForm({ ...form, networkCidrs: event.target.value })}
                placeholder="10.20.0.0/16"
              />
            </div>
            <div className="space-y-1.5">
              <Label>额外 artifact hosts</Label>
              <Input
                value={form.artifactHosts}
                onChange={(event) => setForm({ ...form, artifactHosts: event.target.value })}
                placeholder="files.company.example"
              />
            </div>
            {form.trustMode === "namespace_only" && (
              <div className="space-y-1.5 sm:col-span-2">
                <Label>Namespace 规则</Label>
                <NamespaceRulesEditor
                  value={form.namespaceRules}
                  onChange={(namespaceRules) => setForm({ ...form, namespaceRules })}
                  placeholder="输入 Namespace 规则，例如 @company 或 com.company"
                />
              </div>
            )}
            <div className="space-y-1.5 sm:col-span-2">
              <Label>备注（可选）</Label>
              <Input
                value={form.note}
                onChange={(event) => setForm({ ...form, note: event.target.value })}
                placeholder="规则用途或负责人"
              />
            </div>
            <DialogFooter className="sm:col-span-2">
              <Button type="button" variant="outline" onClick={() => setRepositoryOpen(false)}>
                取消
              </Button>
              <Button
                type="submit"
                disabled={
                  saveRepository.isPending ||
                  !form.name.trim() ||
                  !form.url.trim() ||
                  (form.trustMode === "namespace_only" && form.namespaceRules.length === 0)
                }
              >
                {saveRepository.isPending ? "保存中…" : editingId ? "保存修改" : "保存仓库"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function RepositoryFilter({
  label,
  value,
  options,
  hints,
  onChange,
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  hints?: Record<string, string>;
  onChange: (value: string) => void;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        className="h-9 w-full border-border/70 bg-background/80 shadow-xs"
        aria-label={label}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value} title={hints?.[option.value]}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
