import { useMutation } from "@tanstack/react-query";
import { THINKING_LEVELS, type ProviderPreset } from "@phalanx/shared";
import { Loader2 } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PendingLabel } from "@/components/ui/text-swap";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiFetch, errorMessage } from "@/lib/api";
import type { Credential } from "@/lib/types";

const API_KIND_LABELS: Record<string, string> = {
  "openai-completions": "OpenAI Chat Completions",
  "openai-responses": "OpenAI Responses",
  "anthropic-messages": "Anthropic Messages",
};
const THINKING_DEFAULT = "__model_default__";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  providers: ProviderPreset[];
  providersLoading: boolean;
  onCreated: (credential: Credential, test: boolean) => void;
}

/** 添加模型 Key：两步表单（供应商与 Key → 选择模型），状态自包含。 */
export function CredentialCreateDialog({ open, onOpenChange, providers, providersLoading, onCreated }: Props) {
  const [provider, setProvider] = useState("anthropic");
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
  const preset = providers.find((p) => p.id === provider);
  const availableModels = modelOptions;

  const create = useMutation({
    mutationFn: () => apiFetch<{ credential: Credential }>("/api/settings/credentials", {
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
      onCreated(credential, submitActionRef.current === "test");
      onOpenChange(false);
      resetCreate();
    },
  });

  const fetchModels = useMutation({
    mutationFn: () => apiFetch<{ models: string[]; source: "live" | "catalog"; warning?: string }>("/api/settings/models", {
      method: "POST",
      json: {
        provider,
        baseUrl: provider === "custom" ? baseUrl.trim() : undefined,
        apiKind: provider === "custom" ? apiKind : undefined,
        apiKey: apiKey.trim(),
      },
    }),
    onSuccess: (res) => {
      setModelOptions(res.models);
      setModelSource(res.source);
      setModelsWarning(res.warning ?? (res.source === "catalog" ? "未能在线验证 Key，以下仅为预置模型目录；请确认模型 ID 可用。" : null));
      setDefaultModel(res.models[0] ?? "");
      setCreateStep("model");
    },
    onError: (err) => setModelsWarning(errorMessage(err)),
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
  const handleOpenChange = (next: boolean) => {
    onOpenChange(next);
    if (!next) resetCreate();
  };

  return (
      <Dialog open={open} onOpenChange={handleOpenChange}>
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
                  disabled={providersLoading}
                >
                  <SelectValue placeholder="选择供应商" />
                </SelectTrigger>
                <SelectContent>
                  {providers.map((p) => (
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
  );
}
