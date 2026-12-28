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
import { sql } from "drizzle-orm";
import { strToU8, zipSync } from "fflate";
import { LIMITS } from "@phalanx/shared";
import { db, pool } from "../src/db";
import { app, APP, newSession, uploadSkillTo, uploadSkillBinaryTo, uploadSkillBundleTo, skillMd, } from "./harness";


test("API smoke：平台级技能（管理员维护、成员只读、多文件、校验与级联删除）", async () => {
  const member = await newSession(app);
  assert.equal(member.role, "member");
  const admin = await newSession(app);
  await db.execute(sql`update users set role = 'admin' where id = ${admin.userId}`);

  // 平台技能是全局表：清掉可能残留的同前缀数据（附带文件由外键级联）
  await db.execute(sql`delete from platform_skills where name like 'smoke-plat-%'`);

  // 1. 未登录一律 401；成员只读，写操作 403
  const anonList = await app.inject({ method: "GET", url: "/api/platform/skills" });
  assert.equal(anonList.statusCode, 401);
  const memberUpload = await uploadSkillTo(app, member, "/api/platform/skills", "SKILL.md", skillMd("smoke-plat-member"));
  assert.equal(memberUpload.statusCode, 403);
  assert.equal((memberUpload.json() as { error: string }).error, "forbidden");

  const memberList = await app.inject({ method: "GET", url: "/api/platform/skills", headers: { cookie: member.cookie } });
  assert.equal(memberList.statusCode, 200, memberList.body);
  assert.deepEqual((memberList.json() as { skills: unknown[] }).skills, []);


  const notMultipart = await app.inject({
    method: "POST", url: "/api/platform/skills", payload: { a: 1 },
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(notMultipart.statusCode, 400);
  assert.equal((notMultipart.json() as { error: string }).error, "invalid_request");

  // 2. 管理员上传单个 .md
  const md = skillMd("smoke-plat-md", "平台级演示技能");
  const created = await uploadSkillTo(app, admin, "/api/platform/skills", "SKILL.md", md);
  assert.equal(created.statusCode, 201, created.body);
  const mdSkill = (created.json() as {
    skill: { id: string; name: string; description: string; uploadedBy: string; content?: string; fileCount: number };
  }).skill;
  assert.equal(mdSkill.name, "smoke-plat-md");
  assert.equal(mdSkill.description, "平台级演示技能");
  assert.equal(mdSkill.content, undefined, "响应不回传正文");
  assert.equal(mdSkill.fileCount, 1);
  assert.equal(mdSkill.uploadedBy, admin.userId);

  // 3. 文件夹技能包：附带文件按原始字节落 platform_skill_files，.DS_Store 忽略
  const bundleManifest = skillMd("smoke-plat-bundle", "带附带文件的平台技能");
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);
  const bundle = await uploadSkillBundleTo(app, admin, "/api/platform/skills", [
    { path: "SKILL.md", data: bundleManifest },
    { path: "scripts/run.py", data: "print('hi')\n" },
    { path: "assets/logo.png", data: pngBytes },
    { path: ".DS_Store", data: "junk" },
  ]);
  assert.equal(bundle.statusCode, 201, bundle.body);
  const bundleSkill = (bundle.json() as { skill: { id: string; name: string; fileCount: number } }).skill;
  assert.equal(bundleSkill.name, "smoke-plat-bundle");
  assert.equal(bundleSkill.fileCount, 3);

  // zip 技能包（可剥一层顶层目录）
  const zipBytes = Buffer.from(
    zipSync({
      "plat-zip/SKILL.md": strToU8(skillMd("smoke-plat-zip", "zip 平台技能")),
      "plat-zip/reference/guide.md": strToU8("# 指南\n"),
    }),
  );
  const zipped = await uploadSkillBinaryTo(app, admin, "/api/platform/skills", "plat.zip", zipBytes, "application/zip");
  assert.equal(zipped.statusCode, 201, zipped.body);
  const zipSkill = (zipped.json() as { skill: { id: string; name: string; fileCount: number } }).skill;
  assert.equal(zipSkill.name, "smoke-plat-zip");
  assert.equal(zipSkill.fileCount, 2);

  // 4. 成员可读列表（不回传正文）与详情（正文 + 附带文件清单，按路径排序）
  const list = await app.inject({ method: "GET", url: "/api/platform/skills", headers: { cookie: member.cookie } });
  assert.equal(list.statusCode, 200, list.body);
  const listed = (list.json() as { skills: Array<{ name: string; content?: string; fileCount: number }> }).skills;
  assert.deepEqual(
    listed.map((s) => ({ name: s.name, fileCount: s.fileCount })),
    [
      { name: "smoke-plat-md", fileCount: 1 },
      { name: "smoke-plat-bundle", fileCount: 3 },
      { name: "smoke-plat-zip", fileCount: 2 },
    ],
  );
  assert.ok(listed.every((s) => s.content === undefined), "列表不回传正文");

  const detail = await app.inject({
    method: "GET", url: `/api/platform/skills/${bundleSkill.id}`, headers: { cookie: member.cookie },
  });
  assert.equal(detail.statusCode, 200, detail.body);
  const detailSkill = (detail.json() as {
    skill: { content: string; fileCount: number; files: Array<{ path: string; sizeBytes: number }> };
  }).skill;
  assert.equal(detailSkill.content, bundleManifest);
  assert.equal(detailSkill.fileCount, 3);
  assert.deepEqual(detailSkill.files, [
    { path: "assets/logo.png", sizeBytes: pngBytes.length },
    { path: "scripts/run.py", sizeBytes: 12 },
  ]);

  const stored = await pool.query<{ path: string; size_bytes: number; data: Buffer }>(
    `SELECT path, size_bytes, data FROM platform_skill_files WHERE skill_id = $1 ORDER BY path`,
    [bundleSkill.id],
  );
  assert.equal(stored.rows.length, 2);
  assert.equal(stored.rows[0]?.path, "assets/logo.png");
  assert.equal(stored.rows[0]?.size_bytes, pngBytes.length);
  assert.deepEqual(stored.rows[0]?.data, pngBytes);
  assert.equal(stored.rows[1]?.data.toString("utf8"), "print('hi')\n");

  // 5. 校验与项目技能同一套：重名 / 非法 frontmatter / 密钥 / 路径穿越
  const dup = await uploadSkillTo(app, admin, "/api/platform/skills", "other.md", md);
  assert.equal(dup.statusCode, 409, dup.body);
  assert.equal((dup.json() as { error: string }).error, "skill_name_exists");

  // 原内置名在平台技能里同样可用，上传后清理
  const formerlyReserved = await uploadSkillTo(
    app, admin, "/api/platform/skills", "SKILL.md",
    "---\nname: build-site\ndescription: 平台自定义生成流程\n---\n\n正文\n",
  );
  assert.equal(formerlyReserved.statusCode, 201, formerlyReserved.body);
  const formerlyReservedId = (formerlyReserved.json() as { skill: { id: string } }).skill.id;
  await app.inject({ method: "DELETE", url: `/api/platform/skills/${formerlyReservedId}`, headers: { cookie: admin.cookie } });

  const invalid = await uploadSkillTo(app, admin, "/api/platform/skills", "bad.md", "# 没有 frontmatter\n");
  assert.equal(invalid.statusCode, 400);
  assert.equal((invalid.json() as { error: string }).error, "invalid_skill");

  const secret = await uploadSkillTo(
    app, admin, "/api/platform/skills", "secret.md",
    "---\nname: smoke-plat-secret\ndescription: 带密钥\n---\n\nkey: sk-abcdefghijklmnopqrstuvwxyz0123456789\n",
  );
  assert.equal(secret.statusCode, 400);
  assert.equal((secret.json() as { error: string }).error, "skill_contains_secret");

  const secretAsset = await uploadSkillBundleTo(app, admin, "/api/platform/skills", [
    { path: "SKILL.md", data: skillMd("smoke-plat-secret-asset") },
    { path: "scripts/leak.txt", data: "key: sk-abcdefghijklmnopqrstuvwxyz0123456789\n" },
  ]);
  assert.equal(secretAsset.statusCode, 400, secretAsset.body);
  assert.equal((secretAsset.json() as { error: string }).error, "skill_contains_secret");

  const traversal = await uploadSkillBundleTo(app, admin, "/api/platform/skills", [
    { path: "SKILL.md", data: skillMd("smoke-plat-traversal") },
    { path: "../escape.sh", data: "echo escape\n" },
  ]);
  assert.equal(traversal.statusCode, 400, traversal.body);
  assert.equal((traversal.json() as { error: string }).error, "invalid_skill");

  // 6. 成员不能编辑 / 删除
  const memberPatch = await app.inject({
    method: "PATCH", url: `/api/platform/skills/${mdSkill.id}`,
    payload: { content: md }, headers: { cookie: member.cookie, origin: APP },
  });
  assert.equal(memberPatch.statusCode, 403);
  const memberDelete = await app.inject({
    method: "DELETE", url: `/api/platform/skills/${mdSkill.id}`,
    headers: { cookie: member.cookie, origin: APP },
  });
  assert.equal(memberDelete.statusCode, 403);

  // 7. 管理员在线编辑：校验与上传一致；附带文件保留；改名撞车 409
  const badPatch = await app.inject({
    method: "PATCH", url: `/api/platform/skills/${bundleSkill.id}`,
    payload: { content: "# 没有 frontmatter\n" }, headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(badPatch.statusCode, 400);
  assert.equal((badPatch.json() as { error: string }).error, "invalid_skill");
  const reservedPatch = await app.inject({
    method: "PATCH", url: `/api/platform/skills/${bundleSkill.id}`,
    payload: { content: "---\nname: build-site\ndescription: 伪装内置技能\n---\n\n正文\n" },
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(reservedPatch.statusCode, 200, reservedPatch.body);
  assert.equal((reservedPatch.json() as { skill: { name: string } }).skill.name, "build-site");
  const secretPatch = await app.inject({
    method: "PATCH", url: `/api/platform/skills/${bundleSkill.id}`,
    payload: { content: "---\nname: smoke-plat-bundle\ndescription: 带密钥\n---\n\nkey: sk-abcdefghijklmnopqrstuvwxyz0123456789\n" },
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(secretPatch.statusCode, 400);
  assert.equal((secretPatch.json() as { error: string }).error, "skill_contains_secret");

  const edited = "---\nname: smoke-plat-bundle-v2\ndescription: 更新后的平台技能\n---\n\n# 新步骤\n\n先看参考文档再动手。\n";
  const patched = await app.inject({
    method: "PATCH", url: `/api/platform/skills/${bundleSkill.id}`,
    payload: { content: edited }, headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(patched.statusCode, 200, patched.body);
  const patchedSkill = (patched.json() as { skill: { name: string; description: string; content?: string; fileCount: number } }).skill;
  assert.equal(patchedSkill.name, "smoke-plat-bundle-v2");
  assert.equal(patchedSkill.description, "更新后的平台技能");
  assert.equal(patchedSkill.content, undefined, "响应不回传正文");
  assert.equal(patchedSkill.fileCount, 3);
  const detailAfterEdit = await app.inject({
    method: "GET", url: `/api/platform/skills/${bundleSkill.id}`, headers: { cookie: member.cookie },
  });
  assert.equal(detailAfterEdit.statusCode, 200, detailAfterEdit.body);
  const afterEdit = (detailAfterEdit.json() as { skill: { content: string; files: unknown[] } }).skill;
  assert.equal(afterEdit.content, edited);
  assert.equal(afterEdit.files.length, 2);

  const conflict = await app.inject({
    method: "PATCH", url: `/api/platform/skills/${mdSkill.id}`,
    payload: { content: edited }, headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(conflict.statusCode, 409);
  assert.equal((conflict.json() as { error: string }).error, "skill_name_exists");

  // 8. 不存在的技能 → 404
  const missingId = randomUUID();
  const missingDetail = await app.inject({
    method: "GET", url: `/api/platform/skills/${missingId}`, headers: { cookie: admin.cookie },
  });
  assert.equal(missingDetail.statusCode, 404);
  assert.equal((missingDetail.json() as { error: string }).error, "skill_not_found");
  const missingPatch = await app.inject({
    method: "PATCH", url: `/api/platform/skills/${missingId}`,
    payload: { content: edited }, headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(missingPatch.statusCode, 404);
  assert.equal((missingPatch.json() as { error: string }).error, "skill_not_found");
  const missingDelete = await app.inject({
    method: "DELETE", url: `/api/platform/skills/${missingId}`,
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(missingDelete.statusCode, 404);
  assert.equal((missingDelete.json() as { error: string }).error, "skill_not_found");

  // 9. 删除技能级联删除附带文件
  const removed = await app.inject({
    method: "DELETE", url: `/api/platform/skills/${bundleSkill.id}`,
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(removed.statusCode, 200, removed.body);
  const leftover = await pool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM platform_skill_files WHERE skill_id = $1`,
    [bundleSkill.id],
  );
  assert.equal(leftover.rows[0]?.count, 0);
  const removedAgain = await app.inject({
    method: "DELETE", url: `/api/platform/skills/${bundleSkill.id}`,
    headers: { cookie: admin.cookie, origin: APP },
  });
  assert.equal(removedAgain.statusCode, 404);

  // 10. 平台技能总量上限
  await db.execute(sql`delete from platform_skills where name like 'smoke-plat-%'`);
  await db.execute(sql`
    insert into platform_skills (name, description, content)
    select 'smoke-plat-limit-' || g, '占位技能', 'placeholder'
    from generate_series(1, ${LIMITS.maxPlatformSkills}) as g
  `);
  const overLimit = await uploadSkillTo(app, admin, "/api/platform/skills", "SKILL.md", skillMd("smoke-plat-over"));
  assert.equal(overLimit.statusCode, 409, overLimit.body);
  assert.equal((overLimit.json() as { error: string }).error, "too_many_skills");
  await db.execute(sql`delete from platform_skills where name like 'smoke-plat-%'`);

  const afterCleanup = await app.inject({ method: "GET", url: "/api/platform/skills", headers: { cookie: admin.cookie } });
  assert.equal(afterCleanup.statusCode, 200, afterCleanup.body);
  assert.deepEqual((afterCleanup.json() as { skills: unknown[] }).skills, []);
});
