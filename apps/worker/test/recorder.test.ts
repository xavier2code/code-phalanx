/**
 * RunRecorder 的 text_delta 合并测试：100ms 窗口内合成一条，非文本事件先 flush 保序。
 *
 *   pnpm --filter @phalanx/worker test:unit
 */
import assert from "node:assert/strict";
import { RunRecorder } from "../src/events";

interface Inserted {
  seq: number;
  kind: string;
  payload: Record<string, unknown>;
}

function fakePool() {
  const inserted: Inserted[] = [];
  const pool = {
    query: async (text: string, params?: unknown[]) => {
      if (text.includes("COALESCE")) return { rows: [{ seq: 0 }] };
      if (text.startsWith("INSERT INTO run_events")) {
        inserted.push({ seq: params![1] as number, kind: params![2] as string, payload: JSON.parse(params![3] as string) });
        return { rows: [] };
      }
      throw new Error(`unexpected query: ${text}`);
    },
  };
  return { pool: pool as never, inserted };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// 窗口内多个 delta 合并成一条；timer 到期自动落库
{
  const { pool, inserted } = fakePool();
  const rec = new RunRecorder(pool, "run-1");
  await rec.init();
  await rec.append("text_delta", { delta: "你" });
  await rec.append("text_delta", { delta: "好" });
  await rec.append("text_delta", { delta: "，世界" });
  assert.equal(inserted.length, 0, "窗口内不应立即写库");
  await sleep(180);
  assert.equal(inserted.length, 1, "窗口后应只有一条 text_delta");
  assert.equal(inserted[0]!.kind, "text_delta");
  assert.equal(inserted[0]!.payload.delta, "你好，世界");
  assert.equal(inserted[0]!.seq, 1);
  console.log("✓ 100ms 窗口内多个 delta 合并成一条，timer 到期自动落库");
}

// 非文本事件到来时先 flush，顺序与真实发生顺序一致
{
  const { pool, inserted } = fakePool();
  const rec = new RunRecorder(pool, "run-2");
  await rec.init();
  await rec.append("text_delta", { delta: "第一段" });
  await rec.append("stage", { stage: "code", label: "编写页面" });
  await rec.append("text_delta", { delta: "第二段" });
  await rec.append("status", { status: "running" });
  await sleep(180);
  assert.deepEqual(inserted.map((e) => [e.seq, e.kind, e.payload.delta ?? e.payload.stage ?? e.payload.status]), [
    [1, "text_delta", "第一段"],
    [2, "stage", "code"],
    [3, "text_delta", "第二段"],
    [4, "status", "running"],
  ]);
  console.log("✓ 非文本事件先 flush，seq 顺序正确");
}

// 空 delta 不产生事件；没有后续事件时也不写空行
{
  const { pool, inserted } = fakePool();
  const rec = new RunRecorder(pool, "run-3");
  await rec.init();
  await rec.append("text_delta", { delta: "" });
  await rec.append("text_delta", { delta: "只有文字" });
  await sleep(180);
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0]!.payload.delta, "只有文字");
  console.log("✓ 空 delta 被忽略");
}

console.log("ALL PASSED");
