# 代码仓库与目录结构规划

> 版本：v0.2 · 日期：2026-12-14（v0.2：确定分仓策略为打包仓而非 fork；新增 pi-web-platform-plugin 与 local-auth-proxy）  
> 上游设计：[架构总览](./architecture.md) · [桌面端进程与鉴权](./desktop-process-and-auth-design.md) · [草稿同步与迭代交付](./sync-and-delivery-design.md)

---

## 1. 已确认项与分仓策略

已确认（详见各文档）：

- ✅ **代码托管**：公司现有 Gitea，平台通过 Deploy Key / OAuth + Webhook 集成。
- ✅ **预览与里程碑**：预览不卡 Gate，默认免登 + 5 项护栏。
- ✅ **变更关卡**：PM 提交 → AI 影响分析 → 技术负责人确认 → 冻结新快照并推 Diff。
- ✅ **桌面壳技术栈**：Go（纯托盘 + 唤起系统浏览器），后端 Go，前端 React + Vite + TS。
- ✅ **`pi` 生态消费方式**：`pi-agent` 零改内核（仅插件）；`pi-web` 不 fork 源码，采用“上游原样 + 官方 Plugin API v5 插件 + 安全默认配置”打包仓。

分仓策略：

| 仓库 | 定位 | 与上游关系 |
| :--- | :--- | :--- |
| **`pi`（本仓库，Monorepo）** | 平台控制面、Web 门户、开发桌面壳、`pi-bridge`（Layer 2）、`pi-web-platform-plugin`（PI WEB 平台插件）、公共协议/脱敏库、容器镜像与部署编排 | 完全自研代码，不包含任何上游源码 |
| **`pi-web-platform`（独立 GitHub 打包仓，`github:xavier2code/pi-web-platform`）** | **上游 `@jmfederico/pi-web` 原样发行包（零源码侵入）+ 预装平台插件 + 安全默认配置** | 锁定上游 tag（当前 `v1.202612.4`），跟进上游仅改版本号 |
| **`pi-agent`（直接消费上游发行包）** | `pi-agent` 核心运行时，**零改内核** | 锁定精确版本号（当前 `1.10.0`），所有平台能力通过本仓 `packages/pi-bridge` 插件注入 |

> **版本锁定机制**：本仓维护 `third-party/upstream.lock.json`，统一记录 `pi-agent`、`pi-web` 上游与打包仓的精确版本号 / commit，供桌面打包与 PM 容器镜像共同消费。

---

## 2. 本仓库（Monorepo）完整目录树

```text
pi/
├── README.md                           # 仓库入口与设计文档索引
├── .gitignore                          # 密钥、本地缓存、.pi-assets、构建产物忽略规则
├── .gitea/
│   └── workflows/                      # 公司 Gitea Actions CI/CD 流水线
│       ├── ci-lint-test.yaml           # 协议校验、单元测试、脱敏规则回归测试
│       ├── build-desktop.yaml          # macOS (dmg + 公证) / Windows (exe + 签名) 构建发布
│       └── build-containers.yaml       # platform-api / pm-pi-runner / preview-gateway 镜像构建
│
├── docs/                               # 架构与详细设计文档（与代码同仓演进）
│   ├── architecture.md / .svg
│   ├── desktop-process-and-auth-design.md / .svg
│   ├── sync-and-delivery-design.md / .svg
│   └── repo-structure.md               # 本文档
│
├── third-party/
│   └── upstream.lock.json              # 锁定 pi-agent / pi-web-platform / 内置运行时版本与哈希
│
├── packages/                           # 跨应用共享基础包（零业务环境依赖）
│   ├── protocol/                       # 【唯一协议权威源】OpenAPI / JSON Schema / 事件定义
│   │   ├── api/                        # 平台控制面 REST 接口契约
│   │   ├── broker/                     # Layer 1 Local Auth Broker 白名单 IPC 契约
│   │   ├── control-ws/                 # Control WS 下行事件（SESSION_REVOKED / SPEC_UPDATED / PREVIEW_READY…）
│   │   ├── state-machines/             # Requirement / ChangeRequest / Task 状态枚举与合法跃迁表
│   │   └── errors/                     # 统一错误码表（TOKEN_REVOKED / SYNC_PENDING / SENSITIVE_DATA_BLOCKED…）
│   │
│   ├── redaction/                      # 统一脱敏规则库（Layer 2 本地脱敏 + Layer 1 Broker 二次复检共用）
│   │   ├── path-blacklist.json         # auth.json / .env* / *.pem / .aws 等黑名单
│   │   ├── secret-patterns.json        # sk- / ghp_ / AKIA / Bearer / 连接串等正则与规则
│   │   └── tests/                      # 脱敏与防漏检黄金测试集（Golden Test Vectors）
│   │
│   └── pi-bridge/                      # 【Layer 2】pi-agent 官方平台桥梁插件（Extension + MCP Server）
│       ├── extension/                  # pi-agent 钩子：订阅 usage 遥测、拦截同步、注入 Diff 上下文
│       ├── mcp/                        # 暴露给 Agent 的受控工具（读需求快照、查任务、读资产）
│       ├── broker-client/              # 经 Unix Socket / Named Pipe + PLUGIN_SECRET 调 Layer 1 Broker
│       ├── sync-engine/                # 三通道草稿同步 + SQLite sync_outbox 幂等续传 + 单写者租约
│       ├── asset-rewriter/             # asset://<id>/<name> 上行上传重写 & 下行 .pi-assets 物化
│       ├── telemetry-queue/            # 按 user_id 分片的离线 SQLite 遥测队列
│       └── gitea-helper/               # 推送 task/<id>/<slug> 临时分支 & 人工确认触发预览
│   │
│   ├── pi-web-platform-plugin/        # 【PI WEB Plugin API v5】登录门禁遮罩、任务/预览卡、Broker 客户端、官方 abort() 优雅中止
│   │   ├── browser/                    # 浏览器入口：AUTH_LOCKED 全屏遮罩、任务卡、需求变更卡、一键预览按钮
│   │   └── server-plugin.ts            # sessiond 内入口：Broker SSE 客户端、SESSION_LIFECYCLE_V2.abort() 调用
│
├── apps/                               # 可独立部署 / 打包的应用
│   ├── platform-api/                   # 【自研后端】平台控制面 API + Control WS + 异步 Worker
│   │   ├── modules/
│   │   │   ├── auth/                   # OAuth2 PKCE、Refresh 轮换、Redis 会话表、即时吊销、权威审计日志
│   │   │   ├── requirements/           # DraftSpec 乐观锁、冻结快照 S1→Sn、结构化 Diff、ChangeRequest
│   │   │   ├── impact-analyzer/        # 迭代中变更 AI 影响分析（按 AC 编号映射受影响 Task）
│   │   │   ├── sync/                   # 会话单写者租约、增量事件流、对象存储预签名秒传、ref_count GC
│   │   │   ├── tasks/                  # 任务派发、AC 绑定、spec_changed 状态流转与 apply-spec
│   │   │   ├── gitea/                  # 公司 Gitea Deploy Key/API 客户端、Webhook 验签与状态驱动
│   │   │   ├── previews/               # Gitea 分支构建调度、高熵免登令牌生成、TTL 休眠与自动回收
│   │   │   ├── pm-runtime/             # PM 托管云端 pi 容器的按需拉起、路由与闲置回收
│   │   │   ├── tunnels/                # 开发中间件（DB/Redis/MQ）短时效动态凭证与隧道吊销
│   │   │   ├── telemetry/              # 桌面端用量遥测入库、效能统计聚合、客户端发布版本管理
│   │   │   └── control-ws/             # 长连接网关（下发吊销、租约失效、变更 Diff、预览就绪）
│   │   ├── migrations/                 # 数据库 Schema 迁移脚本（版本化）
│   │   └── tests/                      # 状态机、权限吊销、Webhook、同步冲突集成测试
│   │
│   ├── platform-web/                   # 【自研前端】平台 Web 门户（PM / Tech Lead / Dev / 管理员）
│   │   ├── features/
│   │   │   ├── requirements/           # 需求草稿编辑、编号 AC 管理、评审分享、确认进迭代
│   │   │   ├── pm-workspace/           # 嵌入/跳转云端托管 pi-web 工作区
│   │   │   ├── change-review/          # Tech Lead 变更 Diff + AI 影响分析审批工作台
│   │   │   ├── iterations/             # 迭代任务看板、Gitea PR 与可选预览卡、里程碑交付
│   │   │   ├── analytics/              # 团队用量与研发效能看板
│   │   │   └── admin/                  # 项目配置、Gitea 绑定、账号权限、一键踢下线与审计日志
│   │   └── shared/                     # 公共组件、API 客户端（基于 packages/protocol 生成）
│   │
│   └── desktop-launcher/               # 【Layer 1】开发桌面端托盘壳（exe / dmg）
│       ├── core/
│       │   ├── single-instance/        # 单实例锁（flock / Windows Mutex）与唤起浏览器
│       │   ├── auth-manager/           # OAuth2 PKCE 本地回调、系统钥匙串存取、Token 刷新与状态机
│       │   ├── auth-broker/            # 本地受限 IPC（Socket 0600 / Pipe DACL）、白名单转发、脱敏复检、SSE 控制事件流
│       │   ├── local-auth-proxy/       # 浏览器 ↔ pi-web-server 之间的认证反向代理：Ticket 换 Cookie、门禁拦截、注入 PI_WEB_HOST_ACCESS
│       │   ├── control-ws/             # 平台长连接监听、触发 5 步吊销联动与局部降权
│       │   ├── process-supervisor/     # 拉起/守护 pi-web-server & sessiond、注入独立数据目录与安全环境变量、父死自停/JobObject
│       │   ├── tunnel-manager/         # 申请动态凭证、拉起/切断中间件安全隧道
│       │   └── auto-updater/           # 版本检测、SHA-256 + 代码签名校验、活跃会话确认与优雅替换
│       ├── tray-ui/                    # 系统托盘菜单（账号态、当前项目、打开工作区、隧道、更新、退出）
│       └── packaging/                  # macOS (.dmg / 公证配置) 与 Windows (.exe / NSIS / 签名脚本)
│
├── containers/                         # 平台容器基础设施运行镜像
│   ├── pm-pi-runner/                   # PM 云端托管 pi 容器镜像（内置 pi-agent + pi-web + pi-bridge）
│   └── preview-gateway/                # 预览环境边缘网关（128-bit 令牌验权、X-Robots-Tag、SSO 切换、休眠唤醒）
│
└── infra/                              # 本地联调与部署编排
    ├── docker-compose.dev.yml          # 一键起本地依赖：PostgreSQL + Redis + MinIO + 本地模拟 Gitea
    ├── k8s/                            # 容器基础设施部署清单 / Helm Chart（接入公司现有容器平台）
    └── scripts/                        # 一键初始化环境、协议代码生成、打包脚本
```

---

## 3. 模块依赖边界（架构红线）

```text
packages/protocol  ◄──  所有 apps/* 与 packages/pi-bridge、packages/pi-web-platform-plugin（唯一契约源，禁止私自定义错误码或事件名）
packages/redaction ◄──  packages/pi-bridge（本地脱敏） + apps/desktop-launcher（Broker 二次复检）

严禁反向或跨层依赖：
  ✗ packages/pi-bridge 与 pi-web-platform-plugin 禁止直接读取 Layer 1 钥匙串或持有平台 Token（只能走 Broker IPC）
  ✗ apps/platform-api 禁止直接依赖 pi-agent/pi-web 源码（只通过容器编排与协议交互）
  ✗ apps/desktop-launcher 禁止侵入式修改 pi-agent/pi-web 内核（通过 third-party/upstream.lock.json 组装打包）
  ✗ pi-web-platform 打包仓禁止修改上游 src/（只做版本锁定 + 预装插件 + 默认配置）
```

---

## 4. 已拍板的技术栈

| 应用 / 包 | 已定技术栈 | 说明 |
| :--- | :--- | :--- |
| **`apps/platform-api`** | **Go 1.24** | 平台控制面 API、Control WS、隧道凭据、Gitea Webhook 与容器调度 |
| **`apps/desktop-launcher`** | **Go 1.24** | 轻量系统托盘壳（exe / dmg）+ 唤起系统浏览器；与后端共用 `packages/protocol` 与 `packages/redaction` 的 Go 包 |
| **`containers/preview-gateway`** | **Go 1.24** | 预览边缘安全网关（128-bit 令牌校验、5 项护栏、SSO 切换） |
| **`apps/platform-web`** | **React 19 + Vite + TypeScript** | 平台 Web 门户，经 `pnpm` workspace 共享 `@pi-platform/protocol` |
| **`packages/pi-bridge`** | **TypeScript (Node 24)** | Layer 2 `pi-agent` Extension + MCP，共享 `@pi-platform/protocol` 与 `@pi-platform/redaction` |
| **共享规则源** | **JSON + Go `embed` / TS 读取** | `packages/protocol/schemas/*.json` 与 `packages/redaction/rules/*.json` 跨 Go / TS 零重复维护 |
