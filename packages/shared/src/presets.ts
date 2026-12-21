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
