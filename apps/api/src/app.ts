import { toNodeHandler } from "better-auth/node";
import Fastify, { type FastifyInstance } from "fastify";
import multipart from "@fastify/multipart";
import { ZodError } from "zod";
import { LIMITS } from "@phalanx/shared";
import { auth } from "./auth";
import { env } from "./env";
import { HttpError, pgErrorCode } from "./lib/errors";
import { previewRoutes } from "./routes/preview";
import { runEventBus } from "./lib/run-event-bus";
import { registerRoutes } from "./routes";

/**
 * 构建 Fastify 应用但不监听端口。
 * index.ts 负责 listen；测试用 app.inject() 在进程内发真实请求（apps/api/test/*.test.ts）。
 * 2026-12-21 的线上事故（runs 列表 500，sql 模板列引用错误）就是因为路由层
 * 没有任何测试，一个 SQL 语法错误穿过 CI 直接上线。
 */
export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: env.NODE_ENV === "development" ? "debug" : "info" },
    trustProxy: true,
    // 预览换证 grant 是签名 payload，约 230 字符；默认 maxParamLength=100 会 414
    maxParamLength: 512,
  });

  await app.register(multipart, {
    limits: { fileSize: LIMITS.maxUploadBytes, files: 1 },
  });

  // better-auth 需要未解析的原始请求流：独立作用域里关闭 body 解析后转交
  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", (_req, payload, done) => done(null, payload));
    scope.route({
      method: ["GET", "POST"],
      url: "/api/auth/*",
      handler: (req, reply) => {
        reply.hijack();
        return toNodeHandler(auth)(req.raw, reply.raw);
      },
    });
  });

  app.get("/api/health", async () => ({ ok: true }));

  app.setErrorHandler((err: unknown, req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.status).send({ error: err.code, message: err.message });
    }
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: "invalid_request",
        message: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      });
    }
    const e = err as { code?: string; statusCode?: number; message?: string };
    if (pgErrorCode(err) === "23505") {
      return reply.code(409).send({ error: "conflict", message: "资源冲突，请刷新后重试" });
    }
    if (typeof e.statusCode === "number" && e.statusCode >= 400 && e.statusCode < 500) {
      return reply.code(e.statusCode).send({ error: "bad_request", message: e.message ?? "请求无效" });
    }
    req.log.error({ err }, "unhandled error");
    return reply.code(500).send({ error: "internal_error", message: "服务器内部错误" });
  });

  await app.register(registerRoutes, { prefix: "/api" });
  // /s/<token> 与 /access/<grant> 由预览域的 Caddy 直接反代到这里；
  // /api/preview/auth 是 forward_auth 子请求。它们不能挂进 app 域的 SPA。
  await app.register(previewRoutes);
  app.addHook("onClose", async () => {
    await runEventBus.close();
  });
  return app;
}
