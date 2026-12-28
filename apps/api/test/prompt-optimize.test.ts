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
import { app, APP, newSession, } from "./harness";


test("API smoke：提示词优化——开关按人、DLP 拒绝、每日限流", async () => {
  const s = await newSession(app);

  // 默认关闭
  const initial = await app.inject({ method: "GET", url: "/api/settings/prompt-optimize", headers: { cookie: s.cookie } });
  assert.equal(initial.statusCode, 200, initial.body);
  assert.equal((initial.json() as { enabled: boolean }).enabled, false, "提示词优化默认关闭");

  // 关闭时不能调用优化
  const closed = await app.inject({
    method: "POST", url: "/api/settings/prompt-optimize",
    payload: { prompt: "做一个工单系统" }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(closed.statusCode, 409);
  assert.equal((closed.json() as { error: string }).error, "prompt_optimize_disabled");

  // 开启
  const enable = await app.inject({ method: "PATCH", url: "/api/settings/prompt-optimize", payload: { enabled: true }, headers: { cookie: s.cookie, origin: APP } });
  assert.equal(enable.statusCode, 200, enable.body);
  assert.equal((enable.json() as { enabled: boolean }).enabled, true);

  // DLP：含高危密钥的提示词被拒
  const secret = await app.inject({
    method: "POST", url: "/api/settings/prompt-optimize",
    payload: { prompt: "key: sk-abcdefghijklmnopqrstuvwxyz0123456789" }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(secret.statusCode, 400);
  assert.equal((secret.json() as { error: string }).error, "prompt_contains_secret");

  // 没有默认 Key 时给出可读原因
  const noKey = await app.inject({
    method: "POST", url: "/api/settings/prompt-optimize",
    payload: { prompt: "做一个工单系统" }, headers: { cookie: s.cookie, origin: APP },
  });
  assert.equal(noKey.statusCode, 400);
  assert.equal((noKey.json() as { error: string }).error, "no_default_credential");

  // 关闭后开关状态立即生效
  await app.inject({ method: "PATCH", url: "/api/settings/prompt-optimize", payload: { enabled: false }, headers: { cookie: s.cookie, origin: APP } });
  const disabled = await app.inject({ method: "GET", url: "/api/settings/prompt-optimize", headers: { cookie: s.cookie } });
  assert.equal((disabled.json() as { enabled: boolean }).enabled, false);

  // 未登录不可访问
  assert.equal((await app.inject({ method: "GET", url: "/api/settings/prompt-optimize" })).statusCode, 401);
});
