/** 提示词优化：个人中心开关（按人、按人自己的 Key）+ 创作区一键优化。
 * 开关与 Key 都按用户隔离（AGENTS.md 规则 20）；Key 在内存中解密即用即弃，与连通性测试同一安全等级。
 * 原文与结果都落库（产品已确认），先过 DLP，含高危密钥的请求直接 400 不落库。
 */
import { and, eq, gte } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { buildOptimizeSystemPrompt, buildOptimizeUserPrompt, cleanOptimizedPrompt, LIMITS, PROMPT_OPTIMIZE_MAX_INPUT_CHARS, PROMPT_OPTIMIZE_MAX_OUTPUT_CHARS } from "@phalanx/shared";
import { promptOptimizations, providerCredentials, users } from "@phalanx/db/schema";
import { requireUser } from "../auth";
import { db } from "../db";
import { env } from "../env";
import { decryptSecret } from "@phalanx/shared/crypto";
import { chatCompletion } from "../lib/chat-completion";
import { HttpError } from "../lib/errors";
import { dlpScan } from "../../../../runner/resources/extensions/dlp-rules";

/** 每人每日上限（北京时间自然日，与用量统计同一口径） */
const DAILY_LIMIT = LIMITS.maxPromptOptimizePerDay;

export async function promptOptimizeRoutes(app: FastifyInstance) {
  app.get("/settings/prompt-optimize", async (req) => {
    const user = await requireUser(req);
    const [row] = await db.select({ enabled: users.promptOptimizeEnabled }).from(users).where(eq(users.id, user.id));
    return { enabled: row?.enabled ?? false, dailyLimit: DAILY_LIMIT };
  });

  app.patch("/settings/prompt-optimize", async (req) => {
    const user = await requireUser(req);
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    const [row] = await db.update(users).set({ promptOptimizeEnabled: enabled, updatedAt: new Date() })
      .where(eq(users.id, user.id)).returning({ enabled: users.promptOptimizeEnabled });
    return { enabled: row!.enabled };
  });

  app.post("/settings/prompt-optimize", async (req) => {
    const user = await requireUser(req);
    const body = z.object({
      prompt: z.string().trim().min(1, "提示词不能为空").max(PROMPT_OPTIMIZE_MAX_INPUT_CHARS, `提示词不能超过 ${PROMPT_OPTIMIZE_MAX_INPUT_CHARS} 字`),
      projectId: z.uuid().optional(),
      context: z.string().trim().max(200).optional(),
    }).parse(req.body ?? {});

    // 开关：按人
    const [u] = await db.select({ enabled: users.promptOptimizeEnabled }).from(users).where(eq(users.id, user.id));
    if (!u?.enabled) throw new HttpError(409, "prompt_optimize_disabled", "提示词优化已关闭，请在个人中心 → 模型与 Key 中开启");

    // DLP：与「提示词含高危密钥 → 400」同一规则
    const hits = dlpScan(body.prompt, "high");
    if (hits.length > 0) {
      throw new HttpError(400, "prompt_contains_secret", `提示词中疑似包含密钥（${hits.map((h) => h.label).join("、")}），请移除后再试`);
    }

    // 每日限流（北京时间自然日）
    const dayStart = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Shanghai" }));
    dayStart.setHours(0, 0, 0, 0);
    const [countRow] = await db.select({ count: promptOptimizations.id }).from(promptOptimizations)
      .where(and(eq(promptOptimizations.userId, user.id), gte(promptOptimizations.createdAt, dayStart)));
    const used = Array.isArray(countRow) ? countRow.length : 0;
    if (used >= DAILY_LIMIT) {
      throw new HttpError(429, "prompt_optimize_limit", `今日已优化 ${used} 次，达到每日上限 ${DAILY_LIMIT} 次，明天再来`);
    }

    // 用发起人自己的默认 Key
    const credential = (await db.select().from(providerCredentials).where(eq(providerCredentials.userId, user.id)))
      .find((c) => c.isDefault) ?? null;
    if (!credential) throw new HttpError(400, "no_default_credential", "请先在个人中心配置一个默认模型 Key");
    if (!credential.defaultModel) throw new HttpError(400, "no_default_model", "请为这个 Key 指定默认模型");

    const result = await chatCompletion({
      provider: credential.provider,
      baseUrl: credential.baseUrl,
      apiKind: credential.apiKind,
      apiKey: decryptSecret(credential.apiKeyEnc, env.CREDENTIALS_ENC_KEY),
      model: credential.defaultModel,
      messages: [
        { role: "system", content: buildOptimizeSystemPrompt() },
        { role: "user", content: buildOptimizeUserPrompt({ prompt: body.prompt, context: body.context }) },
      ],
      maxOutputTokens: Math.ceil(PROMPT_OPTIMIZE_MAX_OUTPUT_CHARS / 1.5),
    });
    if (!result.ok) throw new HttpError(502, "optimize_failed", `优化失败：${result.error}`);

    const optimized = cleanOptimizedPrompt(result.text);
    if (optimized.length > PROMPT_OPTIMIZE_MAX_OUTPUT_CHARS) {
      throw new HttpError(502, "optimize_failed", "优化结果超出长度限制，请重试");
    }

    // 原文与结果都落库（产品已确认）；自定义端点 cost=0（规则 7）
    const [record] = await db.insert(promptOptimizations).values({
      userId: user.id,
      projectId: body.projectId ?? null,
      sourcePrompt: body.prompt,
      optimizedPrompt: optimized,
      model: credential.defaultModel,
      inputTokens: result.usage?.inputTokens ?? 0,
      outputTokens: result.usage?.outputTokens ?? 0,
      costUsd: "0",
    }).returning({ id: promptOptimizations.id });

    return { id: record!.id, optimized, remainingToday: Math.max(0, DAILY_LIMIT - used - 1), dailyLimit: DAILY_LIMIT };
  });
}
