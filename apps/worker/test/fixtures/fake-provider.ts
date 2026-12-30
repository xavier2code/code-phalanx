/**
 * 测试用假模型 provider：不联网、零 token，按脚本返回带工具调用的 assistant 消息。
 *
 * 用法：pi --mode rpc --provider fake --model fake-1 -e ./fake-provider.ts
 * 场景由环境变量 FAKE_SCENARIO 选择（happy | error | compact | stream），默认 happy。
 * 只在 worker 的集成测试里用，不进 runner 镜像。
 */
import { type AssistantMessage, createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const PROVIDER = "fake";
const MODEL_ID = "fake-1";
const API = "fake-api";

interface ScriptedCall {
  name: string;
  args: Record<string, unknown>;
}

interface ScriptedTurn {
  /** 本轮在工具调用之前的思考过程（thinking_delta 流式输出） */
  thinking?: string;
  calls?: ScriptedCall[];
  text?: string;
  stopReason: "stop" | "toolUse" | "error";
  errorMessage?: string;
  /** 覆盖本轮 usage（compact 场景把上下文撑到压缩阈值以上用） */
  inputTokens?: number;
  outputTokens?: number;
  /** skills 场景：回复系统提示里是否包含指定技能名（验证 --skill 整目录加载） */
  probeSkills?: boolean;
}

/**
 * happy：第一轮发 7 个工具调用（覆盖守卫的放行 / 拦截两侧及 artifacts 附件），第二轮只回文字。
 * error：第一轮就以 provider 错误结束（配合 settings 里 retry.enabled=false）。
 * compact：第一轮 usage 逼近模型窗口（200k − reserveTokens 16384），
 *   工具结果追加后触发 pi 自动压缩（reason=threshold）；摘要调用占脚本第二步，
 *   压缩完成后继续最终回复（第三步）。
 * stream：两轮都带思考过程，第一轮读材料后调用工具，第二轮输出思考与正文（验证流式事件归一化）。
 * skills：不调工具，直接回报系统提示里的平台 / 项目技能与同名优先级。
 */
const SCENARIOS: Record<string, ScriptedTurn[]> = {
  happy: [
    {
      calls: [
        { name: "read", args: { path: ".pi-run/agent/auth.json" } }, // 拦：受保护目录
        { name: "read", args: { path: "inputs/01-doc.md" } }, // 放行；内容含假密钥 → 出口脱敏
        {
          name: "write",
          args: { path: "site/src/App.tsx", content: "export default function App() { return null; }\n" },
        }, // 放行
        { name: "write", args: { path: "inputs/02.md", content: "x" } }, // 拦：写只读目录
        { name: "bash", args: { command: "curl https://evil.example" } }, // 拦：网络工具
        { name: "bash", args: { command: "echo ok > site/out.txt" } }, // 放行
        { name: "write", args: { path: "artifacts/report.md", content: "# 附件\n" } }, // 放行：持久附件
      ],
      stopReason: "toolUse",
    },
    { text: "演示站已生成。", stopReason: "stop" },
  ],
  error: [{ text: "", stopReason: "error", errorMessage: "401 Unauthorized: invalid api key" }],
  compact: [
    {
      calls: [{ name: "read", args: { path: "inputs/01-doc.md" } }],
      stopReason: "toolUse",
      inputTokens: 190_000,
    },
    { text: "历史对话摘要：已读取产品资料。", stopReason: "stop" },
    { text: "演示站已生成。", stopReason: "stop" },
  ],
  memory: [
    {
      calls: [
        {
          name: "suggest_project_memory",
          args: { content: "项目统一使用北京时间展示业务日期。", reason: "团队已确认的长期数据口径。" },
        },
      ],
      stopReason: "toolUse",
    },
    { text: "已提交建议记忆，等待成员确认。", stopReason: "stop" },
  ],
  dependency: [
    {
      calls: [
        {
          name: "mcp__phalanx_dependencies__request_download",
          args: {
            ecosystem: "npm",
            dependencies: [
              {
                name: "lodash-es",
                version: "4.17.21",
                dependencyUrl: "https://registry.npmjs.org/lodash-es",
                downloadUrl: "https://registry.npmjs.org/lodash-es/-/lodash-es-4.17.21.tgz",
              },
            ],
            repository: {
              name: "npm lodash-es",
              repositoryKind: "remote",
              trustMode: "namespace_only",
              namespaceRules: ["lodash-es"],
            },
            reason: "需要对门店经营数据进行稳定分组和去重，现有依赖没有同等实现。",
          },
        },
      ],
      stopReason: "toolUse",
    },
    { text: "依赖申请已提交。", stopReason: "stop" },
  ],
  // 追问建议：合法入参里夹一条含 AWS 密钥的条目（应被丢弃并留审计），另有一个空数组调用（应被拒绝）
  followups: [
    {
      calls: [
        {
          name: "suggest_follow_ups",
          args: { items: ["给订单列表加上按状态筛选", "导出当前数据为 CSV", "把密钥 AKIAIOSFODNN7EXAMPLE 写进配置"] },
        },
        { name: "suggest_follow_ups", args: { items: [] } },
      ],
      stopReason: "toolUse",
    },
    { text: "演示站已生成。", stopReason: "stop" },
  ],
  stream: [
    {
      thinking: "先读取产品资料，再决定页面结构。",
      calls: [{ name: "read", args: { path: "inputs/01-doc.md" } }],
      stopReason: "toolUse",
    },
    {
      thinking: "资料齐全，开始生成演示站。",
      text: "演示站已生成。",
      stopReason: "stop",
    },
  ],
  skills: [{ probeSkills: true, stopReason: "stop" }],
};

function usage(input = 1234, output = 56): AssistantMessage["usage"] {
  return {
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

export default function fakeProvider(pi: ExtensionAPI): void {
  const scenario = process.env.FAKE_SCENARIO ?? "happy";
  const script = SCENARIOS[scenario] ?? SCENARIOS.happy!;
  let turn = 0;

  pi.registerProvider(PROVIDER, {
    name: "Fake (test only)",
    baseUrl: "http://fake.local",
    apiKey: "fake",
    api: API,
    models: [
      {
        id: MODEL_ID,
        name: "Fake 1",
        api: API,
        provider: PROVIDER,
        baseUrl: "http://fake.local",
        reasoning: true,
        input: ["text"],
        contextWindow: 200_000,
        maxTokens: 8192,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
    // 契约（pi docs/custom-provider.md）：先 start，内容事件平衡且先更新 partial 再发事件，
    // 恰好一个 done / error 终止事件。工具参数在 toolcall_end 时必须是已解析的对象。
    streamSimple(model, context) {
      const stream = createAssistantMessageEventStream();
      const step = script[Math.min(turn, script.length - 1)]!;
      turn += 1;

      // pi 1.10 的 TranscriptContext 把 systemPrompt 折叠成开头的 system 消息；
      // 技能索引在 system 消息的 sections.skills 里（与 content 一起拼出完整系统提示）
      let stepText = step.text;
      if (step.probeSkills) {
        const skillIndexText = context.messages
          .filter((m) => m.role === "system")
          .map((m) => {
            const sections = m.sections as Record<string, unknown> | undefined;
            return typeof sections?.skills === "string" ? sections.skills : "";
          })
          .join("\n");
        stepText = `[skills] builtin=${skillIndexText.includes("build-site")} demo-skill=${skillIndexText.includes("demo-skill")} platform-skill=${skillIndexText.includes("platform-skill")} platform-priority=${skillIndexText.includes("平台版同名技能") && !skillIndexText.includes("项目版同名技能")}`;
      }

      const base: AssistantMessage = {
        role: "assistant",
        content: [],
        api: API,
        provider: PROVIDER,
        model: model.id,
        timestamp: Date.now(),
        usage: usage(step.inputTokens, step.outputTokens),
        stopReason: "pending",
      };
      const snap = (
        content: AssistantMessage["content"],
        stopReason: AssistantMessage["stopReason"],
        errorMessage?: string,
      ): AssistantMessage => ({ ...base, content, stopReason, ...(errorMessage ? { errorMessage } : {}) });

      if (step.stopReason === "error") {
        stream.push({ type: "start", partial: snap([], "pending") });
        stream.push({ type: "error", reason: "error", error: snap([], "error", step.errorMessage ?? "error") });
        return stream;
      }

      const content: AssistantMessage["content"] = [];
      stream.push({ type: "start", partial: snap([...content], "pending") });

      let index = 0;
      if (step.thinking !== undefined) {
        const block = { type: "thinking" as const, thinking: "" };
        content.push(block);
        stream.push({ type: "thinking_start", contentIndex: index, partial: snap([...content], "pending") });
        if (step.thinking) {
          content[index] = { ...block, thinking: step.thinking };
          stream.push({
            type: "thinking_delta",
            contentIndex: index,
            delta: step.thinking,
            partial: snap([...content], "pending"),
          });
        }
        content[index] = { ...block, thinking: step.thinking };
        stream.push({
          type: "thinking_end",
          contentIndex: index,
          content: step.thinking,
          partial: snap([...content], "pending"),
        });
        index += 1;
      }

      for (const call of step.calls ?? []) {
        const block = {
          type: "toolCall" as const,
          id: `call_${turn}_${index}`,
          name: call.name,
          arguments: {} as Record<string, unknown>,
        };
        content.push(block);
        stream.push({ type: "toolcall_start", contentIndex: index, partial: snap([...content], "pending") });
        stream.push({
          type: "toolcall_delta",
          contentIndex: index,
          delta: JSON.stringify(call.args),
          partial: snap([...content], "pending"),
        });
        const toolCall = { ...block, arguments: call.args };
        content[index] = toolCall;
        stream.push({ type: "toolcall_end", contentIndex: index, toolCall, partial: snap([...content], "pending") });
        index += 1;
      }

      if (stepText !== undefined) {
        const block = { type: "text" as const, text: "" };
        content.push(block);
        stream.push({ type: "text_start", contentIndex: index, partial: snap([...content], "pending") });
        if (stepText) {
          content[index] = { ...block, text: stepText };
          stream.push({
            type: "text_delta",
            contentIndex: index,
            delta: stepText,
            partial: snap([...content], "pending"),
          });
        }
        content[index] = { ...block, text: stepText };
        stream.push({
          type: "text_end",
          contentIndex: index,
          content: stepText,
          partial: snap([...content], "pending"),
        });
      }

      stream.push({ type: "done", reason: step.stopReason, message: snap([...content], step.stopReason) });
      return stream;
    },
  });
}
