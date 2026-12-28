import type { DependencyDecision, DependencyRequest } from "@phalanx/shared";
import { CircleCheck, CircleX, Loader2, PackagePlus, ShieldCheck } from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { apiFetch, errorMessage } from "@/lib/api";

const STATUS = {
  pending_approval: { label: "等待人工处理", variant: "warning" as const },
  resolving: { label: "解析依赖中", variant: "info" as const },
  approved: { label: "已放行", variant: "info" as const },
  denied: { label: "已拒绝", variant: "outline" as const },
  installing: { label: "隔离安装中", variant: "info" as const },
  succeeded: { label: "安装成功", variant: "success" as const },
  failed: { label: "安装失败", variant: "destructive" as const },
};

export function DependencyRequestCard({ request, canApprove, canWhitelist, onChanged }: {
  request: DependencyRequest;
  canApprove: boolean;
  canWhitelist: boolean;
  onChanged: () => void;
}) {
  const decision = useMutation({
    mutationFn: (value: DependencyDecision) => apiFetch<{ request: DependencyRequest }>(`/api/dependency-requests/${request.id}/decision`, {
      method: "POST",
      json: { decision: value },
    }),
    onSuccess: (_, value) => {
      toast.success(value === "deny" ? "已拒绝依赖申请" : value === "allow" ? "已允许本次安装" : "已放行并加入系统白名单");
      onChanged();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const meta = STATUS[request.status] ?? STATUS.pending_approval;
  return (
    <section className="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-3" aria-label={`依赖申请 ${request.name}@${request.version}`}>
      <div className="flex flex-wrap items-center gap-2">
        <PackagePlus className="size-4 text-primary" />
        <h3 className="text-xs font-semibold">依赖变更集 · {request.ecosystem}</h3>
        <code className="rounded bg-background/80 px-1.5 py-0.5 text-xs">{request.dependencies.map((dependency) => `${dependency.name}@${dependency.version}`).join(", ") || `${request.name}@${request.version}`}</code>
        <Badge variant={meta.variant} className="ml-auto">{meta.label}</Badge>
      </div>
      <div>
        <p className="text-[10px] font-medium text-muted-foreground">Agent 提交的用途和原因</p>
        <p className="mt-1 text-xs leading-relaxed break-words whitespace-pre-wrap">{request.reason}</p>
      </div>
      <div className="flex flex-wrap gap-2 text-[10px] text-muted-foreground">
        <span>直接依赖 {request.dependencies.length || 1}</span>
        <span>已解析构件 {request.resolvedArtifacts.length}</span>
        <span>仓库 {request.repositories.length}</span>
        {request.riskFlags.length > 0 && <span className="text-warning">风险：{request.riskFlags.join("、")}</span>}
      </div>
      {request.error && <p className="rounded-md bg-destructive/5 p-2 text-xs break-words text-destructive">{request.error}</p>}
      {request.status === "pending_approval" && canApprove && (
        <div className="flex flex-wrap gap-2 border-t border-border/60 pt-2">
          <Button type="button" variant="outline" size="xs" disabled={decision.isPending} onClick={() => decision.mutate("deny")}>
            <CircleX />不允许
          </Button>
          <Button type="button" variant="secondary" size="xs" disabled={decision.isPending} onClick={() => decision.mutate("allow")}>
            <CircleCheck />允许
          </Button>
          {canWhitelist && request.ecosystem === "npm" && (
            <Button type="button" size="xs" disabled={decision.isPending} onClick={() => decision.mutate("allow_whitelist")}>
              {decision.isPending ? <Loader2 className="animate-spin" /> : <ShieldCheck />}允许并加入白名单
            </Button>
          )}
        </div>
      )}
      {request.status === "pending_approval" && !canApprove && (
        <p className="text-xs text-muted-foreground">等待项目可编辑成员或管理员处理。</p>
      )}
      {request.status === "installing" && <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />安装容器无模型 Key 和 Pi 会话，完成后自动继续。</p>}
    </section>
  );
}
