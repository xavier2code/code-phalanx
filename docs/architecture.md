# AI 研发协同平台 · 架构总览

> 版本：v0.3 · 日期：2026-12-14（v0.2：基于上游源码摩底，改为 PI WEB Plugin API v5 + 官方 `abort()`；v0.3：全部架构级决策项已拍板）  
> 视图文件：[architecture.svg](./architecture.svg)

![架构总览](./architecture.svg)

---

## 1. 核心架构原则

1. **控制面自研，执行面基于 pi 生态**：平台控制面（账号、需求、任务、发布、容器编排）完全自研；AI Agent 运行时复用 `pi-agent` + `pi-web`，通过“外层壳 + 插件扩展”保持与上游低耦合。
2. **按角色拆分运行形态**：
   - **产品经理（PM）**：平台容器基建托管云端 `pi` 容器，浏览器零安装直连，迭代前即可生成可分享链接协作评审。
   - **开发人员（Dev）**：分发 exe / dmg 桌面客户端，聚焦本地代码仓、IDE 与高频调试，通过安全隧道直连平台中间件。
3. **平台是唯一权威数据源（Single Source of Truth）**：个人会话与中间产物支持账号级草稿云备份；**仅确认“进入迭代”的产物**生成不可变快照写入平台权威库。
4. **安全管控以服务端为准**：Token 校验、即时吊销、权限拦截、平台资产审计日志全部落在服务端；本地用量与工具事件作为过程遥测异步补报。
5. **API Key 本地隔离（开发侧）**：开发侧默认由员工在本地自填 API Key，直连模型厂商、**永不同步到平台**；同时在插件配置层预留“平台托管 Provider 覆盖口”，以便未来按需平滑切入统一模型网关。
6. **API Key 服务端加密托管（PM 侧）**：PM 不拥有本地运行时，在**平台个人设置**中填入自己的 Key，由平台以**信封加密（KMS 主密钥 + 每用户 DEK）**托管；解密仅发生在该 PM 自己的托管容器内，以容器运行时凭证（临时层 / `tmpfs` 或 env）交给上游 `pi-agent` 原生 provider 加载；Web 端只展示掩码，Key 不进镜像、不写入持久卷、不写日志，容器回收即销毁。

---

## 2. 分层与模块职责

### 2.1 产品经理端（浏览器 · 零安装）

| 模块 | 职责 |
| :--- | :--- |
| **平台 Web 门户** | 上传需求与物料、分享评审链接、触发“确认进入迭代”冻结权威快照 |
| **云端 `pi-web` 工作区** | 浏览器直连平台托管的 `pi` 容器，对话式构建需求规格与轻量原型 |

### 2.2 自研平台 · 控制面与基础设施

| 模块 | 职责 |
| :--- | :--- |
| **平台边界（API 网关 + 隧道入口）** | 统一鉴权、Token 实时黑名单/会话校验、服务端权威审计日志、中间件安全隧道入口 |
| **账号与安全中心** | SSO / RBAC、短时效 Access Token 签发与即时吊销、项目级权限管控 |
| **需求与资产中心（SoT）** | 账号级草稿云备份；进入迭代的不可变版本快照与变更 Diff；对象存储与 `asset://` 统一资产标识 |
| **交付与环境中心** | 任务拆解与派发、公司 Gitea 集成（PR / Webhook / CI/CD）、临时分支构建一键预览、平台中间件动态短时效凭证签发 |
| **用量与效能统计** | 接收桌面端遥测数据（支持离线队列补报），用于研发效能分析（非财务级强计费）；PM 侧模型调用由托管容器内插件直接上报，**PM / Dev 两类数据口径分开标注** |
| **容器基础设施（已有）** | 统一承载三类工作负载：① PM 托管 `pi` 容器（模型调用使用 PM 自填、平台加密托管的 Key，解密后以容器运行时凭证注入，容器回收即销毁）；② 按分支/任务拉起的预览环境；③ 里程碑通过后的正式部署 |
| **平台中间件** | PostgreSQL / Redis / MQ，仅经隧道网关 + 动态短时效凭证访问，按项目/环境隔离 |

### 2.3 开发桌面端（exe / dmg · 三层结构）

| 层级 | 组成 | 职责 |
| :--- | :--- | :--- |
| **Layer 1 · 外层桌面壳** | 自研 Launcher（**Go**） | 平台 SSO 登录、Token 持久化与刷新、客户端自动升级、后台 `pi` 进程守护、安全隧道代理（连平台中间件）、**本地认证反向代理（浏览器 ↔ pi-web 门禁）**、Local Auth Broker（白名单代发 + SSE 控制事件流） |
| **Layer 2 · 平台桥梁插件** | `pi-bridge`：`pi` Extension + MCP（**零改内核**） | 经 Broker 通信（不持有平台 Token）：拉取任务与需求上下文、分通道草稿同步（含本地路径转 `asset://` 与敏感 Key 脱敏）、Token 用量/操作日志遥测（本地持久化队列离线续传）、触发一键预览 |
| **Layer 2′ · PI WEB 平台插件** | `pi-web-platform-plugin`：PI WEB Plugin API v5（browser + server 入口） | 登录门禁遮罩（`AUTH_LOCKED`）、任务/需求变更/预览卡片；server 入口订阅 Broker SSE 控制事件，吊销时调用官方 `SESSION_LIFECYCLE_V2.abort()` 优雅中止会话 |
| **Layer 3 · `pi` 底座** | `pi-agent`（上游发行包，**零改内核**）+ `pi-web`（上游原样，经 `pi-web-platform` 打包仓预装插件与安全默认配置） | 跟进上游零冲突；上游内建 `hostAccess` / Origin Guard / loopback 绑定，Layer 1 通过 `PI_WEB_HOST_ACCESS` / `PI_WEB_DATA_DIR` / `PI_CODING_AGENT_DIR` 环境变量强制安全默认；配合本地代码仓与 IDE |
| **本地凭证区** | 员工自填 API Key | 仅存本机（优先系统密钥链/受限权限），直连模型厂商，同步层黑名单强制排除 |

---

## 3. 关键数据流与边界

| 链路 | 通道与策略 |
| :--- | :--- |
| **PM 需求构建 → 进入迭代** | 浏览器 → 托管 `pi` 容器（草稿同步） → 平台门户点击确认 → 冻结为不可变迭代快照并触发开发任务派发 |
| **草稿云同步（防脑裂）** | 分通道同步：会话流走服务端事件流增量同步；大物料走对象存储（Hash 去重 + `asset://` 重写）；文本/原型走 Git 临时分支 |
| **开发拉任务 → 本地联调** | Layer 1 登录获 Token + 建立安全隧道 → Layer 2 拉取迭代快照与物料 → 本地代码仓 + IDE 编码 → 经动态凭证连平台开发中间件联调 |
| **一键预览 → 正式部署** | Layer 2 提交临时分支/Patch 触发平台预览 → 平台容器基建统一构建并生成可分享预览链接 → 验收/合入后统一部署正式环境 |
| **安全吊销与审计** | 服务端吊销 Token → API 网关与隧道入口即时拒绝；平台资产操作全部由服务端落权威审计日志 |
| **用量统计（过程遥测）** | Layer 2 订阅 `pi-agent` 每轮 `usage` 与工具事件 → 写入本地队列 → 异步批量上报平台（断网续传） |

---

## 4. 上游 `pi` 生态摩底结论（2026-12-14，基于源码核实）

| 项目 | 核实版本 | 关键事实 | 对本架构的影响 |
| :--- | :--- | :--- | :--- |
| `earendil-works/pi`（`pi-agent`） | `@earendil-works/pi-coding-agent@1.10.0` | 完整 Extension 体系：事件钩子（`message_end` 带 `usage`、`tool_execution_end` 带 `durationMs`、`agent_end`）、`registerTool`、`sendUserMessage`、`ctx.abort()`；全局/项目级扩展目录与 `settings.json` packages 加载 | `pi-bridge` 纯插件接入成立，**不拉源码改造** |
| `jmfederico/pi-web`（`pi-web`） | `v1.202612.4` | 自带 PI WEB Plugin API v5（`plugin-api` + `server-plugin-api`，14 个内置插件范例）；两进程架构（`pi-web-server` + `pi-web-sessiond`，Unix socket 通信）；**单租户、无内建鉴权**，官方明说“Host/Origin 检查不是鉴权，远程访问请走认证反向代理”；内建 `hostAccess` 主机名白名单 + Origin Guard；`SESSION_LIFECYCLE_V2` 提供 `abort()` / `close()` | 登录门禁、吊销遮罩、优雅中止全部落在 **`pi-web-platform-plugin` + Layer 1 反向代理**，`pi-web` 本体零改；`pi-web-platform` 定位为**打包仓**（上游原样 + 预装插件 + 安全默认配置） |

> 对应代码：`packages/pi-web-platform-plugin/`（主仓）、`github:xavier2code/pi-web-platform`（打包仓）。版本锁定见 `third-party/upstream.lock.json`。

---

## 5. 决策项状态

所有架构级决策项均已拍板：

1. ~~**PM 托管容器的模型 Key 来源**~~：**已拍板**——PM 在平台个人设置中填入自己的 Key，平台**服务端信封加密托管**，解密仅在该 PM 自己的托管容器内发生，允许落盘（临时层 / `tmpfs`）与进入 env，由上游 `pi-agent` 原生 provider 加载（见 `sync-and-delivery-design.md` §7.5）。
2. ~~**外层桌面壳技术选型**~~：**已拍板**——采用 **Go 托盘 + 唤起系统默认浏览器**，详见 [开发桌面端进程架构与鉴权链路设计](./desktop-process-and-auth-design.md)。
3. ~~**`pi-web` 定制方式**~~：**已拍板**——不 fork 源码，采用“上游原样 + 官方插件 + 安全默认配置”打包仓，见第 4 节。

---

## 6. 细化设计文档

1. ✅ **《开发桌面端 · 进程架构与鉴权链路设计》**：[desktop-process-and-auth-design.md](./desktop-process-and-auth-design.md) · [desktop-process-and-auth.svg](./desktop-process-and-auth.svg)
2. ✅ **《需求草稿同步与迭代交付状态机设计》**：[sync-and-delivery-design.md](./sync-and-delivery-design.md) · [sync-and-delivery-flow.svg](./sync-and-delivery-flow.svg)
3. ✅ **《代码仓库与目录结构规划》**：[repo-structure.md](./repo-structure.md)（含 Monorepo + 打包仓分仓策略与技术栈）
