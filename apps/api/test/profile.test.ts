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
import type { LightMyRequestResponse } from "fastify";
import { sql } from "drizzle-orm";
import { runs, sessionOperations } from "@phalanx/db/schema";
import { db, } from "../src/db";
import { app, APP, newSession, createProject, insertConversation, insertRun, uploadSkillBinaryTo, } from "./harness";


test("API smoke：个人资料、头像上传与个人活跃用量统计", async () => {
  const s = await newSession(app);
  const projectId = await createProject(app, s);

  // 北京时间自然日辅助：today / yesterday / day-2 与 400 天前
  const CN_OFFSET = 8 * 60 * 60 * 1000;
  const DAY = 24 * 60 * 60 * 1000;
  const cnDay = (d: Date) => new Date(d.getTime() + CN_OFFSET).toISOString().slice(0, 10);
  const shiftDay = (key: string, delta: number) =>
    new Date(Date.parse(`${key}T00:00:00Z`) + delta * DAY).toISOString().slice(0, 10);
  const atCn = (dayKey: string, hour = 12) => new Date(`${dayKey}T${String(hour).padStart(2, "0")}:00:00+08:00`);
  const todayKey = cnDay(new Date());
  const yesterdayKey = shiftDay(todayKey, -1);
  const day2Key = shiftDay(todayKey, -2);
  const oldKey = shiftDay(todayKey, -400);

  // 未登录不可读写个人资料与头像
  assert.equal((await app.inject({ method: "GET", url: "/api/settings/profile" })).statusCode, 401);
  assert.equal(
    (await uploadSkillBinaryTo(app, { ...s, cookie: "" }, "/api/settings/avatar", "a.png", Buffer.from("x"), "image/png")).statusCode,
    401,
  );
  assert.equal((await app.inject({ method: "GET", url: `/api/users/${s.userId}/avatar` })).statusCode, 401);

  // 默认资料与零统计
  const initial = await app.inject({ method: "GET", url: "/api/settings/profile", headers: { cookie: s.cookie } });
  assert.equal(initial.statusCode, 200, initial.body);
  const initBody = initial.json() as {
    profile: { id: string; name: string; bio: string; image: string | null; email: string };
    stats: {
      year: { totalTokens: number; inputTokens: number; outputTokens: number; costUsd: number };
      daily: Array<{ date: string; tokens: number; costUsd: number }>;
      dailyPeak: unknown;
      streak: { current: number; todayActive: boolean; lastActiveDate: string | null };
      totalActiveDays: number;
    };
  };
  assert.equal(initBody.profile.name, "Smoke");
  assert.equal(initBody.profile.bio, "");
  assert.equal(initBody.profile.image, null);
  assert.equal(initBody.stats.year.totalTokens, 0);
  assert.equal(initBody.stats.dailyPeak, null);
  assert.equal(initBody.stats.streak.current, 0);
  assert.equal(initBody.stats.totalActiveDays, 0);
  assert.equal(initBody.stats.daily.length, 365, "近一年日序列固定 365 项");
  assert.deepEqual(initBody.stats.daily[0], { date: shiftDay(todayKey, -364), tokens: 0, costUsd: 0 });
  assert.deepEqual(initBody.stats.daily.at(-1), { date: todayKey, tokens: 0, costUsd: 0 });
  assert.ok(initBody.stats.daily.every((d) => d.tokens === 0 && d.costUsd === 0));

  // 校验：空昵称 / 超长简介 / 空 body
  const emptyName = await app.inject({
    method: "PATCH", url: "/api/settings/profile", payload: { name: "   " }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(emptyName.statusCode, 400, emptyName.body);
  const longBio = await app.inject({
    method: "PATCH", url: "/api/settings/profile", payload: { bio: "a".repeat(201) }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(longBio.statusCode, 400, longBio.body);
  const nothing = await app.inject({
    method: "PATCH", url: "/api/settings/profile", payload: {}, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(nothing.statusCode, 400, nothing.body);

  // 修改昵称与简介并去掉首尾空白；会话接口同步返回新资料
  const patched = await app.inject({
    method: "PATCH",
    url: "/api/settings/profile",
    payload: { name: "  新昵称  ", bio: "  会员运营负责人  " },
    headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(patched.statusCode, 200, patched.body);
  const patchedBody = patched.json() as { profile: { name: string; bio: string } };
  assert.equal(patchedBody.profile.name, "新昵称");
  assert.equal(patchedBody.profile.bio, "会员运营负责人");
  const sessionRes = await app.inject({ method: "GET", url: "/api/auth/get-session", headers: { cookie: s.cookie } });
  const sessionUser = (sessionRes.json() as { user: { name: string; bio: string; image: string | null } }).user;
  assert.equal(sessionUser.name, "新昵称");
  assert.equal(sessionUser.bio, "会员运营负责人");
  assert.equal(sessionUser.image, null);

  // 头像：仅按文件头识别 PNG/JPEG/WebP，拒绝 SVG 与伪装文件
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from("fake-png-body"),
  ]);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const fakePng = Buffer.from("not really a png");
  const svgRes = await uploadSkillBinaryTo(app, s, "/api/settings/avatar", "a.svg", svg, "image/svg+xml");
  assert.equal(svgRes.statusCode, 400, svgRes.body);
  assert.equal((svgRes.json() as { error: string }).error, "unsupported_avatar_type");
  const spoofRes = await uploadSkillBinaryTo(app, s, "/api/settings/avatar", "a.png", fakePng, "image/png");
  assert.equal(spoofRes.statusCode, 400, spoofRes.body);
  assert.equal((spoofRes.json() as { error: string }).error, "unsupported_avatar_type");
  const tooBig = Buffer.concat([png.subarray(0, 8), Buffer.alloc(1024 * 1024)]);
  const tooBigRes = await uploadSkillBinaryTo(app, s, "/api/settings/avatar", "big.png", tooBig, "image/png");
  assert.equal(tooBigRes.statusCode, 413, tooBigRes.body);
  assert.equal((tooBigRes.json() as { error: string }).error, "avatar_too_large");

  const up1 = await uploadSkillBinaryTo(app, s, "/api/settings/avatar", "a.png", png, "image/png");
  assert.equal(up1.statusCode, 200, up1.body);
  const image1 = (up1.json() as { image: string }).image;
  assert.match(image1, new RegExp(`^/api/users/${s.userId}/avatar\\?v=`));
  const avatar1 = await app.inject({ method: "GET", url: image1, headers: { cookie: s.cookie } });
  assert.equal(avatar1.statusCode, 200, avatar1.body);
  assert.match(String(avatar1.headers["content-type"]), /^image\/png/);
  assert.equal(String(avatar1.headers["x-content-type-options"]), "nosniff");
  assert.deepEqual(avatar1.rawPayload, png);
  const sessionAfterAvatar = await app.inject({ method: "GET", url: "/api/auth/get-session", headers: { cookie: s.cookie } });
  assert.equal((sessionAfterAvatar.json() as { user: { image: string | null } }).user.image, image1);

  // 重新上传 JPEG 覆盖旧头像，地址版本变化
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("fake-jpeg-body")]);
  const up2 = await uploadSkillBinaryTo(app, s, "/api/settings/avatar", "b.jpg", jpeg, "image/jpeg");
  assert.equal(up2.statusCode, 200, up2.body);
  const image2 = (up2.json() as { image: string }).image;
  assert.notEqual(image2, image1);
  const avatar2 = await app.inject({ method: "GET", url: image2, headers: { cookie: s.cookie } });
  assert.equal(avatar2.statusCode, 200);
  assert.match(String(avatar2.headers["content-type"]), /^image\/jpeg/);
  assert.deepEqual(avatar2.rawPayload, jpeg);

  // 其他登录用户也能读取头像（成员列表展示用）
  const other = await newSession(app);
  const avatarByOther = await app.inject({ method: "GET", url: image2, headers: { cookie: other.cookie } });
  assert.equal(avatarByOther.statusCode, 200);

  // 移除头像后旧地址 404，users.image 置空
  const del = await app.inject({ method: "DELETE", url: "/api/settings/avatar", headers: { cookie: s.cookie, origin: APP } });
  assert.equal(del.statusCode, 200, del.body);
  assert.equal((await app.inject({ method: "GET", url: image2, headers: { cookie: s.cookie } })).statusCode, 404);
  const delAgain = await app.inject({ method: "DELETE", url: "/api/settings/avatar", headers: { cookie: s.cookie, origin: APP } });
  assert.equal(delAgain.statusCode, 200, delAgain.body);
  const sessionAfterDelete = await app.inject({ method: "GET", url: "/api/auth/get-session", headers: { cookie: s.cookie } });
  assert.equal((sessionAfterDelete.json() as { user: { image: string | null } }).user.image, null);

  // 活跃与用量：北京时间自然日；today / yesterday / day-2 连续 3 天，day-400 只计累计活跃
  async function addRunAt(dayKey: string, tokens: { input: number; output: number; read?: number; write?: number }, costUsd: string, hour = 12) {
    const id = await insertRun(s, projectId, `统计-${dayKey}`, "succeeded");
    await db
      .update(runs)
      .set({
        createdAt: atCn(dayKey, hour),
        inputTokens: tokens.input,
        outputTokens: tokens.output,
        cacheReadTokens: tokens.read ?? 0,
        cacheWriteTokens: tokens.write ?? 0,
        costUsd,
        finishedAt: atCn(dayKey, hour),
      })
      .where(sql`${runs.id} = ${id}`);
  }
  // 今天：run 165 tokens + 会话操作 50 tokens = 215；昨天 200；前天 0 tokens（仍算活跃）；400 天前 1000（不计入近一年）
  await addRunAt(todayKey, { input: 100, output: 50, read: 10, write: 5 }, "0.010000");
  const dailyConversationId = await insertConversation(s, projectId);
  await db.insert(sessionOperations).values({
    projectId, conversationId: dailyConversationId, userId: s.userId, kind: "compact", status: "succeeded",
    inputTokens: 30, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0,
    costUsd: "0.005000", createdAt: atCn(todayKey, 13), finishedAt: atCn(todayKey, 13),
  });
  await addRunAt(yesterdayKey, { input: 200, output: 0 }, "0.020000");
  await addRunAt(day2Key, { input: 0, output: 0 }, "0.000000");
  await addRunAt(oldKey, { input: 1000, output: 0 }, "0.500000");

  const statsRes = await app.inject({ method: "GET", url: "/api/settings/profile", headers: { cookie: s.cookie } });
  assert.equal(statsRes.statusCode, 200, statsRes.body);
  const stats = (statsRes.json() as {
    stats: {
      range: { from: string; to: string };
      year: { totalTokens: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costUsd: number };
      daily: Array<{ date: string; tokens: number; costUsd: number }>;
      dailyPeak: { date: string; tokens: number } | null;
      streak: { current: number; todayActive: boolean; lastActiveDate: string | null };
      totalActiveDays: number;
    };
  }).stats;
  assert.equal(stats.range.to, todayKey);
  assert.equal(stats.range.from, shiftDay(todayKey, -364));
  assert.equal(stats.year.totalTokens, 415);
  assert.equal(stats.year.inputTokens, 330);
  assert.equal(stats.year.outputTokens, 70);
  assert.equal(stats.year.cacheReadTokens, 10);
  assert.equal(stats.year.cacheWriteTokens, 5);
  assert.equal(stats.year.costUsd, 0.035);
  assert.deepEqual(stats.dailyPeak, { date: todayKey, tokens: 215 });
  assert.equal(stats.totalActiveDays, 4, "400 天前的活跃仍计入累计");
  assert.equal(stats.streak.current, 3);
  assert.equal(stats.streak.todayActive, true);
  assert.equal(stats.streak.lastActiveDate, todayKey);
  // 日序列：覆盖近 365 天、升序补零；今天合并 run 与会话操作，400 天前不进入
  const daily = stats.daily;
  assert.equal(daily.length, 365);
  assert.deepEqual(daily[0], { date: shiftDay(todayKey, -364), tokens: 0, costUsd: 0 });
  assert.ok(daily.every((d, i) => i === 0 || daily[i - 1].date < d.date), "daily 按日期升序且不重复");
  assert.deepEqual(daily.find((d) => d.date === todayKey), { date: todayKey, tokens: 215, costUsd: 0.015 });
  assert.deepEqual(daily.find((d) => d.date === yesterdayKey), { date: yesterdayKey, tokens: 200, costUsd: 0.02 });
  assert.deepEqual(daily.find((d) => d.date === day2Key), { date: day2Key, tokens: 0, costUsd: 0 });
  assert.equal(daily.some((d) => d.date === oldKey), false, "400 天前不进入近一年日序列");
  assert.equal(daily.reduce((sum, d) => sum + d.tokens, 0), stats.year.totalTokens);

  // 另一位用户昨天、前天活跃、今天尚未活跃：连续活跃从昨天往前算，数据互不串
  const otherConversationId = await insertConversation(other, projectId);
  await db.insert(runs).values({
    projectId, conversationId: otherConversationId, userId: other.userId, prompt: "other-yesterday", materialIds: [],
    agentSessionId: randomUUID(),
    provider: "custom", model: "smoke-model", status: "succeeded",
    inputTokens: 7, outputTokens: 3, createdAt: atCn(yesterdayKey), finishedAt: atCn(yesterdayKey),
  });
  await db.insert(runs).values({
    projectId, conversationId: otherConversationId, userId: other.userId, prompt: "other-day2", materialIds: [],
    agentSessionId: randomUUID(),
    provider: "custom", model: "smoke-model", status: "succeeded",
    inputTokens: 5, outputTokens: 0, createdAt: atCn(day2Key), finishedAt: atCn(day2Key),
  });
  const otherRes = await app.inject({ method: "GET", url: "/api/settings/profile", headers: { cookie: other.cookie } });
  assert.equal(otherRes.statusCode, 200, otherRes.body);
  const otherStats = (otherRes.json() as {
    stats: {
      year: { totalTokens: number };
      daily: Array<{ date: string; tokens: number; costUsd: number }>;
      dailyPeak: { date: string; tokens: number } | null;
      streak: { current: number; todayActive: boolean; lastActiveDate: string | null };
      totalActiveDays: number;
    };
  }).stats;
  assert.equal(otherStats.year.totalTokens, 15);
  assert.deepEqual(otherStats.dailyPeak, { date: yesterdayKey, tokens: 10 });
  assert.equal(otherStats.streak.current, 2);
  assert.equal(otherStats.streak.todayActive, false);
  assert.equal(otherStats.streak.lastActiveDate, yesterdayKey);
  assert.equal(otherStats.totalActiveDays, 2);
  // 日序列同样按用户隔离
  assert.equal(otherStats.daily.length, 365);
  assert.deepEqual(otherStats.daily.find((d) => d.date === todayKey), { date: todayKey, tokens: 0, costUsd: 0 });
  assert.deepEqual(otherStats.daily.find((d) => d.date === yesterdayKey), { date: yesterdayKey, tokens: 10, costUsd: 0 });
  assert.deepEqual(otherStats.daily.find((d) => d.date === day2Key), { date: day2Key, tokens: 5, costUsd: 0 });
  assert.equal(otherStats.daily.reduce((sum, d) => sum + d.tokens, 0), 15);
  assert.equal(otherStats.daily.some((d) => d.tokens === 215), false, "他人的日序列不串入当前用户数据");
});


test("API smoke：登录「记住我」——勾选持久 cookie，未勾选浏览器会话 cookie", async () => {
  const code = `smoke-remember-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await db.execute(
    sql`insert into invites (code, note, expires_at) values (${code}, 'smoke', now() + interval '1 day')`,
  );
  const email = `remember-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.invalid`;
  const password = "smoke-test-password-123";
  const reg = await app.inject({
    method: "POST",
    url: "/api/register",
    payload: { name: "Remember", email, password, inviteCode: code },
    headers: { origin: APP },
  });
  assert.equal(reg.statusCode, 201, `register ${reg.statusCode}: ${reg.body}`);

  const cookiesOf = (res: LightMyRequestResponse): string[] => {
    const raw = res.headers["set-cookie"];
    return Array.isArray(raw) ? raw : raw ? [raw] : [];
  };
  const signIn = (rememberMe: boolean) =>
    app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      payload: { email, password, rememberMe },
      headers: { origin: APP },
    });

  const remembered = await signIn(true);
  assert.equal(remembered.statusCode, 200, remembered.body);
  const rememberedCookies = cookiesOf(remembered);
  const rememberedSession = rememberedCookies.find((c) => c.includes("session_token"));
  assert.ok(rememberedSession, `缺少会话 cookie: ${JSON.stringify(rememberedCookies)}`);
  assert.match(rememberedSession, /Max-Age=2592000/i, "记住我应写 30 天持久 cookie");
  assert.equal(rememberedCookies.some((c) => c.includes("dont_remember")), false);

  const sessionOnly = await signIn(false);
  assert.equal(sessionOnly.statusCode, 200, sessionOnly.body);
  const sessionOnlyCookies = cookiesOf(sessionOnly);
  const sessionOnlySession = sessionOnlyCookies.find((c) => c.includes("session_token"));
  assert.ok(sessionOnlySession, `缺少会话 cookie: ${JSON.stringify(sessionOnlyCookies)}`);
  assert.doesNotMatch(sessionOnlySession, /Max-Age=/i, "不记住时应写浏览器会话 cookie");
  assert.ok(
    sessionOnlyCookies.some((c) => c.includes("dont_remember")),
    `缺少 dont_remember cookie: ${JSON.stringify(sessionOnlyCookies)}`,
  );
});
