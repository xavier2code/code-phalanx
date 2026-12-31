# 后端设计：数据模型、运行生命周期与 API

本文件是后端契约的单一事实来源：表结构、状态机、存储布局、运行生命周期、预览鉴权与 HTTP 接口。产品定位与部署步骤见 [README](../README.md)，前端设计契约见 [DESIGN](../DESIGN.md)。

PostgreSQL 16，所有表都在一个库 `phalanx` 的 `public` schema 下。DDL 见 [`packages/db/migrations/0000_init.sql`](../packages/db/migrations/0000_init.sql)，Drizzle 镜像见 [`packages/db/src/schema.ts`](../packages/db/src/schema.ts)（按领域拆在 `schema/*.ts`，入口仅 re-export）。

## 设计原则

- **认证四表（users / sessions / accounts / verifications）** 按 better-auth 核心 schema 手写为 snake_case，drizzle adapter 开 `usePlural: true` 直接映射。
- **主键**：`users.id` 是 text（better-auth 生成）；其余业务表 id 为 `uuid`（`gen_random_uuid()`）。
- **不用枚举类型**：状态列用 `text + CHECK`，迁移和后续扩展成本更低。
- **不用数据库触发器**：`updated_at` 由应用层写入；`finished_at / duration_ms` 在运行结束时一次算好。
- **凭据加密**：`provider_credentials.api_key_enc` 为 `bytea`，AES-256-GCM，布局 `iv(12) || authTag(16) || ciphertext`，密钥来自环境变量 `CREDENTIALS_ENC_KEY`（64 位 hex）。
- **快照**：`runs` 上冗余 `provider / model / thinking_level / credential_id`，用户之后改 Key 或换默认模型不影响历史运行。
- **并发控制靠约束而不是锁代码**：`FOR UPDATE SKIP LOCKED` 抢任务，配合部分唯一索引兜底。

## ER 图

```mermaid
erDiagram
    users ||--o{ sessions : has
    users ||--o{ accounts : has
    users ||--o| user_avatars : has
    users ||--o{ invites : "created_by / used_by"
    users ||--o{ provider_credentials : owns
    users ||--o{ projects : owns
    users ||--o{ project_members : "participates in"
    users ||--o{ materials : uploaded_by
    users ||--o{ runs : triggers
    users ||--o{ project_conversations : owns

    projects ||--o{ project_members : has
    projects ||--o{ materials : contains
    projects ||--o{ runs : contains
    projects ||--o{ project_conversations : contains
    projects }o--o| runs : current_preview
    project_conversations ||--o{ runs : contains
    runs ||--o{ run_events : emits
    runs ||--o{ run_files : snapshots
    runs }o--o| provider_credentials : uses
    projects ||--o{ preview_shares : shares
    runs ||--o{ preview_shares : shared_as
    preview_shares ||--o{ preview_share_visits : aggregates
    projects ||--o{ prompt_templates : has
    projects ||--o{ project_skills : has
    project_skills ||--o{ project_skill_files : contains
    users ||--o{ project_skills : uploaded_by
    platform_skills ||--o{ platform_skill_files : contains
    users ||--o{ platform_skills : uploaded_by
    projects ||--o{ session_operations : manages
    project_conversations ||--o{ session_operations : manages
    users ||--o{ session_operations : requests
```

## 表说明

### 认证（better-auth）

| 表 | 关键列 | 说明 |
|---|---|---|
| `users` | `id` PK、`email` UNIQUE、`name`（昵称）、`image`（头像地址，带版本 query）、`bio`（个人简介，默认空串）、`role` (`member`/`admin`)、`status` (`active`/`disabled`)、`personal_memory_enabled`（个人记忆，默认关）、`prompt_optimize_enabled`（提示词优化，默认关）、`weather_city` / `weather_lat` / `weather_lon`（顶栏天气自选城市，可空） | 额外字段 `role` / `status` / `bio` 在 better-auth 里声明为 `input: false`，注册时无法自填。`status != 'active'` 的会话在 `getSessionUser` 一律视为未登录。`image` 保存 `/api/users/<id>/avatar?v=…`，重新上传会换版本号避免缓存。天气城市只存成员选定的这一个地点（GeoAPI 数据不得批量缓存 / 建索引），由 `PUT/DELETE /api/settings/weather-city` 维护。 |
| `user_avatars` | `user_id` PK FK CASCADE、`mime_type`（仅 `image/png` / `image/jpeg` / `image/webp`）、`data` (`bytea`)、`size_bytes`、`updated_at` | 头像二进制独立存表，不随 session / 用户列表查询带出；单张 ≤ 1MB，类型只按文件头识别（拒绝 SVG 与伪装 Content-Type）。删除头像时同行删除并置空 `users.image`。 |
| `sessions` | `token` UNIQUE、`expires_at`、`user_id` FK CASCADE | better-auth 会话。`session.expiresIn = 30 天`、`updateAge = 1 天`：勾选「记住我」时写 30 天持久 cookie；未勾选时 better-auth 写浏览器会话 cookie（无 `Max-Age`，服务端 1 天过期）并附带 `dont_remember` cookie。 |
| `accounts` | `provider_id`、`account_id`、`password` | 邮箱密码账号的哈希密码存在这里。 |
| `verifications` | `identifier`、`value`、`expires_at` | better-auth 预留（邮箱验证等），MVP 未启用。 |

### 邀请

| 表 | 关键列 | 说明 |
|---|---|---|
| `invites` | `code` UNIQUE、`email`（可选限定）、`note`、`expires_at`、`used_by` / `used_at`、`revoked_at`、`created_by`（可空，便于 CLI 生成首个管理员邀请） | 邀请链接 = `APP_BASE_URL + /register?invite=<code>`。注册接口校验：未撤销、未使用、未过期、如绑定邮箱需匹配；注册成功后写 `used_by/used_at`。 |

### 平台设置

| 表 | 关键列 | 说明 |
|---|---|---|
| `platform_settings` | 单行（`id = 1`）、`concurrency`（1~8）、`run_timeout_enabled` / `run_timeout_sec`、`run_max_tokens_enabled` / `run_max_tokens`、`weather_enabled`（默认 false）、`weather_api_host` / `weather_key_id` / `weather_issuer` / `weather_project_id`、`weather_private_key_enc`（bytea）、`updated_by`、`updated_at` | 管理员在独立「平台设置」页调整。**超时和 Token 开关默认 false**，数值仅作为开启时的配置；worker 调度前读取，新 run 启动时快照，已有 run 不中途改变。行不存在时并发/数值回退 `.env`，开关仍为 false。天气服务（和风）同样默认关闭：`weather_private_key_enc` 只存 AES-GCM 密文（`CREDENTIALS_ENC_KEY`），任何接口都不回传，`readWeatherService` 用 SQL `IS NOT NULL` 判断 `hasPrivateKey` 而不把密文读进内存；`ready = enabled && apiHost && keyId && issuer && projectId && hasPrivateKey`，五项齐全顶栏才可能出现。 |

### 模型凭据（BYOK）

| 表 | 关键列 | 说明 |
|---|---|---|
| `provider_credentials` | `user_id`、`provider`（anthropic / openai / google / deepseek / openrouter / zai-coding-cn / minimax-cn / moonshotai-cn / qwen-token-plan-cn / custom）、`base_url`、`api_kind`、`api_key_enc`、`key_last4`、`default_model`、`thinking_level`、`is_default`、`last_test_*` | CHECK：`provider = 'custom'` 时 `base_url` 必填。部分唯一索引 `provider_credentials_one_default ON (user_id) WHERE is_default` 保证每人最多一个默认 Key。API 永远不回传 `api_key_enc`，列表只给 `key_last4`。后四家为国内 provider，ID 与 pi-ai 内置一致（minimax-cn 走 anthropic-messages，其余走 openai-completions） |

### 项目与材料

| 表 | 关键列 | 说明 |
|---|---|---|
| `projects` | `owner_id`、`name`、`goal`、`status` (`active`/`archived`)、`current_preview_run_id`（当前预览 Run，ON DELETE SET NULL） | 一个项目 = 一个团队 Agent 工作区 + 一份当前预览 + 多个用户各自的创作会话。`owner_id` 是主负责人（恒为 owner，豁免成员表校验）。 |
| `project_conversations` | `project_id`、`user_id`、`name`、`agent_session_id`（派生首次 clone 前可空）、`current_entry_id`、`derived_from_conversation_id` / `derived_from_session_id` / `derived_from_entry_id`、`session_stats`、`deleted_at` | 每个用户在项目内拥有独立会话。Pi JSONL 统一放在项目 `.pi-sessions/`，但 session ID、leaf 与统计按会话维护；派生关系只用于初始化和定位，不组成左侧层级树。软删除不影响已经派生的其他会话。 |
| `project_members` | `project_id`、`user_id`（联合主键）、`role` CHECK (`owner`/`editor`/`viewer`)、`invited_by`（ON DELETE SET NULL）、`created_at` | 项目成员，支持多人参与同一项目；按已注册邮箱添加。权限：`owner` 可管理成员与归档，`editor` 可上传/删除材料、发起/取消运行，`viewer` 只读；`admin` 对任意项目拥有全部权限。新建项目事务内写入 owner 行，迁移已把现有 `owner_id` 回填为 owner。 |
| `materials` | `project_id`、`filename`、`ext` CHECK (`docx`/`md`/`pdf`)、`size_bytes`、`sha256`、`storage_key`（原件）、`md_key`（转换后的 Markdown）、`status` (`pending`/`converting`/`ready`/`failed`)、`error`、`dlp_hits` | worker 轮询 `pending` → 抢占为 `converting` → 调 markitdown 容器 → **入口 DLP 脱敏**（`runner/resources/extensions/dlp-rules.ts` 的 8 条规则；原件不动，脱敏的是给模型的 Markdown）→ 写 `materials/<project_id>/<id>.md` 并置 `ready`；`dlp_hits` 存命中明细 `[{id,label,severity,count}]`，无命中为 NULL，前端据此显示「已脱敏 N 处疑似密钥」 |

### 提示词模板、自定义技能与会话操作

| 表 | 关键列 | 说明 |
|---|---|---|
| `prompt_templates` | `project_id`、`name`、`prompt`、`created_by`、`created_at` / `updated_at`，`UNIQUE(project_id, name)` | 项目共享的自定义提示词模板；viewer 可读取使用，editor+ 增删改。内置四类生成向导在 `@phalanx/shared/prompt-wizard`，不写库。 |
| `project_skills` | `project_id`、`name`、`description`、`content`（SKILL.md 全文）、`uploaded_by`（ON DELETE SET NULL）、`created_at` / `updated_at`，`UNIQUE(project_id, name)` | 项目自定义技能的根清单。每项目最多 10 个；`content` 为根目录 `SKILL.md`（≤ 64KB UTF-8），frontmatter 校验在 `@phalanx/shared/skills`（`name` 仅小写字母/数字/连字符，`description` 必填 ≤1024 字），无内置保留名；SKILL.md 与文本附带文件含高危密钥（`dlpScan` high）拒绝。技能包其余文件存 `project_skill_files`，单技能最多 50 个文件（含 SKILL.md）、总大小 ≤ 5MB；内容存库不落盘，worker 每轮 `syncSkills` 把整棵目录树重建到 `workspaces/<pid>/skills/<name>/`，随 `--skill /workspace/skills` 整目录交给 pi（脚本执行信任策略与出站白名单不在本步范围）。列表与写响应不返回 `content`（带 `fileCount` = 目录总文件数含 SKILL.md）；单条详情额外返回完整正文与附带文件清单。 |
| `project_skill_files` | `skill_id` FK ON DELETE CASCADE、`path`（技能内相对路径）、`data`（bytea）、`size_bytes`、`created_at`，`UNIQUE(skill_id, path)` | 技能包的附带文件（根目录 `SKILL.md` 之外）：脚本、参考文档、素材等；单文件 ≤ 2MB。路径规范化与校验在 `@phalanx/shared/skills`（`normalizeSkillBundle` / `inspectSkillEntryPath`）：忽略 `.DS_Store` / `__MACOSX` 等系统垃圾文件，禁止 `..`、绝对路径、隐藏文件/目录、符号链接、嵌套 `SKILL.md`、可执行与压缩包扩展名；zip 与文件夹上传可带唯一一层顶层目录，入库时剥离。worker 每轮按库重建整个目录树，写盘前再次校验路径。删除技能时级联删除。 |
| `platform_skills` | `name` UNIQUE（全局唯一）、`description`、`content`（SKILL.md 全文）、`uploaded_by`（ON DELETE SET NULL）、`created_at` / `updated_at` | 平台级自定义技能（管理员维护、对所有项目生效）。字段与校验同 `project_skills`（无内置保留名、SKILL.md ≤ 64KB、frontmatter 与 DLP），累计最多 20 个。上传入口、规范化与附属文件限制与项目技能共用 `apps/api/src/lib/skill-upload.ts` 同一套管线；与项目技能重名互不冲突（不同表，加载优先级为平台 > 项目）。前台 `/skills` 对所有登录成员展示平台技能，管理员上传 / 编辑 / 删除；worker 每轮把平台技能重建到项目独立的 `platform-skills/`，与项目技能一起真正加载进 pi |
| `platform_skill_files` | `skill_id` FK ON DELETE CASCADE、`path`、`data`（bytea）、`size_bytes`、`created_at`，`UNIQUE(skill_id, path)` | 平台技能的附带文件，结构与 `project_skill_files` 相同；删除平台技能时级联删除。 |
| `personal_memories` | `user_id`、`content`、`scope` (`private`/`shared`)、时间列 | 每人最多 50 条，只属于本人。`private` 仅在 run.user_id = project.owner_id 时注入；`shared` 才可用于参与的协作项目。users.personal_memory_enabled 默认 false。无 Agent 写入入口。 |
| `prompt_optimizations` | `user_id`、`project_id`、`source_prompt`、`optimized_prompt`、`model`、`input_tokens` / `output_tokens`、`cost_usd`、`created_at` | 提示词优化记录：原文与结果都落库（先过 DLP，含高危密钥的请求直接 400 不落库）。按人隔离，每日上限 `LIMITS.maxPromptOptimizePerDay`（20 次，北京时间自然日）。自定义端点 cost=0。 |
| `project_memories` | `project_id`、`content`、`source` (`manual`/`agent`)、`created_by` / `updated_by`、时间列 | 团队确认的长期记忆，最多 50 条。只有这里的内容会进入下一次系统提示；手动与 Agent 来源都可编辑 / 删除。 |
| `project_memory_suggestions` | `project_id`、`run_id`、`tool_call_id`、`content`、`reason`、`status` (`pending`/`accepted`/`rejected`)、`memory_id`、`resolved_by` / `resolved_at` | Agent 工具产生的待确认建议，`(run_id, tool_call_id)` 唯一防重放。采纳时可修改正文并写正式记忆；拒绝只改变建议状态。关闭 `projects.memory_enabled` 时 worker 不记录新建议。 |
| `run_follow_up_suggestions` | `run_id`、`tool_call_id`、`idx`、`text` | 成功 Run 的追问建议：Agent 在最终回复后经 `suggest_follow_ups` 工具提交（≤ 3 条、每条 ≤ 80 字、去重、DLP 丢弃含密钥条目并留审计），worker 配对工具 start/end 仅在执行成功时整组替换落库（门禁回灌后以最终回复为准），`(run_id, tool_call_id, idx)` 唯一防重放。`GET /api/runs/:id/details` 只对 `succeeded` 的 Run 返回；前端 chips 点击只填入创作区，不自动发起。 |
| `egress_allowlist_state` | 单行（`id = 1`）、`hosts`（当前生效域名）、`ips`（解析后的 IP / 网段）、`synced_at`、`last_error` | worker 每次同步后写入。API 保存设置时把 `synced_at` 置空作为「待同步」信号，worker 空闲 tick 看到后立即应用。解析失败时 `ips` 保持上一次的值，`last_error` 记录原因。 |
| `skill_imports` | `kind` (`discover`/`install`)、`scope` (`platform`/`project`)、`project_id`（scope 决定可空，CHECK）、`requested_by`、`source_url`、`skill_name`、`status`（queued/running/succeeded/failed）、`result`、`error`、时间列 | 公开 GitHub 仓库导入队列。发现结果只含候选名称 / 描述 / 路径；安装成功后现有技能表记录 `source_url/source_commit/source_path/source_cli_version`。临时仓库目录在 job 结束后删除，worker 重启把 running 标失败并清理。 |
| `session_operations` | `project_id`、`conversation_id`、`user_id`、`kind` (`compact`/`reset`)、`status` (`queued`/`running`/`succeeded`/`failed`)、凭据快照、`custom_instructions`、`result`、摘要调用的 token / `cost_usd`、时间列 | 部分唯一索引保证每项目最多一个 queued/running 操作；compact/reset 只更新目标会话。`result` 只存统计与 compact 前后规模，不存摘要原文。与 runs 的抢占互斥见下文。 |

### 运行、当前预览、事件

| 表 | 关键列 | 说明 |
|---|---|---|
| `runs` | `project_id`、`conversation_id`、`user_id`、`status`（8 态）、`prompt`、`material_ids uuid[]`、`agent_session_id`（派生首次 clone 前可空）、`start_entry_id` / `end_entry_id`、`provider` / `model`、`artifacts_expired_at`（产物已清理标记）、`thinking_level`、`credential_id`（ON DELETE SET NULL）、worker / 时间 / 错误 / 用量字段 | 每次提示词产生一条 Run；同一会话的 Run 平铺并继续同一 Pi Session。队列与状态全在这一张表。 |
| `goals` | `project_id`、`conversation_id`、`title`、`description`、`max_rounds`（默认不限）、`status`（active / paused / done / blocked / usage_limited / rounds_exhausted）、`current_round`、`created_by`、`created_at`、`finished_at`、`last_error` | 目标驱动执行：目标归属于某个会话，每轮推进就是同一会话下的一个新 Run（`runs.goal_id` 关联）。累计上限 50 次运行 / 24 小时。 |
| `run_files` | `run_id`、`category` (`source`/`artifact`/`input`/`build`)、`path`、`change_type`、存储键、预览类型与元数据 | 保存运行文件清单和当前项目文件，不包含版本 ID 或版本恢复语义。 |
| `run_events` | `run_id`、`seq`（`UNIQUE(run_id, seq)`）、`kind` (`status`/`stage`/`text_delta`/`thinking_delta`/`tool_activity`/`compaction`/`error`/`usage`)、`payload jsonb` | 面向非技术用户的归一化事件流。SSE 接口按 `seq > lastSeq` 轮询回放，支持 `Last-Event-ID` 断点续传。`text_delta` 与 `thinking_delta` 在 worker 侧各自按 100ms 窗口合并（`RunRecorder`），切换类型或非增量事件到来时先 flush 保证顺序 |

关键索引 / 约束（`runs`）：

```sql
-- 一个项目同时只允许一个未结束的运行（应用层预检查 + 此索引兜底并发）
CREATE UNIQUE INDEX runs_one_active_per_project ON runs(project_id)
  WHERE status IN ('queued', 'preparing', 'running', 'publishing');

-- worker 抢任务
CREATE INDEX runs_claim_idx ON runs(status, created_at) WHERE status = 'queued';
```

## 运行状态机

```mermaid
stateDiagram-v2
    [*] --> queued : POST /projects/:id/runs（generate）
    queued --> canceled : 取消（未开始）
    queued --> preparing : worker 抢占
    preparing --> running : 工作区/agent 目录就绪，容器启动
    preparing --> failed : credential_missing / 环境错误
    preparing --> failed : worker_restarted
    running --> publishing : agent_settled 且未中止
    running --> failed : aborted / budget_exceeded / 运行错误
    running --> timed_out : 超过 RUN_TIMEOUT_SEC
    running --> canceled : cancel_requested_at
    publishing --> succeeded : 构建校验通过并设为当前预览
    publishing --> failed : 构建校验失败 / 发布错误
    succeeded --> [*]
    failed --> [*]
    canceled --> [*]
    timed_out --> [*]
```

- 活跃状态：`queued / preparing / running / publishing`；终态：`succeeded / failed / canceled / timed_out`（与 `@phalanx/shared` 的 `ACTIVE_RUN_STATUSES` / `TERMINAL_RUN_STATUSES` 一致）。
- **运行只有生成一种**：历史版本的 `restore` 路径已随版本树一起移除（迁移 `0015_conversation_workbench.sql`）。Run 由 `claimNextRun` 抢占，`runs_one_active_per_project` 保证一个项目同一时刻只有一条活跃 Run；`provider / model` 必填，用量写回 `runs`，`cost_usd` 对自定义端点为 0。
- **取消**：`queued` / `waiting_approval` 直接改 `canceled` 并拒绝未结束的依赖申请；`preparing` / `running` 写 `cancel_requested_at` 并拒绝依赖申请，worker 约每 0.5s 轮询到后发 RPC `abort`，同时中止依赖 MCP 通道与正在运行的依赖容器，立即落 `canceled`（不再等待 Pi 的 `agent_settled`）。同步依赖下载的 MCP 等待上限为 30 分钟。
- **超时与预算**：超时开关开启时才创建本地定时器，到点发 `abort`；Token 开关开启且总 token（输入+输出+缓存读+缓存写）超限才落 `failed/budget_exceeded`。两者默认关闭。费用 `RUN_MAX_COST_USD` 与轮次 `RUN_MAX_TURNS` 安全闸始终有效；自定义端点 cost 为 0 时费用闸无效，因此轮次闸仍必需。
- **worker 重启**：单 worker 部署，启动时 `cleanupAfterRestart` 统一清理：遗留的非终态运行标 `failed/worker_restarted`（已请求取消的标 `canceled/canceled`，依赖申请标 `denied`）；卡在 `converting` 的材料标 `failed`；删除所有项目残留的 `.pi-run/`（含解密后的 Key，不能留盘）；强删残留的 `phalanx-run-*` 容器；**孤儿产物盘点**（`housekeeping.ts`）——删掉没有成功 Run 引用的 `previews/<pid>/<runId>/`、`storage/runs/<pid>/<runId>/`、非 ready 材料的 `.md`、不存在项目的 `workspaces/<pid>/`；`storage/uploads/` 是 api 写的、可能正有上传在落盘，按 mtime 留 10 分钟宽限期。多 worker 时需改为按 `worker_id` 清理并加租约心跳。

抢任务 SQL（`apps/worker/src/claim.ts`）：

```sql
UPDATE runs
   SET status = 'preparing', worker_id = $1, locked_at = now(), started_at = now(), updated_at = now()
 WHERE id = (
   SELECT id FROM runs WHERE status = 'queued' ORDER BY created_at
   FOR UPDATE SKIP LOCKED LIMIT 1
 ) AND status = 'queued'
RETURNING ...;
```

**并发数**：worker 的调度循环（`index.ts` 的 `currentConcurrency()`）最多每 2s 读一次 `platform_settings.concurrency`，读失败沿用上次值；`.env` 的 `WORKER_CONCURRENCY` 只是行不存在时的初始默认。调低不会中断在跑的任务，只是不再抢新的。

**生成与会话操作互斥**：`claimNextSessionOperation` 只在项目没有 queued/preparing/running/publishing 的 run 时抢占；`claimNextRun` 只排除 **running** 的会话操作，不被 queued 操作反向卡住。因此两边同时排队时已存在的生成先执行，不会互相等待死锁；会话操作一旦执行，同项目生成不能抢占。API 在会话操作已排队后也拒绝新生成，部分唯一索引兜底并发。worker 重启把非终态操作标 failed。

### 对外分享

| 表 | 关键列 | 说明 |
|---|---|---|
| `preview_shares` | `project_id`、`version_id`、`token_hash` UNIQUE、`token_enc`、`password_hash`、`expires_at`、`revoked_at`、`failed_attempts` / `locked_until`、`visit_count` / `last_visited_at`、`created_by` | `/s/<token>` 的元数据。token 为 32 字节随机 base64url：SHA-256 用于请求时索引，AES-256-GCM 密文用于列表里再次复制链接，不明文存库。数字密码用 scrypt + 随机盐；连续错 5 次锁 10 分钟。`revoked_at` / `expires_at` 每次 forward_auth 都查，撤销与过期立即生效。 |
| `preview_share_visits` | `(share_id, day)` 复合主键、`visits`、`updated_at` | 按北京时间自然日聚合的页面访问次数。只在请求预览 Run 的根文档时计数，JS/CSS/图片等静态资源不计；不保存 IP / UA。 |

## 数据目录布局

容器内外同路径约定：`DATA_DIR=/srv/code-phalanx/data`（宿主机 `./data` 挂进去）。

```text
data/
├── postgres/                          # Postgres 数据卷
├── caddy/                             # Caddy 证书与状态
├── web/                               # 前端构建产物（apps/web/dist 拷进来）
├── previews/                          # Caddy 只读挂载为 /srv/previews
│   └── <project_id>/<version_id>/...  # 每次发布的 dist/ 全量拷贝
├── storage/                           # API 与 worker 共享（API 读写原件，worker 读写其余）
│   ├── uploads/<project_id>/<material_id>/original.<ext>   # 用户上传原件
│   ├── materials/<project_id>/<material_id>.md             # markitdown 转换结果
│   └── runs/<project_id>/<run_id>/source.zip             # 当前 Run 源码包（不含 node_modules/dist）
└── workspaces/<project_id>/           # worker 独占的构建工作区
    ├── site/                          # Vite 模板 + agent 生成代码（含预装 node_modules）
    ├── inputs/                        # 本次运行选中的材料 Markdown 副本 01-xxx.md
    ├── skills/<name>/...              # 项目自定义技能整目录（每轮按 project_skills / project_skill_files 重建）
    ├── platform-skills/<name>/...     # 平台技能整目录（每轮按 platform_skills / platform_skill_files 重建）
    ├── .pi-sessions/                  # Pi 会话 JSONL（跨运行保留，实现持续迭代）
    ├── .pi-run/agent/                 # 每次运行临时 agent 目录（含解密后的 Key），finally 中整个删除
```

## 运行生命周期（`apps/worker/src/executor.ts`）

1. 写事件 `status: preparing`、`stage: analyze`；读 `provider_credentials`（已被删则 `credential_missing`）。
2. `prepareProjectWorkspace`（首次用 runner 镜像里的 `/opt/site-template` 播种 `workspaces/<pid>/site`）→ 同步 `inputs/` → `syncSkills` 按 `project_skills` 与 `project_skill_files` 重建 `skills/`，同时 `syncPlatformSkills` 按平台表重建 `platform-skills/`（写盘前都再次防路径穿越）→ 写临时 `agent/`（`settings.json`、`auth.json` 或 `models.json`、`APPEND_SYSTEM.md`；技能不再放这里）→ `chown 1000:1000`（含 `inputs/`、`skills/`、`platform-skills/`、`.pi-sessions/`）。
3. `runs.status = running`，`docker run` 启动 Pi 容器（只读根、drop ALL caps、无特权提升、内存/CPU/pids 限额；需要出站网络调用模型 API，域名白名单见 TODO），`pi --mode rpc --agent-dir /workspace/.pi-run/agent --session-dir /workspace/.pi-sessions --session-id <当前会话> --provider ... --model ... -e /opt/pi-resources/extensions/phalanx-guard.ts --skill /workspace/platform-skills --skill /workspace/skills --no-approve`。技能目录都经 `--skill` 整目录加载：平台 > 项目（pi 重名时先加载者胜；不再有内置保留名），pi 把技能索引注入系统消息的 `sections.skills`，模型再用 `read` 读取对应 `SKILL.md` 正文与目录里的脚本 / 参考文档 / 素材；两个目录都在受守卫保护的 `.pi-run/` 之外，且 `/workspace/skills` 与 `/workspace/platform-skills` 不在守卫可写的 `site/` 内。守卫扩展（随 runner 镜像分发）在 pi 进程内拦截：`read/write/edit` 触碰 `.pi-run/**`（解密后的 Key）与 `.pi-sessions/**`、写入 `site/` 与 `/tmp` 之外、`bash` 引用受保护目录 / 联网工具 / 下载安装 / `git push`、写入内容含密钥形态；工具输出里的密钥形态先脱敏再进模型上下文。拦截与脱敏以 `phalanx.audit` 自定义条目落进会话 JSONL。这是纵深防御的一层，不是安全边界——出站仍需容器网络白名单。
4. RPC `prompt` 下发提示词；stdout JSONL 事件经 `PiEventNormalizer` 归一化写入 `run_events`（流式正文 / 思考增量、工具动作及脱敏后的关键参数、上下文压缩等），累计 tokens / cost / turns / tool calls（含自动压缩摘要调用的 usage），并记录最后一条 assistant 消息的 `stopReason`。
5. 等 `agent_settled`（与 RPC 流关闭竞速：pi 早退立即 `failed/pi_exited`，不等超时；报错前短暂等待子进程 `exit` 事件以带上退出码/信号）；把用量写回 `runs`，并通过 `get_session_stats` 更新 `project_conversations.session_stats`（统计失败只记日志，不把生成判死）。按中止原因落终态。**发布前三道检查**：最后 `stopReason === "error"` → `failed/agent_error`（模型调用失败不等于生成完成）；没有任何模型响应 → `failed/no_response`；运行前后 `site/` 内容指纹一致（`fingerprintSite`，排除 `node_modules`/`dist`，write/edit 或 bash 改文件都算）→ `failed/no_changes`。三者都会阻止把未改动的模板占位页当成成功预览发布。
6. `publishCurrentPreview`：用一次性断网容器重跑 `npm run build` 独立校验 → **B2 站点门禁**（`site-gate.ts`：无外部 URL/网络请求、无路径路由、中文、有交互、模板契约）→ `dist` 拷到 `previews/<pid>/<runId>/` → `zip` 源码到 `storage/runs/<pid>/<runId>/source.zip` → 保存 Run 文件清单并在事务内更新 `projects.current_preview_run_id` 与 Run 状态，不创建版本记录。**构建或门禁失败**：把结构化诊断用 **`prompt`** 回灌同一 pi 会话（不要用 `follow_up`：`agent_settled` 后它只排队、不开新 run，实测会卡死），状态回到 `running`，等下一次 `agent_settled` 后重跑构建，最多两轮修复（共 3 次尝试）；仍失败落 `build_failed` / `gate_failed`。
7. `finally`：强制删容器、杀子进程、删除含 Key 的 `.pi-run/agent`。

**平台级依赖镜像映射**（`dependency-mirrors.ts` + 迁移 `0032_dependency_mirrors.sql`）：管理员在独立卡片维护 `source_url → mirror_url` 根地址映射，与白名单解耦；Agent 仍提交官方地址并按原白名单 / Namespace / `allow_all` / `namespace_only` 规则审计。Worker 在 Maven / Gradle 解析时若映射启用且镜像网络目标可用，则实际下载配置与 `resolved_artifacts` 记录镜像 URL，审计时反向映射回逻辑官方 URL；映射缺失、停用、网络预检失败或镜像实际下载失败时回退官方地址并在 `lock_diff.mirror` 记录原因。

**系统级 URL 白名单与多生态 ChangeSet**（`mcp__phalanx_dependencies__request_download` → `dependency_requests`）：Agent 提交 npm / Maven / Gradle / Go 直接依赖、精确版本、用途，以及每个依赖的无版本 `dependencyUrl` 和当前完整 `downloadUrl`，不提交秘密或安装参数。Worker 在联网前按系统 `dependency_repositories.url` 做最长路径前缀匹配；未命中先进入 `pending_repository_approval`，owner/editor 可拒绝或按原始快照允许一次，仅管理员可编辑并“允许且加入白名单”，全局生效，无项目级绑定。批准后解析直接 / 传递依赖；每个展开 URL 重新匹配，严格规则、高风险和范围外传递依赖进入 ChangeSet 人工审批，后者仅在当前申请内生成精确一次性权限。规则类型仅 `remote / internal_private`，信任模式为 `allow_all / namespace_only`；选择 `namespace_only` 加入白名单时默认把本次请求的依赖名补入 Namespace 列表，已有规则 URL 覆盖本次依赖时只合并 Namespace 规则而不重复创建仓库。私有 Basic/Bearer 凭据与企业 CA 加密存库，只在隔离容器中按 URL 使用；网络按命中规则最小放行。成功后更新 `project_dependency_baselines`，失败回滚；同步 MCP 在原工具调用上等待，审批期间保留 Pi 进程与临时 Key，最终结果直接作为工具返回，不再先完成当前轮次再回灌。

**运行历史保留**（`run-retention.ts` + `run-retention-policy.ts`，迁移 `0030_run_retention.sql`）：`runs` 元数据与最终回复长期保留；`text_delta` / `thinking_delta` / `tool_activity` 与 `run_session_entries` 保留 30 天；未分享且非当前的 `run_files`、`storage/runs/<pid>/<runId>/` 与 `previews/<pid>/<runId>/` 保留 90 天。当前预览 Run 与有效分享（未撤销且未过期，另加 30 天宽限）一律豁免；`.pi-sessions` 不按 Run 清理。Worker 空闲时每日批处理，过程事件每批 200 条、Run 每批 50 个，成功后写 `runs.artifacts_expired_at` 防重复，失败 10 分钟后重试。该任务与启动时的孤儿产物清理分开。

**派生会话**：只能从 Conversation 派生，API 在点击时固定来源 Conversation、Session 与当前 leaf，创建尚未初始化的空会话；来源会话有活跃 Run / 会话操作或没有上下文时拒绝。首次任务由 Worker 打开固定的来源 Session 快照，执行 `navigateTree(sourceEntryId)` 与官方 `clone`，再经 `get_session_stats` 写回新 session ID。来源会话之后续跑、reset、软删除不影响该快照。后续 Run 继续使用独立 Session；所有会话共享项目当前 `site/` 与 `artifacts/`，派生和切换均不恢复源码。

**手动会话管理**（`session.ts`）：`compact` 与 `reset` 从 `session_operations` 队列抢占，在和生成相同的加固容器里启动 pi RPC、加载目标会话与临时凭据；pi 参数与生成一致（同样带 `--skill /workspace/platform-skills --skill /workspace/skills`，`skills/` 与 `platform-skills/` 都在每次会话操作前重新同步）。`compact` 可带用户整理重点，调用真实模型生成摘要，保存前后 token 规模与摘要 usage，**不保存摘要原文**；刚整理后 pi 可能暂时没有实际上下文用量，UI 会用 `estimatedTokensAfter` 并明确标「估算」。`reset` 调 `new_session`，再用 `get_session_stats` 取得新会话 ID 更新 `project_conversations.agent_session_id` 并清空 leaf；旧 JSONL 保留，项目文件与其他会话不动。两者 `finally` 都删除容器与含 Key 的 agent 目录。整理 token / 费用并入管理页用量，但不计作生成次数或成功率。

**个人长期记忆**：`users.personal_memory_enabled` 默认 false；`personal_memories` 每条带 scope。worker 用 `loadPersonalMemoryState(run.userId, projectId)` 过滤：自己是 owner 时 private + shared，参与他人项目时仅 shared。`combinedMemoryPrompt` 把项目记忆放前、个人偏好放后；个人记忆不是团队约定，不能外泄到页面、注释或项目记忆建议。关闭时提示模型不得假设偏好。API 把 private 提升为 shared 时要求 `confirmShared: true`，并在所有权检查后再查开关，避免通过 404/409 差异探测他人记忆 ID。

**项目长期记忆**（`memory.ts` / `memory-prompt.ts`）：worker 每轮读取 `projects.memory_enabled` 与正式 `project_memories`，把确认内容追加到本次 APPEND_SYSTEM；待确认建议不注入。关闭时系统提示明确禁止读取 / 更新。runner 守卫注册 `suggest_project_memory` JSON-schema 工具，校验长度、开关与 DLP；worker 配对工具 start/end，仅成功事件写入 pending 建议并防重。成员在 API 采纳 / 拒绝后，下一次任务才使用新记忆。 |

**追问建议**（`follow-ups.ts` / `follow-up-suggestions.ts` + 守卫 `suggest_follow_ups`）：`APPEND_SYSTEM.md` 要求 Agent 在最终回复后提交最多 3 条用户可能继续追问的建议（用户口吻、不自行执行）。守卫用与 worker 共享的 `follow-up-rules.ts` 做形状校验（字符串、去空白、≤ 80 字、去重、先丢弃含密钥条目再截断到 3 条），丢弃时写 `phalanx.audit`；worker 配对 `tool_execution_start/end`，仅在 `isError=false` 时事务内整组替换该 Run 的建议（回灌重做后以最终回复为准），落库前再过一次 DLP。只在 `succeeded` 的 Run 上展示。

**提示词优化**（`routes/prompt-optimize.ts` + `lib/chat-completion.ts` + `@phalanx/shared` 的 `prompt-optimizer.ts`）：个人中心「模型与 Key」里的 `PromptOptimizeCard` 开关（按人，默认关），创作区出现「优化提示词」ghost 按钮；点击后 API 用该用户自己的默认 Key 在进程内做一次聊天补全（与连通性测试同一安全等级，Key 即用即弃），返回优化后文案。前端弹窗并排对比原文与优化后，用户选择是否替换。每日上限 20 次（`LIMITS.maxPromptOptimizePerDay`，北京时间自然日），超出 429；含高危密钥的提示词直接 400。原文与结果都落库 `prompt_optimizations`，自定义端点 cost=0。

**Skill 自进化建议**（`routes/skill-evolution.ts` + `worker/skill-evolution.ts` + 守卫 `suggest_skill`）：项目技能弹窗里加「技能自进化建议」开关（按项目，默认关）。开启后 Agent 在 Run 收尾时分析可复用经验，通过 `suggest_skill` 工具提交建议（name / description / reason / draft）；worker 配对工具 start/end 落库 `skill_suggestions`（仅成功事件、防重放、DLP）。成员在项目技能弹窗里查看建议列表，采纳后前端新建会话起草完整方案（走现有 `POST /projects/:id/conversations` + `POST /conversations/:id/runs`），起草完成后由前端走现有技能上传接口入库（同一套 `validateSkillUpload` 校验）。30 天未采纳自动过期（`expires_at`，列表接口推导 + worker 启动时落库）。

**目标驱动执行**（`routes/goals.ts` + `worker/goals.ts` + 守卫 `report_goal_status`）：工作台头部新增「目标」图标按钮（`Target`）。创建目标时填名称、描述、最大轮数（默认不限），目标归属于某个会话；每轮推进就是同一会话下的一个新 Run（`runs.goal_id` 关联）。Run 成功结束后 worker 检查 Agent 通过 `report_goal_status` 上报的状态：done → 完成、blocked → 阻塞、in_progress → 继续推进（创建下一个 Run）。手动暂停 / 继续经 `POST /goals/:id/pause|resume`；`PATCH /goals/:id` 只允许改 `max_rounds`。目标级累计兜底：50 次运行 / 24 小时（「不限」时唯一的安全网）。每个 Run 的费用 / Token / 轮次闸照旧生效。

**出站白名单**（`egress-*.ts`）：**默认关闭**，不创建任何 iptables 规则。开启后 worker 在空闲 tick 里（限频每分钟，或 API 保存后立即）读取 `platform_settings.egress_allowlist_enabled / egress_allowlist`，用 `@phalanx/shared/egress` 的纯逻辑合并「内置供应商 + GitHub / npm / pypi + 管理员域名 + 自定义供应商 baseUrl 主机名」，解析成 IPv4（拒绝私网 / 云元数据 / 回环），写入 `DOCKER-USER` 链顶部的 `PHALANX_EGRESS`：对固定网段 `172.18.250.0/24`（Pi）与 `172.18.251.0/24`（技能导入）只放行 DNS 的 UDP 53 与目标 IP 的 TCP 443，其余 `REJECT`。因此这两个容器启动时必须分配固定 IP（`egress-ip.ts`，冲突时换下一个地址），平台自身容器不在网段内、不受影响。解析失败时整体沿用上次的 IP 集合，不会把正在使用的模型 API 移出白名单。开启期间在 `ip6tables` 的 `DOCKER-USER` 拒绝全部 v6 转发：compose 当前 `enable_ipv6=false`，这是一道「会大声失败」的保险，避免将来打开 v6 后静默绕过。识别不到宿主 DNS 时拒绝启用，否则容器连域名都解析不了。

**仓库技能导入**（`skill-import.ts` + runner `resources/skill-import.mjs`）：API 只接受公开 GitHub URL 或 `owner/repo`，拒绝本地路径、SSH、userinfo 与查询参数。worker 在 `skillImport` 用途的一次性加固容器里运行固定 `skills@1.12.2` 的 `resolveSource` / `installSkills`（universal copy、拒绝符号链接与重名目录、关闭遥测），运行时不 npx。发现返回候选；安装后读取临时目录并调用与上传完全相同的 `@phalanx/shared/skill-validation`（Fastify 无关的纯校验）→ 事务写现有技能与附带文件表 → 记录来源 → 删除容器与临时目录。CLI 只下载，不执行仓库脚本。国内到 GitHub 的链路很不稳，容器经 `GIT_CONFIG_*` 环境变量强制 git 走 HTTP/1.1（HTTP/2 常报 `curl 16 … HTTP2 framing layer`），`skills` CLI 会把它们透传给 simple-git 启动的 git；单次容器上限 150 秒（CLI 自身克隆超时 120 秒），HTTP/2 framing、`Empty reply`、连接重置、DNS、超时等瞬态错误由 `skill-import-errors.ts` 判定后最多重跑 3 次（3s / 8s 退避，每次重建工作区并重新分配固定 IP），最终只把 git / CLI 的 stderr 摘要加中文前缀写进 `skill_imports.error`，不暴露 docker 命令行。 |

## 预览鉴权与分享访问

预览由 Caddy 直接服务 `/srv/previews`，api 不代理文件流。2026-12-22 起 `/p/<pid>/<vid>/` 不再公开：Caddy 对每个静态请求发 `forward_auth` 子请求到 `GET /api/preview/auth`，通过后才 `file_server`。

**平台成员访问**（`routes/preview.ts` + `lib/preview-access.ts`）：

1. 平台内的预览按钮 / iframe 统一指向 `GET /api/projects/:id/preview`，该接口要求 app 域登录与项目可见权限，返回 302 到预览域 `/access/<grant>`。grant 是 HMAC-SHA256 签名 payload，5 分钟有效。
2. `/access/<grant>` 只允许在 `PREVIEW_BASE_URL` 的 Host 下调用；验证 grant 与版本后，直接响应 302 并种预览域自己的 `phalanx_preview` cookie（HttpOnly、Secure、SameSite=Lax、2 小时）。cookie 内仍是签名 payload，每次校验 project / version / 过期。
3. **绝不能把 better-auth 的平台 cookie 配成父域共享**：生成页面是不可信代码，平台会话出现在预览域会破坏隔离。换证入口必须直接由 API 响应；不能只靠 forward_auth，因为它不会把子请求的 Set-Cookie 转给浏览器。

**外部分享访问**：`GET /s/<token>` 由预览域 Caddy 直接反代 api。无密码或已通过密码的访客换得 `phalanx_share` cookie 并跳到 `/p/`；有密码则返回自包含中文密码页，`POST /s/<token>/unlock` 校验 scrypt。share cookie 每次 forward_auth 都按 token hash 查库并核对项目、版本、撤销与有效期，所以撤销/过期立即生效。分享密码不进 token，访问统计只记根文档请求。

`deploy/Caddyfile` 的 `/s/*` 与 `/access/*` 路由必须位于 `/p/*` 之前；forward_auth 用 `X-Original-URI = {http.request.orig_uri.path}` 把未经 `handle_path` 去掉前缀的原始路径交给 api。

## API 一览

所有业务接口前缀 `/api`；除 `/api/health`、`/api/auth/*`、`/api/register`、`/api/settings/providers` 外均需登录会话（cookie）。

| 方法 & 路径 | 状态 | 说明 |
|---|---|---|
| `GET/POST /api/auth/*` | 已实现 | better-auth（`sign-in/email`、`sign-out`、`get-session` 等），由 `toNodeHandler` 接管。`sign-in/email` 接受 `rememberMe`（默认 `true`）：`true` 种 30 天持久会话 cookie，`false` 种浏览器会话 cookie（服务端 1 天过期） |
| `POST /api/register` | 已实现 | 邀请注册；首个用户自动 `admin` |
| `GET /api/health` | 已实现 | 存活探针 |
| `GET /api/projects`、`POST /api/projects`、`GET/PATCH /api/projects/:id` | 已实现 | 列表返回「自己拥有的 + 作为成员参与的」并附 `role` 与 `memberCount`（含所有者的参与人数）；`GET /:id` 返回 `{ project, role }`；`PATCH` 改名/改目标需 editor 及以上，归档/恢复仅 owner；归档通过 `PATCH status=archived` |
| `GET/POST /api/projects/:id/members`、`PATCH/DELETE /api/projects/:id/members/:userId` | 已实现 | 成员列表任意成员可见（附 `image` 头像地址）；增删与改角色仅 owner（admin 例外）。`POST` body `{ email, role?: editor\|viewer }` 按已注册邮箱添加（未注册 404 `user_not_found`、已禁用 400 `user_disabled`、已是成员 409 `already_member`）；所有者不可被改角色/移除（409 `cannot_modify_owner` / `cannot_remove_owner`） |
| `GET /api/projects/:id/member-candidates?q=` | 已实现 | 成员候选搜索：仅 owner / admin 可用；姓名与邮箱片段 `ilike` 模糊匹配，`%` / `_` 按字面量转义；只返回 `active` 用户，排除已在项目里的成员，最多 10 条；空关键词返回空数组 |
| `GET /api/settings/providers` | 已实现 | 返回按 `ALLOWED_PROVIDERS` 过滤的供应商预设 |
| `GET /api/settings/memory` | 已实现 | 仅本人：开关、上限与个人记忆列表。默认关闭，任何成员不能读取他人数据 |
| `PATCH /api/settings/memory` | 已实现 | body `{ enabled }` 启停个人记忆；关闭后不读取，也不能新增 / 编辑，但仍允许删除旧数据 |
| `POST /api/settings/memory`、`PATCH/DELETE .../memory/:memoryId` | 已实现 | 仅本人手动维护；正文 ≤ 2000 字、高危 DLP、每人 50 条。设为 shared 或 private → shared 必须 `{ confirmShared: true }`，否则 428；已是 shared 的正文编辑无需重复确认 |
| `GET/PATCH /api/settings/profile` | 已实现 | 当前登录用户的个人资料与活跃用量。`GET` 返回 `{ profile, stats }`（`profile` 含 `id/name/email/image/bio/role/status/weatherCity/weatherLat/weatherLon`）；`PATCH` body `{ name?, bio? }`（至少一项，昵称 trim 后 1~40 字、简介 trim 后 ≤ 200 字），更新 `users` 后返回 `{ profile }`。`stats` 按北京时间自然日统计：`range`（含今天在内的近 365 天）、`year`（`runs` + `session_operations` 的输入 / 输出 / 缓存读 / 缓存写 token 与估算费用）、`daily`（近一年逐日 `{ date, tokens, costUsd }`，从 `range.from` 到 `range.to` 按日期升序补零，固定 365 项，供前端切片渲染热力图）、`dailyPeak`（近一年单日 Token 最高值 `{ date, tokens }`，无消耗为 `null`）、`streak`（`current` 连续活跃天数：从今天起算，今天尚未活跃则从昨天起算；`todayActive`；`lastActiveDate`）、`totalActiveDays`（全部历史有运行或会话操作的日期数）。活跃 = 当天存在 `runs` 或 `session_operations` 记录（不要求 token > 0） |
| `POST/DELETE /api/settings/avatar`、`GET /api/users/:id/avatar` | 已实现 | 头像上传 / 移除 / 读取（均需登录）。`POST` multipart 字段 `file`：≤ 1MB（413 `avatar_too_large`）、空文件 400 `empty_file`、只按文件头识别 PNG / JPEG / WebP（400 `unsupported_avatar_type`），写入 `user_avatars` 并把带版本号的地址写进 `users.image`，返回 `{ image }`；`DELETE` 幂等删除并置空 `image`；`GET` 返回图片字节，`Content-Type` 按存储值、`X-Content-Type-Options: nosniff`、`Cache-Control: private, max-age=3600`，不存在 404 `avatar_not_found` |
| `GET/POST /api/settings/credentials`、`DELETE /api/settings/credentials/:id`、`POST .../default` | 已实现 | Key 加密落库，列表脱敏；删除默认 Key 自动提升最新的剩余 Key |
| `POST /api/settings/credentials/:id/test` | 已实现 | 解密 Key 后按协议类型（anthropic-messages / openai-responses / openai-completions / google-generative-ai）发一次 `ping` 最小请求（20s 超时，401/403/404/429/5xx 归一为中文提示），结果写回 `last_test_status / last_test_error / last_tested_at` 并返回 `{ ok, error, latencyMs, model }`；模型取 `defaultModel`，没有则退到预设推荐模型 |
| `GET /api/projects/:id/materials` | 已实现 | 材料列表（含 `dlpHits`） |
| `POST /api/projects/:id/materials` | 已实现 | multipart 单文件（字段名 `file`）：校验扩展名（docx/md/pdf）、20MB 大小、每项目 10 份上限 → 流式落盘并同步算 sha256 到 `storage/uploads/<pid>/<mid>/original.<ext>` → 插入 `materials(status=pending)` 入队，worker 轮询转换 |
| `DELETE /api/projects/:id/materials/:materialId` | 已实现 | 删除数据库行（DELETE 带 `status <> 'converting'` 条件，与 worker 抢占通过行锁串行，解析中返回 409）并清理 `storage/uploads/<pid>/<mid>/` 原件与转换后的 `.md`；`workspace/inputs` 每次运行整体重建，无需处理 |
| `POST /api/projects/:id/runs` | 已实现 | 校验默认 Key / 默认模型 / 活跃运行，快照入队。提示词含高危密钥形态 → 400 `prompt_contains_secret`（入口 DLP）；显式勾选的材料若有未就绪（`pending`/`converting`/`failed`）→ 409 `materials_not_ready`，不再静默丢弃；并发插入撞 `runs_one_active_per_project` → 409 `active_run_exists` |
| `GET /api/projects/:id/runs`、`GET /api/runs/:runId`、`POST /api/runs/:runId/cancel` | 已实现 | 列表按项目返回最近 50 条，附 `compacted`（未中止的压缩事件）与 `userName`；行上带 `kind` / `restoreFromVersionId` / `materialIds`，前端据此隐藏 restore 的「重试」并把 generate 的 prompt + 材料回填创作区。`queued`/`waiting_approval` 直接取消并拒绝依赖申请；`preparing`/`running` 写 `cancel_requested_at` 并拒绝未结束依赖申请，Worker 中止 Pi 与依赖容器后落 `canceled`；`publishing` 阶段 worker 已停止轮询取消标记 → 409 `run_publishing`（前端会显示该提示） |
| `GET/POST /api/projects/:id/prompt-templates`、`PATCH/DELETE .../:templateId` | 已实现 | 项目共享模板；viewer 可读取使用，editor+ 且未归档可增删改。名称每项目唯一、最多 50 个、prompt 最长 4000 字。内置生成向导不下发模型，只在浏览器组成提示词 |
| `GET/POST /api/projects/:id/skills`、`GET/PATCH/DELETE .../skills/:skillId` | 已实现 | 项目自定义技能。`GET` 列表任意项目成员可见（返回 `id/name/description/uploadedBy/createdAt/updatedAt/fileCount`，`fileCount` 为技能目录总文件数（含 SKILL.md），不回传 `content`）；`GET` 单条详情（任意项目成员）额外返回完整 `content` 与附带文件清单 `files: [{ path, sizeBytes }]`（不含 `SKILL.md` 与文件内容）；`POST` multipart 三种入口：字段 `file` 单个 `.md`（SKILL.md）或 `.zip`（技能包），或字段 `files` 多文件 + 字段 `paths`（JSON 字符串数组，顺序对应，浏览器选择文件夹上传）。统一管线：`@phalanx/shared/skills` 的 `normalizeSkillBundle` 规范化路径（可剥离唯一一层顶层目录、忽略 `.DS_Store` / `__MACOSX` 等垃圾文件）、拒绝 `..` / 绝对路径 / 隐藏文件 / 符号链接 / 嵌套 `SKILL.md` / 可执行与压缩包扩展名 / 重复文件 / 缺失根 `SKILL.md`（400 `invalid_skill` 或 `unsupported_file_type`）；限制：每技能 ≤ 50 个文件（含 SKILL.md，400 `too_many_skill_files`）、整包 ≤ 5MB（413 `skill_too_large`）、单个附带文件 ≤ 2MB（413 `skill_file_too_large`）、SKILL.md ≤ 64KB、zip 压缩包 ≤ 6MB、空文件 400 `empty_file`；附带文本文件（严格 UTF-8）也过 `dlpScan` high（400 `skill_contains_secret`，文案带文件路径）；SKILL.md frontmatter（`name`/`description`/正文）由 `parseSkillManifest` 校验，无内置保留名，高危密钥 → 400 `skill_contains_secret`，同名 → 409 `skill_name_exists`，每项目最多 10 个（409 `too_many_skills`）。`SKILL.md` 存 `project_skills.content`，其余文件按相对路径与原始字节存 `project_skill_files`（同一事务）；`PATCH` body `{ content }` 在线编辑 SKILL.md 全文（可改 `name` / `description`，过与上传相同的校验与重名检查，响应含 `fileCount` 不回传 `content`，附带文件保持不变）；`DELETE` 级联删除附带文件；`POST`/`PATCH`/`DELETE` 需 editor+ 且未归档（归档 409 `project_archived`），技能不存在 → 404 `skill_not_found` |
| `GET /api/projects/:id/memory` | 已实现 | 项目成员查看启停状态、正式记忆与最近建议；viewer 只读 |
| `PATCH /api/projects/:id/memory` | 已实现 | editor+ 且未归档，body `{ enabled }`。关闭后不读取、不更新；重新开启后才能维护 |
| `POST /api/projects/:id/memory`、`PATCH/DELETE .../memory/:memoryId` | 已实现 | 手动添加、编辑、删除长期记忆；正文 ≤ 2000 字、高危 DLP、每项目 50 条；关闭时 409 `memory_disabled` |
| `POST /api/projects/:id/memory/suggestions/:id/accept` | 已实现 | editor+；可附 `{ content }` 修改后采纳，事务写正式记忆并标记 accepted |
| `POST /api/projects/:id/memory/suggestions/:id/reject` | 已实现 | editor+；pending → rejected，不进入正式记忆 |
| `GET /api/settings/egress` | 已实现 | 任意登录用户可读：开关、管理员域名、内置域名、当前生效域名、IP 数、最近同步时间与错误。`syncedAt === null` 表示已保存但尚未应用 |
| `PATCH /api/admin/settings/egress` | 已实现 | 仅管理员。body `{ enabled?, hosts? }`（整体替换域名列表，每行一个主机名或 IPv4 / 网段）；格式无效 400 `invalid_egress_host`。落库前规范化，只改开关不丢域名；保存后置 `synced_at = NULL` 让 worker 立即同步 |
| `GET /api/settings/weather` | 已实现 | 任意登录用户可读，只返回 `{ weather: { ready } }`（服务是否就绪）；凭据与 API Host 一律不出这个接口。前端据此决定是否渲染个人中心「天气城市」行 |
| `GET /api/weather` | 已实现 | 顶栏天气数据。未设城市或服务未就绪返回 `{ weather: null }`（前端整块不渲染、不弹错误，查询 `meta.silentError`）；否则按选定经纬度并发调和风 current / daily(3 天) / alert 三个 v1 接口，归一化为 `{ place, now, days, alerts, attributions }`。上游用私钥签的 EdDSA JWT（`@phalanx/shared/weather-jwt`，`iat=now-30`、`exp+900`）作 Bearer，归一化纯函数在 `@phalanx/shared`（浏览器安全）。服务端缓存 30 分钟（失败缓存 60 秒）、同坐标 inflight 去重、上限 200 条；`attributions` 逐条原文合并并由接口保留（前端当前不展示） |
| `GET /api/weather/cities?q=` | 已实现 | 任意登录用户；`q` trim 后 2~40 字。服务未就绪 503 `weather_unavailable`，上游失败 502 `weather_upstream_failed`。透传 GeoAPI v2 `city/lookup`（`number=10`、`lang=zh`），**不缓存 / 不落库**（和风许可禁止批量缓存 GeoAPI） |
| `PUT /api/settings/weather-city` | 已实现 | 仅本人；body `{ name, lat, lon }`（name 1~80 字、lat ±90、lon ±180）。服务未就绪 503 `weather_unavailable`；写入 `users.weather_city/lat/lon`，返回 `{ city }` |
| `DELETE /api/settings/weather-city` | 已实现 | 仅本人；幂等清空三个天气城市列，返回 `{ city: null }`（不要求服务就绪） |
| `GET /api/admin/settings/weather` | 已实现 | 仅管理员；返回 `readWeatherService()` 投影（`enabled/apiHost/keyId/issuer/projectId/hasPrivateKey/ready`），**不含私钥密文** |
| `PATCH /api/admin/settings/weather` | 已实现 | 仅管理员；部分更新 `{ enabled?, apiHost?, keyId?, issuer?, projectId?, privateKey? }`（至少一项）。`apiHost` 经 `normalizeWeatherHost` 校验（只接受主机名，拒绝协议 / 端口 / 路径 / 回环 / 云元数据），无效 400 `invalid_weather_host`；`privateKey` 只写不读、留空保持原值，落库前用 `createPrivateKey` 确认是 Ed25519（否则 400 `invalid_weather_key`）再 AES-GCM 加密；保存后 `clearWeatherCache()` 立即生效，响应只回投影字段 |
| `POST /api/skills/imports/discover` | 已实现 | 异步解析公开仓库。body `{ scope, projectId?, sourceUrl }`；平台仅 admin，项目 editor+ 且未归档。返回 202 与 queued 任务，同一用户最多 3 个活跃导入 |
| `POST /api/skills/imports` | 已实现 | 异步安装选中技能，额外 body `{ skillName }`；下载后经统一校验写库并返回来源元数据 |
| `GET /api/skills/imports/:id` | 已实现 | 轮询任务状态 / 候选 / 结果。平台任务登录可读，项目任务按项目可见权限；前端每 1.5s 轮询活跃任务 |
| `GET /api/platform/skills`、`GET /api/platform/skills/:skillId` | 已实现 | 平台级自定义技能只读接口，任意登录用户可见：列表返回 `id/name/description/uploadedBy/createdAt/updatedAt/fileCount`（不回传 `content`）；详情额外返回完整 `content` 与附带文件清单 `files: [{ path, sizeBytes }]`（不含 `SKILL.md` 与文件内容），不存在 → 404 `skill_not_found` |
| `POST /api/platform/skills`、`PATCH/DELETE /api/platform/skills/:skillId` | 已实现 | 仅管理员（未登录 401，非管理员 403 `forbidden`）。上传入口（`file` .md/.zip 或 `files` + `paths` 文件夹）、规范化、安全校验、大小/数量限制、DLP 与错误码与项目技能共用同一套管线（`lib/skill-upload.ts`）；平台技能累计最多 20 个（409 `too_many_skills`）。`PATCH` body `{ content }` 只改 SKILL.md 字段并保留附带文件；`DELETE` 级联删除附带文件；同名 409 `skill_name_exists`，不存在 404 `skill_not_found` |
| `GET /api/conversations/:conversationId/session` | 已实现 | 仅会话本人可见：当前 `session_stats`、统计更新时间与最近 10 次 compact / reset 操作；不含对话或摘要原文 |
| `POST /api/conversations/:conversationId/session/compact` | 已实现 | 会话本人且项目 editor+、未归档；body `{ customInstructions?, credentialId? }`。整理要求走高危 DLP；与生成互斥，摘要 token / 费用计入管理页用量 |
| `POST /api/conversations/:conversationId/session/reset` | 已实现 | 会话本人且项目 editor+、未归档；入队 `new_session`，成功后只更新当前会话 ID 与 leaf，项目文件、其他会话和历史 Run 不受影响 |
| `GET/POST /api/projects/:id/conversations` | 已实现 | 当前用户在该项目下的会话列表 / 新建；`?q=` 在服务端搜索。列表默认 `limit=50`（1~100），返回 `pagination.total/hasMore`；每个会话只带最近 20 次 Run，附 `runCount/hasMoreRuns`。深链用 `includeConversation` / `includeRun` 补带选中项，旧 Run 不在最近 20 条时也会返回 |
| `PATCH/DELETE /api/conversations/:conversationId` | 已实现 | 本人重命名 / 软删除；活跃 Run 或会话操作期间禁止删除，派生出的其他会话独立保留 |
| `POST /api/conversations/:conversationId/derive` | 已实现 | 从本人会话的当前 leaf 创建独立派生会话，固定来源 Session / Entry 快照；允许多次派生，只复制 Pi 上下文，不恢复源码 |
| `POST /api/conversations/:conversationId/runs` | 已实现 | 每次提交在选中会话下创建新 Run，复用会话 Pi Session；项目级活跃 Run 与会话操作互斥 |
| `GET /api/runs/active` | 已实现 | 跨项目的活跃运行（顶栏指示器与完成通知用）。可见性 = 仅本人 Run；每条带 `isMine`、`queuePosition`（按全局 FIFO `created_at, id` 用一次 `row_number()` 窗口查询计算，1 = 下一个执行）与 `estimatedWaitSec`（取最近 50 次成功运行的中位耗时 × `ceil(ahead / concurrency)` 批，没有历史数据时为 `null`，不编 ETA）；另返回全局 `running` / `queued` / `concurrency`。**必须注册在 `/runs/:runId` 之前** |
| `GET /api/runs/:runId/events` | 已实现 | SSE，支持 `?after=seq` 与 `Last-Event-ID`，终态补发 `event: done`；连接建立先发 `: connected` 注释帧。Worker 写入 `run_events` 时在同一条 SQL 里 `pg_notify('phalanx_run_events', run_id)`，API 进程共享一个 LISTEN 连接并按 runId 分发；通知只带 ID，事件仍按 `lastSeq` 补拉，另有 5 秒兜底查询覆盖断线 / 丢通知 |
| `GET /api/projects/:id/preview` | 已实现 | 平台成员当前预览入口：读取 `current_preview_run_id`，302 到预览域 `/access/<5 分钟签名 grant>`；iframe 与新窗口统一走这里，不直接暴露 `/p/` |
| `GET /access/<grant>`（预览域） | 已实现 | 验证换证 grant 与 Run，种预览域独立的 `phalanx_preview` HttpOnly cookie（2 小时），302 到 `/p/`。Host 不是 `PREVIEW_BASE_URL` 时 404 |
| `GET /api/preview/auth` | 已实现 | Caddy forward_auth 子请求。按 `X-Original-URI` 校验 member grant 或 share token cookie；静态资源同样鉴权但不计访问。无有效凭证 401，文件仍由 Caddy 直出 |
| `GET/POST /api/projects/:id/shares` | 已实现 | 列表任意项目成员可见（返回可再次复制的链接）；创建需 editor+ 且项目未归档。body `{ expiresInDays: 1..365, password?: 4~8 位数字 }`，固定分享当前预览 Run；每项目最多 50 条有效链接。列表带状态、总访问数与最近访问时间 |
| `POST /api/projects/:id/shares/:shareId/revoke` | 已实现 | editor+；设置 `revoked_at`，已有访客 cookie 也立即失效 |
| `GET /api/projects/:id/shares/:shareId/visits?days=30` | 已实现 | 项目成员可见；返回按北京时间日期聚合的访问次数，最多 365 天 |
| `GET /s/<token>`、`POST /s/<token>/unlock`（预览域） | 已实现 | 外部分享入口与密码校验；过期 410、撤销/不存在 404。密码错 5 次锁 10 分钟；通过后种 `phalanx_share` cookie 并跳到预览 |
| `GET /api/projects/:id/source.zip` | 已实现 | 校验项目可见后，流式返回当前预览 Run 的 `storage/runs/<pid>/<runId>/source.zip`；`Content-Disposition` 带项目名（ASCII 回退），`Cache-Control: private, no-store`；文件缺失返回 404 `source_not_found` |
| `GET /api/projects/:id/files` | 已实现 | 项目成员查看当前预览 Run 的文件；构建产物、输入材料与源码在前端按页签展示 |
| `GET/POST /api/admin/invites`、`POST /api/admin/invites/:id/revoke`、`GET /api/admin/users` | 已实现 | 仅管理员 |
| `PATCH /api/admin/users/:id` | 已实现 | 仅管理员。body `{ role?, status? }`（至少一项）：禁用/启用用户（不能禁用自己）、改角色（不能把自己降为成员）；不存在返回 404 `user_not_found`；禁用时在同一事务里删除该用户全部 `sessions`，返回脱敏后的用户行 |
| `GET /api/settings/platform` | 已实现 | 任意登录用户可读并发、超时 / Token 开关与阈值及并发范围；限制默认关闭 |
| `PATCH /api/admin/settings` | 已实现 | 仅管理员；支持部分更新 `concurrency`、`runTimeoutEnabled` / `runTimeoutSec`、`runMaxTokensEnabled` / `runMaxTokens`，未提供字段保留。开关默认 false，只影响新任务 |
| `GET /api/admin/usage` | 已实现 | 仅管理员。`?days=1..365`（默认 30），按北京时间自然日统计。返回 `range`、`summary`（运行总数与各终态计数、活跃数、成功率、Token、费用、平均耗时）、`byUser`、`byDay`。**手动 compact 的 token / 费用合并进总量、成员与日期统计，但不计生成次数 / 成功率** |
| `GET /api/admin/resources` | 已实现 | 仅管理员。实时返回服务器资源：CPU 使用率（两次采样差值，含核数与 1 / 5 / 15 分钟负载）、内存（已用 / 可用 / 交换）、`DATA_DIR` 所在磁盘分区（已用 / 可用）与运行时间。指标取自 api 容器内看到的宿主机内核视图（`/proc/meminfo`、`os.cpus()`、`os.loadavg()`、`os.uptime()`、`statfs`；macOS 本地开发回退 `os.totalmem/freemem`），容器共享内核、不受 api 自身内存限额影响；`Cache-Control: private, no-store`，不落库。管理页「服务器资源」Tab 每 5 秒轮询 |

事件类型（`run_events.kind`，定义在 `@phalanx/shared`）：

| kind | payload | 前端用途 |
|---|---|---|
| `status` | `{ status }` | 状态标签（preparing / running / publishing / succeeded / failed / canceled / timed_out / settled / aborted） |
| `stage` | `{ stage, label }` | 阶段进度（analyze / code / verify / publish） |
| `text_delta` | `{ delta }` | 流式文字说明 |
| `thinking_delta` | `{ delta }` | 流式思考过程（前端折叠为「思考中… / 思考过程（N 字）」，不按 Markdown 渲染） |
| `tool_activity` | `{ tool, label, state, isError?, detail? }` | 工具动作的人话描述；`detail` 是关键参数的单行摘要（bash 命令 / 文件路径 / 搜索模式等，折空白 → `dlp-rules.ts` 脱敏 → 截断到 160 字以内；`write` 不含正文，无参数时不写） |
| `compaction` | `{ state, reason?, aborted?, willRetry?, tokensBefore?, estimatedTokensAfter?, errorMessage? }` | 上下文压缩：进行中提示与结果（摘要原文不写入事件；摘要调用的 usage 计入本次运行用量与预算） |
| `error` | `{ code, message }` | 失败原因 |
| `usage` | `{ inputTokens, ... }` | 预留（当前用量在 `runs` 表，结束时写入） |

## 后续演进

产品与工程待办统一维护在 [README](../README.md) 的「当前完成度 → 待办」列表，避免两处清单漂移；本文件只描述已实现的契约。
