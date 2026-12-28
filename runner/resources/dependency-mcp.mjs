import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "phalanx-dependencies", version: "1.0.0" });

server.registerTool(
  "request_download",
  {
    title: "申请下载依赖",
    description: "申请一个依赖 ChangeSet。dependencyUrl 是无版本、可注册的依赖级 URL；downloadUrl 是当前精确版本实际下载的完整 URL。工具只提交申请，不直接联网或安装。",
    inputSchema: {
      ecosystem: z.enum(["npm", "maven", "gradle", "go"]),
      dependencies: z.array(z.object({
        name: z.string().min(1).max(255),
        version: z.string().min(1).max(120),
        dependencyUrl: z.string().url(),
        downloadUrl: z.string().url(),
      })).min(1).max(10),
      repository: z.object({
        name: z.string().min(1).max(100),
        repositoryKind: z.enum(["remote", "internal_private"]),
        trustMode: z.enum(["source_only", "allow_all", "namespace_only"]),
        namespaceRules: z.array(z.string()).max(50).optional(),
        artifactHosts: z.array(z.string()).max(50).optional(),
        networkCidrs: z.array(z.string()).max(50).optional(),
        allowSnapshots: z.boolean().optional(),
        note: z.string().max(500).optional(),
      }),
      reason: z.string().min(1).max(500),
    },
  },
  async (args) => ({
    content: [{
      type: "text",
      text: `${args.ecosystem} 依赖下载申请已受理，共 ${args.dependencies.length} 个直接依赖。平台将先匹配系统 URL 白名单；未命中时等待用户处理，获批后才联网解析。`,
    }],
  }),
);

await server.connect(new StdioServerTransport());
