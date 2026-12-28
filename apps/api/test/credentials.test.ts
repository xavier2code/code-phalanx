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


test("API smoke：模型 Key「设为默认」在双向切换时都生效", async () => {
  const s = await newSession(app);
  const post = (url: string, payload: Record<string, unknown> = {}) =>
    app.inject({
      method: "POST",
      url,
      payload,
      headers: { cookie: s.cookie, origin: APP },
    });
  const list = async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/settings/credentials",
      headers: { cookie: s.cookie },
    });
    assert.equal(res.statusCode, 200, res.body);
    return (res.json() as { credentials: Array<{ id: string; label: string; isDefault: boolean }> }).credentials;
  };
  const assertSingleDefault = async (expectedId: string) => {
    const rows = await list();
    const defaults = rows.filter((c) => c.isDefault);
    assert.equal(defaults.length, 1, `应只有一个默认 Key: ${JSON.stringify(rows)}`);
    assert.equal(defaults[0]?.id, expectedId);
  };

  const first = await post("/api/settings/credentials", {
    provider: "minimax-cn",
    label: "first",
    apiKey: "smoke-default-key-1",
    defaultModel: "model-first",
  });
  assert.equal(first.statusCode, 201, first.body);
  const firstId = (first.json() as { credential: { id: string; isDefault: boolean } }).credential;
  assert.equal(firstId.isDefault, true, "首个 Key 自动设为默认");

  const second = await post("/api/settings/credentials", {
    provider: "minimax-cn",
    label: "second",
    apiKey: "smoke-default-key-2",
    defaultModel: "model-second",
    makeDefault: false,
  });
  assert.equal(second.statusCode, 201, second.body);
  const secondId = (second.json() as { credential: { id: string; isDefault: boolean } }).credential;
  assert.equal(secondId.isDefault, false);
  await assertSingleDefault(firstId.id);

  // 新 Key → 旧 Key 的切换：目标行先于旧默认行被更新时会撞部分唯一索引
  const toSecond = await post(`/api/settings/credentials/${secondId.id}/default`);
  assert.equal(toSecond.statusCode, 200, toSecond.body);
  await assertSingleDefault(secondId.id);

  const toFirst = await post(`/api/settings/credentials/${firstId.id}/default`);
  assert.equal(toFirst.statusCode, 200, toFirst.body);
  await assertSingleDefault(firstId.id);

  // 重复设为当前默认仍保持幂等
  const again = await post(`/api/settings/credentials/${firstId.id}/default`);
  assert.equal(again.statusCode, 200, again.body);
  await assertSingleDefault(firstId.id);

  // 不属于自己的 Key 不能设为默认
  const other = await newSession(app);
  const forbidden = await app.inject({
    method: "POST",
    url: `/api/settings/credentials/${firstId.id}/default`,
    payload: {},
    headers: { cookie: other.cookie, origin: APP },
  });
  assert.equal(forbidden.statusCode, 404);
  await assertSingleDefault(firstId.id);
});
