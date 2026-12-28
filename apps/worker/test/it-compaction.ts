import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { compactionEndLabel, type CompactionPayload } from "@phalanx/shared";
import { startPi, mkWorkspace, check, } from "./it-harness";

export async function scenarioCompaction(): Promise<void> {
  console.log("\n[D] compact：阈值触发自动压缩，事件归一化与摘要 usage 累计");
  const ws = await mkWorkspace("compact", {
    defaultProvider: "fake",
    defaultModel: "fake-1",
    defaultProjectTrust: "never",
    enableAnalytics: false,
    quietStartup: true,
    retry: { enabled: false },
    // 测试消息文本很小；调小保留窗口，让 pi 的切点算法有可总结的历史
    compaction: { keepRecentTokens: 1 },
  });
  const h = startPi(ws, { sessionId: "it-compact", scenario: "compact" });
  try {
    const res = await h.rpc.prompt("做一个演示站");
    check(res.success === true, "prompt 被 pi 受理", res);

    const outcome = await Promise.race([
      h.settled,
      h.rpc.closed.then(() => {
        throw new Error(`pi 提前退出\n${h.stderr()}`);
      }),
    ]);
    check(outcome.aborted === false, "agent_settled aborted=false");
    check(h.normalizer.lastStopReason === "stop", "最后一条 assistant stopReason=stop", h.normalizer.lastStopReason);

    const compactEvents = h.events
      .filter((e) => e.kind === "compaction")
      .map((e) => e.payload as Record<string, any>);
    check(compactEvents.length === 2, "发出一对 compaction start/end 事件", compactEvents);
    check(
      compactEvents[0]?.state === "start" && compactEvents[0]?.reason === "threshold",
      "start 事件 reason=threshold",
      compactEvents[0],
    );
    const end = compactEvents[1] ?? {};
    check(
      end.state === "end" && end.reason === "threshold" && end.aborted === false && !end.errorMessage,
      "end 事件成功且无 errorMessage",
      end,
    );
    check(
      typeof end.tokensBefore === "number" &&
        typeof end.estimatedTokensAfter === "number" &&
        end.tokensBefore > end.estimatedTokensAfter,
      "tokensBefore > estimatedTokensAfter",
      end,
    );
    check(!("summary" in end), "事件 payload 不携带摘要原文", end);

    // 三次模型调用：首轮 toolUse（input 190000）+ 压缩摘要（默认 1234/56）+ 最终回复（默认 1234/56）
    check(
      h.normalizer.usage.inputTokens === 190_000 + 1234 * 2,
      "usage 含压缩摘要调用（input）",
      h.normalizer.usage.inputTokens,
    );
    check(h.normalizer.usage.outputTokens === 56 * 3, "usage 含压缩摘要调用（output）", h.normalizer.usage.outputTokens);
    check(h.normalizer.usage.turnCount === 2, "压缩不额外计入轮次", h.normalizer.usage.turnCount);

    const entries = await readdir(path.join(ws, ".pi-sessions"), { recursive: true });
    const sessionFile = entries.find((f) => f.endsWith(".jsonl"));
    const jsonl = sessionFile ? await readFile(path.join(ws, ".pi-sessions", sessionFile), "utf8") : "";
    check(/"type":\s*"compaction"/.test(jsonl), "会话 JSONL 追加了 compaction 条目");

    // 与 GET /projects/:id/runs 的 compacted 判定同口径：存在未中止、无错误的 end 事件
    const compacted = h.events.some((e) => {
      if (e.kind !== "compaction") return false;
      const p = e.payload as Record<string, any>;
      return p.state === "end" && !p.aborted && !p.errorMessage;
    });
    check(compacted === true, "该运行应被标记为「整理过历史」（compacted=true）");
    // 文案：面向非技术用户，说明早期内容被整理成摘要并给出前后规模
    const label = compactionEndLabel(end as CompactionPayload);
    check(
      typeof label === "string" && label.includes("整理成摘要") && /→/.test(label),
      "压缩完成文案口语化且含前后规模",
      label,
    );
  } finally {
    await h.close();
  }
}
