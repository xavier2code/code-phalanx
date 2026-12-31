/**
 * API 冒烟：真实 HTTP（app.inject）→ 真实 Postgres（跑完整迁移）。
 *
 *   pnpm --filter @phalanx/api test          # 需要本地/CI 的 Postgres（见 test/setup.mjs）
 *
 * 目的不是覆盖率，而是把「路由层 + SQL」这一层真正执行一遍：
 * 2026-12-21 的 runs 列表 500（sql 模板里 ${runs.id} 渲染成裸列名 → uuid = bigint）
 * 就是这一层没有测试才穿过 CI 的。
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { dependencyRepositories, dependencyRequests, runs } from "@phalanx/db/schema";
import { inArray, sql } from "drizzle-orm";
import { db } from "../src/db";
import { APP, app, createProject, insertConversation, insertRun, newSession } from "./harness";

test("API smoke：依赖人工审批——允许、拒绝、Run 恢复与例外接口移除", async () => {
  const s = await newSession(app);
  await db.execute(sql`update users set role = 'admin' where id = ${s.userId}`);
  const projectId = await createProject(app, s);
  const conversationId = await insertConversation(s, projectId);
  const runId = await insertRun(s, projectId, "申请依赖", "waiting_approval", conversationId);
  const [request] = await db
    .insert(dependencyRequests)
    .values({
      projectId,
      conversationId,
      runId,
      toolCallId: "call-admin",
      name: "lodash-es",
      version: "4.17.21",
      reason: "数据分组",
      executionMode: "legacy",
    })
    .returning();
  await db.update(runs).set({ resumeDependencyRequestId: request!.id }).where(sql`${runs.id} = ${runId}`);
  const allowed = await app.inject({
    method: "POST",
    url: `/api/dependency-requests/${request!.id}/decision`,
    payload: { decision: "allow" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(allowed.statusCode, 200, allowed.body);
  assert.equal((allowed.json() as { request: { status: string } }).request.status, "approved");
  const resumed = await app.inject({ method: "GET", url: `/api/runs/${runId}`, headers: { cookie: s.cookie } });
  assert.equal((resumed.json() as { run: { status: string; resumeDependencyRequestId: string } }).run.status, "queued");
  await app.inject({
    method: "POST",
    url: `/api/runs/${runId}/cancel`,
    payload: {},
    headers: { cookie: s.cookie, origin: APP },
  });

  const deniedRun = await insertRun(s, projectId, "拒绝依赖", "waiting_approval", conversationId);
  const [deniedRequest] = await db
    .insert(dependencyRequests)
    .values({
      projectId,
      conversationId,
      runId: deniedRun,
      toolCallId: "call-deny",
      name: "moment",
      version: "2.30.1",
      reason: "日期处理",
      executionMode: "legacy",
    })
    .returning();
  const denied = await app.inject({
    method: "POST",
    url: `/api/dependency-requests/${deniedRequest!.id}/decision`,
    payload: { decision: "deny" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(denied.statusCode, 200, denied.body);
  assert.equal((denied.json() as { request: { status: string } }).request.status, "denied");
  await app.inject({
    method: "POST",
    url: `/api/runs/${deniedRun}/cancel`,
    payload: {},
    headers: { cookie: s.cookie, origin: APP },
  });

  const other = await newSession(app);
  await db.execute(sql`update users set role = 'member' where id = ${other.userId}`);
  const otherProject = await createProject(app, other);
  const otherConversation = await insertConversation(other, otherProject);
  const otherRun = await insertRun(other, otherProject, "非管理员申请", "waiting_approval", otherConversation);
  const [otherRequest] = await db
    .insert(dependencyRequests)
    .values({
      projectId: otherProject,
      conversationId: otherConversation,
      runId: otherRun,
      toolCallId: "call-other",
      name: "dayjs",
      version: "1.11.13",
      reason: "日期格式化",
      executionMode: "legacy",
    })
    .returning();
  const legacyDecision = await app.inject({
    method: "POST",
    url: `/api/dependency-requests/${otherRequest!.id}/decision`,
    payload: { decision: "allow_whitelist" },
    headers: { cookie: other.cookie, origin: APP },
  });
  assert.equal(legacyDecision.statusCode, 403);
  const once = await app.inject({
    method: "POST",
    url: `/api/dependency-requests/${otherRequest!.id}/decision`,
    payload: { decision: "allow" },
    headers: { cookie: other.cookie, origin: APP },
  });
  assert.equal(once.statusCode, 200, once.body);
  await app.inject({
    method: "POST",
    url: `/api/runs/${otherRun}/cancel`,
    payload: {},
    headers: { cookie: other.cookie, origin: APP },
  });

  const removedEndpoint = await app.inject({
    method: "POST",
    url: "/api/admin/dependency-whitelist",
    payload: { name: "left-pad", version: "1.3.0" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(removedEndpoint.statusCode, 404);
});

test("API smoke：多生态系统白名单——公开信任模式、私有凭据与 Worker 测试", async () => {
  const s = await newSession(app);
  await db.execute(sql`update users set role = 'admin' where id = ${s.userId}`);
  const projectId = await createProject(app, s);
  const configurablePublic = await app.inject({
    method: "POST",
    url: "/api/admin/dependency-repositories",
    payload: {
      ecosystem: "npm",
      name: "可配置公开源",
      url: `https://registry.example.org/${randomUUID()}`,
      repositoryKind: "remote",
      trustMode: "allow_all",
      artifactHosts: ["files.example"],
    },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(configurablePublic.statusCode, 201, configurablePublic.body);
  const publicRepository = (
    configurablePublic.json() as {
      repository: { id: string; trustMode: string; name: string; namespaceRules: string[] };
    }
  ).repository;
  assert.equal(publicRepository.trustMode, "allow_all");
  const editedPublic = await app.inject({
    method: "PATCH",
    url: `/api/admin/dependency-repositories/${publicRepository.id}`,
    payload: { name: "可配置公开源（已编辑）", trustMode: "namespace_only", namespaceRules: ["@company"] },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(editedPublic.statusCode, 200, editedPublic.body);
  const editedRepository = (
    editedPublic.json() as {
      repository: { name: string; trustMode: string; namespaceRules: string[]; artifactHosts: string[] };
    }
  ).repository;
  assert.equal(editedRepository.name, "可配置公开源（已编辑）");
  assert.equal(editedRepository.trustMode, "namespace_only");
  assert.deepEqual(editedRepository.namespaceRules, ["@company"]);
  assert.deepEqual(editedRepository.artifactHosts, ["files.example"], "PATCH 未提交字段必须保留原值");

  const created = await app.inject({
    method: "POST",
    url: "/api/admin/dependency-repositories",
    payload: {
      ecosystem: "maven",
      name: "公司 Nexus",
      url: "https://nexus.company.example/repository/maven-group/com/company",
      repositoryKind: "internal_private",
      trustMode: "namespace_only",
      networkCidrs: ["10.20.0.0/16"],
      namespaceRules: ["com.company"],
    },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(created.statusCode, 201, created.body);
  const repository = (created.json() as { repository: { id: string; url: string } }).repository;
  assert.equal(repository.url, "https://nexus.company.example/repository/maven-group/com/company");
  const credential = await app.inject({
    method: "PUT",
    url: `/api/admin/dependency-repositories/${repository.id}/credentials`,
    payload: {
      authType: "basic",
      username: "builder",
      secret: "private-repository-secret",
      caBundle: "-----BEGIN CERTIFICATE-----\ntest\n-----END CERTIFICATE-----",
    },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(credential.statusCode, 200, credential.body);
  assert.ok(!credential.body.includes("private-repository-secret"));

  const removedBinding = await app.inject({
    method: "GET",
    url: `/api/projects/${projectId}/dependency-repositories`,
    headers: { cookie: s.cookie },
  });
  assert.equal(removedBinding.statusCode, 404, "项目级仓库绑定接口已移除");

  const rootRule = await app.inject({
    method: "POST",
    url: "/api/admin/dependency-repositories",
    payload: {
      ecosystem: "npm",
      name: "过宽根规则",
      url: "https://registry.example.org/",
      repositoryKind: "remote",
      trustMode: "allow_all",
    },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(rootRule.statusCode, 400, rootRule.body);

  const queued = await app.inject({
    method: "POST",
    url: `/api/admin/dependency-repositories/${repository.id}/test`,
    payload: {},
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(queued.statusCode, 202, queued.body);
  const task = (queued.json() as { test: { id: string } }).test;
  const status = await app.inject({
    method: "GET",
    url: `/api/admin/dependency-repository-tests/${task.id}`,
    headers: { cookie: s.cookie },
  });
  assert.equal((status.json() as { test: { status: string } }).test.status, "queued");
  const removed = await app.inject({
    method: "DELETE",
    url: `/api/admin/dependency-repositories/${repository.id}`,
    headers: { cookie: s.cookie },
  });
  assert.equal(removed.statusCode, 200, removed.body);
});

test("API smoke：候选系统白名单——允许一次、管理员持久化与两阶段权限", async () => {
  const s = await newSession(app);
  await db.execute(sql`update users set role = 'admin' where id = ${s.userId}`);
  const projectId = await createProject(app, s);
  const conversationId = await insertConversation(s, projectId);
  const dependencyUrl = `https://repo.example.test/maven2/${randomUUID()}/axis`;
  const dependency = {
    name: "axis:axis",
    version: "1.4",
    dependencyUrl,
    downloadUrl: `${dependencyUrl}/axis/1.4/axis-1.4.jar`,
  };
  const candidate = {
    id: "one-time:candidate:1",
    ecosystem: "maven",
    name: "Axis 候选",
    url: dependency.dependencyUrl,
    repositoryKind: "remote",
    trustMode: "namespace_only",
    namespaceRules: [],
    artifactHosts: [],
    networkCidrs: [],
    allowSnapshots: false,
    enabled: true,
  };
  async function candidateRequest(
    session: Awaited<ReturnType<typeof newSession>>,
    pid: string,
    cid: string,
    suffix: string,
    executionMode: "blocking" | "legacy" = "legacy",
  ) {
    const runId = await insertRun(session, pid, `候选 ${suffix}`, "waiting_approval", cid);
    const [request] = await db
      .insert(dependencyRequests)
      .values({
        projectId: pid,
        conversationId: cid,
        runId,
        toolCallId: `call-${suffix}`,
        name: dependency.name,
        version: dependency.version,
        ecosystem: "maven",
        dependencies: [dependency],
        candidateRepositories: [candidate],
        status: "pending_repository_approval",
        executionMode,
        reason: "测试候选白名单",
      })
      .returning();
    await db.update(runs).set({ resumeDependencyRequestId: request!.id }).where(sql`${runs.id} = ${runId}`);
    return { runId, request: request! };
  }

  const once = await candidateRequest(s, projectId, conversationId, "once");
  const editOnce = await app.inject({
    method: "POST",
    url: `/api/dependency-requests/${once.request.id}/decision`,
    payload: { decision: "allow", rules: [{ ...candidate, candidateUrl: candidate.url }] },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(editOnce.statusCode, 400, "允许一次不能编辑候选信息");
  const allowOnce = await app.inject({
    method: "POST",
    url: `/api/dependency-requests/${once.request.id}/decision`,
    payload: { decision: "allow" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(allowOnce.statusCode, 200, allowOnce.body);
  assert.equal(
    (allowOnce.json() as { request: { oneTimeRepositories: unknown[] } }).request.oneTimeRepositories.length,
    1,
  );
  const [notPersisted] = await db
    .select({ id: dependencyRepositories.id })
    .from(dependencyRepositories)
    .where(sql`${dependencyRepositories.url} = ${candidate.url}`);
  assert.equal(notPersisted, undefined, "允许一次不写系统白名单");
  await app.inject({
    method: "POST",
    url: `/api/runs/${once.runId}/cancel`,
    payload: {},
    headers: { cookie: s.cookie, origin: APP },
  });

  const persisted = await candidateRequest(s, projectId, conversationId, "persist", "blocking");
  const mismatch = await app.inject({
    method: "POST",
    url: `/api/dependency-requests/${persisted.request.id}/decision`,
    payload: {
      decision: "allow_whitelist",
      rules: [
        {
          ...candidate,
          candidateUrl: candidate.url,
          url: "https://repo.maven.apache.org/maven2/other",
          trustMode: "allow_all",
        },
      ],
    },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(mismatch.statusCode, 400, mismatch.body);
  const allowWhitelist = await app.inject({
    method: "POST",
    url: `/api/dependency-requests/${persisted.request.id}/decision`,
    payload: {
      decision: "allow_whitelist",
      rules: [{ ...candidate, candidateUrl: candidate.url, name: "Axis 系统规则", trustMode: "allow_all" }],
    },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(allowWhitelist.statusCode, 200, allowWhitelist.body);
  const [globalRule] = await db
    .select()
    .from(dependencyRepositories)
    .where(sql`${dependencyRepositories.url} = ${candidate.url}`);
  assert.equal(globalRule?.name, "Axis 系统规则");
  assert.equal(globalRule?.trustMode, "allow_all");
  const blockingResumed = await app.inject({
    method: "GET",
    url: `/api/runs/${persisted.runId}`,
    headers: { cookie: s.cookie },
  });
  const blockingRun = (blockingResumed.json() as { run: { status: string; resumeDependencyRequestId: string | null } })
    .run;
  assert.equal(blockingRun.status, "running", "同步 MCP 审批后保留原进程，不重新排队");
  assert.equal(blockingRun.resumeDependencyRequestId, null);
  await db.update(runs).set({ status: "canceled", finishedAt: new Date() }).where(sql`${runs.id} = ${persisted.runId}`);
  await app.inject({
    method: "POST",
    url: `/api/runs/${persisted.runId}/cancel`,
    payload: {},
    headers: { cookie: s.cookie, origin: APP },
  });

  const member = await newSession(app);
  const memberProject = await createProject(app, member);
  const memberConversation = await insertConversation(member, memberProject);
  const memberCandidate = await candidateRequest(member, memberProject, memberConversation, "member");
  const forbidden = await app.inject({
    method: "POST",
    url: `/api/dependency-requests/${memberCandidate.request.id}/decision`,
    payload: { decision: "allow_whitelist" },
    headers: { cookie: member.cookie, origin: APP },
  });
  assert.equal(forbidden.statusCode, 403, forbidden.body);
  const memberAllow = await app.inject({
    method: "POST",
    url: `/api/dependency-requests/${memberCandidate.request.id}/decision`,
    payload: { decision: "allow" },
    headers: { cookie: member.cookie, origin: APP },
  });
  assert.equal(memberAllow.statusCode, 200, memberAllow.body);
  await app.inject({
    method: "POST",
    url: `/api/runs/${memberCandidate.runId}/cancel`,
    payload: {},
    headers: { cookie: member.cookie, origin: APP },
  });

  const changeSetRun = await insertRun(s, projectId, "ChangeSet 阶段", "waiting_approval", conversationId);
  const [changeSet] = await db
    .insert(dependencyRequests)
    .values({
      projectId,
      conversationId,
      runId: changeSetRun,
      toolCallId: "call-changeset",
      name: dependency.name,
      version: dependency.version,
      ecosystem: "maven",
      dependencies: [dependency],
      status: "pending_approval",
      reason: "已解析依赖",
    })
    .returning();
  const wrongStage = await app.inject({
    method: "POST",
    url: `/api/dependency-requests/${changeSet!.id}/decision`,
    payload: { decision: "allow_whitelist" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(wrongStage.statusCode, 400, "ChangeSet 阶段不能再次加入白名单");
});

test("API smoke：限定命名空间白名单自动收录依赖并复用已有仓库规则", async () => {
  const s = await newSession(app);
  await db.execute(sql`update users set role = 'admin' where id = ${s.userId}`);
  const projectId = await createProject(app, s);
  const conversationId = await insertConversation(s, projectId);
  const dependencyBase = `https://repo.namespace.test/maven2/namespace-${randomUUID()}`;
  const firstDependency = {
    name: "axis:axis",
    version: "1.4",
    dependencyUrl: `${dependencyBase}/axis`,
    downloadUrl: `${dependencyBase}/axis/1.4/axis-1.4.jar`,
  };
  const secondDependency = {
    name: "axis:other",
    version: "1.4",
    dependencyUrl: `${dependencyBase}/other`,
    downloadUrl: `${dependencyBase}/other/1.4/axis-other-1.4.jar`,
  };
  const candidate = (dependency: typeof firstDependency) => ({
    id: "one-time:candidate:1",
    ecosystem: "maven",
    name: "Axis 候选",
    url: dependency.dependencyUrl,
    repositoryKind: "remote",
    trustMode: "namespace_only",
    namespaceRules: [],
    artifactHosts: [],
    networkCidrs: [],
    allowSnapshots: false,
    enabled: true,
  });
  async function pendingRequest(
    suffix: string,
    dependency: typeof firstDependency,
  ): Promise<{ requestId: string; runId: string }> {
    const runId = await insertRun(s, projectId, `Namespace ${suffix}`, "waiting_approval", conversationId);
    const [request] = await db
      .insert(dependencyRequests)
      .values({
        projectId,
        conversationId,
        runId,
        toolCallId: `call-namespace-${suffix}`,
        name: dependency.name,
        version: dependency.version,
        ecosystem: "maven",
        dependencies: [dependency],
        candidateRepositories: [candidate(dependency)],
        status: "pending_repository_approval",
        executionMode: "legacy",
        reason: "测试限定命名空间白名单",
      })
      .returning();
    await db.update(runs).set({ resumeDependencyRequestId: request!.id }).where(sql`${runs.id} = ${runId}`);
    return { requestId: request!.id, runId };
  }

  const first = await pendingRequest("first", firstDependency);
  const invalidTrustMode = await app.inject({
    method: "POST",
    url: `/api/dependency-requests/${first.requestId}/decision`,
    payload: {
      decision: "allow_whitelist",
      rules: [
        {
          ...candidate(firstDependency),
          candidateUrl: firstDependency.dependencyUrl,
          trustMode: "source_only",
        },
      ],
    },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(invalidTrustMode.statusCode, 400, "仅信任来源模式已移除");
  const firstDecision = await app.inject({
    method: "POST",
    url: `/api/dependency-requests/${first.requestId}/decision`,
    payload: {
      decision: "allow_whitelist",
      rules: [
        {
          ...candidate(firstDependency),
          candidateUrl: firstDependency.dependencyUrl,
          name: "Axis Namespace 规则",
          url: dependencyBase,
          trustMode: "namespace_only",
          namespaceRules: [],
        },
      ],
    },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(firstDecision.statusCode, 200, firstDecision.body);
  const [createdRule] = await db
    .select()
    .from(dependencyRepositories)
    .where(sql`${dependencyRepositories.ecosystem} = 'maven' AND ${dependencyRepositories.url} = ${dependencyBase}`);
  assert.equal(createdRule?.trustMode, "namespace_only");
  assert.deepEqual(createdRule?.namespaceRules, ["axis:axis"], "默认把本次请求的依赖加入 Namespace 规则");
  await app.inject({
    method: "POST",
    url: `/api/runs/${first.runId}/cancel`,
    payload: {},
    headers: { cookie: s.cookie, origin: APP },
  });

  const second = await pendingRequest("second", secondDependency);
  const secondDecision = await app.inject({
    method: "POST",
    url: `/api/dependency-requests/${second.requestId}/decision`,
    payload: {
      decision: "allow_whitelist",
      rules: [
        {
          ...candidate(secondDependency),
          candidateUrl: secondDependency.dependencyUrl,
          name: "不应覆盖的名称",
          url: dependencyBase,
          trustMode: "namespace_only",
          namespaceRules: ["com.extra:extra"],
        },
      ],
    },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(secondDecision.statusCode, 200, secondDecision.body);
  const rulesAfterSecond = await db
    .select()
    .from(dependencyRepositories)
    .where(sql`${dependencyRepositories.ecosystem} = 'maven' AND ${dependencyRepositories.url} = ${dependencyBase}`);
  assert.equal(rulesAfterSecond.length, 1, "已有白名单网址只更新 Namespace，不重复创建仓库");
  assert.equal(rulesAfterSecond[0]?.id, createdRule?.id);
  assert.equal(rulesAfterSecond[0]?.name, "Axis Namespace 规则", "只更新 Namespace，不覆盖已有规则信息");
  assert.deepEqual(
    [...(rulesAfterSecond[0]?.namespaceRules ?? [])].sort(),
    ["axis:axis", "axis:other", "com.extra:extra"].sort(),
  );
  const nestedRules = await db
    .select()
    .from(dependencyRepositories)
    .where(sql`${dependencyRepositories.url} = ${secondDependency.dependencyUrl}`);
  assert.equal(nestedRules.length, 0, "候选 URL 在已有前缀规则内时不创建嵌套重复规则");
  await app.inject({
    method: "POST",
    url: `/api/runs/${second.runId}/cancel`,
    payload: {},
    headers: { cookie: s.cookie, origin: APP },
  });

  const thirdDependency = {
    name: "axis:third",
    version: "1.4",
    dependencyUrl: `${dependencyBase}/third`,
    downloadUrl: `${dependencyBase}/third/1.4/axis-third-1.4.jar`,
  };
  const thirdRun = await insertRun(s, projectId, "Namespace 二阶段审批", "waiting_approval", conversationId);
  const [thirdRequest] = await db
    .insert(dependencyRequests)
    .values({
      projectId,
      conversationId,
      runId: thirdRun,
      toolCallId: "call-namespace-second-stage",
      name: thirdDependency.name,
      version: thirdDependency.version,
      ecosystem: "maven",
      dependencies: [thirdDependency],
      candidateRepositories: [candidate(thirdDependency)],
      status: "pending_approval",
      executionMode: "legacy",
      reason: "测试二阶段允许并加入白名单",
    })
    .returning();
  await db.update(runs).set({ resumeDependencyRequestId: thirdRequest!.id }).where(sql`${runs.id} = ${thirdRun}`);
  const thirdDecision = await app.inject({
    method: "POST",
    url: `/api/dependency-requests/${thirdRequest!.id}/decision`,
    payload: { decision: "allow_whitelist" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(thirdDecision.statusCode, 200, thirdDecision.body);
  const rulesAfterThird = await db
    .select()
    .from(dependencyRepositories)
    .where(sql`${dependencyRepositories.ecosystem} = 'maven' AND ${dependencyRepositories.url} = ${dependencyBase}`);
  assert.equal(rulesAfterThird.length, 1);
  assert.ok(rulesAfterThird[0]?.namespaceRules.includes("axis:third"));
  assert.equal(rulesAfterThird[0]?.name, "Axis Namespace 规则");
  await app.inject({
    method: "POST",
    url: `/api/runs/${thirdRun}/cancel`,
    payload: {},
    headers: { cookie: s.cookie, origin: APP },
  });
});

test("API smoke：平台级依赖镜像映射 CRUD 与权限校验", async () => {
  const admin = await newSession(app);
  await db.execute(sql`update users set role = 'admin' where id = ${admin.userId}`);
  const suffix = randomUUID();
  const sourceUrl = `https://repo.example.test/maven-${suffix}`;
  const mirrorUrl = `https://mirror.example.test/repository/public-${suffix}`;
  const created = await app.inject({
    method: "POST",
    url: "/api/admin/dependency-mirrors",
    payload: {
      name: "测试国内镜像",
      sourceUrl: `${sourceUrl}/`,
      mirrorUrl: `${mirrorUrl}/`,
      note: "仅用于本地测试",
    },
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(created.statusCode, 201, created.body);
  const mirror = (
    created.json() as {
      mirror: {
        id: string;
        name: string;
        sourceUrl: string;
        mirrorUrl: string;
        enabled: boolean;
      };
    }
  ).mirror;
  assert.equal(mirror.sourceUrl, sourceUrl, "源地址应去掉末尾斜杠并规范化");
  assert.equal(mirror.mirrorUrl, mirrorUrl, "镜像地址应去掉末尾斜杠并规范化");
  assert.equal(mirror.enabled, true);

  const duplicate = await app.inject({
    method: "POST",
    url: "/api/admin/dependency-mirrors",
    payload: { name: "重复映射", sourceUrl, mirrorUrl: `${mirrorUrl}-other` },
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(duplicate.statusCode, 409, duplicate.body);
  const invalid = await app.inject({
    method: "POST",
    url: "/api/admin/dependency-mirrors",
    payload: { name: "非法地址", sourceUrl: "http://repo.example.test/maven", mirrorUrl },
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(invalid.statusCode, 400, invalid.body);

  const disabled = await app.inject({
    method: "PATCH",
    url: `/api/admin/dependency-mirrors/${mirror.id}`,
    payload: { enabled: false },
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(disabled.statusCode, 200, disabled.body);
  const patched = (disabled.json() as { mirror: { name: string; enabled: boolean; sourceUrl: string } }).mirror;
  assert.equal(patched.name, "测试国内镜像", "PATCH 未提交字段必须保留");
  assert.equal(patched.sourceUrl, sourceUrl);
  assert.equal(patched.enabled, false);

  const member = await newSession(app);
  const forbidden = await app.inject({
    method: "GET",
    url: "/api/admin/dependency-mirrors",
    headers: { cookie: member.cookie },
  });
  assert.equal(forbidden.statusCode, 403, forbidden.body);

  const list = await app.inject({
    method: "GET",
    url: "/api/admin/dependency-mirrors",
    headers: { cookie: admin.cookie },
  });
  assert.equal(list.statusCode, 200, list.body);
  assert.ok((list.json() as { mirrors: Array<{ id: string }> }).mirrors.some((entry) => entry.id === mirror.id));
  const removed = await app.inject({
    method: "DELETE",
    url: `/api/admin/dependency-mirrors/${mirror.id}`,
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(removed.statusCode, 200, removed.body);
});

test("API smoke：运行中取消任务立即拒绝未结束依赖申请并保留终态申请", async () => {
  const s = await newSession(app);
  const projectId = await createProject(app, s);
  const conversationId = await insertConversation(s, projectId);
  const runId = await insertRun(s, projectId, "取消依赖下载", "running", conversationId);
  const [installing] = await db
    .insert(dependencyRequests)
    .values({
      projectId,
      conversationId,
      runId,
      toolCallId: "call-cancel-installing",
      name: "lodash-es",
      version: "4.17.21",
      reason: "数据分组",
      executionMode: "blocking",
      status: "installing",
    })
    .returning();
  const [finished] = await db
    .insert(dependencyRequests)
    .values({
      projectId,
      conversationId,
      runId,
      toolCallId: "call-cancel-finished",
      name: "dayjs",
      version: "1.11.13",
      reason: "日期格式化",
      executionMode: "blocking",
      status: "succeeded",
      decision: "allow",
    })
    .returning();
  const canceled = await app.inject({
    method: "POST",
    url: `/api/runs/${runId}/cancel`,
    payload: {},
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(canceled.statusCode, 200, canceled.body);
  const run = (canceled.json() as { run: { status: string; cancelRequestedAt: string | null } }).run;
  assert.equal(run.status, "running", "执行中的 Run 先记录取消请求，由 Worker 终止并落 canceled");
  assert.ok(run.cancelRequestedAt);
  const rows = await db
    .select()
    .from(dependencyRequests)
    .where(inArray(dependencyRequests.id, [installing!.id, finished!.id]));
  const canceledRequest = rows.find((row) => row.id === installing!.id)!;
  assert.equal(canceledRequest.status, "denied");
  assert.equal(canceledRequest.decision, "deny");
  assert.equal(canceledRequest.error, "用户取消了运行");
  assert.ok(canceledRequest.finishedAt);
  const finishedRequest = rows.find((row) => row.id === finished!.id)!;
  assert.equal(finishedRequest.status, "succeeded", "已完成的历史依赖申请不能被取消覆盖");
});
