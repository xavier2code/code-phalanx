export type ApiKind =
  | "anthropic-messages"
  | "openai-responses"
  | "openai-completions"
  | "google-generative-ai";

export interface ProviderPreset {
  id: string;
  name: string;
  api: ApiKind;
  needsBaseUrl: boolean;
  suggestedModels: string[];
  /** 与 pi 内置目录一致的完整回退模型列表；在线获取失败时使用 */
  catalogModels?: string[];
  keyHint: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "anthropic",
    name: "Anthropic",
    api: "anthropic-messages",
    needsBaseUrl: false,
    suggestedModels: ["claude-sonnet-4-5"],
    keyHint: "sk-ant-...",
  },
  {
    id: "openai",
    name: "OpenAI",
    api: "openai-responses",
    needsBaseUrl: false,
    suggestedModels: ["gpt-5"],
    keyHint: "sk-...",
  },
  {
    id: "google",
    name: "Google Gemini",
    api: "google-generative-ai",
    needsBaseUrl: false,
    suggestedModels: ["gemini-2.5-pro"],
    keyHint: "AIza...",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    api: "openai-completions",
    needsBaseUrl: false,
    suggestedModels: ["deepseek-chat", "deepseek-reasoner"],
    keyHint: "sk-...",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    api: "openai-completions",
    needsBaseUrl: false,
    suggestedModels: [],
    keyHint: "sk-or-...",
  },
  {
    id: "zai-coding-cn",
    name: "智谱 Z.AI（国内）",
    api: "openai-completions",
    needsBaseUrl: false,
    suggestedModels: ["glm-5.4", "glm-5.3", "glm-5.3-flash"],
    catalogModels: ["glm-5.4", "glm-5.3", "glm-5.3-flash"],
    keyHint: "智谱开放平台 API Key",
  },
  {
    id: "minimax-cn",
    name: "MiniMax（国内）",
    api: "anthropic-messages",
    needsBaseUrl: false,
    suggestedModels: ["MiniMax-M3", "MiniMax-M2.7", "MiniMax-M3.1-Flash", "MiniMax-M4"],
    catalogModels: ["MiniMax-M4", "MiniMax-M3", "MiniMax-M3.1-Flash", "MiniMax-M2.7", "MiniMax-M2.7-highspeed"],
    keyHint: "MiniMax API Key",
  },
  {
    id: "moonshotai-cn",
    name: "Kimi（Moonshot 国内）",
    api: "openai-completions",
    needsBaseUrl: false,
    suggestedModels: ["kimi-k2.7-code", "kimi-k2.6", "kimi-k3", "kimi-k3.1-pro"],
    catalogModels: ["kimi-k3.1-pro", "kimi-k3.1-pro-highspeed", "kimi-k3", "kimi-k2.7-code", "kimi-k2.7-code-highspeed", "kimi-k2.6"],
    keyHint: "sk-...",
  },
  {
    id: "qwen-token-plan-cn",
    name: "Qwen Token Plan（国内）",
    api: "openai-completions",
    needsBaseUrl: false,
    suggestedModels: ["qwen3.7-plus", "qwen3.8-max", "qwen3.6-flash"],
    catalogModels: ["qwen4-max", "qwen3.8-max", "qwen3.8-flash", "qwen3.7-max", "qwen3.7-plus", "qwen3.6-plus", "qwen3.6-flash"],
    keyHint: "Qwen Token Plan API Key",
  },
  {
    id: "custom",
    name: "自定义 OpenAI 兼容端点",
    api: "openai-completions",
    needsBaseUrl: true,
    suggestedModels: [],
    keyHint: "",
  },
];

export const CUSTOM_API_KINDS: ApiKind[] = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
];

export function getPreset(id: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((p) => p.id === id);
}
