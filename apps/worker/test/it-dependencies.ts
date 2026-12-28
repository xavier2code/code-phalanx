
import path from "node:path";
import { startPi, mkWorkspace, check, toolCalls, exists, } from "./it-harness";

export async function scenarioDependencyTool(): Promise<void> {
  console.log("\n[J] 依赖申请：只提交官方包与精确版本，不直接下载");
  const ws = await mkWorkspace("dependency-tool", {
    defaultProvider: "fake", defaultModel: "fake-1", defaultProjectTrust: "never",
    enableAnalytics: false, quietStartup: true, retry: { enabled: false },
  });
  const h = startPi(ws, { sessionId: "it-dependency", scenario: "dependency" });
  try {
    await h.rpc.prompt("申请一个数据处理依赖");
    await Promise.race([h.settled, h.rpc.closed.then(() => { throw new Error(h.stderr()); })]);
    const call = toolCalls(h.records).find((tool) => tool.tool === "request_dependencies");
    check(call?.isError === false, "request_dependencies 使用 JSON schema 注册并执行成功", call);
    check(call?.args.dependencies?.[0]?.name === "lodash-es" && call?.args.dependencies?.[0]?.version === "4.17.21", "工具保留包名和精确版本", call?.args);
    check(call?.text.includes("依赖变更集已受理"), "工具只受理申请并等待平台处理", call?.text);
    check(!(await exists(path.join(ws, "site/node_modules/lodash-es"))), "Pi 容器没有直接下载依赖");
    check(!h.records.some((record) => record.type === "extension_error"), "没有 extension_error");
  } finally {
    await h.close();
  }
}
