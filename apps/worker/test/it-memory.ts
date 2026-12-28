
import { startPi, mkWorkspace, check, toolCalls, } from "./it-harness";

export async function scenarioMemoryTool(): Promise<void> {
  console.log("\n[H] 项目记忆：Agent 建议工具只提交待确认建议");
  const ws = await mkWorkspace("memory-tool", {
    defaultProvider: "fake", defaultModel: "fake-1", defaultProjectTrust: "never",
    enableAnalytics: false, quietStartup: true, retry: { enabled: false },
  });
  const h = startPi(ws, { sessionId: "it-memory", scenario: "memory" });
  try {
    await h.rpc.prompt("记录一条长期项目规则");
    await Promise.race([h.settled, h.rpc.closed.then(() => { throw new Error(h.stderr()); })]);
    const call = toolCalls(h.records).find((t) => t.tool === "suggest_project_memory");
    check(call?.isError === false, "suggest_project_memory 使用 JSON schema 注册并执行成功", call);
    check(call?.args.content === "项目统一使用北京时间展示业务日期。", "工具参数保留建议正文", call?.args);
    check(call?.text.includes("等待项目成员确认"), "工具明确不会直接成为正式记忆", call?.text);
  } finally {
    await h.close();
  }
}
