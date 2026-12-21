# 06 Codemode 与 MCP

## 一句话

工具一多，塞给模型就会**又贵又笨**。Pi 给了两条路：

- **Codemode**：让模型**写一段 JS 脚本**去批量调工具，模型只看到脚本的最终输出。
- **MCP**：一个标准协议，把外部工具服务器（GitHub、数据库、Blender……）接进来，并按"暴露方式"决定模型怎么触达。

---

## 为什么需要它们

```mermaid
flowchart TD
    A["你有 200 个工具"] --> B{"全部声明给模型？"}
    B -->|是| C["💸 每轮请求都带 200 份工具说明<br/>context 爆、费用高、准确率下降"]
    B -->|否| D["分层暴露"]
    D --> E["codemode<br/>脚本里能调，用 api() 查签名"]
    D --> F["tool_search<br/>搜到才声明给模型"]
    D --> G["direct<br/>少量常用工具直接给"]
```

---

# 第一部分：Codemode

## 它是什么

模型不再"一次调一个工具"，而是**写一段 JavaScript**，在沙箱里跑，脚本里可以并行调很多工具、做过滤聚合，最后**只有脚本的输出**进入模型 context。

```mermaid
sequenceDiagram
    participant M as 模型
    participant P as Pi
    participant Q as QuickJS 沙箱
    participant T as 真实工具

    M->>P: 调用 codemode，参数是一段 JS 源码
    P->>Q: 作为 async function 的 body 执行
    Q->>T: tools.read / tools.bash / tools.mcp__github__xxx（可并行）
    T-->>Q: 结果
    Q->>Q: 过滤、聚合、判断
    Q-->>P: 只有脚本输出
    P-->>M: 脚本输出（+ 可选图片）
```

**好处**：
- 并行调用
- 大结果在进模型之前先过滤
- 多步逻辑一次完成，省掉中间多轮请求

## 怎么用

```js
// @options: {"max_output_tokens": 2000, "timeout_ms": 60000}
const files = await Promise.all([
  tools.read({ path: "src/a.ts" }),
  tools.read({ path: "src/b.ts" }),
]);
return files.map((f) => f.split("\n").length);
```

规则：
- 输入是**裸 JS 源码**，不是 JSON、不是 markdown 代码围栏。
- 它是**一个 async function 的 body**，所以顶层 `await` 和 `return` 都能用。
- **首行**可以是 options 行（必须第一行，放别处会在运行前就失败）：
  - `max_output_tokens`（默认 10000）：输出上限。超了会保留开头和结尾，全文写进临时文件并在结果里给路径。
  - `timeout_ms`：整个脚本的硬截止时间（含等空闲 worker 的时间）。默认不设。**生成图片可能几分钟，别设短**。

## 沙箱里有什么

```mermaid
flowchart LR
    subgraph SANDBOX["QuickJS 沙箱（256 MB）"]
        S["你的脚本"]
    end
    S -->|tools.xxx| TOOLS["Pi 工具"]
    S -->|models| MODELS["非 LLM 模型<br/>分类器 / 图像模型"]
    S -.没有.-> X["❌ Node API<br/>❌ 文件系统<br/>❌ 网络<br/>❌ 定时器"]
```

**唯一出口是 `tools` 和 `models`。**

### 全局对象表

| 全局 | 作用 |
|---|---|
| `tools.<name>(args)` | 调工具 |
| `text(value)` | 输出一段文本（字符串原样，其他值转 JSON） |
| `image(value)` | 输出一张图 |
| `console.log/info/warn/error/debug(...)` | 输出到 `<console_output>` 块 |
| `return value` | 顶层 return，等同 `text()` |
| `exit()` | 成功结束脚本 |
| `store(key, value)` / `load(key)` | 跨调用保存小 JSON 值 |
| `api(...args)` | 查工具 API（返回紧凑 TypeScript） |
| `ALL_TOOLS` | 所有可调用工具 `{name, description}`（含 prompt 里没列的） |
| `searchTools(query, {limit?, namespace?})` | BM25 相关性排序（默认 8 条） |
| `describeTool(name)` | 工具描述 + TS 声明 |
| `describeNamespace(name)` | 命名空间信息 `{name, description?, instructions?, tools}` |
| `models` | 模型目录 + 跑分类器/图像模型 |

### 调工具的返回值

| 工具类型 | resolve 成什么 |
|---|---|
| 有 output schema | 结构化值 |
| `bash` | `{output, truncated, full_output_path?, full_output_error?, exit_code, wall_time_seconds}`——**非零退出码也是 resolve，不是 reject**。`output` 不受模型看到的 2000 行/50KB 限制，最多 **1 MiB**；超出保留首尾各 512 KiB 并给全文路径 |
| MCP 工具 | 完整 `CallToolResult`（含 `isError`、`structuredContent`） |
| `read` | 文件文本；图片则是 `{type:"image", data, mimeType, note}` |
| 其他（`edit`/`write`） | 文本输出 |

失败 / 被拦 / 参数非法 → **reject** 一个带工具错误文本的 `Error`。想保住成功的，用 `Promise.allSettled()`。

**工具名怎么写**：
- 非法标识符字符变 `_`：`mcp__dev-radius__search` → `tools.mcp__dev_radius__search`。
- 仅大小写/标点不同的名字也能命中：`tools.Bash` 就是 `tools.bash`（因为别的 harness 训练出来的模型爱这么写）。

### ⚠️ 工具调用是真实的

- 脚本失败前已经发生的调用**不会撤销**。
- 脚本结束时还在跑的调用被取消，未 `await` 的 promise 被丢弃。
- `isError` 的 MCP 结果在脚本里是 resolve，但直接调用时算错误。

## 用 `api()` 找工具

`api()` 返回**紧凑的 TypeScript**，参数可以是：

| 传什么 | 得到什么 |
|---|---|
| 命名空间（`mcp__github` / `github` / `GitHub` 任意拼写） | 该命名空间下工具的签名；超过约 6000 字符就只给名字 |
| 工具名（`mcp__github__get_me` / `github.get_me` / 同名 ≤5 个时 `get_me`） | 完整描述 + 签名 |
| `{query, namespace?, limit?}` | 最佳匹配（默认 6）：前两个给签名，其余一行 |
| `{namespace}` | 该命名空间 |
| 其他字符串 | 当搜索词 |

签名里：描述只显示第一句（更多用 `…` 标记，搜索命中最多显示 600 字符），参数注释最多 120 字符，输出列两层深。

**建议一次问全**：
```js
return await api("github", { query: "latest release" });
```

## `codemode.mode` 和 `inlineBudget`

| 设置 | 效果 |
|---|---|
| `codemode.mode: "on"`（默认） | 其他工具**仍然声明**给模型，只是在描述里加一句"脚本里怎么调、resolve 成什么" |
| `codemode.mode: "only"` | 其他工具**对模型隐藏**，全部列在 `codemode` prompt 段里，模型只能通过脚本触达 |
| `codemode.inlineBudget`（默认 0） | `codemode` prompt 段最多花多少 token（字符/4）内联工具声明。放不下的只列名字或命名空间，靠 `api()` 查 |

## `store` / `load`：跨调用存小状态

```js
store("cursor", { page: 3 });
// 下一次 codemode 调用：
const cursor = load("cursor");
```

- `store(k, undefined)` = 删除。
- **只有脚本成功才写入**：每次成功且有写入的脚本会追加一条 `codemode-store` custom 条目到会话，所以**恢复会话后还在，且每个分支只看到自己路径上的值**。
- 单值 ≤ 262144 字符 JSON，总计 ≤ 1048576。
- **别存图片数据**；展示图片用 `image()`（它也会存临时文件并把路径写进结果）。

## `models`：跑非 LLM 模型

```ts
models.getModelsOfType(type, provider?)       // 目录里某类型的所有模型
models.getAvailableOfType(type, provider?)    // 其中凭据可用的
models.getModelOfType(type, provider, id)     // 查一个
models.classify(model, context)               // 决策模型
models.generateImages(model, context, opts?)  // 图像模型
```

`type` ∈ `"chat" | "image" | "classifier"`。**chat 模型列得出来但不能在脚本里跑。**

### 分类器（classifier）

对 JSON 状态（有些模型还支持图片）提**一组带类型的问题**，一次调用全答完：

| 问题类型 | 回答 |
|---|---|
| `choice` | 选一个标签，带 `probabilities` + `confidence` |
| `score` | 有序量表上的期望等级索引 + confidence |
| `bool` | true 的概率 |

```js
const jev = await models.getModelOfType("classifier", "typesafe", "jev-latest");
const results = await Promise.all(
  messages.map((message) =>
    models.classify(jev, {
      state: { message },
      questions: {
        sentiment: {
          type: "choice",
          instructions: "How does the user feel about the product?",
          criteria: { positive: "Satisfied", negative: "Unhappy", neutral: "Neither" },
        },
        urgency: {
          type: "score",
          instructions: "How urgently does this need a reply?",
          criteria: ["no reply needed", "reply this week", "reply today"],
        },
      },
    })
  )
);
return results.map((r, i) =>
  r.stopReason === "stop"
    ? { message: messages[i], sentiment: r.answers.sentiment.choice, urgency: r.answers.urgency.score }
    : { message: messages[i], error: r.errorMessage }
);
```

图片分类：
```js
const luna = await models.getModelOfType("classifier", "openai", "gpt-6-luna");
const photo = await tools.read({ path: "screenshot.png" });   // 图片 → image block
const result = await models.classify(luna, {
  state: { task: "Settings page redesign" },
  images: [photo],
  questions: {
    broken: {
      type: "bool",
      instructions: "Does the screenshot show a broken layout?",
      criteria: { true: "Overlapping or cut-off", false: "Clean layout" },
    },
  },
});
```

### 图像模型

```js
// @options: {"timeout_ms": 300000}
const painter = await models.getModelOfType("image", "openrouter", "google/gemini-2.5-flash-image");
const result = await models.generateImages(painter, {
  input: [{ type: "text", text: "A red fox in the snow, watercolor" }],
});
if (result.stopReason !== "stop") return result.errorMessage;
for (const block of result.output) {
  if (block.type === "image") image(block);   // ✅ 用 image()
  else text(block.text);
}
```

⚠️ **不要用 `text()` / `console` / `return` 打印 base64**——太大，模型也读不懂。`image()` 会顺手存临时文件并把路径写进结果，方便下一轮复制/移动。

`options`：`aspectRatio`（`"1:1"` `"16:9"` `"4:3"` `"9:16"`）、`size`（`"1K"` `"2K"` `"4K"`，**不支持像素值**）。原样传给 provider，不支持的值会返回错误结果；其他 key 会抛错。

### 关于 `models` 的行为

- `classify()` / `generateImages()` **只用到 `model` 的 `provider` 和 `id`**，传 `{provider, id}` 也行。
- 它们**不因 provider 错误抛异常**，要自己检查 `stopReason` 和 `errorMessage`。
- 每个脚本最多**同时 4 个**这类调用，超出排队。所以 `Promise.all()` 很多项没问题。
- usage 加到 codemode 工具结果上，计入会话成本。
- 模型 ID 各家不同（`typesafe/jev-latest` vs `openrouter/typesafe/jev-1.13`），用 `getAvailableOfType()` 查当前凭据能用的。

## 输出格式

```
Script completed 0.42s
<输出内容>
==> text 1/2 <==
...
<console_output>
一行一条 console 调用
</console_output>
```

- 多个文本项时，每项前有 `==> text N/M <==` 行。
- 失败的脚本**保留部分输出**，后面跟 `Script error:` 和错误。
- `image()` 会先在结果里写临时文件路径，再放图片。

## 限制清单

| 限制 | 数值 / 行为 |
|---|---|
| VM 内存 | 256 MB，爆了抛 `InternalError: out of memory` → 过滤/聚合，别堆大数据 |
| 输出大小 | 超过 16777216 字符（文本 + base64 图片）或 100000 次 `text()/image()/console` 调用 → 失败。**大数据用工具写文件** |
| worker 数量 | 全进程最多 **2 个**（`PI_CODEMODE_MAX_WORKERS` 可改）。取消的 worker 仍占位直到退出。满员时按到达顺序排队，60 秒拿不到就失败 |
| 死等 | 等一个永不可能 settle 的 promise → 立即失败（没有定时器） |
| 嵌套 | 脚本**不能**启动其他 codemode 脚本 |
| Bun 上取消 | 能及时结束调用，但不 poll QuickJS 中断处理器的内置函数会继续在 worker 里算 |

---

# 第二部分：MCP

## 它是什么

MCP（Model Context Protocol）是个标准协议。别人把工具做成"MCP 服务器"，Pi 作为客户端连上去，工具就变成 `mcp__<服务器名>__<工具名>`。

配置在 `.pi/mcp.json`（项目级，需 project trust）或用户级 mcp 配置。`pi mcp list` 查看，`/mcp` 界面里也能看。

## 暴露方式（exposure）

```mermaid
flowchart TD
    S["MCP 服务器的每个工具"] --> E{"server 的 exposure"}
    E -->|direct| D1["直接声明给模型<br/>小而常用的工具集"]
    E -->|codemode 默认| D2["不声明<br/>脚本里能调，用 api() 找"]
    E -->|deferred| D3["不声明<br/>tool_search 搜到才加载"]
    E -->|hidden| D4["注册但不可达"]
    E --> TE["toolExposure<br/>按工具名/通配覆盖"]
    TE --> D1
    TE --> D2
    TE --> D3
    TE --> D4
```

| exposure | 行为 | 典型用途 |
|---|---|---|
| `codemode`（**默认**） | 不声明给模型，codemode 脚本可调 | 通用 MCP server，尤其适合脚本组合/过滤 |
| `deferred` | 不声明，直到 `tool_search` 为下一次模型调用加载匹配项 | 大型 server，希望搜索后直接调用 |
| `direct` | 像内置工具一样声明，codemode 也能调 | 小而常用的工具集 |
| `hidden` | 注册但不可达 | 需要禁用的 server/工具 |

`codemode-deferred` 是 `codemode` 的别名。

### `toolExposure`：按工具覆盖

key 是精确工具名或 `*` 通配模式。**精确名优先于模式，模式按顺序首次命中。** `hidden` 的 server 也能只放出个别工具：

```json
{
  "mcpServers": {
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "exposure": "deferred",
      "toolExposure": {
        "search_code": "direct",
        "get_*": "codemode",
        "delete_*": "hidden"
      }
    }
  }
}
```

`pi mcp list` 会标出 exposure 与 server 不同的工具；`/mcp` 的 Tools 视图显示最终生效的 exposure。

## 自动激活

```mermaid
flowchart LR
    A["有 codemode exposure 的 server 连上"] --> B["自动激活 codemode 工具"]
    C["有 deferred exposure 的 server 连上"] --> D["自动激活 tool_search 工具"]
```

想关掉自动激活：在 `mcpServers` 旁写 `"autoEnableCodemode": false`（项目值覆盖用户值）。
想没有 MCP 也开着 codemode：`{"defaultTools": ["+codemode"]}`。
如果 `codemode` 和 `tool_search` 都没激活、又有非 direct 工具调不到，Pi 会警告一次。

## prompt 里怎么描述

system prompt 有一段 `mcp_servers`，写明每个 server 的工具怎么触达 + 一行描述（或连上后的 server instructions）。

**缓存友好的小聪明**：这段内容变了（比如 server 连上了），Pi 会**把新段追加到对话**，而不是去改工具声明——这样前面的消息保持可缓存。

`codemode` 激活时，正在连接/已连接的 server 列在 `codemode` 段（作为命名空间）；`mcp_servers` 段只留失败或需要登录的。

## 其他要点

- **还在连接的 server**：脚本可以直接按名字调（任意拼写），调用会等它最多 1 分钟。`api("blender")` / `describeNamespace("blender")` 同样会等；跨命名空间搜索则立即回答，并说明哪些还没搜到。
- **`direct` 工具参数名不合规**：含 provider 拒绝的字符（只允许字母数字 `_ . -`，如 `$vectorSearch`）时，改为 codemode 可达——否则每次请求都会失败。
- **大结果**：文本超过 20 KB，中间的部分被挖掉并标 `…N chars truncated…`，全文存临时文件并在结果里给路径。**codemode 脚本拿到的是完整结果。**
- **codemode 拿完整 `CallToolResult`**：`content`、`structuredContent`、`isError` 都有。`image(result.content[0])` 可以转发图片块。server instructions 不进工具描述；`api("<server>")` 在够短时会带上它，`describeNamespace("mcp__<server>")` 完整返回。
- **命名空间拼写宽容**：`api()`、`describeNamespace()`、`searchTools` 的 `namespace` 选项都接受 `mcp__dev-radius` / `mcp__dev_radius` / `dev-radius` / `dev_radius`。
- **跨会话可用性**：codemode 调用**不依赖活跃工具集**，`/tree`、resume、fork 之后照样能用。`tool_search` 加载的工具记录在 transcript，**在该分支上保持声明**。
- **CLI 过滤**：`--tools` 不会移除 MCP 工具，除非条目以 `mcp__` 开头。`pi --tools read,codemode,'mcp__radius__*'` 只保留 radius 的工具。`--exclude-tools` 接受同样的模式，`--no-mcp` 本次运行禁用 MCP。

## Resources（资源）

连上的 server 提供 resources 时，Pi 会加三个工具（和 Codex / OpenCode 用的一样）：

| 工具 | 作用 |
|---|---|
| `list_mcp_resources` | 列出资源 JSON（可按 server 分页） |
| `list_mcp_resource_templates` | 列出 URI 模板 |
| `read_mcp_resource` | 读某个资源（文本→文本，图片→图片，其他二进制存临时文件给路径） |

- 它们的 exposure 取各 server 里**最宽**的那个：`direct` > `codemode` / `deferred`。
- MCP Apps 的资源（`ui://` 或 `text/html;profile=mcp-app`）被忽略，因为 Pi 不渲染。资源图标也忽略。
- 读/列资源在遇到临时 HTTP 错误（408、429、5xx）时**重试一次**；**工具调用不重试**（server 可能已经执行了）。

## 权限

- **每个 MCP 调用都走 Pi 的工具管线** → 扩展的 `tool_call` / `tool_result` 处理器（包括权限网关）对 MCP 工具同样生效。
- codemode 发起的调用带 `parentToolCallId`。
- `pi.getAllTools()` 报告 server 声明的 `readOnlyHint` / `destructiveHint` / `idempotentHint` / `openWorldHint`，权限扩展可以据此决定哪些要确认。资源工具标记为只读。

## 从扩展和 SDK 操作 MCP

```typescript
pi.registerMcpServer(name, config);   // 形状同 mcpServers 的一条
pi.unregisterMcpServer(name);
pi.getMcpServers();
```

- 扩展注册的 server **只在当前会话有效**；同名的文件配置优先，`/mcp` 会标出被覆盖的注册。
- `pi mcp` **shell 命令不加载扩展**，只看文件配置的 server。

### 替换内置 MCP

装了注册 `/mcp` 的扩展（如 `pi-mcp-adapter`）→ 它**顶替内置 MCP 支持**：Pi 不再读 `mcp.json`、不再连接那些 server，`/mcp` 归扩展。删掉扩展即可恢复。

只想关掉内置的：`pi config` 里禁用 `mcp`，或 `{"extensions": ["-builtin:mcp"]}`，或本次 `--no-mcp`。

同理，注册了 `codemode` 或 `tool_search` 的扩展会顶替同名内置工具；Pi 会为 MCP server 激活替代品，并且只有当替代品声明了 `reachesTools` 时才等待它需要的 server。**shell 层的 `pi mcp` 命令永远用内置实现。**

### SDK

SDK 会话**不加载内置扩展**。要 MCP，就自己把 MCP 扩展（以及 codemode / tool-search 扩展）加进 `DefaultResourceLoader` 的 `extensionFactories`。MCP 扩展在 `session_start` 连接 server，所以要调 `session.bindExtensions()`。示例：官方 `examples/sdk/14-codemode-mcp.ts`。

---

## 怎么选：codemode vs tool_search vs direct

```mermaid
flowchart TD
    Q1{"工具少且常用？"} -->|是| A["direct<br/>直接声明，最省事"]
    Q1 -->|否| Q2{"希望模型<br/>直接调用工具？"}
    Q2 -->|是| B["deferred + tool_search<br/>先搜再声明"]
    Q2 -->|否| Q3{"需要组合/并行/过滤？"}
    Q3 -->|是| C["codemode<br/>写脚本一次搞定"]
    Q3 -->|否| B
```

| 方案 | 模型看到的 | 适合 |
|---|---|---|
| `direct` | 全部工具说明 | 几个高频工具 |
| `deferred` + `tool_search` | 搜索后加载的那几个 | 大型 server，工具语义清晰 |
| `codemode` | 只有 `codemode` 一个工具 + 命名空间列表 | 需要组合、并行、过滤大量结果 |
| `hidden` | 看不到 | 临时禁用 |

**可以混用**：`toolExposure` 精确控制每个工具走哪条路。

---

## 常见坑

1. **忘了 codemode 默认是"注册但不激活"** → 要靠 MCP 自动激活，或 `defaultTools: ["+codemode"]`。
2. **SDK 里以为内置 MCP/codemode 会有** → 不会，必须自己加 `extensionFactories` + `bindExtensions()`。
3. **codemode 脚本里 print base64** → 巨大且模型读不懂，用 `image()`。
4. **codemode 里给图像生成设了短 `timeout_ms`** → 会失败。
5. **以为 codemode 失败会回滚工具调用** → 不会，调用是真实的。
6. **给 `direct` 工具起了带 `$` 的参数名** → provider 拒绝，Pi 会自动降级到 codemode 可达。
7. **忘了 MCP 工具也过权限网关** → 你的 `tool_call` 处理器对它们生效，别漏了。
8. **`pi mcp` 看不到扩展注册的 server** → shell 命令不加载扩展。

---

**对应官方文档**：`docs/codemode.md`、`docs/mcp.md`

**上一章** ← [05 工具系统](./05-工具系统.md) ｜ **下一章** → [07 模型层](./07-模型层.md)
