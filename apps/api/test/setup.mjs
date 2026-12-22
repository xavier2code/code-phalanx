/**
 * 测试环境预加载：在任何业务模块（env.ts 在加载时就 parse process.env）之前设好变量。
 * 用法：node --import ./test/setup.mjs --import tsx --test test/*.test.ts
 *
 * DATABASE_URL 默认指向本地 5433 的测试库；CI 由 workflow 通过 services 提供。
 * 变量缺失时 env.ts 会直接抛 ZodError，这里不兜底——配置错就该在第一步失败。
 */
const url = new URL(process.env.TEST_DATABASE_URL ?? "postgres://phalanx:phalanx@127.0.0.1:5433/phalanx_test");
// CI 的 postgres service 镜像默认用户是 postgres；本地随意
process.env.DATABASE_URL ??= url.toString();
process.env.NODE_ENV ??= "test";
process.env.APP_BASE_URL ??= "http://localhost:3000";
process.env.PREVIEW_BASE_URL ??= "https://preview.test";
// 固定值：仅测试用，不是任何真实密钥
process.env.BETTER_AUTH_SECRET ??= "test-secret-test-secret-test-secret-test-secret";
process.env.CREDENTIALS_ENC_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
process.env.DATA_DIR ??= "/tmp/phalanx-api-test";
process.env.ALLOWED_PROVIDERS ??= "anthropic,openai,minimax-cn,zai-coding-cn,custom";
process.env.ALLOW_CUSTOM_BASE_URL ??= "true";
process.env.LOG_LEVEL ??= "silent";
