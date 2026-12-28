
import { startPi, mkWorkspace, check, toolCalls, audits, } from "./it-harness";

export async function scenarioFollowUpTool(): Promise<void> {
  console.log("\n[I] 追问建议：suggest_follow_ups 校验形状与 DLP，丢弃密钥并留审计");
  const ws = await mkWorkspace("followups-tool", {
    defaultProvider: "fake", defaultModel: "fake-1", defaultProjectTrust: "never",
    enableAnalytics: false, quietStartup: true, retry: { enabled: false },
  });
  const h = startPi(ws, { sessionId: "it-followups", scenario: "followups" });
  try {
    await h.rpc.prompt("做一个演示站");
    await Promise.race([h.settled, h.rpc.closed.then(() => { throw new Error(h.stderr()); })]);
    const calls = toolCalls(h.records).filter((t) => t.tool === "suggest_follow_ups");
    const valid = calls.find((t) => Array.isArray(t.args?.items) && t.args.items.length === 3);
    const invalid = calls.find((t) => Array.isArray(t.args?.items) && t.args.items.length === 0);
    check(valid?.isError === false, "合法入参的 suggest_follow_ups 执行成功", valid);
    check(valid?.text.includes("已提交 2 条"), "含 AWS 密钥的条目被丢弃，只提交 2 条", valid?.text);
    check(invalid?.isError === true, "空数组入参被拒绝", invalid);
    check(audits(h.records).some((a) => a.rule_id === "follow-up-dlp" && a.action === "observe"), "丢弃密钥条目时留下 phalanx.audit 审计");
    check(!h.records.some((r) => r.type === "extension_error"), "没有 extension_error");
  } finally {
    await h.close();
  }
}
