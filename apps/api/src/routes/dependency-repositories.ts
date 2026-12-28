import { and, desc, eq, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ACTIVE_RUN_STATUSES, normalizeDependencyRepositoryUrl } from "@phalanx/shared";
import { encryptSecret } from "@phalanx/shared/crypto";
import {
  dependencyRepositories,
  dependencyRepositoryCredentials,
  dependencyRepositoryTests,
  projectDependencyRepositories,
  runs,
} from "@phalanx/db/schema";
import { requireAdmin, requireUser } from "../auth";
import { db } from "../db";
import { env } from "../env";
import { loadEditableProject, loadVisibleProject } from "../lib/access";
import { HttpError } from "../lib/errors";

const repositoryBody = z.object({
  ecosystem: z.enum(["npm", "maven", "gradle", "go"]),
  name: z.string().trim().min(1).max(100),
  baseUrl: z.string().trim().url(),
  repositoryKind: z.enum(["public", "private", "curated-proxy", "mirror", "plugin", "checksum", "toolchain"]).default("public"),
  trustMode: z.enum(["source_only", "allow_all", "namespace_only"]).default("source_only"),
  namespaceRules: z.array(z.string().trim().min(1).max(255)).max(50).default([]),
  artifactHosts: z.array(z.string().trim().min(1).max(255)).max(50).default([]),
  networkCidrs: z.array(z.string().trim().min(1).max(64)).max(50).default([]),
  allowSnapshots: z.boolean().default(false),
  note: z.string().trim().max(500).optional(),
});
const repositoryPatchBody = repositoryBody.partial().extend({ enabled: z.boolean().optional() });
const credentialBody = z.object({
  authType: z.enum(["basic", "bearer"]),
  username: z.string().trim().max(255).optional(),
  secret: z.string().trim().min(1).max(2000),
  caBundle: z.string().max(128 * 1024).optional(),
});
const bindingBody = z.object({ repositoryIds: z.array(z.uuid()).max(50) });

function validateRepositoryPolicy(body: { repositoryKind: string; trustMode: string; namespaceRules: string[]; networkCidrs: string[] }) {
  if (body.repositoryKind === "public" && body.trustMode !== "source_only") throw new HttpError(400, "public_repository_strict", "公开仓库只能使用 source_only 严格模式");
  if (body.trustMode === "namespace_only" && body.namespaceRules.length === 0) throw new HttpError(400, "namespace_required", "namespace_only 至少需要一个 namespace 规则");
  if (body.repositoryKind === "private" && body.networkCidrs.length === 0) throw new HttpError(400, "private_network_required", "私有仓库必须显式配置允许的内网 CIDR");
}

export async function dependencyRepositoryRoutes(app: FastifyInstance) {
  app.get("/admin/dependency-repositories", async (req) => {
    await requireAdmin(req);
    const rows = await db.select({ repository: dependencyRepositories, credential: dependencyRepositoryCredentials })
      .from(dependencyRepositories).leftJoin(dependencyRepositoryCredentials, eq(dependencyRepositories.id, dependencyRepositoryCredentials.repositoryId))
      .orderBy(desc(dependencyRepositories.updatedAt));
    return { repositories: rows.map(({ repository, credential }) => ({ ...repository, credential: credential ? { authType: credential.authType, username: credential.username, hasCaBundle: Boolean(credential.caBundleEnc) } : null })) };
  });

  app.post("/admin/dependency-repositories", async (req, reply) => {
    const user = await requireAdmin(req);
    const body = repositoryBody.parse(req.body);
    validateRepositoryPolicy(body);
    const baseUrl = normalizeDependencyRepositoryUrl(body.baseUrl);
    const [repository] = await db.insert(dependencyRepositories).values({ ...body, baseUrl, note: body.note || null, createdBy: user.id }).returning();
    reply.code(201);
    return { repository };
  });

  app.patch("/admin/dependency-repositories/:id", async (req) => {
    await requireAdmin(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const body = repositoryPatchBody.parse(req.body);
    const [existing] = await db.select().from(dependencyRepositories).where(eq(dependencyRepositories.id, id));
    if (!existing) throw new HttpError(404, "dependency_repository_not_found", "依赖仓库不存在");
    const merged = { ...existing, ...body, namespaceRules: body.namespaceRules ?? existing.namespaceRules, artifactHosts: body.artifactHosts ?? existing.artifactHosts, networkCidrs: body.networkCidrs ?? existing.networkCidrs };
    validateRepositoryPolicy(merged);
    const baseUrl = body.baseUrl ? normalizeDependencyRepositoryUrl(body.baseUrl) : existing.baseUrl;
    const [repository] = await db.update(dependencyRepositories).set({ ...body, baseUrl, updatedAt: new Date() }).where(eq(dependencyRepositories.id, id)).returning();
    return { repository };
  });

  app.delete("/admin/dependency-repositories/:id", async (req) => {
    await requireAdmin(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const [repository] = await db.delete(dependencyRepositories).where(eq(dependencyRepositories.id, id)).returning({ id: dependencyRepositories.id });
    if (!repository) throw new HttpError(404, "dependency_repository_not_found", "依赖仓库不存在");
    return { ok: true };
  });

  app.put("/admin/dependency-repositories/:id/credentials", async (req) => {
    const user = await requireAdmin(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const body = credentialBody.parse(req.body);
    const [repository] = await db.select({ id: dependencyRepositories.id }).from(dependencyRepositories).where(eq(dependencyRepositories.id, id));
    if (!repository) throw new HttpError(404, "dependency_repository_not_found", "依赖仓库不存在");
    const values = {
      authType: body.authType,
      username: body.username || null,
      secretEnc: encryptSecret(body.secret, env.CREDENTIALS_ENC_KEY),
      caBundleEnc: body.caBundle ? encryptSecret(body.caBundle, env.CREDENTIALS_ENC_KEY) : null,
      updatedBy: user.id,
      updatedAt: new Date(),
    };
    const [credential] = await db.insert(dependencyRepositoryCredentials).values({ repositoryId: id, ...values }).onConflictDoUpdate({ target: dependencyRepositoryCredentials.repositoryId, set: values }).returning();
    return { credential: { authType: credential.authType, username: credential.username, hasCaBundle: Boolean(credential.caBundleEnc) } };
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
    const [repository] = await db.select({ id: dependencyRepositories.id }).from(dependencyRepositories).where(eq(dependencyRepositories.id, id));
    if (!repository) throw new HttpError(404, "dependency_repository_not_found", "依赖仓库不存在");
    const [test] = await db.insert(dependencyRepositoryTests).values({ repositoryId: id, requestedBy: user.id }).returning().catch((error: unknown) => {
      if ((error as { code?: string }).code === "23505") throw new HttpError(409, "repository_test_active", "该仓库已有测试正在进行");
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

  app.get("/projects/:id/dependency-repositories", async (req) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    await loadVisibleProject(user, projectId);
    const [repositories, bindings] = await Promise.all([
      db.select().from(dependencyRepositories).where(eq(dependencyRepositories.enabled, true)).orderBy(dependencyRepositories.name),
      db.select().from(projectDependencyRepositories).where(eq(projectDependencyRepositories.projectId, projectId)),
    ]);
    const bound = new Set(bindings.map((binding) => binding.repositoryId));
    return { repositories: repositories.map((repository) => ({ ...repository, bound: bound.has(repository.id) })) };
  });

  app.put("/projects/:id/dependency-repositories", async (req) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    await loadEditableProject(user, projectId);
    const { repositoryIds } = bindingBody.parse(req.body);
    const [active] = await db.select({ id: runs.id }).from(runs).where(and(eq(runs.projectId, projectId), inArray(runs.status, [...ACTIVE_RUN_STATUSES])));
    if (active) throw new HttpError(409, "active_run_exists", "运行结束后才能调整项目依赖仓库");
    const available = repositoryIds.length ? await db.select({ id: dependencyRepositories.id }).from(dependencyRepositories).where(and(inArray(dependencyRepositories.id, repositoryIds), eq(dependencyRepositories.enabled, true))) : [];
    if (available.length !== new Set(repositoryIds).size) throw new HttpError(400, "invalid_repository", "包含不存在或已停用的仓库");
    await db.transaction(async (tx) => {
      await tx.delete(projectDependencyRepositories).where(eq(projectDependencyRepositories.projectId, projectId));
      if (repositoryIds.length > 0) await tx.insert(projectDependencyRepositories).values(repositoryIds.map((repositoryId) => ({ projectId, repositoryId, createdBy: user.id })));
    });
    return { ok: true };
  });
}
