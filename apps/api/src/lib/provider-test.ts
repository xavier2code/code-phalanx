import { getPreset, type ApiKind } from "@phalanx/shared";

// 与 pi-ai 内置 provider 定义保持一致（见 pi-ai/dist/providers/*.js）
export const DEFAULT_BASE_URLS: Record<string, string> = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com/v1",
  google: "https://generativelanguage.googleapis.com/v1beta",
  deepseek: "https://api.deepseek.com",
  openrouter: "https://openrouter.ai/api/v1",
  "zai-coding-cn": "https://open.bigmodel.cn/api/coding/paas/v4",
  "minimax-cn": "https://api.minimaxi.com/anthropic",
  "moonshotai-cn": "https://api.moonshot.cn/v1",
  "qwen-token-plan-cn": "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1",
};

const TEST_TIMEOUT_MS = 20_000;

export interface TestProviderInput {
  provider: string;
  baseUrl: string | null;
  apiKind: string | null;
  apiKey: string;
  model: string;
}

export interface TestProviderResult {
  ok: boolean;
  error: string | null;
  latencyMs: number;
}

function resolveApi(input: TestProviderInput): ApiKind {
  if (input.provider === "custom") {
    return (input.apiKind as ApiKind | null) ?? "openai-completions";
  }
  return getPreset(input.provider)?.api ?? "openai-completions";
}

function buildRequest(input: TestProviderInput): { url: string; init: RequestInit } {
  const api = resolveApi(input);
  const rawBase =
    input.provider === "custom"
      ? (input.baseUrl ?? "")
      : (DEFAULT_BASE_URLS[input.provider] ?? "");
  const base = rawBase.trim().replace(/\/+$/, "");
  const jsonHeaders = { "content-type": "application/json" };
  const ping = "ping";

  switch (api) {
    case "anthropic-messages": {
      const url = base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`;
      return {
        url,
        init: {
          method: "POST",
          headers: {
            ...jsonHeaders,
            "x-api-key": input.apiKey,
            "anthropic-version": "2023-06-01",
          },
          body: JSON.stringify({
            model: input.model,
            max_tokens: 16,
            messages: [{ role: "user", content: ping }],
          }),
        },
      };
    }
    case "google-generative-ai": {
      const modelId = encodeURIComponent(input.model.replace(/^models\//, ""));
      return {
        url: `${base}/models/${modelId}:generateContent`,
        init: {
          method: "POST",
          headers: { ...jsonHeaders, "x-goog-api-key": input.apiKey },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: ping }] }],
          }),
        },
      };
    }
    case "openai-responses": {
      return {
        url: `${base}/responses`,
        init: {
          method: "POST",
          headers: { ...jsonHeaders, authorization: `Bearer ${input.apiKey}` },
          body: JSON.stringify({ model: input.model, input: ping, max_output_tokens: 512 }),
        },
      };
    }
    case "openai-completions":
    default: {
      return {
        url: `${base}/chat/completions`,
        init: {
          method: "POST",
          headers: { ...jsonHeaders, authorization: `Bearer ${input.apiKey}` },
          body: JSON.stringify({
            model: input.model,
            messages: [{ role: "user", content: ping }],
            max_tokens: 16,
            stream: false,
          }),
        },
      };
    }
  }
}

function extractErrorDetail(text: string): string {
  try {
    const data = JSON.parse(text) as {
      error?: { message?: string } | string;
      message?: string;
      detail?: string;
    };
    const candidates = [
      typeof data.error === "string" ? data.error : data.error?.message,
      data.message,
      typeof data.detail === "string" ? data.detail : undefined,
    ];
    for (const c of candidates) {
      if (typeof c === "string" && c.trim()) return c.trim();
    }
  } catch {
    // 非 JSON 响应，下面直接截断原文
  }
  return text.replace(/\s+/g, " ").trim();
}

function hintForStatus(status: number): string {
  if (status === 401 || status === 403) return "鉴权失败";
  if (status === 404) return "接口或模型不存在";
  if (status === 429) return "请求被限流或余额不足";
  if (status >= 500) return "模型服务异常";
  return "请求失败";
}

/** 发一次最小模型请求验证 Key、Base URL、模型名与协议类型是否匹配 */
export async function testProviderConnection(input: TestProviderInput): Promise<TestProviderResult> {
  const startedAt = Date.now();
  try {
    const { url, init } = buildRequest(input);
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TEST_TIMEOUT_MS) });
    const text = await res.text().catch(() => "");
    const latencyMs = Date.now() - startedAt;
    if (res.ok) return { ok: true, error: null, latencyMs };

    const detail = extractErrorDetail(text).slice(0, 300);
    const message = `${hintForStatus(res.status)}（HTTP ${res.status}）${detail ? `：${detail}` : ""}`;
    return { ok: false, error: message.slice(0, 400), latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const e = err as Error & { cause?: { code?: string; message?: string } };
    const isTimeout = e.name === "TimeoutError" || e.name === "AbortError";
    const reason = isTimeout
      ? `连接超时（${TEST_TIMEOUT_MS / 1000} 秒）`
      : `无法连接：${e.cause?.code ?? e.cause?.message ?? e.message}`;
    return { ok: false, error: reason.slice(0, 400), latencyMs };
  }
}
