# Code Phalanx

面向产品与销售人员的云端演示生成平台：上传 Word / Markdown / PDF 材料，写一段提示词，平台里的 [pi-coding-agent](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)（v1.10.0）在隔离容器内生成一个可预览、可交互的静态 Vite + React 演示站，支持在同一项目里持续对话迭代并保留版本历史。

- 模型 Key **完全 BYOK**：平台不内置任何公共 Key，用户在「设置」里配置自己的 Anthropic / OpenAI / Google / DeepSeek / OpenRouter 或自定义 OpenAI 兼容端点。
- 所有数据库、中间件全部自托管在同一台服务器（Postgres + Caddy + Docker Compose），无外部 SaaS 依赖。
- 认证为邮箱 + 密码，邀请制注册（管理员生成邀请链接），不接公司 SSO。

## 架构

```text
                ┌─────────────────────────────── 43.136.46.101 ───────────────────────────────┐
app.xavier2code.site ──► Caddy :80/:443
                          ├─ /api/*  ──► api (Fastify + better-auth + Drizzle) ──► Postgres:5432
                          └─ 其他      ──► /srv/web (React SPA 构建产物)
preview.xavier2code.site ► Caddy（独立 CSP，无 cookie 共享）
                          └─ /p/<pid>/<vid>/ ──► /srv/previews（只读静态文件）

worker (与 docker.sock 同容器，通过 docker CLI 拉起一次性容器)
  ├─ 轮询 materials(pending) → markitdown 容器（断网）→ storage/materials/*.md
  └─ 抢占 runs(queued) → 工作区/agent 目录 → Pi RPC 容器 → 归一化事件写 run_events
                        → 校验构建（断网一次性容器）→ 发布版本（previews + source.zip）
```

关键设计：

| 关注点 | 方案 |
|---|---|
| 任务队列 | 不用 Redis/MQ，直接 `runs` 表 + `FOR UPDATE SKIP LOCKED`，部分唯一索引保证每项目同时只有一个活跃运行 |
| Pi 沙箱 | Pi 没有内置沙箱，整个 `pi --mode rpc` 跑在一次性容器里（只读根、cap-drop ALL、no-new-privileges、内存/CPU/pids 限额，uid 1000） |
| 凭据安全 | `api_key_enc` 用 AES-256-GCM 加密存库；只在 worker 内存与当次运行的临时 agent 目录出现，`finally` 中立即删除 |
| 进度展示 | worker 把 Pi 原始事件归一化成面向非技术用户的事件流（阶段、工具动作、文字增量），API 用 SSE 回放，支持 `Last-Event-ID` |
| 产物发布 | 不信任 agent 自报的构建结果：worker 用断网容器重跑 `npm run build`，通过后才拷 `dist/` 到 `previews/` 并生成源码 zip |
| 预览隔离 | 独立子域名 `preview.xavier2code.site` + 严格 CSP；站点模板 `base: "./"` 且不做路径路由，所以能挂在 `/p/<pid>/<vid>/` 下 |
| 持续迭代 | 每个项目固定一个 `agent_session_id`，Pi 会话存放在项目工作区 `.pi-sessions/`，每次运行接着上一次的会话继续 |

数据表、状态机、存储布局详见 [docs/database.md](docs/database.md)。

## 仓库结构

```text
.
├── package.json / pnpm-workspace.yaml / tsconfig.base.json / .env.example
├── docker-compose.yml                # caddy + postgres + api + worker
├── deploy/
│   ├── Caddyfile                     # app 与 preview 两个站点
│   ├── Dockerfile.api / Dockerfile.worker
│   └── backup.sh                     # pg_dump + storage/previews 打包，14 天保留
├── packages/
│   ├── shared/                       # @phalanx/shared：供应商预设、运行状态与常量、DTO、AES-GCM 工具
│   └── db/                           # @phalanx/db：Drizzle schema、迁移 SQL、迁移执行器
│       └── migrations/0000_init.sql
├── apps/
│   ├── api/                          # @phalanx/api：Fastify 5 + better-auth + zod 4
│   │   ├── src/routes/               # register / projects / credentials / materials / runs / versions / admin
│   │   └── src/scripts/create-invite.ts
│   ├── worker/                       # @phalanx/worker：队列抢占、事件归一化、容器编排、发布
│   │   └── src/{index,claim,executor,convert,publish,rpc,events,sandbox,workspace}.ts
│   └── web/                          # @phalanx/web：React 19 + Vite 7 + Tailwind v4 + React Query
│       └── src/pages/{Login,Register,Projects,ProjectDetail,Settings,Admin}.tsx
├── runner/                           # 运行镜像 phalanx/pi-runner:local
│   ├── Dockerfile                    # node:24-slim + pi CLI + markitdown + 模板依赖
│   ├── resources/                    # APPEND_SYSTEM.md、skills/build-site/SKILL.md、extensions/phalanx-guard.ts（守卫：路径保护/bash 拦截/DLP）
│   └── template/                     # Vite + React 19 + Tailwind v4 + lucide-react + recharts 站点模板
└── docs/database.md
```

## 本地开发

要求：Node.js ≥ 24、pnpm 10、Docker（worker 需要本地 docker 守护进程）、PostgreSQL 16。

```bash
cp .env.example .env                  # 填好 DATABASE_URL、BETTER_AUTH_SECRET、CREDENTIALS_ENC_KEY 等
pnpm install
pnpm db:migrate                       # 执行 packages/db/migrations
pnpm build:runner                     # docker build -t phalanx/pi-runner:local runner

pnpm --filter @phalanx/api create-invite   # 生成首个管理员邀请链接（SELECT users 为空时注册即为 admin）
pnpm dev:api                          # :3000
pnpm dev:worker                       # 轮询转换材料 + 执行 runs（DATA_DIR 指向本机绝对路径）
pnpm dev:web                          # :5173，/api 代理到 :3000
```

本地联调登录时注意：better-auth 校验 `trustedOrigins = APP_BASE_URL`，开发环境把 `.env` 里的 `APP_BASE_URL` 改成 `http://localhost:5173`；`DATA_DIR` 必须是宿主机绝对路径（worker 拉起容器时要挂载它）。

## 部署（服务器 43.136.46.101）

前提（已完成）：4G swap、docker-ce + docker compose（腾讯镜像源）、daemon.json 配 registry mirror 与日志轮转、安全组放行 80/443、DNS A 记录 `app` 与 `preview` 指向 43.136.46.101。原有 1111 端口的 zola 不受影响。

```bash
# 1. 放置代码（约定目录 /srv/code-phalanx，使 DATA_DIR 与宿主机 ./data 路径一致）
cd /srv/code-phalanx
cp .env.example .env && vim .env       # 生成密钥：openssl rand -base64 32 / openssl rand -hex 32

# 2. 构建运行镜像（需要外网拉 npm / pypi，构建耗时主要花在模板 npm install 与 markitdown）
#    国内（腾讯云）走内网镜像加速约 3~5 分钟；不传 build-arg 则走官方源
docker build -t phalanx/pi-runner:local \
  --build-arg APT_MIRROR=mirrors.tencentyun.com \
  --build-arg PIP_INDEX_URL=https://mirrors.tencentyun.com/pypi/simple \
  --build-arg NPM_CONFIG_REGISTRY=https://registry.npmmirror.com runner

# 3. 构建前端并放到 Caddy 的 /srv/web
#    可在服务器上：docker run --rm -v "$PWD":/app -w /app node:24-bookworm-slim sh -lc "npm i -g pnpm@10 && pnpm install --no-frozen-lockfile && VITE_PREVIEW_BASE_URL=https://preview.xavier2code.site pnpm --filter @phalanx/web build"
mkdir -p data/web && cp -r apps/web/dist/. data/web/

# 4. 启动（api 容器启动时自动执行数据库迁移）
docker compose up -d --build
docker compose logs -f api

# 5. 生成首个管理员邀请
docker compose exec api pnpm --filter @phalanx/api create-invite
#    打开输出的链接完成注册，之后可在「管理」页继续发邀请

# 6. 备份（可选 cron）
crontab -e   # 30 3 * * * /srv/code-phalanx/deploy/backup.sh >> /srv/code-phalanx/data/backup.log 2>&1
```

## 常用命令

| 命令 | 作用 |
|---|---|
| `pnpm typecheck` | 全仓 `tsc --noEmit` |
| `pnpm db:migrate` | 应用未执行的 SQL 迁移（记录在 `_migrations`） |
| `pnpm --filter @phalanx/db generate` | 改完 `schema.ts` 后用 drizzle-kit 生成新迁移 |
| `pnpm build:runner` | 重建运行镜像 `phalanx/pi-runner:local` |
| `docker compose up -d --build api worker` | 更新 API / worker |
| `pnpm --filter @phalanx/worker test:it` | 真实 pi 二进制（RPC 模式）+ 假 provider 的集成测试：守卫拦截/放行/脱敏、`agent_error` 判定、pi 早退快速失败。零 token、不联网、不需要 Docker；需本机装有 pi（默认 `~/.pi/agent/bin/pi`，可用 `PI_BIN` 覆盖） |

## 当前完成度

**已实现（2026-12-21 已部署到 43.136.46.101 并联调通过）**

- 数据层：完整 DDL、Drizzle schema、迁移执行器与 CLI。
- API：健康检查、邀请注册（首个用户自动管理员）、项目 CRUD、模型 Key 增删改默认与连通性测试（加密存储、脱敏返回；测试时解密后按协议发一次 `ping` 最小请求并回写 `last_test_*`）、材料上传与删除（multipart 流式落盘、校验类型/大小/数量、算 sha256 后以 `pending` 入队；删除时清理原件与转换结果）、生成任务入队/取消/查询、SSE 事件流（断点续传）、版本列表/切换当前/源码 zip 下载、邀请管理、用户列表与用户禁用/启用、改角色（禁止禁用或降级自己，禁用时清除其会话）、用量统计（按 `?days=` 聚合 tokens / 费用 / 成功率，按用户与北京时间日期分组）。
- Worker：材料转换（markitdown 一次性容器）、队列抢占、工作区准备与模板播种、临时 agent 目录生成（内置供应商 `auth.json`、自定义 `models.json`、`APPEND_SYSTEM.md`、`skills/build-site`）、Pi RPC 客户端（LF 分帧）、事件归一化与用量累计、超时/取消/预算三种中止、独立构建校验、版本发布与源码打包。
- 前端：登录/注册/项目列表/项目详情（材料上传、删除与勾选、发起生成、SSE 实时进度、版本切换、预览与源码下载）/设置（供应商预设、Key 管理、测试连接）/管理（邀请与成员管理：禁用/启用、改角色；用量统计：总览卡片、按成员、按日期）。
- 运行镜像：Dockerfile、系统提示词、build-site 技能、预装依赖的站点模板。

**状态（2026-12-21）**：全仓已通过 `pnpm typecheck`；worker 的 RPC 链路（守卫、事件归一化、早退处理）有假 provider 集成测试覆盖；runner 镜像已在服务器构建并通过 `deploy/smoke_runner.py` 冒烟（断网只读构建 / pi RPC + 守卫 / provider 失败 / markitdown）；整套栈（Caddy + Postgres + API + Worker）在 43.136.46.101 健康运行，首次联调的测试数据已清空。
