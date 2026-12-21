import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { THINKING_LEVELS, type ProviderPreset } from "@phalanx/shared";
import { useState, type FormEvent } from "react";
import { apiFetch, errorMessage } from "../lib/api";
import type { Credential } from "../lib/types";

const API_KIND_LABELS: Record<string, string> = {
  "openai-completions": "OpenAI Chat Completions",
  "openai-responses": "OpenAI Responses",
  "anthropic-messages": "Anthropic Messages",
};

export default function Settings() {
  const qc = useQueryClient();

  const providers = useQuery({
    queryKey: ["providers"],
    queryFn: () => apiFetch<{ providers: ProviderPreset[]; allowCustomBaseUrl: boolean }>("/api/settings/providers"),
  });
  const credentials = useQuery({
    queryKey: ["credentials"],
    queryFn: () => apiFetch<{ credentials: Credential[] }>("/api/settings/credentials"),
  });

  const [provider, setProvider] = useState("anthropic");
  const [label, setLabel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKind, setApiKind] = useState("openai-completions");
  const [apiKey, setApiKey] = useState("");
  const [defaultModel, setDefaultModel] = useState("");
  const [thinkingLevel, setThinkingLevel] = useState("");
  const [makeDefault, setMakeDefault] = useState(true);
  const [testing, setTesting] = useState<Record<string, boolean>>({});
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; text: string }>>({});

  const preset = providers.data?.providers.find((p) => p.id === provider);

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
    onSuccess: () => {
      setLabel("");
      setApiKey("");
      refresh();
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/settings/credentials/${id}`, { method: "DELETE" }),
    onSuccess: refresh,
  });

  const setDefault = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/settings/credentials/${id}/default`, { method: "POST", json: {} }),
    onSuccess: refresh,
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
    onSettled: (_data, _err, id) => setTesting((prev) => ({ ...prev, [id]: false })),
  });

  const testResultFor = (c: Credential): { ok: boolean; text: string } | null => {
    const local = testResults[c.id];
    if (local) return local;
    if (!c.lastTestStatus) return null;
    return c.lastTestStatus === "ok"
      ? { ok: true, text: "上次测试：连接正常" }
      : { ok: false, text: `上次测试：${c.lastTestError ?? "失败"}` };
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  const providerName = (id: string) =>
    providers.data?.providers.find((p) => p.id === id)?.name ?? id;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">模型设置</h1>
        <p className="mt-1 text-sm text-slate-500">
          平台不提供公共模型 Key，请填写你自己的模型 API Key。Key 加密保存，只在生成任务运行时短暂解密使用。
        </p>
      </div>

      <section className="space-y-3">
        <h2 className="font-medium">已配置的 Key</h2>
        <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
          {credentials.isLoading && <p className="text-slate-500">加载中…</p>}
          {credentials.data && credentials.data.credentials.length === 0 && (
            <p className="text-slate-500">还没有配置模型 Key</p>
          )}
          <ul className="space-y-3">
            {credentials.data?.credentials.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-3 border-b border-slate-100 pb-3 last:border-0 last:pb-0">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {providerName(c.provider)}
                    {c.label ? ` · ${c.label}` : ""}
                    {c.isDefault && (
                      <span className="ml-2 rounded bg-emerald-50 px-1.5 py-0.5 text-xs text-emerald-700">默认</span>
                    )}
                  </p>
                  <p className="text-xs text-slate-500">
                    Key 尾号 {c.keyLast4} · 模型 {c.defaultModel || "未指定"} · 思考 {c.thinkingLevel || "默认"}
                    {c.baseUrl ? ` · ${c.baseUrl}` : ""}
                  </p>
                  {(() => {
                    const r = testResultFor(c);
                    return r ? (
                      <p className={`mt-1 break-words text-xs ${r.ok ? "text-emerald-600" : "text-red-600"}`}>
                        {r.text}
                      </p>
                    ) : null;
                  })()}
                </div>
                <div className="flex gap-2 text-xs">
                  <button
                    onClick={() => testConnection.mutate(c.id)}
                    disabled={testing[c.id]}
                    className="rounded border border-slate-300 px-2 py-1 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {testing[c.id] ? "测试中…" : "测试连接"}
                  </button>
                  {!c.isDefault && (
                    <button
                      onClick={() => setDefault.mutate(c.id)}
                      className="rounded border border-slate-300 px-2 py-1 hover:bg-slate-50"
                    >
                      设为默认
                    </button>
                  )}
                  <button
                    onClick={() => remove.mutate(c.id)}
                    className="rounded border border-slate-300 px-2 py-1 text-red-600 hover:bg-red-50"
                  >
                    删除
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="font-medium">添加 Key</h2>
        <form onSubmit={onSubmit} className="grid gap-4 rounded-xl border border-slate-200 bg-white p-4 text-sm sm:grid-cols-2">
          <label className="block">
            <span className="text-slate-600">模型供应商</span>
            <select
              value={provider}
              onChange={(e) => {
                setProvider(e.target.value);
                const next = providers.data?.providers.find((p) => p.id === e.target.value);
                setDefaultModel(next?.suggestedModels[0] ?? "");
              }}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 outline-none focus:border-slate-500"
            >
              {providers.data?.providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="text-slate-600">备注名称（可选）</span>
            <input
              value={label}
              maxLength={40}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="例如：团队账号"
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 outline-none focus:border-slate-500"
            />
          </label>

          {provider === "custom" && (
            <>
              <label className="block">
                <span className="text-slate-600">Base URL</span>
                <input
                  required
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://api.example.com/v1"
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 outline-none focus:border-slate-500"
                />
              </label>
              <label className="block">
                <span className="text-slate-600">协议类型</span>
                <select
                  value={apiKind}
                  onChange={(e) => setApiKind(e.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 outline-none focus:border-slate-500"
                >
                  {Object.entries(API_KIND_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}

          <label className="block">
            <span className="text-slate-600">API Key</span>
            <input
              required
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={preset?.keyHint || "粘贴你的 API Key"}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 outline-none focus:border-slate-500"
            />
          </label>

          <label className="block">
            <span className="text-slate-600">默认模型</span>
            <input
              required
              list="model-suggestions"
              value={defaultModel}
              onChange={(e) => setDefaultModel(e.target.value)}
              placeholder="例如：claude-sonnet-4-5"
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 outline-none focus:border-slate-500"
            />
            <datalist id="model-suggestions">
              {preset?.suggestedModels.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </label>

          <label className="block">
            <span className="text-slate-600">思考强度（可选）</span>
            <select
              value={thinkingLevel}
              onChange={(e) => setThinkingLevel(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 outline-none focus:border-slate-500"
            >
              <option value="">跟随模型默认</option>
              {THINKING_LEVELS.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-2 self-end pb-2">
            <input type="checkbox" checked={makeDefault} onChange={(e) => setMakeDefault(e.target.checked)} />
            <span className="text-slate-600">设为默认 Key</span>
          </label>

          <div className="flex items-center gap-3 sm:col-span-2">
            <button
              type="submit"
              disabled={create.isPending}
              className="rounded-md bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {create.isPending ? "保存中…" : "保存 Key"}
            </button>
            {create.isError && <p className="text-red-600">{errorMessage(create.error)}</p>}
          </div>
        </form>
      </section>
    </div>
  );
}
