import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { users } from "@phalanx/db/schema";
import { db } from "../src/db";
import { app, APP, createProject, newSession } from "./harness";

test("API smoke：成员候选——姓名 / 邮箱模糊搜索、权限、现有成员与禁用账号过滤", async () => {
  const owner = await newSession(app);
  const target = await newSession(app);
  const disabled = await newSession(app);
  const projectId = await createProject(app, owner);
  const marker = `张${Date.now().toString(36)}`;
  await db.update(users).set({ name: `目标${marker}` }).where(eq(users.id, target.userId));
  await db.update(users).set({ name: "李四", status: "disabled" }).where(eq(users.id, disabled.userId));

  const search = async (q: string, cookie = owner.cookie) => app.inject({
    method: "GET",
    url: `/api/projects/${projectId}/member-candidates?q=${encodeURIComponent(q)}`,
    headers: { cookie },
  });

  // 姓名与邮箱片段均可；项目 owner 不出现在候选里
  const byName = await search(marker);
  assert.equal(byName.statusCode, 200, byName.body);
  const byNameUsers = (byName.json() as { users: Array<{ email: string }> }).users;
  assert.equal(byNameUsers.length, 1);
  assert.equal(byNameUsers[0]!.email.includes("@example.invalid"), true);
  assert.equal(byNameUsers.some((u) => u.email.includes("zhangsan")), false, "姓名匹配即可，不依赖邮箱包含姓名");

  const targetEmail = (await db.select({ email: users.email }).from(users).where(eq(users.id, target.userId)))[0]!.email;
  const byEmail = await search(targetEmail.split("@")[0]!);
  assert.equal(byEmail.statusCode, 200, byEmail.body);
  assert.deepEqual((byEmail.json() as { users: Array<{ email: string }> }).users.map((u) => u.email), [targetEmail]);

  // 通配符按字面量处理，不会用 % 拉出全部用户
  const wildcard = await search("%");
  assert.equal(wildcard.statusCode, 200);
  assert.deepEqual((wildcard.json() as { users: unknown[] }).users, []);

  // 空关键词不返回候选
  const empty = await search("");
  assert.deepEqual((empty.json() as { users: unknown[] }).users, []);

  // 禁用账号不出现
  const disabledResult = await search("李四");
  assert.equal(disabledResult.statusCode, 200);
  assert.deepEqual((disabledResult.json() as { users: unknown[] }).users, []);

  // 完整邮箱仍可直接添加；加入后不再出现在候选里
  const added = await app.inject({
    method: "POST",
    url: `/api/projects/${projectId}/members`,
    payload: { email: targetEmail, role: "viewer" },
    headers: { cookie: owner.cookie, origin: APP },
  });
  assert.equal(added.statusCode, 201, added.body);
  const afterAdd = await search(marker);
  assert.deepEqual((afterAdd.json() as { users: unknown[] }).users, []);

  // viewer 只有查看权，不能搜索候选
  const forbidden = await search(marker, target.cookie);
  assert.equal(forbidden.statusCode, 403, forbidden.body);
  assert.equal((forbidden.json() as { error: string }).error, "forbidden");
});
