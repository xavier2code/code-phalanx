import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProviderPreset } from "@phalanx/shared";
import { CircleCheck, CircleX, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { CredentialCreateDialog } from "@/components/credential-create-dialog";
import { EmptyState, ErrorState } from "@/components/empty-state";
import { PromptOptimizeCard } from "@/components/prompt-optimize-card";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch, errorMessage } from "@/lib/api";
import type { Credential } from "@/lib/types";

interface Props {
  createOpen: boolean;
  onCreateOpenChange: (open: boolean) => void;
}

/** 模型与 Key：列表、默认切换、连接测试与删除；添加流程在 credential-create-dialog.tsx。 */
export function CredentialsPanel({ createOpen, onCreateOpenChange }: Props) {
  const qc = useQueryClient();
  const [testing, setTesting] = useState<Record<string, boolean>>({});
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; text: string }>>({});
  const providers = useQuery({
    queryKey: ["providers"],
    queryFn: () => apiFetch<{ providers: ProviderPreset[]; allowCustomBaseUrl: boolean }>("/api/settings/providers"),
  });
  const credentials = useQuery({
    queryKey: ["credentials"],
    queryFn: () => apiFetch<{ credentials: Credential[] }>("/api/settings/credentials"),
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["credentials"] });
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/settings/credentials/${id}`, { method: "DELETE" }),
    onSuccess: refresh,
  });
  const setDefault = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/settings/credentials/${id}/default`, { method: "POST", json: {} }),
    onSuccess: () => {
      refresh();
      toast.success("已设为默认 Key");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const testConnection = useMutation({
    mutationFn: (id: string) => apiFetch<{ ok: boolean; error: string | null; latencyMs: number; model: string }>(`/api/settings/credentials/${id}/test`, { method: "POST", json: {} }),
    onMutate: (id) => setTesting((prev) => ({ ...prev, [id]: true })),
    onSuccess: (res, id) => {
      setTestResults((prev) => ({
        ...prev,
        [id]: res.ok ? { ok: true, text: `连接正常：${res.model}，${res.latencyMs}ms` } : { ok: false, text: res.error ?? "测试失败" },
      }));
      refresh();
    },
    onError: (err, id) => setTestResults((prev) => ({ ...prev, [id]: { ok: false, text: errorMessage(err) } })),
    onSettled: (_data, _err, id) => setTesting((prev) => ({ ...prev, [id]: false })),
  });
  const testResultFor = (c: Credential): { ok: boolean; text: string } | null => {
    const local = testResults[c.id];
    if (local) return local;
    if (!c.lastTestStatus) return null;
    return c.lastTestStatus === "ok" ? { ok: true, text: "上次测试：连接正常" } : { ok: false, text: `上次测试：${c.lastTestError ?? "失败"}` };
  };
  const providerName = (id: string) => providers.data?.providers.find((p) => p.id === id)?.name ?? id;

  return (
    <div className="tab-panel space-y-6">
      <PromptOptimizeCard />
      <Card>
        <CardHeader>
          <CardTitle className="text-base">已配置的 Key</CardTitle>
        </CardHeader>
        <CardContent>
          {credentials.isLoading && (
            <div className="space-y-4">
              {[0, 1].map((i) => (
                <div key={i} className="space-y-2">
                  <Skeleton className="h-4 w-48" />
                  <Skeleton className="h-3 w-72 max-w-full" />
                </div>
              ))}
            </div>
          )}
          {credentials.isError && (
            <ErrorState
              className="py-8"
              message={errorMessage(credentials.error)}
              onRetry={() => void credentials.refetch()}
            />
          )}
          {credentials.data && credentials.data.credentials.length === 0 && (
            <EmptyState
              className="py-8"
              title="先配置一个模型 Key，就可以开始生成"
              description="支持 Anthropic / OpenAI / MiniMax / 智谱 / Kimi / Qwen 等；保存后可以立即测试连接"
            />
          )}
          {credentials.data && credentials.data.credentials.length > 0 && (
            <ul className="divide-y divide-border/70">
              {credentials.data.credentials.map((c) => {
                const r = testResultFor(c);
                const name = `${providerName(c.provider)}${c.label ? ` · ${c.label}` : ""}`;
                return (
                  <li
                    key={c.id}
                    className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-medium">{name}</p>
                        {c.isDefault && <Badge>默认</Badge>}
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        模型 {c.defaultModel || "未指定"} · Key 尾号 {c.keyLast4}
                        {c.baseUrl ? ` · ${c.baseUrl}` : ""}
                      </p>
                      {r && (
                        <p
                          className={`mt-1 flex items-start gap-1 text-xs ${
                            r.ok ? "text-foreground" : "text-destructive"
                          }`}
                        >
                          {r.ok ? (
                            <CircleCheck className="mt-px size-3.5 shrink-0 text-success" />
                          ) : (
                            <CircleX className="mt-px size-3.5 shrink-0" />
                          )}
                          <span className="break-all">{r.text}</span>
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => testConnection.mutate(c.id)}
                        disabled={testing[c.id]}
                      >
                        {testing[c.id] && <Loader2 className="animate-spin" />}
                        {testing[c.id] ? "测试中…" : "测试连接"}
                      </Button>
                      {!c.isDefault && (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => setDefault.mutate(c.id)}
                          disabled={setDefault.isPending}
                        >
                          设为默认
                        </Button>
                      )}
                      <AlertDialog>
                        <AlertDialogTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={remove.isPending}
                            className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                          >
                            删除
                          </Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                          <AlertDialogHeader>
                            <AlertDialogTitle>删除模型 Key</AlertDialogTitle>
                            <AlertDialogDescription>
                              确定删除「{name}」？删除后，使用这个 Key 的后续生成任务将无法运行。
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel>取消</AlertDialogCancel>
                            <AlertDialogAction
                              variant="destructive"
                              onClick={() => remove.mutate(c.id)}
                            >
                              删除
                            </AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <CredentialCreateDialog
        open={createOpen}
        onOpenChange={onCreateOpenChange}
        providers={providers.data?.providers ?? []}
        providersLoading={providers.isLoading}
        onCreated={(credential, test) => {
          refresh();
          if (test) testConnection.mutate(credential.id);
        }}
      />
    </div>
  );
}
