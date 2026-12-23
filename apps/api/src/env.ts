import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("production"),
  PORT: z.coerce.number().default(3000),
  APP_BASE_URL: z.url(),
  // 预览域必须独立；平台 cookie 不共享到该域，访问凭证由 /access 换发
  PREVIEW_BASE_URL: z.url().default("https://preview.xavier2book.site"),
  DATABASE_URL: z.string().min(1),
  DATA_DIR: z.string().default("/srv/code-phalanx/data"),
  BETTER_AUTH_SECRET: z.string().min(32),
  CREDENTIALS_ENC_KEY: z.string().regex(/^[0-9a-f]{64}$/),
  ALLOWED_PROVIDERS: z
    .string()
    .default("anthropic,openai,google,deepseek,openrouter,custom"),
  ALLOW_CUSTOM_BASE_URL: z.string().default("true"),
  // 仅作并发设置的初始默认（管理员从未在管理页改过时生效）；实际值以 platform_settings 为准
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(1),
  // 仅作平台设置的回退默认值；两项限制在 platform_settings 里默认关闭
  RUN_TIMEOUT_SEC: z.coerce.number().int().min(60).max(86400).default(900),
  RUN_MAX_TOKENS: z.coerce.number().int().min(1000).max(1_000_000_000).default(3_000_000),
});

export const env = schema.parse(process.env);

export const allowedProviders = new Set(
  env.ALLOWED_PROVIDERS.split(",")
    .map((s) => s.trim())
    .filter(Boolean),
);

export const allowCustomBaseUrl = env.ALLOW_CUSTOM_BASE_URL === "true";
