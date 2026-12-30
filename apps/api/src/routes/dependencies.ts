import { dependencyRepositories, dependencyRepositoryCredentials, dependencyRequests, runs } from "@phalanx/db/schema";
import { dependencyUrlMatches, parseDependencyRepositoryCandidate, validateDependencyRuleUrl } from "@phalanx/shared";
import { encryptSecret } from "@phalanx/shared/crypto";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireUser } from "../auth";
import { db } from "../db";
import { env } from "../env";
import { loadEditableRun } from "../lib/access";
import { HttpError } from "../lib/errors";

const ruleBody = z.object({
  candidateUrl: z.string().url(),
  name: z.string().trim().min(1).max(100),
  url: z.string().trim().url(),
  repositoryKind: z.enum(["remote", "internal_private"]),
  trustMode: z.enum(["allow_all", "namespace_only"]),
  namespaceRules: z.array(z.string().trim().min(1).max(255)).max(50).default([]),
  artifactHosts: z.array(z.string().trim().min(1).max(255)).max(50).default([]),
  networkCidrs: z.array(z.string().trim().min(1).max(64)).max(50).default([]),
  allowSnapshots: z.boolean().default(false),
  note: z.string().trim().max(500).optional(),
  credential: z
    .object({
      authType: z.enum(["basic", "bearer"]),
      username: z.string().trim().max(255).optional(),
      secret: z.string().trim().min(1).max(2000),
      caBundle: z
        .string()
        .max(128 * 1024)
        .optional(),
    })
    .optional(),
});
const decisionBody = z.object({
  decision: z.enum(["deny", "allow", "allow_whitelist"]),
  rules: z.array(ruleBody).max(10).optional(),
});

type RuleBody = z.infer<typeof ruleBody>;

async function saveRuleCredential(
  tx: any,
  repositoryId: string,
  input: RuleBody,
  userId: string,
  now: Date,
): Promise<void> {
  if (!input.credential) return;
  const credential = input.credential;
  const credentialValues = {
    authType: credential.authType,
    username: credential.username || null,
    secretEnc: encryptSecret(credential.secret, env.CREDENTIALS_ENC_KEY),
    caBundleEnc: credential.caBundle ? encryptSecret(credential.caBundle, env.CREDENTIALS_ENC_KEY) : null,
    updatedBy: userId,
    updatedAt: now,
  };
  await tx
    .insert(dependencyRepositoryCredentials)
    .values({ repositoryId, ...credentialValues })
    .onConflictDoUpdate({ target: dependencyRepositoryCredentials.repositoryId, set: credentialValues });
}

async function resumeRun(tx: any, runId: string, requestId: string, now: Date, executionMode: "blocking" | "legacy") {
  const [run] = await tx.select().from(runs).where(eq(runs.id, runId)).for("update");
  if (run?.status !== "waiting_approval") return;
  if (executionMode === "blocking") {
    // 同步 MCP：Pi 和 Worker 仍在原工具调用上等待，不重新排队、不释放进程。
    await tx
      .update(runs)
      .set({ status: "running", resumeDependencyRequestId: null, updatedAt: now })
      .where(eq(runs.id, run.id));
    return;
  }
  await tx
    .update(runs)
    .set({
      status: "queued",
      resumeDependencyRequestId: requestId,
      workerId: null,
      lockedAt: null,
      cancelRequestedAt: null,
      finishedAt: null,
      errorCode: null,
      errorMessage: null,
      updatedAt: now,
    })
    .where(eq(runs.id, run.id));
}

export async function dependencyRoutes(app: FastifyInstance) {
  app.post("/dependency-requests/:id/decision", async (req) => {
    const user = await requireUser(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const { decision, rules } = decisionBody.parse(req.body);
    const [existing] = await db.select().from(dependencyRequests).where(eq(dependencyRequests.id, id));
    if (!existing) throw new HttpError(404, "dependency_request_not_found", "依赖申请不存在");
    await loadEditableRun(user, existing.runId);
    if (!["pending_repository_approval", "pending_approval"].includes(existing.status)) {
      throw new HttpError(409, "dependency_request_decided", "该依赖申请已经处理");
    }
    if (decision === "allow_whitelist" && user.role !== "admin") {
      throw new HttpError(403, "dependency_whitelist_admin_only", "只有平台管理员可以加入系统白名单");
    }
    if (decision === "allow" && existing.status === "pending_repository_approval" && rules?.length) {
      throw new HttpError(400, "one_time_rule_not_editable", "允许一次不能编辑候选信息，也不会加入系统白名单");
    }

    const request = await db.transaction(async (tx) => {
      const [current] = await tx.select().from(dependencyRequests).where(eq(dependencyRequests.id, id)).for("update");
      if (!current || !["pending_repository_approval", "pending_approval"].includes(current.status)) {
        throw new HttpError(409, "dependency_request_decided", "该依赖申请已经处理");
      }
      const now = new Date();
      let oneTimeRepositories = current.oneTimeRepositories;
      if (current.status === "pending_repository_approval" && decision === "allow") {
        // 一次性快照只匹配本申请的直接依赖，不受持久化信任模式 / Namespace 限制。
        oneTimeRepositories = current.candidateRepositories.map((candidate) => ({
          ...candidate,
          trustMode: "allow_all",
          namespaceRules: [],
        }));
      }
      if (current.status === "pending_repository_approval" && decision === "allow_whitelist") {
        const candidates = current.candidateRepositories as Array<Record<string, any>>;
        const inputRules = (rules ??
          candidates.map((candidate) => ({ ...candidate, candidateUrl: candidate.url }))) as Array<
          z.infer<typeof ruleBody>
        >;
        if (inputRules.length !== candidates.length)
          throw new HttpError(400, "whitelist_rules_incomplete", "请完整确认所有候选白名单规则");
        for (const input of inputRules) {
          const candidate = candidates.find((entry) => entry.url === input.candidateUrl);
          if (!candidate) throw new HttpError(400, "whitelist_candidate_mismatch", "候选规则与本次申请不匹配");
          let candidateInfo: ReturnType<typeof parseDependencyRepositoryCandidate>;
          let url: string;
          try {
            candidateInfo = parseDependencyRepositoryCandidate(input);
            url = validateDependencyRuleUrl(current.ecosystem, input.url);
          } catch (error) {
            throw new HttpError(400, "invalid_whitelist_rule", (error as Error).message);
          }
          for (const dependency of current.dependencies) {
            if (dependency.dependencyUrl !== input.candidateUrl) continue;
            if (
              !dependencyUrlMatches(dependency.dependencyUrl, url) ||
              !dependencyUrlMatches(dependency.downloadUrl, url)
            ) {
              throw new HttpError(
                400,
                "download_url_outside_rule",
                "修改后的白名单必须同时覆盖原依赖级 URL 和当前完整下载 URL",
              );
            }
          }
          const relatedDependencies = current.dependencies.filter(
            (dependency) =>
              dependencyUrlMatches(dependency.dependencyUrl, candidate.url) &&
              dependencyUrlMatches(dependency.downloadUrl, candidate.url),
          );
          if (candidateInfo.trustMode === "namespace_only") {
            candidateInfo.namespaceRules = [
              ...new Set([...candidateInfo.namespaceRules, ...relatedDependencies.map((dependency) => dependency.name)]),
            ];
            if (candidateInfo.namespaceRules.length === 0) {
              throw new HttpError(400, "namespace_required", "限定命名空间模式至少需要一个 Namespace 规则");
            }
          }
          const existingRows = await tx
            .select()
            .from(dependencyRepositories)
            .where(eq(dependencyRepositories.ecosystem, current.ecosystem));
          const existingRule = existingRows
            .filter(
              (rule) =>
                relatedDependencies.length > 0 &&
                relatedDependencies.every(
                  (dependency) =>
                    dependencyUrlMatches(dependency.dependencyUrl, rule.url) &&
                    dependencyUrlMatches(dependency.downloadUrl, rule.url),
                ),
            )
            .sort(
              (a, b) =>
                Number(b.enabled) - Number(a.enabled) ||
                new URL(b.url).pathname.length - new URL(a.url).pathname.length,
            )[0];
          if (existingRule && candidateInfo.trustMode === "namespace_only" && existingRule.trustMode === "namespace_only") {
            const [saved] = await tx
              .update(dependencyRepositories)
              .set({
                namespaceRules: [
                  ...new Set([...(existingRule.namespaceRules ?? []), ...candidateInfo.namespaceRules]),
                ],
                enabled: true,
                updatedAt: now,
              })
              .where(eq(dependencyRepositories.id, existingRule.id))
              .returning();
            await saveRuleCredential(tx, saved.id, input, user.id, now);
            continue;
          }
          if (existingRule) {
            const [saved] = await tx
              .update(dependencyRepositories)
              .set({
                name: candidateInfo.name,
                repositoryKind: candidateInfo.repositoryKind,
                trustMode: candidateInfo.trustMode,
                namespaceRules: candidateInfo.namespaceRules,
                artifactHosts: candidateInfo.artifactHosts,
                networkCidrs: candidateInfo.networkCidrs,
                allowSnapshots: candidateInfo.allowSnapshots,
                enabled: true,
                note: candidateInfo.note || null,
                updatedAt: now,
              })
              .where(eq(dependencyRepositories.id, existingRule.id))
              .returning();
            await saveRuleCredential(tx, saved.id, input, user.id, now);
            continue;
          }
          const values = {
            ecosystem: current.ecosystem,
            name: candidateInfo.name,
            url,
            repositoryKind: candidateInfo.repositoryKind,
            trustMode: candidateInfo.trustMode,
            namespaceRules: candidateInfo.namespaceRules,
            artifactHosts: candidateInfo.artifactHosts,
            networkCidrs: candidateInfo.networkCidrs,
            allowSnapshots: candidateInfo.allowSnapshots,
            enabled: true,
            note: candidateInfo.note || null,
            updatedAt: now,
          };
          const [saved] = await tx
            .insert(dependencyRepositories)
            .values({ ...values, createdBy: user.id })
            .onConflictDoUpdate({ target: [dependencyRepositories.ecosystem, dependencyRepositories.url], set: values })
            .returning();
          await saveRuleCredential(tx, saved.id, input, user.id, now);
        }
      }
      if (current.status === "pending_approval" && decision === "allow_whitelist") {
        const existingRows = await tx
          .select()
          .from(dependencyRepositories)
          .where(eq(dependencyRepositories.ecosystem, current.ecosystem));
        let updated = 0;
        for (const dependency of current.dependencies) {
          const rule = existingRows
            .filter(
              (candidate) =>
                candidate.trustMode === "namespace_only" &&
                dependencyUrlMatches(dependency.dependencyUrl, candidate.url) &&
                dependencyUrlMatches(dependency.downloadUrl, candidate.url),
            )
            .sort(
              (a, b) =>
                Number(b.enabled) - Number(a.enabled) ||
                new URL(b.url).pathname.length - new URL(a.url).pathname.length,
            )[0];
          if (!rule) continue;
          const namespaceRules = [...new Set([...(rule.namespaceRules ?? []), dependency.name])];
          if (!rule.enabled || namespaceRules.length !== (rule.namespaceRules ?? []).length) {
            await tx
              .update(dependencyRepositories)
              .set({ namespaceRules, enabled: true, updatedAt: now })
              .where(eq(dependencyRepositories.id, rule.id));
            rule.namespaceRules = namespaceRules;
            rule.enabled = true;
          }
          updated += 1;
        }
        if (updated === 0) {
          throw new HttpError(400, "whitelist_stage_invalid", "当前依赖没有可更新的限定命名空间规则");
        }
      }
      if (current.status === "pending_approval" && decision === "allow") {
        const outOfScopeUrls = Array.isArray(current.lockDiff.outOfScopeUrls)
          ? current.lockDiff.outOfScopeUrls.filter((url): url is string => typeof url === "string")
          : [];
        const exactRules = outOfScopeUrls.map((url, index) => ({
          id: `one-time-artifact:${index + 1}`,
          ecosystem: current.ecosystem,
          name: "本次批准的精确构件 URL",
          url,
          repositoryKind: "remote",
          trustMode: "allow_all",
          namespaceRules: [],
          artifactHosts: [],
          networkCidrs: [],
          allowSnapshots: false,
          enabled: true,
          note: "仅当前依赖申请使用，不进入系统白名单",
        }));
        oneTimeRepositories = [
          ...new Map(
            [...oneTimeRepositories, ...exactRules].map((rule) => [String((rule as Record<string, unknown>).id), rule]),
          ).values(),
        ];
      }
      const [updated] = await tx
        .update(dependencyRequests)
        .set({
          status: decision === "deny" ? "denied" : "approved",
          decision,
          oneTimeRepositories,
          decidedBy: user.id,
          decidedAt: now,
          updatedAt: now,
        })
        .where(eq(dependencyRequests.id, id))
        .returning();
      await resumeRun(tx, current.runId, current.id, now, current.executionMode as "blocking" | "legacy");
      return updated;
    });
    return { request };
  });
}
