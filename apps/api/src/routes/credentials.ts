import { and, desc, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  CUSTOM_API_KINDS,
  PROVIDER_PRESETS,
  THINKING_LEVELS,
  getPreset,
} from "@phalanx/shared";
// crypto 依赖 node:crypto，只能走深路径；桶文件 @phalanx/shared 被浏览器端引用，必须保持浏览器安全
import { decryptSecret, encryptSecret } from "@phalanx/shared/crypto";
import { providerCredentials } from "@phalanx/db/schema";
import { requireUser } from "../auth";
import { db } from "../db";
import { allowCustomBaseUrl, allowedProviders, env } from "../env";
import { HttpError } from "../lib/errors";
import { listProviderModels } from "../lib/provider-models";
import { testProviderConnection } from "../lib/provider-test";

const createBody = z.object({
  provider: z.string().min(1),
  label: z.string().trim().max(40).optional(),
  baseUrl: z.url().optional(),
  apiKind: z.enum(CUSTOM_API_KINDS as [string, ...string[]]).optional(),
  apiKey: z.string().trim().min(8).max(400),
  defaultModel: z.string().trim().max(120).optional(),
  thinkingLevel: z.enum(THINKING_LEVELS as unknown as [string, ...string[]]).optional(),
  makeDefault: z.boolean().optional(),
});

const publicColumns = {
  id: providerCredentials.id,
  provider: providerCredentials.provider,
  label: providerCredentials.label,
  baseUrl: providerCredentials.baseUrl,
  apiKind: providerCredentials.apiKind,
  keyLast4: providerCredentials.keyLast4,
  defaultModel: providerCredentials.defaultModel,
  thinkingLevel: providerCredentials.thinkingLevel,
  isDefault: providerCredentials.isDefault,
  lastTestStatus: providerCredentials.lastTestStatus,
  lastTestError: providerCredentials.lastTestError,
  lastTestedAt: providerCredentials.lastTestedAt,
  createdAt: providerCredentials.createdAt,
  updatedAt: providerCredentials.updatedAt,
};

export async function credentialRoutes(app: FastifyInstance) {
  app.get("/settings/providers", async () => {
    return {
      providers: PROVIDER_PRESETS.filter((p) => allowedProviders.has(p.id)),
      allowCustomBaseUrl,
    };
  });

  app.get("/settings/credentials", async (req) => {
    const user = await requireUser(req);
    const rows = await db
      .select(publicColumns)
      .from(providerCredentials)
      .where(eq(providerCredentials.userId, user.id))
      .orderBy(desc(providerCredentials.createdAt));
    return { credentials: rows };
  });

  app.post("/settings/models", async (req) => {
    const user = await requireUser(req);
    const body = z
      .object({
        credentialId: z.uuid().optional(),
        provider: z.string().min(1).optional(),
        baseUrl: z.url().optional(),
        apiKind: z.enum(CUSTOM_API_KINDS as [string, ...string[]]).optional(),
        apiKey: z.string().trim().min(8).max(400).optional(),
      })
      .parse(req.body);

    let input: { provider: string; baseUrl: string | null; apiKind: string | null; apiKey: string };
    if (body.credentialId) {
      const [cred] = await db
        .select()
        .from(providerCredentials)
        .where(
          and(
            eq(providerCredentials.id, body.credentialId),
            eq(providerCredentials.userId, user.id),
          ),
        );
      if (!cred) throw new HttpError(404, "credential_not_found", "模型 Key 不存在");
      input = {
        provider: cred.provider,
        baseUrl: cred.baseUrl,
        apiKind: cred.apiKind,
        apiKey: decryptSecret(cred.apiKeyEnc, env.CREDENTIALS_ENC_KEY),
      };
    } else {
      if (!body.provider || !body.apiKey) {
        throw new HttpError(400, "missing_credential", "请先选择供应商并填写 API Key");
      }
      input = {
        provider: body.provider,
        baseUrl: body.baseUrl ?? null,
        apiKind: body.apiKind ?? null,
        apiKey: body.apiKey,
      };
    }
    if (!allowedProviders.has(input.provider)) {
      throw new HttpError(400, "provider_not_allowed", "平台未开放该模型供应商");
    }
    return listProviderModels(input);
  });

  app.post("/settings/credentials", async (req, reply) => {
    const user = await requireUser(req);
    const body = createBody.parse(req.body);

    if (!allowedProviders.has(body.provider)) {
      throw new HttpError(400, "provider_not_allowed", "平台未开放该模型供应商");
    }
    if (body.provider === "custom" && (!allowCustomBaseUrl || !body.baseUrl)) {
      throw new HttpError(400, "base_url_required", "自定义供应商必须填写 Base URL");
    }

    const created = await db.transaction(async (tx) => {
      const existing = await tx
        .select({ id: providerCredentials.id, isDefault: providerCredentials.isDefault })
        .from(providerCredentials)
        .where(eq(providerCredentials.userId, user.id));
      const isDefault = body.makeDefault === true || existing.length === 0;

      if (isDefault) {
        await tx
          .update(providerCredentials)
          .set({ isDefault: false, updatedAt: new Date() })
          .where(eq(providerCredentials.userId, user.id));
      }

      const [row] = await tx
        .insert(providerCredentials)
        .values({
          userId: user.id,
          provider: body.provider,
          label: body.label ?? "",
          baseUrl: body.baseUrl ?? null,
          apiKind: body.provider === "custom" ? (body.apiKind ?? "openai-completions") : null,
          apiKeyEnc: encryptSecret(body.apiKey, env.CREDENTIALS_ENC_KEY),
          keyLast4: body.apiKey.slice(-4),
          defaultModel: body.defaultModel ?? null,
          thinkingLevel: body.thinkingLevel ?? null,
          isDefault,
        })
        .returning(publicColumns);
      return row;
    });

    reply.code(201);
    return { credential: created };
  });

  app.delete("/settings/credentials/:id", async (req) => {
    const user = await requireUser(req);
    const id = z.uuid().parse((req.params as { id: string }).id);

    await db.transaction(async (tx) => {
      const [removed] = await tx
        .delete(providerCredentials)
        .where(sql`${providerCredentials.id} = ${id} AND ${providerCredentials.userId} = ${user.id}`)
        .returning({ isDefault: providerCredentials.isDefault });
      if (!removed) throw new HttpError(404, "credential_not_found", "模型 Key 不存在");

      if (removed.isDefault) {
        const [next] = await tx
          .select({ id: providerCredentials.id })
          .from(providerCredentials)
          .where(eq(providerCredentials.userId, user.id))
          .orderBy(desc(providerCredentials.createdAt))
          .limit(1);
        if (next) {
          await tx
            .update(providerCredentials)
            .set({ isDefault: true, updatedAt: new Date() })
            .where(eq(providerCredentials.id, next.id));
        }
      }
    });
    return { ok: true };
  });

  app.post("/settings/credentials/:id/default", async (req) => {
    const user = await requireUser(req);
    const id = z.uuid().parse((req.params as { id: string }).id);

    await db.transaction(async (tx) => {
      // 锁住该用户的全部 Key，避免并发切换默认撞部分唯一索引
      const rows = await tx
        .select({ id: providerCredentials.id })
        .from(providerCredentials)
        .where(eq(providerCredentials.userId, user.id))
        .for("update");
      if (!rows.some((row) => row.id === id)) {
        throw new HttpError(404, "credential_not_found", "模型 Key 不存在");
      }

      await tx
        .update(providerCredentials)
        .set({ isDefault: false, updatedAt: new Date() })
        .where(and(eq(providerCredentials.userId, user.id), eq(providerCredentials.isDefault, true)));
      await tx
        .update(providerCredentials)
        .set({ isDefault: true, updatedAt: new Date() })
        .where(and(eq(providerCredentials.userId, user.id), eq(providerCredentials.id, id)));
    });
    return { ok: true };
  });

  app.post("/settings/credentials/:id/test", async (req) => {
    const user = await requireUser(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const body = z.object({ model: z.string().trim().min(1).max(120).optional() }).parse(req.body ?? {});

    const [credential] = await db
      .select()
      .from(providerCredentials)
      .where(and(eq(providerCredentials.id, id), eq(providerCredentials.userId, user.id)));
    if (!credential) throw new HttpError(404, "credential_not_found", "模型 Key 不存在");

    const model =
      body.model ??
      credential.defaultModel ??
      getPreset(credential.provider)?.suggestedModels[0] ??
      null;
    if (!model) {
      throw new HttpError(400, "no_default_model", "请先为这个 Key 指定默认模型再测试");
    }

    const result = await testProviderConnection({
      provider: credential.provider,
      baseUrl: credential.baseUrl,
      apiKind: credential.apiKind,
      apiKey: decryptSecret(credential.apiKeyEnc, env.CREDENTIALS_ENC_KEY),
      model,
    });

    const now = new Date();
    const [updated] = await db
      .update(providerCredentials)
      .set({
        lastTestStatus: result.ok ? "ok" : "failed",
        lastTestError: result.error,
        lastTestedAt: now,
        updatedAt: now,
      })
      .where(eq(providerCredentials.id, credential.id))
      .returning(publicColumns);

    return {
      ok: result.ok,
      error: result.error,
      latencyMs: result.latencyMs,
      model,
      credential: updated,
    };
  });
}
