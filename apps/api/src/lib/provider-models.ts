import { getPreset, type ApiKind } from "@phalanx/shared";
import { DEFAULT_BASE_URLS } from "./provider-test";

export interface ProviderModelsInput {
  provider: string;
  baseUrl?: string | null;
  apiKind?: string | null;
  apiKey: string;
}

export interface ProviderModelsResult {
  models: string[];
  source: "live" | "catalog";
  warning?: string;
}

const TIMEOUT_MS = 15_000;

// 只保留对话/编码模型；供应商的 /models 常混入 embedding、语音、图像与审核模型
const NON_CHAT = /embed|whisper|tts|dall-e|image|moderation|rerank|transcribe|audio|bge|e5-|jina|clip/i;

function normalizeBase(input: ProviderModelsInput): string {
  const raw = input.provider === "custom" ? input.baseUrl ?? "" : DEFAULT_BASE_URLS[input.provider] ?? "";
  return raw.trim().replace(/\/+$/, "");
}

function resolveApi(input: ProviderModelsInput): ApiKind {
  if (input.provider === "custom") return (input.apiKind as ApiKind | null) ?? "openai-completions";
  return getPreset(input.provider)?.api ?? "openai-completions";
}

async function fetchModels(input: ProviderModelsInput): Promise<string[]> {
  const base = normalizeBase(input);
  if (!base) throw new Error("缺少供应商 Base URL");
  const api = resolveApi(input);
  const headers: Record<string, string> = { accept: "application/json" };
  let url: string;

  if (api === "anthropic-messages") {
    url = `${base}/v1/models`;
    headers["x-api-key"] = input.apiKey;
    headers["anthropic-version"] = "2023-06-01";
  } else if (api === "google-generative-ai") {
    url = `${base}/models?pageSize=100`;
    headers["x-goog-api-key"] = input.apiKey;
  } else {
    url = `${base}/models`;
    headers.authorization = `Bearer ${input.apiKey}`;
  }

  const res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) {
    const text = (await res.text()).slice(0, 300);
    throw new Error(`供应商返回 HTTP ${res.status}${text ? `：${text}` : ""}`);
  }
  const data = (await res.json()) as {
    data?: Array<{ id?: string; name?: string }>;
    models?: Array<{ id?: string; name?: string }>;
  };
  const ids = (data.data ?? data.models ?? [])
    .map((m) => m.id ?? m.name?.replace(/^models\//, "") ?? "")
    .filter((id) => id && !NON_CHAT.test(id));
  return [...new Set(ids)].sort();
}

/** 与 pi 一致：在线模型发现优先，内置目录兜底。不会把 API Key 写进日志或响应。 */
export async function listProviderModels(input: ProviderModelsInput): Promise<ProviderModelsResult> {
  try {
    const models = await fetchModels(input);
    if (models.length > 0) return { models, source: "live" };
    throw new Error("供应商返回了空模型列表");
  } catch (err) {
    const preset = getPreset(input.provider);
    const fallback = preset?.catalogModels ?? preset?.suggestedModels ?? [];
    if (fallback.length > 0) {
      return {
        models: [...fallback],
        source: "catalog",
        warning: `在线获取失败，已使用内置目录：${(err as Error).message.slice(0, 160)}`,
      };
    }
    throw err;
  }
}
