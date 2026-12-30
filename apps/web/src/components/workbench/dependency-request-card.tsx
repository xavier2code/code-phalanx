import type { DependencyDecision, DependencyRequest } from "@phalanx/shared";
import { useMutation } from "@tanstack/react-query";
import { CircleCheck, CircleX, Loader2, PackagePlus, ShieldCheck } from "lucide-react";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { NamespaceRulesEditor } from "@/components/namespace-rules-editor";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiFetch, errorMessage } from "@/lib/api";
import { dependencyTrustModeLabel } from "@/lib/dependency-labels";

const STATUS = {
  pending_repository_approval: { label: "等待仓库确认", variant: "warning" as const },
  pending_approval: { label: "等待依赖审批", variant: "warning" as const },
  resolving: { label: "解析依赖中", variant: "info" as const },
  approved: { label: "已放行", variant: "info" as const },
  denied: { label: "已拒绝", variant: "outline" as const },
  installing: { label: "隔离安装中", variant: "info" as const },
  succeeded: { label: "安装成功", variant: "success" as const },
  failed: { label: "安装失败", variant: "destructive" as const },
};

interface RuleDraft {
  candidateUrl: string;
  name: string;
  url: string;
  repositoryKind: string;
  trustMode: string;
  namespaceRules: string[];
  artifactHosts: string;
  networkCidrs: string;
  allowSnapshots: boolean;
  note?: string;
  authType: "basic" | "bearer";
  username: string;
  secret: string;
  caBundle: string;
}

const csv = (value: string) =>
  value
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
const text = (value: unknown) => (typeof value === "string" ? value : "");

export function DependencyRequestCard({
  request,
  canApprove,
  canWhitelist,
  onChanged,
}: {
  request: DependencyRequest;
  canApprove: boolean;
  canWhitelist: boolean;
  onChanged: () => void;
}) {
  const [editorOpen, setEditorOpen] = useState(false);
  const [drafts, setDrafts] = useState<RuleDraft[]>([]);
  const decision = useMutation({
    mutationFn: ({ value, rules }: { value: DependencyDecision; rules?: unknown[] }) =>
      apiFetch<{ request: DependencyRequest }>(`/api/dependency-requests/${request.id}/decision`, {
        method: "POST",
        json: { decision: value, rules },
      }),
    onSuccess: (_, { value }) => {
      toast.success(
        value === "deny" ? "已拒绝依赖申请" : value === "allow_whitelist" ? "已加入系统白名单并继续" : "已允许本次安装",
      );
      setEditorOpen(false);
      onChanged();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const meta = STATUS[request.status] ?? STATUS.pending_approval;
  const canPersistNamespaceRule =
    request.candidateRepositories.length > 0 ||
    request.repositories.some((repository) => repository.trustMode === "namespace_only");

  const relatedDependencyNames = (candidateUrl: string) =>
    [...new Set(request.dependencies.filter((dependency) => dependency.dependencyUrl === candidateUrl).map((dependency) => dependency.name))];

  const openWhitelistEditor = () => {
    setDrafts(
      request.candidateRepositories.map((candidate, index) => {
        const candidateUrl = text(candidate.url);
        const trustMode = text(candidate.trustMode) === "allow_all" ? "allow_all" : "namespace_only";
        const existingNamespaceRules = Array.isArray(candidate.namespaceRules)
          ? candidate.namespaceRules.filter((rule): rule is string => typeof rule === "string")
          : [];
        return {
          candidateUrl,
          name: text(candidate.name) || `候选规则 ${index + 1}`,
          url: candidateUrl,
          repositoryKind: text(candidate.repositoryKind) || "remote",
          trustMode,
          namespaceRules:
            trustMode === "namespace_only"
              ? [...new Set([...existingNamespaceRules, ...relatedDependencyNames(candidateUrl)])]
              : existingNamespaceRules,
          artifactHosts: Array.isArray(candidate.artifactHosts) ? candidate.artifactHosts.join(", ") : "",
          networkCidrs: Array.isArray(candidate.networkCidrs) ? candidate.networkCidrs.join(", ") : "",
          allowSnapshots: candidate.allowSnapshots === true,
          note: text(candidate.note) || undefined,
          authType: "basic" as const,
          username: "",
          secret: "",
          caBundle: "",
        };
      }),
    );
    setEditorOpen(true);
  };
  const updateDraft = (index: number, patch: Partial<RuleDraft>) => {
    setDrafts((current) => current.map((draft, position) => (position === index ? { ...draft, ...patch } : draft)));
  };
  const updateTrustMode = (index: number, value: string) => {
    setDrafts((current) =>
      current.map((draft, position) => {
        if (position !== index) return draft;
        if (value !== "namespace_only") return { ...draft, trustMode: value };
        return {
          ...draft,
          trustMode: value,
          namespaceRules: [
            ...new Set([...draft.namespaceRules, ...relatedDependencyNames(draft.candidateUrl)]),
          ],
        };
      }),
    );
  };
  const submitWhitelist = (event: FormEvent) => {
    event.preventDefault();
    decision.mutate({
      value: "allow_whitelist",
      rules: drafts.map((draft) => ({
        candidateUrl: draft.candidateUrl,
        name: draft.name,
        url: draft.url,
        repositoryKind: draft.repositoryKind,
        trustMode: draft.trustMode,
        namespaceRules: draft.namespaceRules.map((rule) => rule.trim()).filter(Boolean),
        artifactHosts: csv(draft.artifactHosts),
        networkCidrs: csv(draft.networkCidrs),
        allowSnapshots: draft.allowSnapshots,
        note: draft.note,
        credential: draft.secret.trim()
          ? {
              authType: draft.authType,
              username: draft.username || undefined,
              secret: draft.secret,
              caBundle: draft.caBundle || undefined,
            }
          : undefined,
      })),
    });
  };

  return (
    <>
      <section
        className="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-3"
        aria-label={`依赖申请 ${request.name}@${request.version}`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <PackagePlus className="size-4 text-primary" />
          <h3 className="text-xs font-semibold">依赖包变更 · {request.ecosystem}</h3>
          <code className="rounded bg-background/80 px-1.5 py-0.5 text-xs">
            {request.dependencies.map((dependency) => `${dependency.name}@${dependency.version}`).join(", ") ||
              `${request.name}@${request.version}`}
          </code>
          <Badge variant={meta.variant} className="ml-auto">
            {meta.label}
          </Badge>
        </div>
        <div>
          <p className="text-[10px] font-medium text-muted-foreground">Agent 提交的用途和原因</p>
          <p className="mt-1 text-xs leading-relaxed break-words whitespace-pre-wrap">{request.reason}</p>
        </div>
        <ul className="space-y-2">
          {request.dependencies.map((dependency) => (
            <li
              key={`${dependency.name}@${dependency.version}`}
              className="space-y-1 rounded-md bg-background/70 p-2 text-[10px]"
            >
              <code className="text-xs font-medium">
                {dependency.name}@{dependency.version}
              </code>
              <div className="grid gap-0.5 break-all text-muted-foreground">
                <span>依赖级 URL（可注册白名单）</span>
                <code>{dependency.dependencyUrl}</code>
              </div>
              <div className="grid gap-0.5 break-all text-muted-foreground">
                <span>本次完整下载 URL</span>
                <code>{dependency.downloadUrl}</code>
              </div>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2 text-[10px] text-muted-foreground">
          <span>直接依赖 {request.dependencies.length || 1}</span>
          <span>已解析构件 {request.resolvedArtifacts.length}</span>
          <span>命中系统规则 {request.repositories.length}</span>
          {request.riskFlags.length > 0 && <span className="text-warning">风险：{request.riskFlags.join("、")}</span>}
        </div>
        {request.error && (
          <p className="rounded-md bg-destructive/5 p-2 text-xs break-words text-destructive">{request.error}</p>
        )}
        {request.status === "pending_repository_approval" && canApprove && (
          <div className="space-y-2 border-t border-border/60 pt-2">
            <p className="text-[10px] text-muted-foreground">
              允许一次不修改、不注册，只授权当前直接依赖；加入系统白名单仅管理员可操作，并会影响所有项目。
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={decision.isPending}
                onClick={() => decision.mutate({ value: "deny" })}
              >
                <CircleX />
                不允许
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="xs"
                disabled={decision.isPending}
                onClick={() => decision.mutate({ value: "allow" })}
              >
                <CircleCheck />
                允许一次
              </Button>
              {canWhitelist && (
                <Button type="button" size="xs" disabled={decision.isPending} onClick={openWhitelistEditor}>
                  <ShieldCheck />
                  允许且加入白名单
                </Button>
              )}
            </div>
          </div>
        )}
        {request.status === "pending_approval" && canApprove && (
          <div className="space-y-2 border-t border-border/60 pt-2">
            {request.riskFlags.includes("install_scripts") && (
              <p className="text-[10px] text-warning">
                批准后将在隔离安装容器内执行依赖包安装脚本，请确认来源可信。
              </p>
            )}
            {canWhitelist && canPersistNamespaceRule && (
              <p className="text-[10px] text-muted-foreground">
                允许且加入白名单会把本次依赖自动加入已有规则的 Namespace 列表。
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={decision.isPending}
                onClick={() => decision.mutate({ value: "deny" })}
              >
                <CircleX />
                不允许
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="xs"
                disabled={decision.isPending}
                onClick={() => decision.mutate({ value: "allow" })}
              >
                <CircleCheck />
                允许
              </Button>
              {canWhitelist && canPersistNamespaceRule && (
                <Button
                  type="button"
                  size="xs"
                  disabled={decision.isPending}
                  onClick={() => decision.mutate({ value: "allow_whitelist" })}
                >
                  <ShieldCheck />
                  允许且加入白名单
                </Button>
              )}
            </div>
          </div>
        )}
        {["pending_repository_approval", "pending_approval"].includes(request.status) && !canApprove && (
          <p className="text-xs text-muted-foreground">等待项目可编辑成员或管理员处理。</p>
        )}
        {request.status === "installing" && (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            安装容器无模型 Key 和 Pi 会话，完成后自动继续。
          </p>
        )}
      </section>

      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="subtle-scrollbar max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>加入系统白名单</DialogTitle>
            <DialogDescription>
              规则对所有项目生效。白名单 URL 不包含版本；当前完整下载 URL 必须仍命中最终规则。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={submitWhitelist} className="space-y-5">
            {drafts.map((draft, index) => (
              <section
                key={draft.candidateUrl}
                className="grid gap-3 rounded-lg border border-border/70 p-3 sm:grid-cols-2"
              >
                <div className="space-y-1.5">
                  <Label>规则名称</Label>
                  <Input value={draft.name} onChange={(event) => updateDraft(index, { name: event.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label>白名单 URL</Label>
                  <Input value={draft.url} onChange={(event) => updateDraft(index, { url: event.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label>类型</Label>
                  <Select
                    value={draft.repositoryKind}
                    onValueChange={(value) => updateDraft(index, { repositoryKind: value })}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="remote">远端仓库</SelectItem>
                      <SelectItem value="internal_private">内部私有仓库</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>信任模式</Label>
                  <Select value={draft.trustMode} onValueChange={(value) => updateTrustMode(index, value)}>
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {["allow_all", "namespace_only"].map((value) => (
                        <SelectItem key={value} value={value}>
                          {dependencyTrustModeLabel(value)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {draft.trustMode === "namespace_only" && (
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label>Namespace 规则</Label>
                    <NamespaceRulesEditor
                      value={draft.namespaceRules}
                      locked={relatedDependencyNames(draft.candidateUrl)}
                      onChange={(namespaceRules) => updateDraft(index, { namespaceRules })}
                      placeholder="输入 Namespace 规则，例如 @types 或 com.company"
                    />
                  </div>
                )}
                <div className="space-y-1.5">
                  <Label>内网 CIDR</Label>
                  <Input
                    value={draft.networkCidrs}
                    onChange={(event) => updateDraft(index, { networkCidrs: event.target.value })}
                    placeholder="内部私有仓库必填"
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label>额外 artifact hosts</Label>
                  <Input
                    value={draft.artifactHosts}
                    onChange={(event) => updateDraft(index, { artifactHosts: event.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>认证方式</Label>
                  <Select
                    value={draft.authType}
                    onValueChange={(value) => updateDraft(index, { authType: value as "basic" | "bearer" })}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="basic">Basic</SelectItem>
                      <SelectItem value="bearer">Bearer</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>用户名（Bearer 可空）</Label>
                  <Input
                    value={draft.username}
                    onChange={(event) => updateDraft(index, { username: event.target.value })}
                    placeholder="用户名"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>密码或 Token</Label>
                  <Input
                    type="password"
                    value={draft.secret}
                    onChange={(event) => updateDraft(index, { secret: event.target.value })}
                    placeholder="无需认证则留空"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>企业 CA PEM（可选）</Label>
                  <Input
                    value={draft.caBundle}
                    onChange={(event) => updateDraft(index, { caBundle: event.target.value })}
                    placeholder="-----BEGIN CERTIFICATE-----"
                  />
                </div>
              </section>
            ))}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditorOpen(false)}>
                取消
              </Button>
              <Button
                type="submit"
                disabled={
                  decision.isPending ||
                  drafts.some(
                    (draft) =>
                      !draft.name.trim() ||
                      !draft.url.trim() ||
                      (draft.trustMode === "namespace_only" && draft.namespaceRules.length === 0),
                  )
                }
              >
                {decision.isPending ? "保存中…" : "保存系统规则并继续"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
