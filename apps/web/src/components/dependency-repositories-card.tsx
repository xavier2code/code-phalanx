import type { DependencyRepository } from "@phalanx/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiFetch, errorMessage } from "@/lib/api";

const csv = (value: string) => value.split(/[,\n]/).map((item) => item.trim()).filter(Boolean);

const PAGE_SIZE = 5;

const REPOSITORY_KIND_HINTS: Record<string, string> = {
  private: "私有仓库：企业内部或需要认证的仓库，必须配置允许访问的内网 CIDR。",
  "curated-proxy": "受管代理：由管理员审核或聚合多个上游仓库的统一代理入口。",
  mirror: "镜像仓库：同步上游内容的镜像，仅作为受信下载来源。",
  plugin: "插件仓库：提供 Maven、Gradle 等构建插件，不等同于普通依赖仓库。",
  checksum: "校验仓库：提供校验和、签名等完整性验证数据。",
  toolchain: "工具链仓库：提供 Gradle Wrapper 等构建工具，不作为普通依赖来源。",
};

const TRUST_MODE_HINTS: Record<string, string> = {
  source_only: "仅信任来源：只确认构件来自该仓库，新增或变更依赖仍需 ChangeSet 审批。",
  allow_all: "信任仓库内全部依赖：无风险标记时可免人工审批，仍受锁定文件、网络和构建门禁约束。",
  namespace_only: "限定命名空间：只允许匹配 Namespace 规则的依赖，其他命名空间不可用。",
};

export function DependencyRepositoriesCard() {
  const qc = useQueryClient();
  const [form, setForm] = useState({ ecosystem: "npm", name: "", baseUrl: "", repositoryKind: "private", trustMode: "source_only", namespaceRules: "", artifactHosts: "", networkCidrs: "", note: "" });
  const [credentialRepo, setCredentialRepo] = useState<string | null>(null);
  const [credential, setCredential] = useState({ authType: "basic", username: "", secret: "", caBundle: "" });
  const [testId, setTestId] = useState("");
  const [page, setPage] = useState(1);
  const listRef = useRef<HTMLDivElement>(null);
  const repositories = useQuery({
    queryKey: ["dependency-repositories"],
    queryFn: () => apiFetch<{ repositories: DependencyRepository[] }>("/api/admin/dependency-repositories"),
  });
  const test = useQuery({
    queryKey: ["dependency-repository-test", testId],
    queryFn: () => apiFetch<{ test: { id: string; status: string; error: string | null } }>(`/api/admin/dependency-repository-tests/${testId}`),
    enabled: !!testId,
    refetchInterval: (query) => ["queued", "running"].includes(query.state.data?.test.status ?? "") ? 1500 : false,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["dependency-repositories"] });
  const save = useMutation({
    mutationFn: () => apiFetch("/api/admin/dependency-repositories", { method: "POST", json: { ...form, namespaceRules: csv(form.namespaceRules), artifactHosts: csv(form.artifactHosts), networkCidrs: csv(form.networkCidrs) } }),
    onSuccess: () => { setForm({ ...form, name: "", baseUrl: "", namespaceRules: "", artifactHosts: "", networkCidrs: "", note: "" }); refresh(); toast.success("依赖仓库已保存"); },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const patch = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) => apiFetch(`/api/admin/dependency-repositories/${id}`, { method: "PATCH", json: body }),
    onSuccess: refresh,
    onError: (error) => toast.error(errorMessage(error)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/admin/dependency-repositories/${id}`, { method: "DELETE" }),
    onSuccess: refresh,
    onError: (error) => toast.error(errorMessage(error)),
  });
  const saveCredential = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/admin/dependency-repositories/${id}/credentials`, { method: "PUT", json: { ...credential, caBundle: credential.caBundle || undefined } }),
    onSuccess: () => { setCredentialRepo(null); setCredential({ authType: "basic", username: "", secret: "", caBundle: "" }); refresh(); toast.success("仓库凭据已加密保存"); },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const startTest = useMutation({
    mutationFn: (id: string) => apiFetch<{ test: { id: string } }>(`/api/admin/dependency-repositories/${id}/test`, { method: "POST", json: {} }),
    onSuccess: ({ test: task }) => { setTestId(task.id); toast.info("测试任务已交由 Worker 执行"); },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const submit = (event: FormEvent) => { event.preventDefault(); save.mutate(); };
  const rows = repositories.data?.repositories ?? [];
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const visibleRows = rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  useEffect(() => {
    listRef.current?.scrollTo({ top: 0 });
  }, [currentPage]);

  return (
    <Card>
      <CardHeader><CardTitle className="text-base">依赖仓库与规则</CardTitle><CardDescription>公开仓库默认 source_only；企业内部仓库可使用 allow_all 或 namespace_only。私有凭据加密保存并按 origin 使用。</CardDescription></CardHeader>
      <CardContent className="space-y-5">
        <form onSubmit={submit} className="grid gap-3 rounded-lg border border-border/70 p-3 lg:grid-cols-2">
          <div className="space-y-1.5"><Label>生态</Label><Select value={form.ecosystem} onValueChange={(value) => setForm({ ...form, ecosystem: value })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{["npm", "maven", "gradle", "go"].map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent></Select></div>
          <div className="space-y-1.5"><Label>类型 / 信任模式</Label><div className="flex gap-2"><Select value={form.repositoryKind} onValueChange={(value) => setForm({ ...form, repositoryKind: value })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{["private", "curated-proxy", "mirror", "plugin", "checksum", "toolchain"].map((item) => <SelectItem key={item} value={item} title={REPOSITORY_KIND_HINTS[item]}>{item}</SelectItem>)}</SelectContent></Select><Select value={form.trustMode} onValueChange={(value) => setForm({ ...form, trustMode: value })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{["source_only", "allow_all", "namespace_only"].map((item) => <SelectItem key={item} value={item} title={TRUST_MODE_HINTS[item]}>{item}</SelectItem>)}</SelectContent></Select></div></div>
          <div className="space-y-1.5"><Label>名称</Label><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="公司 Nexus / 企业 Go proxy" /></div>
          <div className="space-y-1.5"><Label>仓库 Base URL</Label><Input value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} placeholder="https://nexus.company.example/repository/maven-group/" /></div>
          <div className="space-y-1.5"><Label>Namespace 规则（逗号分隔）</Label><Input value={form.namespaceRules} onChange={(e) => setForm({ ...form, namespaceRules: e.target.value })} placeholder="@company、com.company、git.company.example/team" /></div>
          <div className="space-y-1.5"><Label>内网 CIDR（私有仓库必填）</Label><Input value={form.networkCidrs} onChange={(e) => setForm({ ...form, networkCidrs: e.target.value })} placeholder="10.20.0.0/16" /></div>
          <div className="space-y-1.5 lg:col-span-2"><Label>额外 artifact hosts</Label><Input value={form.artifactHosts} onChange={(e) => setForm({ ...form, artifactHosts: e.target.value })} placeholder="files.company.example" /></div>
          <Button type="submit" disabled={save.isPending || !form.name || !form.baseUrl} className="lg:col-span-2">新增仓库</Button>
        </form>
        <div ref={listRef} className="h-80 overflow-y-auto rounded-lg border border-border/60 bg-muted/10">
          {rows.length === 0 ? (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">暂无仓库</div>
          ) : (
        <ul className="space-y-2 p-2">
          {visibleRows.map((repository) => (
            <li key={repository.id} className="space-y-2 rounded-lg border border-border/70 p-3">
              <div className="flex flex-wrap items-center gap-2"><Badge>{repository.ecosystem}</Badge><span className="text-sm font-medium">{repository.name}</span><Badge variant="outline">{repository.trustMode}</Badge><Badge variant={repository.enabled ? "success" : "outline"}>{repository.enabled ? "启用" : "停用"}</Badge>{repository.credential && <Badge variant="secondary">有凭据</Badge>}<code className="w-full text-xs break-all text-muted-foreground">{repository.baseUrl}</code></div>
              <div className="flex flex-wrap gap-1">
                <Button type="button" variant="ghost" size="xs" onClick={() => patch.mutate({ id: repository.id, body: { enabled: !repository.enabled } })}>{repository.enabled ? "停用" : "恢复"}</Button>
                <Button type="button" variant="ghost" size="xs" onClick={() => { setCredentialRepo(credentialRepo === repository.id ? null : repository.id); setTestId(""); }}>配置凭据</Button>
                <Button type="button" variant="ghost" size="xs" onClick={() => startTest.mutate(repository.id)}>测试连接</Button>
                {repository.repositoryKind !== "public" && <Select value={repository.trustMode} onValueChange={(value) => patch.mutate({ id: repository.id, body: { trustMode: value } })}><SelectTrigger className="h-7 w-36"><SelectValue /></SelectTrigger><SelectContent>{["source_only", "allow_all", "namespace_only"].map((item) => <SelectItem key={item} value={item} title={TRUST_MODE_HINTS[item]}>{item}</SelectItem>)}</SelectContent></Select>}
                <Button type="button" variant="ghost" size="xs" className="text-destructive" onClick={() => remove.mutate(repository.id)}>删除</Button>
              </div>
              {credentialRepo === repository.id && <div className="grid gap-2 rounded-md bg-muted/40 p-3 sm:grid-cols-2"><Select value={credential.authType} onValueChange={(value) => setCredential({ ...credential, authType: value })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="basic">Basic</SelectItem><SelectItem value="bearer">Bearer</SelectItem></SelectContent></Select><Input value={credential.username} onChange={(e) => setCredential({ ...credential, username: e.target.value })} placeholder="用户名（Bearer 可空）" /><Input type="password" value={credential.secret} onChange={(e) => setCredential({ ...credential, secret: e.target.value })} placeholder="密码或 Token" /><Input value={credential.caBundle} onChange={(e) => setCredential({ ...credential, caBundle: e.target.value })} placeholder="企业 CA PEM（可选）" /><Button type="button" size="sm" disabled={saveCredential.isPending || !credential.secret} onClick={() => saveCredential.mutate(repository.id)}>加密保存凭据</Button></div>}
              {test.data && credentialRepo !== repository.id && startTest.variables === repository.id && <p className="text-xs text-muted-foreground">最近测试：{test.data.test.status}{test.data.test.error ? ` · ${test.data.test.error}` : ""}</p>}
            </li>
          ))}
        </ul>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>共 {rows.length} 个仓库 · 第 {currentPage} / {pageCount} 页</span>
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="xs" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>上一页</Button>
            <Button type="button" variant="outline" size="xs" disabled={currentPage >= pageCount} onClick={() => setPage(currentPage + 1)}>下一页</Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
