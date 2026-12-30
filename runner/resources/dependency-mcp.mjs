import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "phalanx-dependencies", version: "2.0.0" });
const channel = process.env.PHALANX_DEPENDENCY_MCP_CHANNEL ?? "/workspace/.pi-run/mcp";
const timeoutMs = Number(process.env.PHALANX_DEPENDENCY_MCP_TIMEOUT_MS ?? 24 * 60 * 60 * 1000);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function atomicWrite(file, value) {
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(value), { mode: 0o600 });
  await rename(temp, file);
}

server.registerTool(
  "request_download",
  {
    title: "下载并安装依赖",
    description:
      "同步处理依赖变更审批：先匹配系统 URL 白名单，再按规则解析、审批、隔离安装并返回最终结果。dependencyUrl 是无版本、可注册的依赖级 URL；downloadUrl 是当前精确版本实际下载的完整 URL。Maven / Gradle 会按平台配置的根地址映射自动使用国内镜像，仍应提交标准 Maven Central 地址。调用会等待整个流程结束，不要并行发起其他构建。",
    inputSchema: {
      ecosystem: z.enum(["npm", "maven", "gradle", "go"]),
      dependencies: z
        .array(
          z.object({
            name: z.string().min(1).max(255),
            version: z.string().min(1).max(120),
            dependencyUrl: z.string().url(),
            downloadUrl: z.string().url(),
          }),
        )
        .min(1)
        .max(10),
      repository: z.object({
        name: z.string().min(1).max(100),
        repositoryKind: z.enum(["remote", "internal_private"]),
        trustMode: z.enum(["allow_all", "namespace_only"]),
        namespaceRules: z.array(z.string()).max(50).optional(),
        artifactHosts: z.array(z.string()).max(50).optional(),
        networkCidrs: z.array(z.string()).max(50).optional(),
        allowSnapshots: z.boolean().optional(),
        note: z.string().max(500).optional(),
      }),
      reason: z.string().min(1).max(500),
    },
  },
  async (args, { toolCallId }) => {
    const id = (toolCallId ?? randomUUID()).replace(/[^A-Za-z0-9_-]/g, "_");
    const requestFile = path.join(channel, `${id}.request.json`);
    const resultFile = path.join(channel, `${id}.result.json`);
    await mkdir(channel, { recursive: true });
    await atomicWrite(requestFile, { id, args });
    const deadline = Date.now() + timeoutMs;
    try {
      while (Date.now() < deadline) {
        try {
          const result = JSON.parse(await readFile(resultFile, "utf8"));
          return {
            content: [{ type: "text", text: result.message }],
            structuredContent: result,
            isError: result.status !== "succeeded",
          };
        } catch (error) {
          if (error?.code !== "ENOENT")
            return {
              content: [{ type: "text", text: `依赖处理结果读取失败：${error.message}` }],
              isError: true,
            };
        }
        await sleep(250);
      }
      return { content: [{ type: "text", text: "依赖处理等待超时，请检查运行状态或取消任务。" }], isError: true };
    } finally {
      await rm(requestFile, { force: true }).catch(() => {});
      await rm(resultFile, { force: true }).catch(() => {});
    }
  },
);

await server.connect(new StdioServerTransport());
