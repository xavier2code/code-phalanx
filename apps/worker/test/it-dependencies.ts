import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { GenerateRunRow } from "../src/workspace";
import { check, exists, fakeRecorder, mkWorkspace, startPi, toolCalls } from "./it-harness";

process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.CREDENTIALS_ENC_KEY ??= "0".repeat(64);
const { startDependencyMcpChannel } = await import("../src/dependency-mcp-channel");

export async function scenarioDependencyTool(): Promise<void> {
  console.log("\n[J] 同步依赖 MCP：Worker 完成后工具才返回");
  const ws = await mkWorkspace("dependency-tool", {
    defaultProvider: "fake",
    defaultModel: "fake-1",
    defaultProjectTrust: "never",
    enableAnalytics: false,
    quietStartup: true,
    retry: { enabled: false },
  });
  await writeFile(
    path.join(ws, ".pi-run/agent/mcp.json"),
    JSON.stringify({
      mcpServers: {
        phalanx_dependencies: {
          command: process.execPath,
          args: [process.env.PHALANX_TEST_DEPENDENCY_MCP ?? "/opt/dependency-mcp/server.mjs"],
          exposure: "direct",
          env: { PHALANX_DEPENDENCY_MCP_CHANNEL: path.join(ws, ".pi-run/mcp") },
        },
      },
    }),
  );
  const run = { id: "it-dependency", projectId: "it-project", conversationId: "it-conversation" } as GenerateRunRow;
  const channel = await startDependencyMcpChannel(
    run,
    fakeRecorder().recorder,
    async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { status: "succeeded", message: "依赖处理完成：测试依赖已安装" };
    },
    path.join(ws, ".pi-run/mcp"),
  );
  const h = startPi(ws, { sessionId: "it-dependency", scenario: "dependency" });
  try {
    await h.rpc.prompt("申请一个数据处理依赖");
    await Promise.race([
      h.settled,
      h.rpc.closed.then(() => {
        throw new Error(h.stderr());
      }),
    ]);
    const call = toolCalls(h.records).find((tool) => tool.tool === "mcp__phalanx_dependencies__request_download");
    check(call?.isError === false, "平台同步依赖 MCP 执行成功", call);
    check(
      call?.args.dependencies?.[0]?.name === "lodash-es" && call?.args.dependencies?.[0]?.version === "4.17.21",
      "工具保留包名和精确版本",
      call?.args,
    );
    check(
      call?.args.dependencies?.[0]?.dependencyUrl === "https://registry.npmjs.org/lodash-es" &&
        call?.args.dependencies?.[0]?.downloadUrl.endsWith("lodash-es-4.17.21.tgz"),
      "工具同时保留依赖级 URL 与完整下载 URL",
      call?.args,
    );
    check(call?.text.includes("依赖处理完成：测试依赖已安装"), "Worker 写回最终结果后工具才返回", call?.text);
    check(!(await exists(path.join(ws, "site/node_modules/lodash-es"))), "Pi 容器没有直接下载依赖");
    check(!h.records.some((record) => record.type === "extension_error"), "没有 extension_error");
  } finally {
    await h.close();
    await channel.close();
  }
}
