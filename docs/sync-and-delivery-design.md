# 需求草稿同步与迭代交付状态机设计

> 版本：v0.3 · 日期：2026-12-14（v0.2：补 §7.5 PM 托管容器模型 Key 服务端加密托管；v0.3：放宽 Key 注入约束，允许落盘 / 进 env，安全边界为容器）  
> 上游架构：[架构总览](./architecture.md) · 视图文件：[sync-and-delivery-flow.svg](./sync-and-delivery-flow.svg)

![需求草稿同步与迭代交付流转总览](./sync-and-delivery-flow.svg)

---

## 1. 已拍板的核心业务决策

| 决策项 | 拍板方案 | 配套工程与安全约束 |
| :--- | :--- | :--- |
| **代码托管位置** | **公司现有 Gitea** | 平台通过 OAuth / Deploy Key 拉分支统一构建预览，通过 Gitea Webhook 实时回传 PR 评审、CI 与合并状态 |
| **预览验收与里程碑关系** | **预览验收不作为里程碑审批强制前置** | 预览作为可选旁路能力加速 PM/开发确认，不阻塞 PR 评审与里程碑主流程 |
| **预览链接访问策略** | **默认不要求平台 SSO 登录即可访问** | 配套 5 项安全护栏（不可枚举高熵子域/令牌、默认 TTL 过期停机、一键撤销/切 SSO、禁爬虫索引、严禁生产数据） |
| **迭代中变更关卡** | **PM 提交 → AI 影响分析 → 技术负责人确认 → 冻结新快照并推送 Diff** | 技术负责人可选择「批准生效」「延后至下个迭代」「打回补充」；Dev 侧必须点击确认后才注入本地 Agent 上下文 |
| **PM 托管容器的模型 Key 来源** | **PM 在平台个人设置中填入自己的 Key，平台服务端加密托管** | 信封加密（KMS 主密钥 + 每用户 DEK）；解密仅在该 PM 的托管容器内发生；允许落盘（临时层 / `tmpfs`）与进入 env，由上游 `pi-agent` 原生 provider 加载；Web 端仅展示掩码；不进镜像、不写持久卷、不写日志，容器回收即销毁 |

---

## 2. 领域模型：草稿区与权威区双轨

平台严格隔离**个人过程态（草稿区）**与**团队协同权威态（权威区）**，杜绝过程垃圾污染平台主干。

### 2.1 草稿区实体（账号私有 · 可随时改 · 换设备不丢）

| 实体 | 核心字段 | 说明 |
| :--- | :--- | :--- |
| `DraftSession` | `session_id`, `owner_id`, `requirement_id?`, `writer_device_id`, `lease_expires_at`, `last_seq` | PM/Dev 的 `pi-agent` 会话元数据，维护单写者租约 |
| `DraftSessionEvent` | `session_id`, `seq`, `client_op_id`, `payload_redacted`, `created_at` | 脱敏后的增量 JSONL 事件流，冷会话定期归档对象存储 |
| `DraftSpec` | `requirement_id`, `version`, `base_version`, `doc_markdown`, `ac_items[]`, `prototype_branch`, `updated_at` | 结构化需求规格与编号验收标准（`AC#1`, `AC#2`…） |
| `AssetObject` | `asset_id`, `sha256`, `storage_key`, `filename`, `size`, `mime`, `ref_count`, `uploader_id` | 内容寻址物料对象；草稿期 `ref_count = 0`（可按过期策略清理），进入快照后 `ref_count += 1` 永不 GC |

### 2.2 权威区实体（平台 SoT · 只增不改 · 完整审计）

| 实体 | 核心字段 | 说明 |
| :--- | :--- | :--- |
| `Requirement` | `req_id`, `project_id`, `status`, `current_snapshot_id`, `owner_pm_id`, `tech_lead_id` | 需求主实体，挂载当前生效的不可变快照指针 |
| `RequirementSnapshot` | `snapshot_id`, `req_id`, `version_label (v1.0/v1.1)`, `parent_snapshot_id`, `doc_markdown`, `ac_items[]`, `asset_manifest[]`, `prototype_commit_sha`, `frozen_by`, `frozen_at` | **不可变快照**；包含固定版本的文档、编号 AC 列表、物料清单与原型 commit SHA |
| `ChangeRequest` | `cr_id`, `req_id`, `base_snapshot_id`, `target_draft_version`, `structured_diff`, `ai_impact_report`, `status`, `reviewer_id`, `decision_note`, `resulting_snapshot_id?` | 迭代中变更申请单，承载结构化 Diff、AI 影响报告与技术负责人拍板记录 |
| `Task` | `task_id`, `req_id`, `iteration_id`, `spec_snapshot_id`, `ac_ids[]`, `assignee_dev_id`, `status`, `gitea_repo`, `gitea_branch`, `gitea_pr_number`, `latest_commit_sha` | 派发给开发的执行单元，强绑定 `spec_snapshot_id` 与所实现的 `ac_ids[]` |
| `PreviewDeployment` | `preview_id`, `task_id`, `gitea_branch`, `commit_sha`, `url_token_hash`, `preview_url`, `auth_mode (public_token / sso)`, `status`, `expires_at`, `last_access_at` | 任务级独立预览环境记录，生命周期与任务联动自动回收 |

---

## 3. 需求、变更与任务状态机

### 3.1 需求状态机（Requirement）

```text
           提交评审          评审通过          确认进入迭代(冻结 S1)
 [draft] ──────────► [in_review] ──────► [approved] ──────────► [in_iteration]
    ▲                   │                                              │
    └──── 评审打回 ──────┘                                              │ 关联任务全部验收/合并
                                                                       ▼
                                                                  [accepted] ──► [archived]
```

- 进入 `in_iteration` 的前置门禁校验：
  1. 当前需求关联的全部草稿 Outbox 均已落库完毕（否则返 `409 SYNC_PENDING`）；
  2. `ac_items[]` 非空且每条均具唯一编号（`AC#1` 起递增，不复用已删编号）；
  3. 物料对象校验完整并执行 `ref_count += 1`；
  4. 生成 `RequirementSnapshot (S1)` 并落服务端权威审计日志。
- 进入 `in_iteration` 后，`S1` 永不可改；PM 继续编辑时自动在 `DraftSpec` 上拉出新草稿版本，只能通过 `ChangeRequest` 发起变更。

### 3.2 迭代中变更状态机（ChangeRequest）

```text
 [pending_analysis] ──(AI 生成影响报告)──► [pending_tech_lead_review]
                                                ├── 批准 ──► [approved] ──► 冻结 S(n+1) + 推送 Diff
                                                ├── 延后 ──► [deferred]（保留给下个迭代，当前仍按 S1）
                                                └── 打回 ──► [rejected]（附理由退回 PM 补充）
```

### 3.3 开发任务状态机（Task）

```text
 [ready] ──► [claimed] ──► [in_progress] ──(Gitea 提 PR)──► [in_review] ──(PR 合并)──► [merged] ──(里程碑部署)──► [deployed]
                               │   ▲
         ┌─────────────────────┘   └─────────────────────┐
         ▼ (收到变更 Diff)                                ▼ (可选旁路，不卡主流程)
   [spec_changed] ──(Dev 点击“应用 v1.1”)──► 回到 in_progress      [preview]（支持多次滚动更新）
```

- **合法跃迁规则**：
  - `preview` 为可选旁路标签/子状态：任务处于 `in_progress` 或 `in_review` 时均可触发一键预览，预览结果供 PM/Dev 辅助验证，**不阻断 `in_review → merged → deployed` 主路径**。
  - 若任务处于 `spec_changed` 状态且尚未点击“应用最新快照”，在提 PR 或里程碑检查时会给出醒目告警提示（由技术负责人决定是否豁免或要求先合入变更）。

---

## 4. 草稿分通道同步协议

避免手写“通用双向文件网盘”，按数据特性拆分三条独立通道：

| 通道 | 同步内容 | 传输与存储 | 并发与冲突解决 |
| :--- | :--- | :--- | :--- |
| **① 会话流通道** | `pi-agent` 会话事件（JSONL） | 按递增 `seq` 增量批量 append 到平台事件表；超过 30 天冷会话归档至对象存储 | **单写者租约（Single-Writer Lease）**：写入前申请 60 秒续期租约（绑定 `device_id`）；同账号在另一台设备打开同一会话时默认只读，需显式点击“接管写作”使旧端租约失效转只读，彻底杜绝双端写花 |
| **② 大物料通道** | 图片、PDF、Figma 导出、音视频等二进制文件 | Layer 2 计算 `sha256` 先问服务端秒传（命中则直接返回 `asset_id`）；未命中则申请预签名 URL 直传对象存储，完成后服务端校验 hash 落库 | 内容寻址天然无冲突；单文件默认上限 **50 MB**（可按项目配置） |
| **③ 文档与原型通道** | 结构化 `DraftSpec` 与轻量原型代码 | `DraftSpec` 走 REST + 乐观锁 `base_version`；原型代码走平台托管 Git 草稿分支 | 文档仅在多端接管未及时拉取时可能冲突 → 服务端拒写 `409 VERSION_CONFLICT` 并保留冲突副本，前端展示双栏合并视图；原型代码走标准 Git 合并 |

### 客户端 Outbox 与强一致保障
- Layer 2 在本地维护 SQLite `sync_outbox` 表，每条同步操作携带全局唯一幂等键 `client_op_id`（UUIDv7）；
- 断网（`OFFLINE_DEGRADED`）时事件顺序入队，恢复联网后按序指数退避补发，服务端按 `client_op_id` 幂等去重；
- **快照前强制 Flush**：点击“确认进入迭代”或“提交变更申请”前，前端/插件先等待 Outbox 清空且所有预签名上传完成；服务端同步校验不存在 `uploading` 状态的物料引用，否则返回 `409 SYNC_PENDING`，杜绝“快照丢图”。

---

## 5. `asset://` 双向路径重写与三道脱敏闸

### 5.1 双向路径重写（解决换机与跨角色断链）

- **上行（本地 → 平台）**：
  - Layer 2 在写入 `sync_outbox` 前扫描会话内容与文档中的本机绝对路径（macOS `/Users/...`、Windows `C:\Users\...`）及工作区相对物料引用；
  - 若命中文案/图片/文档物料白名单且通过脱敏检查 → 自动走大物料通道上传拿 `asset_id` → **仅在发往服务端的副本中**将路径重写为 `asset://<asset_id>/<safe_filename>`；
  - 本地磁盘副本保持原路径不变，确保本机 Agent 持续流畅运行。
- **下行（平台 → 本地，跨设备恢复或派发给 Dev）**：
  - 拉取需求快照或恢复会话时，Layer 2 解析其中的 `asset://<asset_id>/<name>`，并行下载物化到当前工作区 `.pi-assets/<asset_id>/<name>`（本地 `.gitignore` 自动忽略 `.pi-assets/`）；
  - 向本地 `pi-agent` 注入上下文时自动映射为真实本地路径，开发侧 Agent 开箱可读所有需求原型与截图。

### 5.2 三道上行脱敏闸（保护员工自填 API Key 与本地机密）

所有离开本机的草稿数据（含 PM 与 Dev 的会话、工具输出、文档、物料）必须经过 **Layer 2 本地脱敏 + Layer 1 Broker 二次校验**：

1. **第一道 · 路径与文件名黑名单（直接拦截，不上传）**：
   - `auth.json`、`.env`、`.env.*`、`*.pem`、`*.key`、`*.p12`、`id_rsa*`、`id_ed25519*`、`.git-credentials`、`.npmrc`、`.pypirc`、`.aws/credentials`、`.kube/config`、`*secret*`、`*token*`；
   - 命中文件拒绝上传，文本引用替换为 `[BLOCKED_FILE:<basename>]`。
2. **第二道 · 内容特征与高熵密钥扫描（逐段脱敏）**：
   - 扫描常见密钥前缀与模式：`sk-...`、`sk-ant-...`、`ghp_...`、`gho_...`、`AKIA[0-9A-Z]{16}`、`Bearer [A-Za-z0-9._-]{20,}`、`-----BEGIN .* PRIVATE KEY-----`、连接串密码 `://user:pass@host`、环境变量赋值 `*_KEY=...` / `*_SECRET=...` / `*_TOKEN=...`；
   - 命中片段原地替换为 `[REDACTED:<rule_type>]`，同时向用户界面弹出非侵入计数提示（例如“本次同步已自动脱敏 2 处敏感凭据”，不展示原文）。
3. **第三道 · Broker 侧复检与 Dev 会话开关**：
   - `Local Auth Broker` 在转发 `/broker/sync/*` 前执行一次轻量正则复检，若发现漏网高危模式直接拦截返回 `422 SENSITIVE_DATA_BLOCKED`；
   - 针对研发侧（工具输出常含 `env` / 调试日志），**平台支持按项目配置“是否开启 Dev 会话云同步”**（默认仅同步任务状态、PR/预览记录与显式保存的总结，会话全量同步可选开启）。

---

## 6. 迭代中变更审批与结构化 Diff 推送

当需求已处于 `in_iteration`（生效快照 `S1`），PM 在新草稿 `v1.1` 上发起变更时：

1. **PM 提交变更申请（`POST /api/v1/requirements/{req_id}/change-requests`）**：
   - 平台基于 `S1` 与 `v1.1` 生成**三维度结构化 Diff**：
     - `ac_diff`：精确到编号的 `added` / `modified` / `removed`（如 `AC#2 修改`、`AC#4 新增`）；
     - `doc_diff`：按 Markdown 标题分节的增删改摘要；
     - `asset_diff`：新增/替换/移除的 `asset://` 清单。
2. **AI 影响分析（异步生成报告 → `pending_tech_lead_review`）**：
   - 平台后台分析服务根据 `Task.ac_ids[]` 精确反查受影响任务，结合任务当前进度（未认领 / 开发中 / 已提 PR）与接口波及面，输出结构化影响报告：受影响 Task 列表、新增拆分建议（如新增 `AC#4` 是否需建新 Task）、预估返工级别（Low / Medium / High）。
3. **技术负责人把关（必经人工审批）**：
   - 技术负责人在平台查看「结构化 Diff + AI 影响报告」，执行三选一：
     - **批准生效（Approve）**：原子冻结新不可变快照 `S2`（`parent_snapshot_id = S1`），更新 `Requirement.current_snapshot_id = S2`，可顺带一键生成新 AC 对应的补充 Task；
     - **延后下个迭代（Defer）**：变更单置为 `deferred`，不生成 `S2`，当前迭代所有开发任务不受打扰继续按 `S1` 交付；
     - **打回补充（Reject）**：退回 PM 明确需求细节。
4. **精准推送与人工确认注入**：
   - `S2` 冻结瞬间，平台**仅将受影响的 Task** 标记为 `spec_changed`，通过 `Control WS` 向对应开发者的桌面端精准推送 `SPEC_UPDATED` 事件；未受影响的 Task 完全无感。
   - 开发者在 `pi-web` 看到醒目的「需求变更卡片（v1.0 → v1.1）」与逐条 AC Diff；**必须由开发者主动点击“确认并应用 v1.1”**，Layer 2 才下载新增 `asset://` 物料并将结构化 Diff 摘要作为新上下文消息注入本地 `pi-agent`，任务恢复 `in_progress` 并更新 `Task.spec_snapshot_id = S2`。

---

## 7. 基于公司 Gitea 的一键预览与交付链路

### 7.1 与公司现有 Gitea 的集成架构

- **认证与仓库接入**：
  - 平台在项目级绑定 Gitea 仓库地址，配置**只读构建 Deploy Key（或受限范围 Gitea App/OAuth Token）**供平台 CI/预览构建拉取分支；
  - 开发者本地继续使用个人原有 Gitea SSH Key / Token 推送代码，无需改变习惯。
- **Webhook 双向同步**：
  - 项目接入时自动在 Gitea 仓库注册 Webhook（签名校验 `X-Gitea-Signature`），订阅 `push`、`pull_request`、`pull_request_review`、`status` 事件；
  - Gitea 上创建 PR、CI 通过、Review 批准、PR 合并后，平台实时驱动 `Task` 状态跃迁（`in_progress → in_review → merged`）并落权威审计日志。

### 7.2 一键预览端到端流程

1. **人工确认触发（防 Agent 误触发部署）**：
   - 开发者在 `pi-web` 点击「一键预览」按钮（若由 `pi-agent` 建议预览，也必须弹窗经开发者人工点击确认，Agent 不可静默触发）。
2. **推送临时任务分支（推代码而非本机产物）**：
   - Layer 2 自动检查本地未提交改动（提示开发者一键暂存/提交）并推送到 Gitea 标准命名分支 `task/<task_id>/<slug>`；
   - 随后经 `Local Auth Broker` 调用 `POST /broker/preview/trigger { task_id, branch, commit_sha }`。
3. **平台统一构建与隔离运行**：
   - 交付与环境中心校验该开发者拥有该项目权限 → 从公司 Gitea 拉取指定 `commit_sha` → 按仓库统一 `Dockerfile` / 构建配置编译镜像（彻底杜绝本机与线上环境漂移）；
   - 容器基础设施拉起独立预览实例，自动注入隔离配置：独立 DB Schema（预置**脱敏种子数据**）、独立 Redis Key 前缀、独立 MQ Topic 前缀。
4. **回推链接与滚动更新**：
   - 预览容器健康检查通过后，平台经 `Control WS` 推送 `PREVIEW_READY { task_id, preview_url, expires_at }` 至桌面端，并在平台任务卡上同步展示，方便 PM 直接点击查看；
   - 同分支再次点击预览（或开启自动跟随分支 push）时，复用原 `preview_url` 原地滚动更新容器。

### 7.3 默认免登预览链接的 5 项安全护栏

因预览链接默认免平台 SSO 登录，必须通过以下 5 项默认策略兜住数据与安全底线：

1. **高熵不可枚举地址**：采用 ≥128-bit 加密随机子域或路径令牌（如 `https://p-<22位base62>.preview.internal/`），服务端仅存令牌哈希，严禁使用自增 ID 或可猜测的 `task_id` 直接暴露。
2. **默认 TTL 自动过期休眠与回收**：
   - 预览环境默认 **空闲 2 小时自动休眠 / 24 小时强制过期**，链接失效返回 `410 Gone`；
   - 任务 PR 合并（`merged`）或关闭后 **10 分钟内自动销毁**容器与隔离数据；每项目设置并发预览上限（如默认最多 5 个，超限按 LRU 回收最久未访问实例）。
3. **随时一键撤销与按需切 SSO**：
   - 开发者或技术负责人在任务卡/托盘可随时一键“关闭预览”或将单个预览切换为 `auth_mode = sso`（要求平台登录访问）。
4. **防爬取与防泄漏响应头**：
   - 预览网关统一注入 `X-Robots-Tag: noindex, nofollow, noarchive` 与 `Referrer-Policy: no-referrer`，阻断搜索引擎收录及 Referrer 泄露预览地址。
5. **严禁生产数据与外部副作用**：
   - 预览容器网络策略禁止直连生产数据库/生产内网，强制使用脱敏种子数据，外发短信/邮件/支付/生产 Webhook 路由至平台 Mock/Sandbox 拦截器。

### 7.4 与里程碑及正式部署的衔接

- **预览不卡里程碑 Gate**：PM 可直接在预览环境体验并留下可选验收意见，但是否合并 PR、是否通过里程碑审批，完全以 **Gitea PR Review + CI + 里程碑审批人签批** 为准。
- **里程碑通过后统一部署**：所有纳入里程碑的 PR 合入主干后，由平台交付中心触发统一正式构建与容器发布流水线，关联任务自动流转至 `deployed`。

### 7.5 PM 托管容器的模型 Key 托管与注入

PM 不拥有本地运行时，其模型 Key 必须托管在平台侧。与开发侧“员工自填 Key 仅存本地”形成对称，但链路不同：

1. **录入**：PM 在平台 Web「个人设置 → 模型凭证」填写 Key，浏览器**仅在 TLS 下提交一次**，服务端立即用该用户的 DEK（由 KMS 主密钥包裹）做信封加密后入库，明文不落任何日志、缓存或审计记录；审计日志只记“凭证已更新 / 已轮换 / 已删除”事件与掩码。
2. **展示**：任何接口都不回显明文，仅返回掩码（如 `sk-…7f3a`）、厂商标识、最近验证时间与状态（`valid` / `invalid` / `quota_exhausted`）。
3. **注入容器**：`pm-runtime` 拉起该 PM 的托管容器时，通过**一次性短期投递凭证**从 KMS 解密，以**容器运行时凭证**方式交付：优先写入容器内 `tmpfs`（如 `/run/pi-secrets/auth.json`）并挂载为上游 `pi-agent` 的 provider 凭证，或按需以 env 注入。**安全边界是容器而不是进程**——Key 允许落盘（仅容器临时层 / `tmpfs`）、允许进入 env，完全复用上游原生 `auth.json` / env 凭证加载机制，无需自定义 Provider。
4. **最小暴露面与卷隔离**：Key 仅对该 PM 自己的容器实例可见；共享工作区、协作评审者、其他 PM 均无法触达；预览环境、正式环境永远不注入 PM 的 Key。**密钥所在目录绝不挂到持久卷**，`PI_CODING_AGENT_DIR` / `PI_WEB_DATA_DIR` 对应的持久卷中不得出现密钥文件。
5. **生命周期**：PM 删除或轮换 Key 时旧密文立即失效，运行中容器内的凭证文件 / env 在容器重启时刷新；容器闲置回收 / 会话结束即销毁容器实例（临时层随容器消失）；离职禁用账号时同步删除密文并关闭所有运行中的托管容器。
6. **日志与同步红线**：Key 落盘 / 进 env 后，平台与 `pi-bridge` 的脱敏规则对 Key 做强制遮蔽（`sk-` / `ghp_` / `AKIA` 等既有正则），PM 会话上行同步前的三道脱敏闸照常生效，任何日志不得记录密钥明文。
7. **用量口径**：PM 侧模型调用在平台侧**可精确计量**（容器内 `pi-bridge` 直接上报），与开发侧本地离线遥测分开统计；效能看板中 PM / Dev 两类数据分别标注，不做混算。
8. **兜底**：PM 未配置 Key 时，托管容器照常启动但模型调用返回明确引导（“请在个人设置填写模型 Key”），不静默回退到任何平台公共 Key。

---

## 8. 核心接口契约与错误码清单

### 8.1 平台与 Broker 同步/交付接口

| 接口（平台路径 / Broker 路径） | 方向 | 说明 |
| :--- | :--- | :--- |
| `POST /api/v1/sync/sessions/{sid}/lease` | Layer 2 → Broker → 平台 | 申请/续期单写者租约，传 `force_takeover=true` 显式接管 |
| `POST /api/v1/sync/sessions/{sid}/events` | Layer 2 → Broker → 平台 | 按 `seq` 与 `client_op_id` 批量增量上报脱敏后会话事件 |
| `POST /api/v1/sync/assets/presign` | Layer 2 → Broker → 平台 | 传 `sha256` + 元数据；秒传直接返 `asset_id`，否则返对象存储预签名上传 URL |
| `PUT /api/v1/requirements/{rid}/draft` | PM/Web → 平台 | 乐观锁（`base_version`）保存结构化 `DraftSpec` 与编号 `ac_items[]` |
| `POST /api/v1/requirements/{rid}/freeze` | PM/Web → 平台 | 「确认进入迭代」：校验 Outbox 与 AC 编号，冻结 `S1` 并落审计日志 |
| `POST /api/v1/requirements/{rid}/change-requests` | PM/Web → 平台 | 提交迭代中变更，自动计算结构化 Diff 并触发 AI 影响分析 |
| `POST /api/v1/change-requests/{cr_id}/decision` | Tech Lead → 平台 | 技术负责人拍板：`approve`（冻结 `S(n+1)` + 推 Diff）/ `defer` / `reject` |
| `POST /api/v1/tasks/{tid}/apply-spec` | Layer 2 → Broker → 平台 | Dev 确认应用新快照，返回新快照 + Diff 摘要，任务状态回 `in_progress` |
| `POST /api/v1/previews/trigger` | Layer 2 → Broker → 平台 | 触发从公司 Gitea 拉取 `branch + commit_sha` 统一构建预览环境 |
| `DELETE /api/v1/previews/{pid}` / `PATCH` | Dev/TL → 平台 | 立即销毁预览环境，或切换 `auth_mode (public_token / sso)` |
| `POST /api/v1/webhooks/gitea` | 公司 Gitea → 平台 | 验签接收 `push` / `pull_request` / `status`，自动驱动 Task 状态 |
| `PUT /api/v1/me/model-credentials` | PM/Web → 平台 | 提交模型 Key（仅 TLS，服务端信封加密入库，不回显） |
| `GET /api/v1/me/model-credentials` | PM/Web → 平台 | 仅返回掩码、厂商、状态与最近验证时间 |
| `DELETE /api/v1/me/model-credentials/{id}` | PM/Web → 平台 | 删除密文并使运行中容器内存副本失效 |

### 8.2 Control WS 下行事件扩展（承接文档一）

| 事件名 | 载荷摘要 | 桌面端响应 |
| :--- | :--- | :--- |
| `SESSION_LEASE_LOST` | `{ session_id, taken_over_by_device }` | 旧设备该会话立即切换只读模式，提示“已被其他设备接管” |
| `SPEC_UPDATED` | `{ task_id, from_ver, to_ver, cr_id, diff_summary }` | `pi-web` 弹出「需求变更卡片」，等待 Dev 点击确认应用 |
| `PREVIEW_READY` / `PREVIEW_FAILED` | `{ task_id, preview_id, url?, error_log_url? }` | `pi-web` 更新预览卡片，展示可一键复制的免登预览链接或构建日志 |
| `TASK_PR_UPDATED` | `{ task_id, pr_number, state, ci_status }` | `pi-web` 侧边任务卡实时同步 Gitea PR 与 CI 状态 |

### 8.3 统一错误码约定

| 错误码 | HTTP 状态 | 触发场景 | 标准处理动作 |
| :--- | :---: | :--- | :--- |
| `SYNC_LEASE_LOST` | 409 | 另一台设备已接管该会话写权 | 客户端停止上报并切只读，展示“接管写作”按钮 |
| `SYNC_PENDING` | 409 | 冻结快照时仍有未完成的 Outbox / 物料上传 | 前端提示等待同步完成并自动重试 |
| `VERSION_CONFLICT` | 409 | `DraftSpec` 的 `base_version` 落后服务端 | 保留双版本，引导进入双栏合并界面 |
| `SENSITIVE_DATA_BLOCKED` | 422 | Broker 二次校验检出未脱敏密钥/黑名单内容 | 阻断上传并提示定位敏感字段，绝不落库 |
| `AC_NOT_STRUCTURED` | 422 | 冻结快照前验收标准缺失或未规范编号 | 提示 PM 补齐结构化 AC 编号后再进入迭代 |
| `PREVIEW_QUOTA_EXCEEDED` | 429 | 项目并发预览数达到上限 | 提示回收闲置预览或由平台按策略自动淘汰最久未访问实例 |
| `GITEA_BRANCH_NOT_FOUND` | 404 | 触发预览的 `commit_sha` 尚未推送到 Gitea | 提示 Layer 2 补推分支后重试 |
