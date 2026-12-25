/** API 内一次性模型调用：聊天补全。与 provider-test.ts 共用协议分支；Key 由调用方在内存中解密即用即弃。
 * 仅用于提示词优化这类轻量、一次性的补全；不用于生成任务（生成走 worker 的 pi 容器）。
 */
import { getPreset } from "@phalanx/shared";
import { DEFAULT_BASE_URLS } from "./provider-test";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatCompletionInput {
  provider: string;
  baseUrl: string | null;
  apiKind: string | null;
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  maxOutputTokens?: number;
  timeoutMs?: number;
}

export interface ChatCompletionResult {
  ok: boolean;
  /** 成功时的文本内容（已去首尾空白） */
  text: string;
  /** 成功时的用量；供应商不返回用量时为 null */
  usage: { inputTokens: number; outputTokens: number } | null;
  /** 失败时的可读原因（中文，不含密钥） */
  error: string | null;
}

const DEFAULT_TIMEOUT_MS = 60_000;

function resolveApi(input: ChatCompletionInput): string {
  if (input.provider === "custom") return input.apiKind ?? "openai-completions";
  return getPreset(input.provider)?.api ?? "openai-completions";
}

function resolveBaseUrl(input: ChatCompletionInput): string {
  const rawBase = input.provider === "custom" ? (input.baseUrl ?? "") : (DEFAULT_BASE_URLS[input.provider] ?? "");
  return rawBase.trim().replace(/\/+$/, "");
}

function buildRequest(input: ChatCompletionInput): { url: string; init: RequestInit } {
  const api = resolveApi(input);
  const base = resolveBaseUrl(input);
  const jsonHeaders = { "content-type": "application/json" };
  const maxOutput = input.maxOutputTokens ?? 2000;

  switch (api) {
    case "anthropic-messages": {
      const url = base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`;
      const system = input.messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
      const messages = input.messages.filter((m) => m.role !== "system");
      return {
        url,
        init: {
          method: "POST",
          headers: { ...jsonHeaders, "x-api-key": input.apiKey, "anthropic-version": "2023-06-01" },
          body: JSON.stringify({ model: input.model, max_tokens: maxOutput, messages, ...(system ? { system } : {}) }),
        },
      };
    }
    case "google-generative-ai": {
      const modelId = encodeURIComponent(input.model.replace(/^models\//, ""));
      const system = input.messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
      const contents = input.messages
        .filter((m) => m.role !== "system")
        .map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
      return {
        url: `${base}/models/${modelId}:generateContent`,
        init: {
          method: "POST",
          headers: { ...jsonHeaders, "x-goog-api-key": input.apiKey },
          body: JSON.stringify({
            contents,
            generationConfig: { maxOutputTokens: maxOutput },
            ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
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
          body: JSON.stringify({ model: input.model, input: input.messages, max_output_tokens: maxOutput }),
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
          body: JSON.stringify({ model: input.model, messages: input.messages, max_tokens: maxOutput, stream: false }),
        },
      };
    }
  }
}

function extractText(api: string, data: any): string {
  switch (api) {
    case "anthropic-messages":
      return (data?.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("") || "";
    case "google-generative-ai":
      return (data?.candidates ?? []).map((c: any) => (c?.content?.parts ?? []).map((p: any) => p.text).join("")).join("") || "";
    case "openai-responses":
      // responses 的输出在 output[].content[].text
      return (data?.output ?? []).flatMap((o: any) => (o?.content ?? []).filter((c: any) => c.type === "output_text").map((c: any) => c.text)).join("") || data?.output_text || "";
    case "openai-completions":
    default:
      return data?.choices?.[0]?.message?.content ?? "";
  }
}

function extractUsage(api: string, data: any): { inputTokens: number; outputTokens: number } | null {
  switch (api) {
    case "anthropic-messages":
      return data?.usage ? { inputTokens: data.usage.input_tokens ?? 0, outputTokens: data.usage.output_tokens ?? 0 } : null;
    case "google-generative-ai":
      return data?.usageMetadata ? { inputTokens: data.usageMetadata.promptTokenCount ?? 0, outputTokens: data.usageMetadata.candidatesTokenCount ?? 0 } : null;
    case "openai-responses":
      return data?.usage ? { inputTokens: data.usage.input_tokens ?? 0, outputTokens: data.usage.output_tokens ?? 0 } : null;
    case "openai-completions":
    default:
      return data?.usage ? { inputTokens: data.usage.prompt_tokens ?? 0, outputTokens: data.usage.completion_tokens ?? 0 } : null;
  }
}

function extractErrorDetail(text: string): string {
  try {
    const data = JSON.parse(text) as { error?: { message?: string } | string; message?: string; detail?: string };
    const candidates = [
      typeof data.error === "string" ? data.error : data.error?.message,
      data.message,
      typeof data.detail === "string" ? data.detail : undefined,
    ];
    for (const c of candidates) {
      if (typeof c === "string" && c.trim()) return c.trim();
    }
  } catch { /* 非 JSON */ }
  return text.replace(/\s+/g, " ").trim();
}

function hintForStatus(status: number): string {
  if (status === 401 || status === 403) return "鉴权失败";
  if (status === 404) return "接口或模型不存在";
  if (status === 429) return "请求被限流或余额不足";
  if (status >= 500) return "模型服务异常";
  return "请求失败";
}

/** 发一次聊天补全请求；失败返回可读中文原因，不抛异常、不泄露 Key。 */
export async function chatCompletion(input: ChatCompletionInput): Promise<ChatCompletionResult> {
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  try {
    const { url, init } = buildRequest(input);
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      const detail = extractErrorDetail(text).slice(0, 300);
      return { ok: false, text: "", usage: null, error: `${hintForStatus(res.status)}（HTTP ${res.status}）${detail ? `：${detail}` : ""}`.slice(0, 400) };
    }
    let data: any;
    try { data = JSON.parse(text); } catch { return { ok: false, text: "", usage: null, error: "模型返回了无法解析的响应" }; }
    const api = resolveApi(input);
    const content = extractText(api, data).trim();
    if (!content) return { ok: false, text: "", usage: null, error: "模型返回了空内容，请重试" };
    return { ok: true, text: content, usage: extractUsage(api, data), error: null };
  } catch (err) {
    const e = err as Error & { cause?: { code?: string; message?: string } };
    const isTimeout = e.name === "TimeoutError" || e.name === "AbortError";
    const reason = isTimeout ? `连接超时（${Math.round(timeoutMs / 1000)} 秒）` : `无法连接：${e.cause?.code ?? e.cause?.message ?? e.message}`;
    return { ok: false, text: "", usage: null, error: reason.slice(0, 400) };
  }
}
