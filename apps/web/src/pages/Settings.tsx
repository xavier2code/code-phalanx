import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { THINKING_LEVELS, type ProviderPreset } from "@phalanx/shared";
import { CircleCheck, CircleX, Loader2 } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { AccountSecurityPanel } from "@/components/account-security-panel";
import { EmptyState, ErrorState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { PersonalMemoryPanel } from "@/components/personal-memory-panel";
import { PromptOptimizeCard } from "@/components/prompt-optimize-card";
import { ProfileSettingsPanel } from "@/components/profile-settings";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PendingLabel } from "@/components/ui/text-swap";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { useUrlState } from "@/hooks/use-url-state";
import { apiFetch, errorMessage } from "@/lib/api";
import type { Credential } from "@/lib/types";

const API_KIND_LABELS: Record<string, string> = {
  "openai-completions": "OpenAI Chat Completions",
  "openai-responses": "OpenAI Responses",
  "anthropic-messages": "Anthropic Messages",
};

const THINKING_DEFAULT = "__model_default__";

export default function Settings() {
  const qc = useQueryClient();
  const [tabParam, setTabParam] = useUrlState("tab", "profile");
  const tab =
    tabParam === "keys" || tabParam === "memory" || tabParam === "security"
      ? tabParam
      : "profile";

  const providers = useQuery({
    queryKey: ["providers"],
    queryFn: () =>
      apiFetch<{ providers: ProviderPreset[]; allowCustomBaseUrl: boolean }>(
        "/api/settings/providers",
      ),
    enabled: tab === "keys",
  });
  const credentials = useQuery({
    queryKey: ["credentials"],
    queryFn: () => apiFetch<{ credentials: Credential[] }>("/api/settings/credentials"),
    enabled: tab === "keys",
  });

  const [provider, setProvider] = useState("anthropic");
  const [createOpen, setCreateOpen] = useState(false);
  const [createStep, setCreateStep] = useState<"credentials" | "model">("credentials");
  const [modelSource, setModelSource] = useState<"live" | "catalog" | null>(null);
  const [modelOptions, setModelOptions] = useState<string[]>([]);
  const [modelsWarning, setModelsWarning] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKind, setApiKind] = useState("openai-completions");
  const [apiKey, setApiKey] = useState("");
  const [defaultModel, setDefaultModel] = useState("");
  const [thinkingLevel, setThinkingLevel] = useState("");
  const [makeDefault, setMakeDefault] = useState(true);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const submitActionRef = useRef<"save" | "test">("save");
  const [testing, setTesting] = useState<Record<string, boolean>>({});
  const [testResults, setTestResults] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});

  const preset = providers.data?.providers.find((p) => p.id === provider);
  const availableModels = modelOptions;

  const refresh = () => void qc.invalidateQueries({ queryKey: ["credentials"] });

  const create = useMutation({
    mutationFn: () =>
      apiFetch<{ credential: Credential }>("/api/settings/credentials", {
        method: "POST",
        json: {
          provider,
          label: label.trim() || undefined,
          baseUrl: provider === "custom" ? baseUrl.trim() : undefined,
          apiKind: provider === "custom" ? apiKind : undefined,
          apiKey: apiKey.trim(),
          defaultModel: defaultModel.trim() || undefined,
          thinkingLevel: thinkingLevel || undefined,
          makeDefault,
        },
      }),
    onSuccess: ({ credential }) => {
      setLabel("");
      setApiKey("");
      setCreateOpen(false);
      setCreateStep("credentials");
      setModelOptions([]);
      setModelSource(null);
      setModelsWarning(null);
      refresh();
      if (submitActionRef.current === "test") testConnection.mutate(credential.id);
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/settings/credentials/${id}`, { method: "DELETE" }),
    onSuccess: refresh,
  });

  const setDefault = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/settings/credentials/${id}/default`, { method: "POST", json: {} }),
    onSuccess: () => {
      refresh();
      toast.success("已设为默认 Key");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const testConnection = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ ok: boolean; error: string | null; latencyMs: number; model: string }>(
        `/api/settings/credentials/${id}/test`,
        { method: "POST", json: {} },
      ),
    onMutate: (id) => setTesting((prev) => ({ ...prev, [id]: true })),
    onSuccess: (res, id) => {
      setTestResults((prev) => ({
        ...prev,
        [id]: res.ok
          ? { ok: true, text: `连接正常：${res.model}，${res.latencyMs}ms` }
          : { ok: false, text: res.error ?? "测试失败" },
      }));
      refresh();
    },
    onError: (err, id) => {
      setTestResults((prev) => ({ ...prev, [id]: { ok: false, text: errorMessage(err) } }));
    },
    onSettled: (_data, _err, id) =>
      setTesting((prev) => ({ ...prev, [id]: false })),
  });

  const testResultFor = (c: Credential): { ok: boolean; text: string } | null => {
    const local = testResults[c.id];
    if (local) return local;
    if (!c.lastTestStatus) return null;
    return c.lastTestStatus === "ok"
      ? { ok: true, text: "上次测试：连接正常" }
      : { ok: false, text: `上次测试：${c.lastTestError ?? "失败"}` };
  };

  const fetchModels = useMutation({
    mutationFn: () =>
      apiFetch<{ models: string[]; source: "live" | "catalog"; warning?: string }>(
        "/api/settings/models",
        {
          method: "POST",
          json: {
            provider,
            baseUrl: provider === "custom" ? baseUrl.trim() : undefined,
            apiKind: provider === "custom" ? apiKind : undefined,
            apiKey: apiKey.trim(),
          },
        },
      ),
    onSuccess: (res) => {
      setModelOptions(res.models);
      setModelSource(res.source);
      setModelsWarning(res.warning ?? (res.source === "catalog" ? "未能在线验证 Key，以下仅为预置模型目录；请确认模型 ID 可用。" : null));
      setDefaultModel(res.models[0] ?? "");
      setCreateStep("model");
    },
    onError: (err) => {
      setModelsWarning(errorMessage(err));
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (createStep === "credentials") {
      if (apiKey.trim() && (provider !== "custom" || baseUrl.trim())) fetchModels.mutate();
      return;
    }
    if (!defaultModel.trim()) return;
    create.mutate();
  };

  const resetCreate = () => {
    setCreateStep("credentials");
    setModelOptions([]);
    setModelSource(null);
    setModelsWarning(null);
    setApiKey("");
    setDefaultModel("");
    setLabel("");
    setShowAdvanced(false);
  };

  const providerName = (id: string) =>
    providers.data?.providers.find((p) => p.id === id)?.name ?? id;

  return (
    <div className="space-y-6">
      <PageHeader
        title="个人中心"
        description={
          tab === "keys"
            ? "平台不提供公共模型 Key，请填写你自己的模型 API Key。Key 加密保存，只在生成任务运行时短暂解密使用。"
            : tab === "memory"
              ? "记录你在所有项目里希望 Agent 沿用的个人偏好。只属于你自己，默认关闭，仅由你手动维护。"
              : tab === "security"
                ? "修改登录密码并管理已登录的设备。修改密码后当前设备保持登录，可选择同时退出其他设备。"
                : "管理头像、昵称与个人简介，查看近一年的 Token 消耗与活跃情况。"
        }
        actions={
          tab === "keys" ? (
            <Button size="sm" onClick={() => { resetCreate(); setCreateOpen(true); }} rolling>
              添加 Key
            </Button>
          ) : undefined
        }
      />

      <SegmentedTabs
        ariaLabel="个人中心分区"
        value={tab}
        onChange={(value) => setTabParam(value === "profile" ? "" : value)}
        items={[
          { value: "profile", label: "个人资料" },
          { value: "keys", label: "模型与 Key" },
          { value: "memory", label: "个人记忆" },
          { value: "security", label: "账号与安全" },
        ]}
      />

      {tab === "profile" && (
        <div className="tab-panel">
          <ProfileSettingsPanel />
        </div>
      )}

      {tab === "memory" && (
        <div className="tab-panel">
          <PersonalMemoryPanel />
        </div>
      )}

      {tab === "security" && (
        <div className="tab-panel">
          <AccountSecurityPanel />
        </div>
      )}

      {tab === "keys" && (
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

      <Dialog open={createOpen} onOpenChange={(open) => { setCreateOpen(open); if (!open) resetCreate(); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>添加模型 Key</DialogTitle>
            <DialogDescription>
              选择供应商并填写 API Key，获取可用模型后再保存
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={onSubmit} className="grid gap-4 sm:grid-cols-2">
            <div className="flex items-center gap-2 text-xs text-muted-foreground sm:col-span-2">
              <Badge variant={createStep === "credentials" ? "default" : "outline"}>1. 供应商与 Key</Badge>
              <span aria-hidden>→</span>
              <Badge variant={createStep === "model" ? "default" : "outline"}>2. 选择模型</Badge>
            </div>
            {createStep === "credentials" && (
            <div className="space-y-1.5">
              <Label htmlFor="provider">模型供应商</Label>
              <Select
                value={provider}
                onValueChange={(value) => {
                  setProvider(value);
                  setModelOptions([]);
                  setModelSource(null);
                  setModelsWarning(null);
                  setDefaultModel("");
                }}
              >
                <SelectTrigger
                  id="provider"
                  className="w-full"
                  disabled={providers.isLoading}
                >
                  <SelectValue placeholder="选择供应商" />
                </SelectTrigger>
                <SelectContent>
                  {providers.data?.providers.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            )}

            {createStep === "model" && (
            <div className="sm:col-span-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowAdvanced((v) => !v)}
                aria-expanded={showAdvanced}
              >
                {showAdvanced ? "收起高级选项" : "高级选项（备注、思考强度、默认设置）"}
              </Button>
            </div>
            )}

            {createStep === "model" && showAdvanced && (
              <div className="space-y-1.5">
                <Label htmlFor="label">备注名称（可选）</Label>
                <Input
                  id="label"
                  value={label}
                  maxLength={40}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="例如：团队账号"
                />
              </div>
            )}

            {createStep === "credentials" && provider === "custom" && (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="baseUrl">Base URL</Label>
                  <Input
                    id="baseUrl"
                    required
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://api.example.com/v1"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="apiKind">协议类型</Label>
                  <Select value={apiKind} onValueChange={setApiKind}>
                    <SelectTrigger id="apiKind" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(API_KIND_LABELS).map(([k, v]) => (
                        <SelectItem key={k} value={k}>
                          {v}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </>
            )}

            {createStep === "model" && (
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="defaultModel">默认模型</Label>
              {availableModels.length > 0 ? (
                <Select value={defaultModel} onValueChange={setDefaultModel}>
                  <SelectTrigger id="defaultModel" className="w-full"><SelectValue placeholder="选择模型" /></SelectTrigger>
                  <SelectContent>{availableModels.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}</SelectContent>
                </Select>
              ) : (
                <Input id="defaultModel" required value={defaultModel} onChange={(e) => setDefaultModel(e.target.value)} placeholder="在线列表为空时，手动填写模型 ID" />
              )}
              <p className="text-xs text-muted-foreground">{modelSource === "live" ? `已在线获取 ${availableModels.length} 个模型，Key 尚未保存。` : "列表来自预置目录，未能证明 Key 或模型可用；保存后请测试连接。"}</p>
              {modelsWarning && <p className="text-xs break-words text-warning-strong">{modelsWarning}</p>}
            </div>
            )}

            {createStep === "credentials" && (
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="apiKey">API Key</Label>
              <Input id="apiKey" required type="password" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={preset?.keyHint || "粘贴你的 API Key"} />
              <p className="text-xs text-muted-foreground">点击「获取模型列表」后才会使用此 Key 请求供应商；此时尚未保存到平台。</p>
              {modelsWarning && <p className="text-xs break-words text-warning-strong">{modelsWarning}</p>}
            </div>
            )}

            {createStep === "model" && showAdvanced && (
              <div className="space-y-1.5">
                <Label htmlFor="thinkingLevel">思考强度（可选）</Label>
                <Select
                  value={thinkingLevel || THINKING_DEFAULT}
                  onValueChange={(value) =>
                    setThinkingLevel(value === THINKING_DEFAULT ? "" : value)
                  }
                >
                  <SelectTrigger id="thinkingLevel" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={THINKING_DEFAULT}>跟随模型默认</SelectItem>
                    {THINKING_LEVELS.map((t) => (
                      <SelectItem key={t} value={t}>
                        {t}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {createStep === "model" && showAdvanced && (
              <div className="flex items-center gap-2 self-end pb-2">
                <Checkbox
                  id="makeDefault"
                  checked={makeDefault}
                  onCheckedChange={(checked) => setMakeDefault(checked === true)}
                />
                <Label htmlFor="makeDefault" className="font-normal text-muted-foreground">
                  设为默认 Key
                </Label>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
              {createStep === "credentials" ? (
                <>
                  <Button type="button" onClick={() => fetchModels.mutate()} disabled={fetchModels.isPending || !apiKey.trim() || (provider === "custom" && !baseUrl.trim())} rolling>
                    {fetchModels.isPending && <Loader2 className="animate-spin" />}
                    {fetchModels.isPending ? "获取中…" : "获取模型列表"}
                  </Button>
                  {fetchModels.isError && <p role="alert" className="text-sm text-destructive">{errorMessage(fetchModels.error)}</p>}
                </>
              ) : (
                <>
                  <Button type="button" variant="ghost" onClick={() => setCreateStep("credentials")} disabled={create.isPending}>上一步</Button>
                  <Button type="submit" disabled={create.isPending || !defaultModel.trim()} onClick={() => (submitActionRef.current = "test")} rolling>
                    {create.isPending && <Loader2 className="animate-spin" />}
                    <PendingLabel pending={create.isPending} idle="保存并测试连接" pendingText="保存中…" />
                  </Button>
                  <Button type="submit" variant="outline" disabled={create.isPending || !defaultModel.trim()} onClick={() => (submitActionRef.current = "save")}>仅保存</Button>
                </>
              )}
              {create.isError && (
                <p role="alert" className="text-sm text-destructive">{errorMessage(create.error)}</p>
              )}
            </div>
          </form>
        </DialogContent>
      </Dialog>
      </div>
      )}
    </div>
  );
}
