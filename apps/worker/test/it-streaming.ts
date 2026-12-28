
import { startPi, mkWorkspace, check, } from "./it-harness";

export async function scenarioStreaming(): Promise<void> {
  console.log("\n[E] stream：思考过程与工具关键参数进入事件流");
  const ws = await mkWorkspace("stream", {
    defaultProvider: "fake",
    defaultModel: "fake-1",
    defaultProjectTrust: "never",
    enableAnalytics: false,
    quietStartup: true,
    retry: { enabled: false },
  });
  const h = startPi(ws, { sessionId: "it-stream", scenario: "stream" });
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

    const thinking = h.events
      .filter((e) => e.kind === "thinking_delta")
      .map((e) => (e.payload as { delta?: string }).delta ?? "");
    check(
      thinking.join("") === "先读取产品资料，再决定页面结构。资料齐全，开始生成演示站。",
      "thinking_delta 事件按序发出",
      thinking,
    );
    const text = h.events
      .filter((e) => e.kind === "text_delta")
      .map((e) => (e.payload as { delta?: string }).delta ?? "")
      .join("");
    check(text === "演示站已生成。", "text_delta 不受影响", text);

    const starts = h.events
      .filter((e) => e.kind === "tool_activity")
      .map((e) => e.payload as Record<string, unknown>)
      .filter((p) => p.state === "start");
    check(
      starts.length === 1 && starts[0]?.tool === "read" && starts[0]?.detail === "inputs/01-doc.md",
      "tool_activity 带截断后的关键参数 detail",
      starts,
    );
    const toolEvents = h.events
      .filter((e) => e.kind === "tool_activity")
      .map((e) => e.payload as Record<string, any>);
    const toolEnd = toolEvents.find((event) => event.state === "end");
    check(
      Boolean(toolEnd && toolEnd.toolCallId === starts[0]?.toolCallId && typeof toolEnd.durationMs === "number"),
      "工具 start/end 通过 toolCallId 配对并带耗时",
      toolEvents,
    );
    const messages = h.events.filter((e) => e.kind === "message").map((e) => e.payload as Record<string, any>);
    check(messages.length === 2 && messages.every((message) => message.turnSeq > 0), "权威 assistant 消息带 Turn 关系", messages);
  } finally {
    await h.close();
  }
}
