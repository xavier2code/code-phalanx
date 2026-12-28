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
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { strToU8, zipSync } from "fflate";
import { LIMITS } from "@phalanx/shared";
import { db, pool } from "../src/db";
import { app, APP, newSession, createProject, uploadSkill, uploadSkillBinary, uploadSkillBundle, skillMd, } from "./harness";


test("API smoke：项目自定义技能上传、查看、编辑、校验、权限与删除", async () => {
  const s = await newSession(app);
  const projectId = await createProject(app, s);

  const valid = "---\nname: retail-demo\ndescription: 把零售资料做成可交互演示站\n---\n\n# 步骤\n\n先读资料再改页面。\n";
  const created = await uploadSkill(app, s, projectId, "SKILL.md", valid);
  assert.equal(created.statusCode, 201, created.body);
  const skill = (created.json() as { skill: { id: string; name: string; description: string; content?: string } }).skill;
  assert.equal(skill.name, "retail-demo");
  assert.equal(skill.description, "把零售资料做成可交互演示站");
  assert.equal(skill.content, undefined, "响应不回传正文");

  // 列表不带正文，详情带完整 SKILL.md
  const list = await app.inject({ method: "GET", url: `/api/projects/${projectId}/skills`, headers: { cookie: s.cookie } });
  assert.equal(list.statusCode, 200, list.body);
  const listed = (list.json() as { skills: Array<{ content?: string }> }).skills;
  assert.equal(listed[0]?.content, undefined, "列表不回传正文");
  const detail = await app.inject({ method: "GET", url: `/api/projects/${projectId}/skills/${skill.id}`, headers: { cookie: s.cookie } });
  assert.equal(detail.statusCode, 200, detail.body);
  assert.equal((detail.json() as { skill: { content: string } }).skill.content, valid);

  // 同名冲突
  const dup = await uploadSkill(app, s, projectId, "other.md", valid);
  assert.equal(dup.statusCode, 409);
  assert.equal((dup.json() as { error: string }).error, "skill_name_exists");

  // 原内置名 build-site 现在只是普通技能名，可上传；上传后删除避免影响后续用例
  const formerlyReserved = await uploadSkill(
    app, s, projectId, "SKILL.md",
    "---\nname: build-site\ndescription: 项目自定义生成流程\n---\n\n正文\n",
  );
  assert.equal(formerlyReserved.statusCode, 201, formerlyReserved.body);
  const formerlyReservedId = (formerlyReserved.json() as { skill: { id: string } }).skill.id;
  const formerlyReservedDelete = await app.inject({ method: "DELETE", url: `/api/projects/${projectId}/skills/${formerlyReservedId}`, headers: { cookie: s.cookie } });
  assert.equal(formerlyReservedDelete.statusCode, 200);

  // 非法 frontmatter
  const invalid = await uploadSkill(app, s, projectId, "bad.md", "# 没有 frontmatter\n");
  assert.equal(invalid.statusCode, 400);
  assert.equal((invalid.json() as { error: string }).error, "invalid_skill");

  // 非 .md
  const wrongType = await uploadSkill(app, s, projectId, "skill.txt", valid);
  assert.equal(wrongType.statusCode, 400);
  assert.equal((wrongType.json() as { error: string }).error, "unsupported_file_type");

  // 含高危密钥（DLP 与守卫 / 材料同一份规则）
  const secret = await uploadSkill(
    app, s, projectId, "secret.md",
    "---\nname: leaky\ndescription: 带密钥\n---\n\nkey: sk-abcdefghijklmnopqrstuvwxyz0123456789\n",
  );
  assert.equal(secret.statusCode, 400);
  assert.equal((secret.json() as { error: string }).error, "skill_contains_secret");

  // 在线编辑：校验与上传一致（frontmatter / 密钥），原内置名也可使用
  const badPatch = await app.inject({
    method: "PATCH", url: `/api/projects/${projectId}/skills/${skill.id}`,
    payload: { content: "# 没有 frontmatter\n" }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(badPatch.statusCode, 400);
  assert.equal((badPatch.json() as { error: string }).error, "invalid_skill");
  const reservedPatch = await app.inject({
    method: "PATCH", url: `/api/projects/${projectId}/skills/${skill.id}`,
    payload: { content: "---\nname: build-site\ndescription: 伪装内置技能\n---\n\n正文\n" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(reservedPatch.statusCode, 200, reservedPatch.body);
  assert.equal((reservedPatch.json() as { skill: { name: string } }).skill.name, "build-site");
  const secretPatch = await app.inject({
    method: "PATCH", url: `/api/projects/${projectId}/skills/${skill.id}`,
    payload: { content: "---\nname: retail-demo\ndescription: 带密钥\n---\n\nkey: sk-abcdefghijklmnopqrstuvwxyz0123456789\n" },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(secretPatch.statusCode, 400);
  assert.equal((secretPatch.json() as { error: string }).error, "skill_contains_secret");

  // 保存编辑：改名 / 改描述 / 改正文，响应只回摘要，详情与列表同步
  const edited = "---\nname: retail-demo-v2\ndescription: 更新后的零售演示技能\n---\n\n# 步骤\n\n先核对数据口径，再改页面。\n";
  const patched = await app.inject({
    method: "PATCH", url: `/api/projects/${projectId}/skills/${skill.id}`,
    payload: { content: edited }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(patched.statusCode, 200, patched.body);
  const patchedSkill = (patched.json() as { skill: { name: string; description: string; content?: string } }).skill;
  assert.equal(patchedSkill.name, "retail-demo-v2");
  assert.equal(patchedSkill.description, "更新后的零售演示技能");
  assert.equal(patchedSkill.content, undefined, "响应不回传正文");
  const detailAfterEdit = await app.inject({
    method: "GET", url: `/api/projects/${projectId}/skills/${skill.id}`, headers: { cookie: s.cookie },
  });
  assert.equal(detailAfterEdit.statusCode, 200, detailAfterEdit.body);
  assert.equal((detailAfterEdit.json() as { skill: { content: string } }).skill.content, edited);
  const listAfterEdit = await app.inject({ method: "GET", url: `/api/projects/${projectId}/skills`, headers: { cookie: s.cookie } });
  assert.equal((listAfterEdit.json() as { skills: Array<{ name: string }> }).skills[0]?.name, "retail-demo-v2");

  // 改名撞上已有技能 → 409
  const second = await uploadSkill(app, s, projectId, "second.md", "---\nname: second-skill\ndescription: 第二个技能\n---\n\n正文\n");
  assert.equal(second.statusCode, 201, second.body);
  const secondId = (second.json() as { skill: { id: string } }).skill.id;
  const conflict = await app.inject({
    method: "PATCH", url: `/api/projects/${projectId}/skills/${skill.id}`,
    payload: { content: edited.replace("retail-demo-v2", "second-skill") },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(conflict.statusCode, 409);
  assert.equal((conflict.json() as { error: string }).error, "skill_name_exists");
  const removeSecond = await app.inject({
    method: "DELETE", url: `/api/projects/${projectId}/skills/${secondId}`, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(removeSecond.statusCode, 200, removeSecond.body);

  // viewer 可读列表与详情，不可编辑
  const viewer = await newSession(app);
  await db.execute(sql`insert into project_members (project_id, user_id, role) values (${projectId}, ${viewer.userId}, 'viewer')`);
  const viewerRead = await app.inject({ method: "GET", url: `/api/projects/${projectId}/skills`, headers: { cookie: viewer.cookie } });
  assert.equal(viewerRead.statusCode, 200, viewerRead.body);
  const viewerSkills = (viewerRead.json() as { skills: Array<{ id: string; name: string }> }).skills;
  assert.equal(viewerSkills.length, 1);
  assert.equal(viewerSkills[0]?.name, "retail-demo-v2");
  const viewerDetail = await app.inject({
    method: "GET", url: `/api/projects/${projectId}/skills/${skill.id}`, headers: { cookie: viewer.cookie },
  });
  assert.equal(viewerDetail.statusCode, 200, viewerDetail.body);
  assert.equal((viewerDetail.json() as { skill: { content: string } }).skill.content, edited);
  const viewerWrite = await uploadSkill(
    app, viewer, projectId, "viewer.md",
    "---\nname: viewer-skill\ndescription: 越权上传\n---\n\n正文\n",
  );
  assert.equal(viewerWrite.statusCode, 403);
  const viewerPatch = await app.inject({
    method: "PATCH", url: `/api/projects/${projectId}/skills/${skill.id}`,
    payload: { content: valid }, headers: { cookie: viewer.cookie, origin: APP },
  });
  assert.equal(viewerPatch.statusCode, 403);
  const viewerDelete = await app.inject({
    method: "DELETE", url: `/api/projects/${projectId}/skills/${skill.id}`, headers: { cookie: viewer.cookie, origin: APP },
  });
  assert.equal(viewerDelete.statusCode, 403);

  // 归档后不可修改
  await db.execute(sql`update projects set status = 'archived', archived_at = now() where id = ${projectId}`);
  const archivedUpload = await uploadSkill(
    app, s, projectId, "archived.md",
    "---\nname: archived-skill\ndescription: 归档后上传\n---\n\n正文\n",
  );
  assert.equal(archivedUpload.statusCode, 409);
  assert.equal((archivedUpload.json() as { error: string }).error, "project_archived");
  const archivedPatch = await app.inject({
    method: "PATCH", url: `/api/projects/${projectId}/skills/${skill.id}`,
    payload: { content: edited }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(archivedPatch.statusCode, 409);
  assert.equal((archivedPatch.json() as { error: string }).error, "project_archived");
  const archivedDelete = await app.inject({
    method: "DELETE", url: `/api/projects/${projectId}/skills/${skill.id}`, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(archivedDelete.statusCode, 409);
  await db.execute(sql`update projects set status = 'active', archived_at = null where id = ${projectId}`);

  // 删除与不存在
  const removed = await app.inject({
    method: "DELETE", url: `/api/projects/${projectId}/skills/${skill.id}`, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(removed.statusCode, 200, removed.body);
  const removedAgain = await app.inject({
    method: "DELETE", url: `/api/projects/${projectId}/skills/${skill.id}`, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(removedAgain.statusCode, 404);
  const missingDetail = await app.inject({
    method: "GET", url: `/api/projects/${projectId}/skills/${skill.id}`, headers: { cookie: s.cookie },
  });
  assert.equal(missingDetail.statusCode, 404);
  assert.equal((missingDetail.json() as { error: string }).error, "skill_not_found");
  const missingPatch = await app.inject({
    method: "PATCH", url: `/api/projects/${projectId}/skills/${skill.id}`,
    payload: { content: edited }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(missingPatch.statusCode, 404);
  assert.equal((missingPatch.json() as { error: string }).error, "skill_not_found");
  const afterDelete = await app.inject({ method: "GET", url: `/api/projects/${projectId}/skills`, headers: { cookie: s.cookie } });
  assert.equal((afterDelete.json() as { skills: unknown[] }).skills.length, 0);
});


test("API smoke：多文件技能包（文件夹 / zip）上传、存储、校验与级联删除", async () => {
  const s = await newSession(app);
  const projectId = await createProject(app, s);

  // 1. 选择文件夹（files + paths）：带顶层目录、脚本 / 参考文档 / 二进制素材与系统垃圾文件
  const pdfManifest = skillMd("pdf-tools", "处理 PDF 的技能包");
  const iconBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02]);
  const folder = await uploadSkillBundle(app, s, projectId, [
    { path: "pdf-tools/SKILL.md", data: pdfManifest },
    { path: "pdf-tools/scripts/run.sh", data: "#!/usr/bin/env bash\necho ok\n" },
    { path: "pdf-tools/references/formats.md", data: "# 支持格式\n\n- PDF\n" },
    { path: "pdf-tools/assets/icon.png", data: iconBytes },
    { path: "pdf-tools/.DS_Store", data: "junk" },
  ]);
  assert.equal(folder.statusCode, 201, folder.body);
  const pdfSkill = (folder.json() as {
    skill: { id: string; name: string; fileCount: number; content?: string };
  }).skill;
  assert.equal(pdfSkill.name, "pdf-tools");
  assert.equal(pdfSkill.fileCount, 4, "SKILL.md + 3 个附带文件（.DS_Store 被忽略）");
  assert.equal(pdfSkill.content, undefined, "写响应不回传正文");

  const list = await app.inject({
    method: "GET", url: `/api/projects/${projectId}/skills`, headers: { cookie: s.cookie },
  });
  assert.equal(list.statusCode, 200, list.body);
  const listed = (list.json() as { skills: Array<{ fileCount: number; content?: string }> }).skills;
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.fileCount, 4);
  assert.equal(listed[0]?.content, undefined, "列表不回传正文");

  const detail = await app.inject({
    method: "GET", url: `/api/projects/${projectId}/skills/${pdfSkill.id}`, headers: { cookie: s.cookie },
  });
  assert.equal(detail.statusCode, 200, detail.body);
  const pdfDetail = (detail.json() as {
    skill: { content: string; fileCount: number; files: Array<{ path: string; sizeBytes: number }> };
  }).skill;
  assert.equal(pdfDetail.content, pdfManifest);
  assert.equal(pdfDetail.fileCount, 4);
  assert.deepEqual(
    pdfDetail.files.map((f) => f.path),
    ["assets/icon.png", "references/formats.md", "scripts/run.sh"],
  );
  assert.equal(pdfDetail.files[0]?.sizeBytes, iconBytes.length);
  assert.equal(pdfDetail.files.some((f) => f.path === "SKILL.md"), false, "SKILL.md 不重复出现在附带文件里");

  // 数据库按相对路径保存原始字节
  const stored = await pool.query<{ path: string; size_bytes: number; hex: string }>(
    `SELECT f.path, f.size_bytes, encode(f.data, 'hex') AS hex
       FROM project_skill_files f JOIN project_skills s ON s.id = f.skill_id
      WHERE s.project_id = $1 ORDER BY f.path`,
    [projectId],
  );
  assert.deepEqual(
    stored.rows.map((r) => r.path),
    ["assets/icon.png", "references/formats.md", "scripts/run.sh"],
  );
  assert.equal(stored.rows[0]?.size_bytes, iconBytes.length);
  assert.equal(stored.rows[0]?.hex, iconBytes.toString("hex"));

  // 2. zip 技能包：顶层目录 + __MACOSX / .DS_Store 垃圾项
  const excelManifest = skillMd("excel-tools", "处理表格的 zip 技能包");
  const zipBytes = Buffer.from(
    zipSync({
      "excel-tools/SKILL.md": strToU8(excelManifest),
      "excel-tools/scripts/convert.py": strToU8("print('ok')\n"),
      "__MACOSX/._SKILL.md": strToU8("junk"),
      "excel-tools/.DS_Store": strToU8("junk"),
    }),
  );
  const zipped = await uploadSkillBinary(app, s, projectId, "excel-tools.zip", zipBytes, "application/zip");
  assert.equal(zipped.statusCode, 201, zipped.body);
  const excelSkill = (zipped.json() as {
    skill: { id: string; name: string; fileCount: number; content?: string };
  }).skill;
  assert.equal(excelSkill.name, "excel-tools");
  assert.equal(excelSkill.fileCount, 2);
  assert.equal(excelSkill.content, undefined);
  const excelDetailRes = await app.inject({
    method: "GET", url: `/api/projects/${projectId}/skills/${excelSkill.id}`, headers: { cookie: s.cookie },
  });
  assert.equal(excelDetailRes.statusCode, 200, excelDetailRes.body);
  const excelDetail = (excelDetailRes.json() as {
    skill: { content: string; fileCount: number; files: Array<{ path: string; sizeBytes: number }> };
  }).skill;
  assert.equal(excelDetail.content, excelManifest);
  assert.deepEqual(excelDetail.files, [
    { path: "scripts/convert.py", sizeBytes: Buffer.byteLength("print('ok')\n") },
  ]);

  // 3. 在线编辑 SKILL.md 不改动附带文件
  const editedManifest = skillMd("excel-tools-v2", "改名后的 zip 技能包");
  const patched = await app.inject({
    method: "PATCH", url: `/api/projects/${projectId}/skills/${excelSkill.id}`,
    payload: { content: editedManifest }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(patched.statusCode, 200, patched.body);
  const patchedSkill = (patched.json() as { skill: { name: string; fileCount: number; content?: string } }).skill;
  assert.equal(patchedSkill.name, "excel-tools-v2");
  assert.equal(patchedSkill.fileCount, 2);
  assert.equal(patchedSkill.content, undefined);
  const excelAfterPatch = await app.inject({
    method: "GET", url: `/api/projects/${projectId}/skills/${excelSkill.id}`, headers: { cookie: s.cookie },
  });
  const excelAfter = (excelAfterPatch.json() as {
    skill: { content: string; files: Array<{ path: string; sizeBytes: number }> };
  }).skill;
  assert.equal(excelAfter.content, editedManifest);
  assert.equal(excelAfter.files.length, 1);

  // 4. 路径穿越、绝对路径、隐藏文件、扩展名限制、嵌套清单、缺失清单、重复文件与空文件
  const traversal = await uploadSkillBundle(app, s, projectId, [
    { path: "bad/SKILL.md", data: skillMd("bad-traversal") },
    { path: "bad/../evil.sh", data: "echo evil\n" },
  ]);
  assert.equal(traversal.statusCode, 400, traversal.body);
  assert.equal((traversal.json() as { error: string }).error, "invalid_skill");

  const absolute = await uploadSkillBundle(app, s, projectId, [
    { path: "SKILL.md", data: skillMd("bad-absolute") },
    { path: "/etc/passwd", data: "root:x:0:0\n" },
  ]);
  assert.equal(absolute.statusCode, 400, absolute.body);
  assert.equal((absolute.json() as { error: string }).error, "invalid_skill");

  const hidden = await uploadSkillBundle(app, s, projectId, [
    { path: "SKILL.md", data: skillMd("bad-hidden") },
    { path: ".env", data: "A=1\n" },
  ]);
  assert.equal(hidden.statusCode, 400, hidden.body);
  assert.equal((hidden.json() as { error: string }).error, "invalid_skill");

  const blockedExt = await uploadSkillBundle(app, s, projectId, [
    { path: "SKILL.md", data: skillMd("bad-ext") },
    { path: "bin/tool.exe", data: "MZ" },
  ]);
  assert.equal(blockedExt.statusCode, 400, blockedExt.body);
  assert.equal((blockedExt.json() as { error: string }).error, "unsupported_file_type");

  const nested = await uploadSkillBundle(app, s, projectId, [
    { path: "SKILL.md", data: skillMd("nested-manifest") },
    { path: "sub/SKILL.md", data: skillMd("inner") },
  ]);
  assert.equal(nested.statusCode, 400, nested.body);
  assert.equal((nested.json() as { error: string }).error, "invalid_skill");

  const missing = await uploadSkillBundle(app, s, projectId, [
    { path: "only/scripts/run.sh", data: "echo hi\n" },
  ]);
  assert.equal(missing.statusCode, 400, missing.body);
  assert.equal((missing.json() as { error: string }).error, "invalid_skill");

  const duplicate = await uploadSkillBundle(
    app,
    s,
    projectId,
    [
      { path: "SKILL.md", data: skillMd("duplicate-file") },
      { path: "scripts/a.sh", data: "one\n" },
      { path: "scripts/a.sh", data: "two\n" },
    ],
    { paths: ["SKILL.md", "scripts/a.sh", "scripts/a.sh"] },
  );
  assert.equal(duplicate.statusCode, 400, duplicate.body);
  assert.equal((duplicate.json() as { error: string }).error, "invalid_skill");

  const emptyExtra = await uploadSkillBundle(app, s, projectId, [
    { path: "SKILL.md", data: skillMd("empty-extra") },
    { path: "scripts/empty.sh", data: "" },
  ]);
  assert.equal(emptyExtra.statusCode, 400, emptyExtra.body);
  assert.equal((emptyExtra.json() as { error: string }).error, "empty_file");

  // 5. 附带文件含密钥（文本走 DLP）
  const secretExtra = await uploadSkillBundle(app, s, projectId, [
    { path: "SKILL.md", data: skillMd("leaky-extra") },
    { path: "scripts/leak.txt", data: "key: sk-abcdefghijklmnopqrstuvwxyz0123456789\n" },
  ]);
  assert.equal(secretExtra.statusCode, 400, secretExtra.body);
  assert.equal((secretExtra.json() as { error: string }).error, "skill_contains_secret");

  // 6. 数量与大小限制
  const tooMany = await uploadSkillBundle(app, s, projectId, [
    { path: "SKILL.md", data: skillMd("too-many-files") },
    ...Array.from({ length: LIMITS.maxSkillFiles }, (_, i) => ({
      path: `notes/${String(i).padStart(2, "0")}.txt`,
      data: "x",
    })),
  ]);
  assert.equal(tooMany.statusCode, 400, tooMany.body);
  assert.equal((tooMany.json() as { error: string }).error, "too_many_skill_files");

  const bigExtra = await uploadSkillBundle(app, s, projectId, [
    { path: "SKILL.md", data: skillMd("big-extra") },
    { path: "assets/big.bin.png", data: Buffer.alloc(LIMITS.maxSkillFileBytes + 1, 0x61) },
  ]);
  assert.equal(bigExtra.statusCode, 413, bigExtra.body);
  assert.equal((bigExtra.json() as { error: string }).error, "skill_file_too_large");

  const tooBig = await uploadSkillBundle(app, s, projectId, [
    { path: "SKILL.md", data: skillMd("too-big-bundle") },
    ...Array.from({ length: 3 }, (_, i) => ({
      path: `assets/part-${i}.png`,
      data: Buffer.alloc(1800 * 1024, 0),
    })),
  ]);
  assert.equal(tooBig.statusCode, 413, tooBig.body);
  assert.equal((tooBig.json() as { error: string }).error, "skill_too_large");

  // 7. 损坏的 zip 与 zip-slip
  const brokenZip = await uploadSkillBinary(
    app, s, projectId, "broken.zip", Buffer.from("not a zip file"), "application/zip",
  );
  assert.equal(brokenZip.statusCode, 400, brokenZip.body);
  assert.equal((brokenZip.json() as { error: string }).error, "invalid_skill");

  const slipZip = Buffer.from(
    zipSync({
      "SKILL.md": strToU8(skillMd("zip-slip")),
      "../escape.sh": strToU8("echo escape\n"),
    }),
  );
  const slip = await uploadSkillBinary(app, s, projectId, "slip.zip", slipZip, "application/zip");
  assert.equal(slip.statusCode, 400, slip.body);
  assert.equal((slip.json() as { error: string }).error, "invalid_skill");

  // 8. 权限与归档沿用同一门禁
  const viewer = await newSession(app);
  await db.execute(sql`insert into project_members (project_id, user_id, role) values (${projectId}, ${viewer.userId}, 'viewer')`);
  const viewerBundle = await uploadSkillBundle(app, viewer, projectId, [
    { path: "SKILL.md", data: skillMd("viewer-bundle") },
  ]);
  assert.equal(viewerBundle.statusCode, 403, viewerBundle.body);

  await db.execute(sql`update projects set status = 'archived', archived_at = now() where id = ${projectId}`);
  const archivedBundle = await uploadSkillBundle(app, s, projectId, [
    { path: "SKILL.md", data: skillMd("archived-bundle") },
  ]);
  assert.equal(archivedBundle.statusCode, 409, archivedBundle.body);
  assert.equal((archivedBundle.json() as { error: string }).error, "project_archived");
  await db.execute(sql`update projects set status = 'active', archived_at = null where id = ${projectId}`);

  // 9. 删除技能级联删除附带文件
  const removed = await app.inject({
    method: "DELETE", url: `/api/projects/${projectId}/skills/${excelSkill.id}`, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(removed.statusCode, 200, removed.body);
  const leftover = await pool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM project_skill_files WHERE skill_id = $1`,
    [excelSkill.id],
  );
  assert.equal(leftover.rows[0]?.count, 0);
  const pdfStill = await app.inject({
    method: "GET", url: `/api/projects/${projectId}/skills/${pdfSkill.id}`, headers: { cookie: s.cookie },
  });
  assert.equal(pdfStill.statusCode, 200, pdfStill.body);
  assert.equal((pdfStill.json() as { skill: { files: unknown[] } }).skill.files.length, 3);
});
