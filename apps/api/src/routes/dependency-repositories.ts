import { dependencyRepositories, dependencyRepositoryCredentials, dependencyRepositoryTests } from "@phalanx/db/schema";
import { validateDependencyRuleUrl } from "@phalanx/shared";
import { encryptSecret } from "@phalanx/shared/crypto";
import { desc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAdmin } from "../auth";
import { db } from "../db";
import { env } from "../env";
import { HttpError } from "../lib/errors";

const repositoryBody = z.object({
  ecosystem: z.enum(["npm", "maven", "gradle", "go"]),
  name: z.string().trim().min(1).max(100),
  url: z.string().trim().url(),
  repositoryKind: z.enum(["remote", "internal_private"]),
  trustMode: z.enum(["allow_all", "namespace_only"]).default("namespace_only"),
  namespaceRules: z.array(z.string().trim().min(1).max(255)).max(50).default([]),
  artifactHosts: z.array(z.string().trim().min(1).max(255)).max(50).default([]),
  networkCidrs: z.array(z.string().trim().min(1).max(64)).max(50).default([]),
  allowSnapshots: z.boolean().default(false),
  note: z.string().trim().max(500).optional(),
});
const repositoryPatchBody = z.object({
  ecosystem: z.enum(["npm", "maven", "gradle", "go"]).optional(),
  name: z.string().trim().min(1).max(100).optional(),
  url: z.string().trim().url().optional(),
  repositoryKind: z.enum(["remote", "internal_private"]).optional(),
  trustMode: z.enum(["allow_all", "namespace_only"]).optional(),
  namespaceRules: z.array(z.string().trim().min(1).max(255)).max(50).optional(),
  artifactHosts: z.array(z.string().trim().min(1).max(255)).max(50).optional(),
  networkCidrs: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
  allowSnapshots: z.boolean().optional(),
  note: z.string().trim().max(500).optional(),
  enabled: z.boolean().optional(),
});
const credentialBody = z.object({
  authType: z.enum(["basic", "bearer"]),
  username: z.string().trim().max(255).optional(),
  secret: z.string().trim().min(1).max(2000),
  caBundle: z
    .string()
    .max(128 * 1024)
    .optional(),
});

function validateRepositoryPolicy(body: {
  repositoryKind: string;
  trustMode: string;
  namespaceRules: string[];
  networkCidrs: string[];
}) {
  if (body.trustMode === "namespace_only" && body.namespaceRules.length === 0)
    throw new HttpError(400, "namespace_required", "限定命名空间模式至少需要一个 Namespace 规则");
  if (body.repositoryKind === "internal_private" && body.networkCidrs.length === 0)
    throw new HttpError(400, "private_network_required", "内部私有仓库必须显式配置允许的内网 CIDR");
}

function normalizeRuleUrl(ecosystem: string, value: string): string {
  try {
    return validateDependencyRuleUrl(ecosystem, value);
  } catch (error) {
    throw new HttpError(400, "invalid_dependency_rule", (error as Error).message);
  }
}

export async function dependencyRepositoryRoutes(app: FastifyInstance) {
  app.get("/admin/dependency-repositories", async (req) => {
    await requireAdmin(req);
    const rows = await db
      .select({ repository: dependencyRepositories, credential: dependencyRepositoryCredentials })
      .from(dependencyRepositories)
      .leftJoin(
        dependencyRepositoryCredentials,
        eq(dependencyRepositories.id, dependencyRepositoryCredentials.repositoryId),
      )
      .orderBy(desc(dependencyRepositories.updatedAt));
    return {
      repositories: rows.map(({ repository, credential }) => ({
        ...repository,
        credential: credential
          ? {
              authType: credential.authType,
              username: credential.username,
              hasCaBundle: Boolean(credential.caBundleEnc),
            }
          : null,
      })),
    };
  });

  app.post("/admin/dependency-repositories", async (req, reply) => {
    const user = await requireAdmin(req);
    const body = repositoryBody.parse(req.body);
    validateRepositoryPolicy(body);
    const url = normalizeRuleUrl(body.ecosystem, body.url);
    const [repository] = await db
      .insert(dependencyRepositories)
      .values({ ...body, url, note: body.note || null, createdBy: user.id })
      .returning()
      .catch((error: unknown) => {
        if ((error as { code?: string }).code === "23505")
          throw new HttpError(409, "dependency_rule_exists", "该生态的白名单 URL 已存在");
        throw error;
      });
    reply.code(201);
    return { repository };
  });

  app.patch("/admin/dependency-repositories/:id", async (req) => {
    await requireAdmin(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const body = repositoryPatchBody.parse(req.body);
    const [existing] = await db.select().from(dependencyRepositories).where(eq(dependencyRepositories.id, id));
    if (!existing) throw new HttpError(404, "dependency_repository_not_found", "白名单规则不存在");
    const merged = {
      ...existing,
      ...body,
      namespaceRules: body.namespaceRules ?? existing.namespaceRules,
      artifactHosts: body.artifactHosts ?? existing.artifactHosts,
      networkCidrs: body.networkCidrs ?? existing.networkCidrs,
    };
    validateRepositoryPolicy(merged);
    const url =
      body.url && body.url !== existing.url
        ? normalizeRuleUrl(body.ecosystem ?? existing.ecosystem, body.url)
        : existing.url;
    const [repository] = await db
      .update(dependencyRepositories)
      .set({
        ...body,
        ...(body.note !== undefined ? { note: body.note || null } : {}),
        url,
        updatedAt: new Date(),
      })
      .where(eq(dependencyRepositories.id, id))
      .returning()
      .catch((error: unknown) => {
        if ((error as { code?: string }).code === "23505")
          throw new HttpError(409, "dependency_rule_exists", "该生态的白名单 URL 已存在");
        throw error;
      });
    return { repository };
  });

  app.delete("/admin/dependency-repositories/:id", async (req) => {
    await requireAdmin(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const [repository] = await db
      .delete(dependencyRepositories)
      .where(eq(dependencyRepositories.id, id))
      .returning({ id: dependencyRepositories.id });
    if (!repository) throw new HttpError(404, "dependency_repository_not_found", "白名单规则不存在");
    return { ok: true };
  });

  app.put("/admin/dependency-repositories/:id/credentials", async (req) => {
    const user = await requireAdmin(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const body = credentialBody.parse(req.body);
    const [repository] = await db
      .select({ id: dependencyRepositories.id })
      .from(dependencyRepositories)
      .where(eq(dependencyRepositories.id, id));
    if (!repository) throw new HttpError(404, "dependency_repository_not_found", "白名单规则不存在");
    const values = {
      authType: body.authType,
      username: body.username || null,
      secretEnc: encryptSecret(body.secret, env.CREDENTIALS_ENC_KEY),
      caBundleEnc: body.caBundle ? encryptSecret(body.caBundle, env.CREDENTIALS_ENC_KEY) : null,
      updatedBy: user.id,
      updatedAt: new Date(),
    };
    const [credential] = await db
      .insert(dependencyRepositoryCredentials)
      .values({ repositoryId: id, ...values })
      .onConflictDoUpdate({ target: dependencyRepositoryCredentials.repositoryId, set: values })
      .returning();
    return {
      credential: {
        authType: credential.authType,
        username: credential.username,
        hasCaBundle: Boolean(credential.caBundleEnc),
      },
    };
  });

  app.delete("/admin/dependency-repositories/:id/credentials", async (req) => {
    await requireAdmin(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    await db.delete(dependencyRepositoryCredentials).where(eq(dependencyRepositoryCredentials.repositoryId, id));
    return { ok: true };
  });

  app.post("/admin/dependency-repositories/:id/test", async (req, reply) => {
    const user = await requireAdmin(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const [repository] = await db
      .select({ id: dependencyRepositories.id })
      .from(dependencyRepositories)
      .where(eq(dependencyRepositories.id, id));
    if (!repository) throw new HttpError(404, "dependency_repository_not_found", "白名单规则不存在");
    const [test] = await db
      .insert(dependencyRepositoryTests)
      .values({ repositoryId: id, requestedBy: user.id })
      .returning()
      .catch((error: unknown) => {
        if ((error as { code?: string }).code === "23505")
          throw new HttpError(409, "repository_test_active", "该规则已有测试正在进行");
        throw error;
      });
    reply.code(202);
    return { test };
  });

  app.get("/admin/dependency-repository-tests/:id", async (req) => {
    await requireAdmin(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const [test] = await db.select().from(dependencyRepositoryTests).where(eq(dependencyRepositoryTests.id, id));
    if (!test) throw new HttpError(404, "repository_test_not_found", "测试任务不存在");
    return { test };
  });
}
