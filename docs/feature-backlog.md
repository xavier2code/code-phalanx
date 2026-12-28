# 待开发功能清单 — Agent 能力增强（交接文档）

> 状态：**全部已实现并上线（2026-12-25）**。本文保留为设计记录与验收参考；实际行为以 `docs/backend.md` 与 `DESIGN.md` 为准。初核 2026-12-23，2026-12-24 在「会话中心创作工作台」重构后重新核对引用，2026-12-25 四项功能全部落地。

## 0. 背景与范围

产品侧提出 5 项 Agent 能力，逐项在代码库核对（`git grep` 原文案与相关标识符，含 docs / README / DESIGN.md）：

| # | 功能 | 状态 | 说明 |
| --- | --- | --- | --- |
| 1 | 提示建议（Agent 完成回复后显示可继续追问的建议） | ✅ 已实现（2026-12-25） | 守卫工具 `suggest_follow_ups` + worker 落库 + `GET /runs/:id/details` 返回 `suggestions` + RunStream chips；详见 `docs/backend.md`「追问建议」与 `DESIGN.md` |
| 2 | 提示词优化（主输入框内优化提示词，产生费用） | ✅ 已实现（2026-12-25） | 个人中心按人开关 + API 内一次性调用 + 每日限流 + DLP + 原文落库；详见 `docs/backend.md`「提示词优化」 |
| 3 | 思考状态 Loader（动画） | ✅ 已实现 | **不在本文件范围**。见 `apps/web/src/components/run-stream.tsx:65`（思考流式输出时 `Loader2 animate-spin` + 「思考中…」，结束后变为可折叠的「思考过程（N 字）」）；后端 `apps/worker/src/events.ts` 把 `thinking_delta` 按 100ms 合并下发 |
| 4 | 目标驱动执行（新目标的最大执行轮数 / 不限） | ✅ 已实现（2026-12-25） | 目标归属于会话，每轮推进 = 同一会话下的新 Run；Agent 自报状态；累计上限 50 Run / 24h；详见 `docs/backend.md`「目标驱动执行」 |
| 5 | Skill 自进化建议 | ✅ 已实现（2026-12-25） | 项目级开关 + 守卫工具 `suggest_skill` + 建议表 + 采纳后新会话起草；详见 `docs/backend.md`「Skill 自进化建议」 |

四项都没有设计、数据模型或路线图记录。

### 已确认的产品决策（2026-12-23 / 2026-12-25）

| 功能 | 决策 | 说明 |
| --- | --- | --- |
| 2 提示词优化 | **开关按人** | 放在个人中心 → 模型与 Key，使用该人自己的默认 Key；费用与 Key 都按人隔离（规则 20） |
| 2 提示词优化 | **API 内一次性调用** | 复用 `provider-test.ts` 的 provider 抽象，不新开 worker 容器、不新增出网用途 |
| 4 目标驱动执行 | **「阻塞」由 Agent 自报** | 通过工具 `report_goal_status` 上报，不做 worker 侧规则推断；目标级累计上限仍作为兜底 |
| 5 Skill 自进化 | **只做项目级** | 平台级技能仍由管理员上传 / 仓库安装 |
| 1 提示建议 | **两种继续方式都提供** | 点击建议 = 填入当前会话输入框（新 Run）；「在新会话中继续」= 从该 Run 派生新会话并预填建议；都不自动发送 |
| 1 提示建议 | **回灌后成功的 Run 也出建议** | 只要 Run 最终 `succeeded` 且调用过 `suggest_follow_ups` 就显示 |
| 2 提示词优化 | **每日次数上限 + 记录原文** | 默认 20 次 / 人 / 天；原文与优化结果都落库（先过 DLP，高危直接 400、不落库） |
| 4 目标驱动执行 | **每轮不必更新预览；最大轮数默认不限** | 允许无产物的"思考轮"；`max_rounds` 默认 null，累计兜底是唯一安全网 |
| 5 Skill 自进化 | **30 天未采纳自动过期** | `pending` 超过 30 天视为 `expired` |

所有开放问题均已确认；各小节里标注的数值是建议默认值，开发可按实现微调。

## 1. 开发前必读的硬约束

以下是仓库联调中踩过的规则（全文与对应提交见 `AGENTS.md`），与本批功能直接相关，**违反会导致线上事故**：

- **规则 2 — `agent_settled{aborted:false}` ≠ 成功**。任何"自动推进 / 自动下一步"的逻辑都不能只看 settled；发布前的三道检查（最后一条 assistant 的 `stopReason`、是否有响应、`site/` 内容指纹）不要绕过。
- **规则 3 — pi 早退是常态**。`agent_settled` 必须与 `rpc.closed` 竞速；没有 error 监听不要写 `child.stdin`。
- **规则 6 — 解密后的模型 Key 只存在于 `.pi-run/agent/`**，`finally` 删除、worker 启动兜底；不进日志 / 事件 / 审计 / 错误信息。API 进程内解密的唯一先例是连通性测试（`apps/api/src/routes/credentials.ts:216` → `apps/api/src/lib/provider-test.ts`），即用即弃、不落盘。
- **规则 7 / 22 — 费用熔断对自定义端点无效（cost=0）；轮次闸始终保留**。「不限」只能放开**目标级**的轮数，不能绕过**单次运行**的费用 / Token / 轮次闸（`apps/worker/src/run-limits.ts`）。
- **规则 18 — `agent_settled` 之后 `follow_up` 只排队、不开新 run；要开新一轮必须用 `prompt`**。`executor.ts` 里门禁失败后 `prompt` 回灌、最多两轮修复的 B2 实现（`apps/worker/src/executor.ts:369`），是现有代码里最接近"多轮推进"的一段，先读它。
- **规则 21 — 会话按用户隔离，派生只复制 Pi 上下文，不做源码回滚**。`project_conversations` 按 `project_id + user_id + deleted_at` 过滤；每次提示词在选中会话下新建 Run 并复用该会话的 Pi Session；派生只能从 Conversation 发起，API 固定来源 Session / leaf，worker 在该快照上执行 `navigateTree + clone`（`apps/worker/src/run-session.ts`）；所有会话共享项目当前工作区，**没有版本树，不要再引入版本 / restore 路径**。旧的 `run_messages` 续写路径已在迁移 `0015_conversation_workbench.sql` 中删除（`DROP TABLE run_messages`）。
- **规则 20 — 模型 Key 是每人各自的 BYOK**，`provider_credentials` 严格按 `user_id` 隔离。任何"平台替用户调模型"的功能（提示词优化、建议生成）都必须用**发起人自己的 Key**、计入发起人的用量；不要做组织级 Key 池。
- **规则 24 — 手动 compact / reset 只能经 `session_operations` 在 worker 执行**（现在按 `conversation_id` 归属会话：`POST /api/conversations/:conversationId/session/compact|reset`）；与 runs 的互斥按 `claim.ts`，不要在两侧都排除 queued。
- **规则 25 — 向导 / 模板只填入创作区，不得自动发起生成**。追问建议同样**只填入、由用户确认发送**。
- **规则 26 / 16 — 技能只走 `--skill` 整目录加载**；frontmatter / 多文件路径校验只在 `@phalanx/shared/skills`，上传与仓库导入复用同一管线；DLP 规则只在 `runner/resources/extensions/dlp-rules.ts`。Agent 产出的 SKILL.md **必须**过 `apps/api/src/lib/skill-validation.ts` 的 `validateSkillUpload`。
- **规则 27 / 29 — 新增出网用途只能加新的固定 IP 用途**（现有 `pi` / `skillImport`，见 `apps/worker/src/egress-ip.ts` 的 `EgressIpPool`），不要给断网容器开口。
- **规则 28 — Agent 建议只能经工具提交**（`suggest_project_memory` 模式：worker 防重放、DLP、开关检查；建议永远 pending 到成员采纳）。功能 1 / 5 直接复用这个模式。
- **规则 31 — 系统提示词按 base + runtime profile + 任务 / 设计 + 记忆组合**，纯函数、有 profile 隔离测试；新增提示片段不能堆成巨型文件。
- 代码约定：`run_events` 面向非技术用户，新工具动作要在 `events.ts` 的 `TOOL_LABELS` 里翻译成人话；新错误码只需带可读中文 `errorMessage`，不加 CHECK；队列就是 `runs` 表 + `FOR UPDATE SKIP LOCKED`，**不引入 Redis / MQ / 外部 SaaS**；新增 worker 行为先在 `apps/worker/test/fixtures/fake-provider.ts` 加场景再改代码。

## 2. 现有可复用的基础

| 能力 | 位置 | 对哪些功能有用 |
| --- | --- | --- |
| **会话与 Run 模型**（2026-12-24「会话中心创作工作台」重构后的现状）：每个用户在项目内有独立会话 `project_conversations`，各会话有自己的 Pi Session；**每次提示词 = 该会话下一个新 Run**（`POST /api/conversations/:conversationId/runs`），复用会话的 Pi Session，上下文连续；**派生** = 从某个 Conversation 的当前 leaf 新建会话（`POST /api/conversations/:conversationId/derive`），API 固定来源 Session / Entry，worker 只克隆 Pi 上下文、不回滚源码；worker 用 `claimNextRun` 抢占，`runs_one_active_per_project` 保证项目内同一时间只有一个活跃 Run | `packages/db/migrations/0015_conversation_workbench.sql`、`apps/api/src/routes/runs.ts:150`、`apps/api/src/routes/conversations.ts:156`、`apps/worker/src/run-session.ts:109`、`apps/worker/src/claim.ts:171`、`packages/db/migrations/0000_init.sql:170` | 1、4 |
| **Agent 建议模式**：守卫扩展定义 `suggest_project_memory` 工具 → worker 在 tool_call 时写库 → API 列表 / 采纳 → 前端弹窗 | `runner/resources/extensions/phalanx-guard.ts:180`、`apps/worker/src/memory.ts:40`（`captureProjectMemorySuggestion`）、`apps/api/src/routes/memories.ts`、`apps/web/src/components/project-memory-dialog.tsx`；集成测试场景在 `apps/worker/test/pi-rpc.it.ts`、假 provider 脚本在 `test/fixtures/fake-provider.ts:77` | 1、4、5 |
| **API 内直连模型**：解密后调用 provider 的通用封装 | `apps/api/src/lib/provider-test.ts:141`（`testProviderConnection`） | 2 |
| **生成向导**：结构化提示词、纯函数、只填入创作区 | `apps/web/src/components/prompt-library-dialog.tsx`、`packages/shared/src/prompt-wizard.ts:71`（`buildGuidedPrompt`） | 2 |
| **技能校验**（Fastify 无关，上传 / 仓库导入共用） | `apps/api/src/lib/skill-validation.ts:52`（`validateSkillUpload`）、`@phalanx/shared` 的 `isValidSkillName` / `LIMITS` / `normalizeSkillBundle` | 5 |
| **安全闸**：单次运行的费用 / Token / 轮次 | `apps/worker/src/run-limits.ts`、平台设置 `apps/web/src/pages/AdminSettings.tsx` | 4 |
| **主输入框 / 运行过程** | `apps/web/src/components/workbench/composer.tsx`、`apps/web/src/components/run-stream.tsx` | 1、2、4 |
| **项目级开关的先例** | `projects.memory_enabled`（迁移 0013）、`users.personal_memory_enabled`（迁移 0015_personal_memories） | 5 |

---

## 3. 功能 1：提示建议（已实现，本节保留为设计记录）

### 需求
Agent 完成回复后，显示可继续追问的建议。

### 建议方案

**生成方式（推荐 A）**

- **A. 同一会话内由 Agent 提交（推荐）**：新增工具 `suggest_follow_ups`（≤ 3 条、每条 ≤ 80 字），在任务收尾阶段调用；worker 在 `tool_call` 事件里按 `memory.ts` 的模式落库。零额外模型调用、零额外费用、不碰 Key。代价是占少量上下文，提示词里必须写明"建议是给用户看的，不要自己执行"。
- B. 运行结束后单独一次轻量模型调用：质量更可控，但多一次费用与延迟，而且 Key 已在 `finally` 删除——要么在容器内 settled 前完成，要么新开一次性容器（新出网用途）。不建议作为第一版。

**数据**：`run_follow_up_suggestions(id, run_id uuid → runs on delete cascade, idx int, text text, created_at)`，一个 Run 一组建议，随 Run 删除级联。

**后端**
- `events.ts` 的 `TOOL_LABELS` 加「生成追问建议」。
- 新增 `apps/worker/src/follow-ups.ts`（纯函数部分单独文件、不顶层 import `./db` / `./paths`）：条数 / 长度 / DLP 检查，失败只记 `pi.appendEntry("phalanx.audit", …)`，**不影响运行本身**。
- API：Run 详情（`GET /api/runs/:runId/details`，`apps/api/src/routes/runs.ts:214`）附带 `suggestions`；不需要新 SSE 事件。

**前端**
- `run-stream.tsx` 在 Run **成功结束**后、过程区底部渲染建议 chips。
- 每个 chip 两个动作（已确认两种都提供）：**点击** → 填入当前会话的 `Composer`（`setPrompt`），发送时在当前会话下新建 Run（复用会话的 Pi Session，上下文天然连续）；**「在新会话中继续」**（chip 上的次级按钮）→ 调 `POST /api/conversations/:conversationId/derive` 从当前 Conversation 的最新上下文派生新会话（只 clone Pi 上下文），并把建议预填到新会话的创作区草稿；查看历史 Run 不改变派生点。两者都**不自动发送**（规则 25）；创作区已有草稿时追加并提示，不要静默覆盖。
- 只要 Run 最终 `succeeded` 就渲染建议，包括门禁失败后回灌修复成功的 Run；没有调用过工具则不显示，不做额外的模型调用兑底。

### 验收标准
- [ ] 任务完成后出现 ≤ 3 条简体中文建议；点击填入输入框，不自动发起；发送后在同一会话下新建 Run 并接上上下文。
- [ ] 「在新会话中继续」创建派生会话，建议作为草稿预填，不自动发起。
- [ ] 门禁回灌后成功的 Run 也显示建议。
- [ ] 建议含密钥 / 高危内容时被 DLP 拦下并留审计，运行不受影响。
- [ ] `pi-rpc.it.ts` 新增场景：假 provider 调用 `suggest_follow_ups` → 落库；重放同一条被拒；运行失败时不显示建议。

### 开放问题（已全部确认）
- ~~建议只针对同一会话内追问，还是也提供「在新会话中继续」~~ 已确认：两种都提供。
- ~~门禁失败被回灌后成功的 Run 是否也出建议~~ 已确认：也出。

### 规模：S–M（约 1–2 天），无外部依赖。

---

## 4. 功能 2：提示词优化（已实现，本节保留为设计记录）

### 需求
开启后，可在主输入框中优化提示词，让任务描述更清晰。使用此功能会产生费用。

### 建议方案

**调用路径（已确认：A）**

- **A. API 内一次性调用（已采纳）**：复用 `provider-test.ts` 的 provider 抽象，新写 `optimizePrompt`。快、改动小；Key 在内存中解密即用即弃，与连通性测试同一安全等级。必须配合限流（每人每日 N 次）与用量记账。
- B. worker 一次性容器（未采纳）：隔离更强，但出站白名单要覆盖模型域名、多一套容器参数，周期更长。

**开关（已确认：按人）**：放在**个人中心 → 模型与 Key**（按人开关 + 使用该人的默认 Key），因为费用与 Key 都按人隔离（规则 20）。关闭时 `Composer` 不显示入口。

**数据**：`prompt_optimizations(id, user_id, project_id, source_prompt, optimized_prompt, model, input_tokens, output_tokens, cost_usd, created_at)`，用于用量、审计与用户的优化历史。原文与结果都落库（已确认）；落库前先过 DLP，含高危密钥的请求直接 400、不写库。

**API**：`POST /api/settings/prompt/optimize`，入参 `prompt`（≤ 4000 字，与创作区上限一致）+ 可选 `context`（项目名 / 任务类型）；先过 DLP（与"提示词含高危密钥 → 400"同一规则）；返回优化后文案，**由用户决定是否替换**。限流：每人每日上限默认 20 次（`@phalanx/shared` 的 `LIMITS`，按北京时间自然日计，与用量统计同一口径），超出返回 429 `prompt_optimize_limit` 并附可读原因。

**提示词**：优化指令做成 `@phalanx/shared` 里的纯函数（规则 31）：只输出改写后的提示词、不执行任务、**不扩写用户没提的需求**、保留原文中的约束与素材引用。

**前端**：`Composer` 里一个次要按钮「优化提示词」（`ghost` / `outline`，不能是主操作——每页至多一个主操作）；pending 时 `Loader2` + 「优化中…」；结果以**可对比、可撤销**的方式呈现（如 Textarea 切换 + 「撤销」回到原文），不直接覆盖；费用提示放 Tooltip 或首次使用说明。

### 验收标准
- [ ] 开关关闭时无入口；开启后可用，且使用发起人的默认 Key。
- [ ] 优化前后的 Token 与费用写入发起人用量；日志 / 响应 / 错误不含 Key。
- [ ] 含高危密钥的提示词被拒（400）。
- [ ] 供应商 / 网络失败给出可读中文原因，原文不受影响。
- [ ] 超出每日次数上限时按钮禁用并给出原因（`ReasonTip`）。

### 开放问题（已全部确认）
- ~~开关粒度~~ 已确认按人。
- ~~调用路径~~ 已确认 API 内一次性调用。
- ~~每日次数上限~~ 已确认：有，默认 20 次 / 人 / 天（放 `LIMITS`，可配）。
- ~~是否记录原文~~ 已确认：记录原文与优化结果（先过 DLP）。

### 规模：M（约 2–3 天，含用量记账与 UI）。

---

## 5. 功能 4：目标驱动执行（已实现，本节保留为设计记录）

### 需求
设置新目标的最大执行轮数。选择"不限"后会持续推进，直到目标完成、阻塞、用量受限或你手动暂停；不会改变当前目标。

### 现状
现在一次"生成"= 会话下的一个 Run，内部由 pi 自己的多轮工具调用组成，受**单次运行**安全闸约束。没有任何跨多个 Run、朝一个目标推进的循环，也没有"目标"实体。`run-limits.ts` 的 `maxTurns` 是单个 Run 的轮次上限，不是目标级轮数。

### 建议方案

**数据**
- `goals(id, project_id, conversation_id uuid → project_conversations, title, description, max_rounds int null, status, current_round int, created_by, created_at, finished_at, last_error)`：目标归属于某个会话，各轮推进复用该会话的 Pi Session。`max_rounds` 默认 null（**已确认：不限**），用户仍可填数字。`status` 为自由文本（不加 CHECK，规则 14）：`active` / `paused` / `done` / `blocked` / `usage_limited` / `rounds_exhausted`。
- `runs.goal_id uuid null → goals`：**每一轮推进就是同一会话下的一个新 Run**，不引入新的执行单位。

**推进循环（worker，在一个 Run 结束时判断）**
1. 成功且 Agent 通过工具 `report_goal_status({ status: done | blocked | in_progress, summary })` 上报（**已确认：完成与阻塞都以 Agent 自报为准**，照 `suggest_project_memory` 的模式）→ `done` / `blocked`。
2. 成功但未完成：`max_rounds` 为 null（不限）或 `current_round < max_rounds` → 在目标所属会话下创建下一个 Run（与用户手动发送走同一条服务端插入逻辑，即 `POST /api/conversations/:conversationId/runs` 的内部函数），提示里带目标、上一轮摘要与"继续推进"指令；**不要用 `follow_up`**（规则 18）；否则 → `rounds_exhausted`。**每一轮不要求更新当前预览**（已确认）：允许无产物变化的"思考轮"，只要 Run `succeeded` 且 Agent 上报 `in_progress` 就继续。
3. 用量受限：沿用 `budgetExceededDetail` 与费用 / Token 闸 → `usage_limited`。
4. 手动暂停：`POST /api/goals/:id/pause` → `paused`；worker 在每轮**开始前**检查状态，paused 不再开新轮（正在跑的一轮建议跑完，避免半成品）。
5. **「不会改变当前目标」**：推进提示只能追加进度，不得改写 `goals.title / description`；只有 `PATCH` 能改 `max_rounds`。

**与安全闸的关系**
- 「不限」只去掉目标级轮数上限；**每一个 Run 的费用 / Token / 轮次闸照旧生效**（规则 7 / 22）。
- 另加**目标级累计兜底**（「不限」时唯一的安全网）：累计 Run 数或持续时长超限 → `usage_limited`。建议默认值 **50 个 Run / 24 小时**，放平台设置可调。不要以费用为兜底依据：自定义端点的 `cost` 为 0（规则 7），费用闸对它无效。

**互斥**：复用 `runs_one_active_per_project`（`0000_init.sql:170`）与 `claim.ts` 的 `claimNextRun`（`apps/worker/src/claim.ts:171`）；目标推进只是"自动在该会话下创建下一个 Run"，**不引入新队列**；与 `session_operations` 的互斥规则不变（规则 24）。注意所有会话共享同一工作区（规则 21）：目标推进期间该项目其他会话的 Run 会被 `runs_one_active_per_project` 串行化，这是预期行为，前端要能解释"排队中"。

**API**：`POST /api/projects/:id/goals`、`GET /api/projects/:id/goals`、`GET …/goals/:id`、`POST …/goals/:id/pause` / `resume`、`PATCH …/goals/:id`（只允许 `max_rounds`）。`resume` 只对 `paused` / `usage_limited` / `rounds_exhausted` 开放；`done` / `blocked` 需新建目标。权限：owner / editor 可操作，viewer 只读。

**前端**
- 工作台头部新增「目标」入口（图标按钮 + Tooltip，照项目技能 / 项目记忆弹窗的做法）：创建目标时填目标描述与最大轮数（数字或「不限」）；展示状态 Badge、已用轮数 / 上限、最近一轮摘要、暂停 / 继续。
- 状态语义 Badge 统一进 `apps/web/src/lib/status.ts`。
- `RunStream` 的 Run 标注「目标第 N 轮」。

### 验收标准
- [ ] 无产物变化的"思考轮"不视为失败，推进继续；累计 Run 数 / 时长触达上限时进入用量受限并显示原因。
- [ ] 最大轮数 = N：成功推进至多 N 轮后停止并显示原因；「不限」（默认）时持续到完成 / 阻塞 / 用量受限 / 手动暂停。
- [ ] 暂停后不再开新轮；继续后从下一轮恢复；全程目标描述不变。
- [ ] 单次运行的费用 / Token / 轮次闸对每一轮仍然生效；目标级累计上限触发时进入用量受限。
- [ ] `agent_settled` 与 `rpc.closed` 竞速、pi 早退、门禁回灌等既有路径不回归（现有 `pi-rpc.it.ts` 全绿）。
- [ ] viewer 不能创建 / 暂停 / 修改目标；API 侧强制。
- [ ] 新工具动作在 `TOOL_LABELS` 有人话翻译；`run_events` 不出现内部术语。

### 开放问题（已全部确认）
- ~~「阻塞」由谁判定~~ 已确认：Agent 自报（工具）。
- ~~每轮是否都必须更新当前预览~~ 已确认：不必，允许无产物的"思考轮"。
- ~~最大轮数默认值~~ 已确认：不限（null）。累计兜底建议默认 50 个 Run / 24 小时，放平台设置可调。

### 规模：L（约 1–2 周），四项里最大；依赖功能 1 打通的"工具提交 + 审计"模式与会话 / Run 模型，建议排在最后。

---

## 6. 功能 5：Skill 自进化建议（已实现，本节保留为设计记录）

### 需求
完成本机会话后分析可复用经验并推荐 Skill；采纳后在新会话中确认方案，再创建或更新。关闭后停止生成建议。

### 建议方案

**开关**：`projects.skill_evolution_enabled boolean not null default false`，照 `memory_enabled`（迁移 0013）的做法；**只做项目级（已确认）**，平台级技能仍由管理员上传 / 仓库安装。

**两阶段（与需求描述一致）**

1. **建议**：一个 Run 成功结束后，Agent 通过工具 `suggest_skill({ name, description, reason, draft })` 提交建议；worker 照 `memory.ts` 的模式写 `skill_suggestions(project_id, run_id, name, description, reason, draft, status, created_by, created_at, created_at + interval '30 days' AS expires_at)`，并做：名称合法性（`isValidSkillName`）、大小 / 文件数（`LIMITS`）、DLP、防重放、开关检查。**Agent 不能直接写技能表或技能目录**（守卫拦截 + 审计）。**30 天未采纳自动过期**（已确认）：列表接口把 `pending` 且超过 `expires_at` 的行视为 `expired`，worker 启动时的清理顺带把过期行落成 `expired`（照 `housekeeping.ts` 只在启动时做，不加运行时周期任务）。
2. **采纳与确认**：成员在 UI 采纳 → 为该成员新建一个会话（`POST /api/projects/:id/conversations`）并发送起草提示词（该会话的第一个 Run），提示里包含建议全文与"产出完整 SKILL.md 方案"的要求；Agent 的产出经 `validateSkillUpload` 校验后，由 worker 在事务里写入 `project_skills` / `project_skill_files`（与仓库导入 `persistSkill` 同一写法），记录来源（`source = 'agent'`、`run_id`）。重名时走"更新"：展示 diff（名称 / 描述 / frontmatter），成员确认后覆盖。

**提示词**：会话收尾的「经验复盘」片段与「技能起草」片段都是独立纯函数（规则 31），**只在开关开启时注入**；关闭时既不读取也不生成（对照规则 28 对 `memory_enabled` 的要求）。

**UI**：`ProjectSkillsDialog` 加「建议」分区：pending 列表（名称、描述、推荐理由、来源会话）、「采纳并起草」「忽略」；起草会话完成后技能列表可见，来源标注「Agent 起草」；达到 `LIMITS.maxSkillsPerProject` 时「采纳」禁用并给 `ReasonTip`。

### 验收标准
- [ ] 关闭开关后不再出现新建议，也不注入相关提示。
- [ ] Agent 直接写技能目录被守卫拦截并留审计。
- [ ] 草稿不合法（缺 frontmatter、路径穿越、超限、含密钥）时被拒并给出中文原因。
- [ ] 采纳 → 新会话起草 → 校验 → 入库全链路可在 UI 完成；重名走更新并展示 diff。
- [ ] 超过 30 天未采纳的建议不再出现在待处理列表，状态为已过期。
- [ ] `pi-rpc.it.ts` 新增场景：建议提交 / 重放被拒 / 开关关闭不生成。

### 开放问题
- ~~平台级技能是否也允许自进化~~ 已确认：只做项目级。
- ~~建议是否自动过期~~ 已确认：30 天未采纳自动过期。

### 规模：M–L（约 4–6 天），复用记忆建议与技能校验两套现成管线。

---

## 7. 实施结果（全部完成）

1. ~~**功能 1 提示建议**（S–M）——打通"工具提交 + 审计 + 前端 chips"，为 4 / 5 铺路。~~ 已完成。
2. ~~**功能 2 提示词优化**（M）——独立，可与 1 并行。~~ 已完成。
3. ~~**功能 5 Skill 自进化**（M–L）——依赖 1 的模式与现有技能校验。~~ 已完成。
4. ~~**功能 4 目标驱动执行**（L）——依赖 1 的状态上报工具与会话 / Run 模型，建议最后做。~~ 已完成。

四项功能均已实现并上线（2026-12-25）。每个功能落地时的通用要求已执行：先在 `apps/worker/test/fixtures/fake-provider.ts` 加场景再改代码；`pnpm typecheck`、`pnpm --filter @phalanx/worker test:unit` / `test:it` 全绿；新增页面与组件同时在暗色（默认）与浅色下检查；`DESIGN.md` 同步新增的 token / 组件 / 页面规则。
