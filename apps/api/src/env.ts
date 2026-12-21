import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("production"),
  PORT: z.coerce.number().default(3000),
  APP_BASE_URL: z.url(),
  DATABASE_URL: z.string().min(1),
  DATA_DIR: z.string().default("/srv/code-phalanx/data"),
  BETTER_AUTH_SECRET: z.string().min(32),
  CREDENTIALS_ENC_KEY: z.string().regex(/^[0-9a-f]{64}$/),
  ALLOWED_PROVIDERS: z
    .string()
    .default("anthropic,openai,google,deepseek,openrouter,custom"),
  ALLOW_CUSTOM_BASE_URL: z.string().default("true"),
});

export const env = schema.parse(process.env);

export const allowedProviders = new Set(
  env.ALLOWED_PROVIDERS.split(",")
    .map((s) => s.trim())
    .filter(Boolean),
);

export const allowCustomBaseUrl = env.ALLOW_CUSTOM_BASE_URL === "true";
