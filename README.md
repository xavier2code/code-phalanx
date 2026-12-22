# Code Phalanx

面向产品与销售人员的云端演示生成平台：上传 Word / Markdown / PDF 材料，写一段提示词，平台里的 [pi-coding-agent](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)（v1.10.0）在隔离容器内生成一个可预览、可交互的静态 Vite + React 演示站，支持在同一项目里持续对话迭代并保留版本历史。

- 模型 Key **完全 BYOK**：平台不内置任何公共 Key，用户在「设置」里配置自己的 Anthropic / OpenAI / Google / DeepSeek / OpenRouter / 智谱 Z.AI / MiniMax / Kimi / Qwen 或自定义 OpenAI 兼容端点（后四家使用 pi 内置的国内 provider 配置）。
  - **每人各自配 Key 是有意的设计，不要改成共享 Key 池或管理员代配**：模型的用量与并发能力由每个人自己的账号额度承担，共用一个 Key 会互相挤占并发、撞供应商限流，费用与责任也说不清。`provider_credentials` 因此严格按 `user_id` 隔离，管理员也无法替成员配置（见 `AGENTS.md` 规则 20）。
- 所有数据库、中间件全部自托管在同一台服务器（Postgres + Caddy + Docker Compose），无外部 SaaS 依赖。
- 认证为邮箱 + 密码，邀请制注册（管理员生成邀请链接），不接公司 SSO。

## 架构

```text
                ┌─────────────────────────────── 43.136.46.101 ───────────────────────────────┐
app.xavier2book.site ──► Caddy :80/:443
                          ├─ /api/*  ──► api (Fastify + better-auth + Drizzle) ──► Postgres:5432
                          └─ 其他      ──► /srv/web (React SPA 构建产物)
preview.xavier2book.site ► Caddy（独立 CSP，无 cookie 共享）
                          └─ /p/<pid>/<vid>/ ──► /srv/previews（只读静态文件）

worker (与 docker.sock 同容器，通过 docker CLI 拉起一次性容器)
  ├─ 轮询 materials(pending) → markitdown 容器（断网）→ storage/materials/*.md
  └─ 抢占 runs(queued) → 工作区/agent 目录 → Pi RPC 容器（-e 守卫扩展）→ 归一化事件写 run_events
                        → 发布前三道检查 → 校验构建（断网一次性容器）→ 发布版本（previews + source.zip）
```

关键设计：

| 关注点 | 方案 |
|---|---|
| 任务队列 | 不用 Redis/MQ，直接 `runs` 表 + `FOR UPDATE SKIP LOCKED`，部分唯一索引保证每项目同时只有一个活跃运行 |
| Pi 沙箱 | Pi 没有内置沙箱，整个 `pi --mode rpc` 跑在一次性容器里（只读根、cap-drop ALL、no-new-privileges、内存/CPU/pids 限额，uid 1000） |
| 凭据安全 | `api_key_enc` 用 AES-256-GCM 加密存库；只在 worker 内存与当次运行的临时 agent 目录出现，`finally` 中立即删除 |
| 进度展示 | worker 把 Pi 原始事件归一化成面向非技术用户的事件流（阶段、工具动作及其脱敏后的关键参数、文字增量、思考过程、上下文压缩），API 用 SSE 回放，支持 `Last-Event-ID`；pi 自动压缩摘要调用的 usage 也计入本次运行用量与预算闸 |
| 产物发布 | 不信任 agent 自报的构建结果：worker 用断网容器重跑 `npm run build`，通过后才拷 `dist/` 到 `previews/` 并生成源码 zip |
| 预览隔离 | 独立子域名 `preview.xavier2book.site` + 严格 CSP；站点模板 `base: "./"` 且不做路径路由，所以能挂在 `/p/<pid>/<vid>/` 下 |
| 持续迭代 | 每个项目固定一个 `agent_session_id`，Pi 会话存放在项目工作区 `.pi-sessions/`，每次运行接着上一次的会话继续；上下文过长时 pi 自动压缩历史，`compaction` 事件在运行过程展示（摘要原文不写入事件） |
| 守卫扩展 | worker 用 `pi -e` 加载 `runner/resources/extensions/phalanx-guard.ts`：拦截对 `.pi-run/**`（解密后的 Key）与 `.pi-sessions/**` 的读写、`site/` 与 `/tmp` 之外的写入、`bash` 的联网/下载安装/`git push`；写入内容含密钥形态 → block，工具输出含密钥形态 → 脱敏后回灌；所有动作以 `phalanx.audit` 自定义条目落进会话 JSONL。这是纵深防御的一层，不是安全边界——出站白名单仍是 TODO |
| 入口 DLP | 同一份规则（`dlp-rules.ts`，8 类密钥形态）用在三处：材料经 markitdown 转换后**脱敏再给模型**（原件不动，命中明细存 `materials.dlp_hits`，UI 标注）；提示词含高危密钥 → 400；守卫的写入拦截与输出脱敏 |
| 发布前三道检查 | `agent_settled{aborted:false}` ≠ 成功：最后一条 assistant `stopReason=error` → `failed/agent_error`；没有任何响应 → `no_response`；`site/` 内容指纹（排除 node_modules/dist）未变 → `no_changes`。防止把未改动的模板占位页当成成功版本发布 |
| 构建门禁与失败回灌 | 独立 `npm run build` 后执行 `site-gate.ts`：无外部 URL / 网络请求、无路径路由、中文 lang 与文案、至少一个交互、`base:"./"` 与 build 脚本未被改。构建或门禁失败时把结构化诊断用 `prompt` 回灌同一 pi 会话（`agent_settled` 后 `follow_up` 只排队不开新 run），最多两轮修复（共 3 次尝试），仍失败才落 `build_failed` / `gate_failed`；修复期间状态回到 `running`，超时/预算/取消全程有效 |
| 超时与预算 | 超时、取消、费用、总 token、轮次五道闸，任一触发即 RPC `abort`。自定义端点的 `models.json` 里 cost 为 0，费用闸对它无效，所以 token / 轮次闸是必需的 |
| 启动顺序 | compose：postgres `pg_isready` 健康 → api（CMD 先迁移再监听，`/api/health` 健康即迁移完成）→ worker。worker 等 api 健康后才启动，且启动清理带重试 |
| worker 重启清理 | 启动时把非终态 run 标 `failed/worker_restarted`、卡在 `converting` 的材料标失败、删除所有残留的 `.pi-run/`（含解密 Key）、强删 `phalanx-run-*` 孤儿容器；并盘点没有 DB 行的孤儿产物（previews / versions / 材料 md / 幽灵项目的 workspace）——产物都是先写盘后写库，崩溃会留孤儿；api 写的 uploads 可能正在落盘，留 10 分钟宽限 |

数据表、状态机、存储布局详见 [docs/database.md](docs/database.md)。

## 仓库结构

```text
.
├── package.json / pnpm-workspace.yaml / pnpm-lock.yaml / tsconfig.base.json / .env.example / .dockerignore
├── docker-compose.yml                # caddy + postgres + api + worker，含健康检查与启动顺序
├── deploy/
│   ├── Caddyfile                     # app 与 preview 两个站点
│   ├── Dockerfile.api / Dockerfile.worker   # 支持 NPM_CONFIG_REGISTRY / APT_MIRROR build-arg
│   ├── smoke_runner.py               # 构建完镜像后跑：加固容器里验证 pi + 守卫 + 模板构建 + markitdown
│   └── backup.sh                     # pg_dump + storage/previews 打包，14 天保留
├── packages/
│   ├── shared/                       # @phalanx/shared：供应商预设、运行状态与常量、DTO、AES-GCM 工具（node:crypto 只走深路径 /crypto，桶文件被浏览器引用）
│   └── db/                           # @phalanx/db：Drizzle schema、迁移 SQL、迁移执行器
│       └── migrations/0000_init.sql
├── apps/
│   ├── api/                          # @phalanx/api：Fastify 5 + better-auth + zod 4
│   │   ├── src/routes/               # register / projects / credentials / materials / runs / versions / admin
│   │   └── src/scripts/create-invite.ts
│   ├── worker/                       # @phalanx/worker：队列抢占、事件归一化、容器编排、发布
│   │   ├── src/{index,claim,executor,convert,publish,rpc,events,sandbox,workspace}.ts
│   │   └── test/                    # pi-rpc.it.ts（真实 pi + 假 provider 的 RPC 集成测试）+ fixtures/fake-provider.ts
│   └── web/                          # @phalanx/web：React 19 + Vite 7 + Tailwind v4 + React Query
│       └── src/pages/{Login,Register,Projects,ProjectDetail,Settings,Admin}.tsx
├── runner/                           # 运行镜像 phalanx/pi-runner:local
│   ├── Dockerfile                    # node:24-slim + pi CLI + markitdown + 模板依赖；分层，支持镜像源 build-arg
│   ├── resources/                    # APPEND_SYSTEM.md、design-language.md（默认视觉语言）、skills/build-site/SKILL.md、extensions/phalanx-guard.ts（守卫）+ dlp-rules.ts（DLP 规则唯一来源，worker/api 共用）
│   └── template/                     # Vite + React 19 + Tailwind v4 + lucide-react + recharts 站点模板
└── docs/
    ├── database.md                  # 表、状态机、存储布局、运行生命周期、API 一览
    └── pi-agent/                    # Pi 1.10.0 中文参考文档（12 章）
```

## 本地开发

要求：Node.js ≥ 24、pnpm 10、Docker（worker 需要本地 docker 守护进程）、PostgreSQL 16；跑 `test:it` 还需本机装有 pi（`~/.pi/agent/bin/pi`）。

```bash
cp .env.example .env                  # 填好 DATABASE_URL、BETTER_AUTH_SECRET、CREDENTIALS_ENC_KEY 等
pnpm install                         # 仓库已有 pnpm-lock.yaml
pnpm typecheck                       # 全仓 tsc --noEmit
pnpm db:migrate                       # 执行 packages/db/migrations
pnpm build:runner                     # docker build -t phalanx/pi-runner:local runner（国内加镜像源 build-arg，见「部署」）
pnpm --filter @phalanx/worker test:it   # 真实 pi + 假 provider 的 RPC 链路集成测试，零 token

pnpm --filter @phalanx/api create-invite   # 生成首个管理员邀请链接（SELECT users 为空时注册即为 admin）
pnpm dev:api                          # :3000
pnpm dev:worker                       # 轮询转换材料 + 执行 runs（DATA_DIR 指向本机绝对路径）
pnpm dev:web                          # :5173，/api 代理到 :3000
```

本地联调登录时注意：better-auth 校验 `trustedOrigins = APP_BASE_URL`，开发环境把 `.env` 里的 `APP_BASE_URL` 改成 `http://localhost:5173`；`DATA_DIR` 必须是宿主机绝对路径（worker 拉起容器时要挂载它）。

## 部署（服务器 43.136.46.101）

**前提**：4G swap、docker-ce + docker compose（已配腾讯镜像源与日志轮转）、安全组放行 80/443。原有 1111 端口的 zola 不受影响。

**DNS**：`xavier2book.site` 托管在 DNSPod，需要两条 A 记录指向 `43.136.46.101`：主机记录 `app` 与 `preview`（线路默认）。记录生效后 Caddy 自动向 Let's Encrypt 签证书（http-01 / tls-alpn-01）。核对是否生效，直接问权威服务器、不受缓存影响：

```bash
dig +short @chimpanzee.dnspod.net app.xavier2book.site      # 应返回 43.136.46.101
dig +short @chimpanzee.dnspod.net preview.xavier2book.site
```

```bash
# 1. 放置代码：约定目录 /srv/code-phalanx（使 DATA_DIR 与宿主机 ./data 路径一致）
git clone https://github.com/xavier2code/code-phalanx.git /srv/code-phalanx
cd /srv/code-phalanx
cp .env.example .env && vim .env       # 生成密钥：openssl rand -base64 32 / openssl rand -hex 32
#    （服务器到 GitHub 不稳时：本地 git bundle create x.bundle --all → scp → 在服务器 git fetch <bundle> 'refs/heads/*:refs/remotes/origin/*'）

# 2. 构建运行镜像（pi + markitdown + 模板依赖）。国内（腾讯云）走内网镜像源约 2 分钟；不传 build-arg 则走官方源（apt 实测 6 分钟以上）
docker build -t phalanx/pi-runner:local \
  --build-arg APT_MIRROR=mirrors.tencentyun.com \
  --build-arg PIP_INDEX_URL=https://mirrors.tencentyun.com/pypi/simple \
  --build-arg NPM_CONFIG_REGISTRY=https://registry.npmmirror.com runner

# 3. 镜像冒烟（推荐）：在与 worker 相同的加固 flag 下验证 pi + 守卫 + 模板断网构建 + markitdown
python3 deploy/smoke_runner.py

# 4. 构建前端并放到 Caddy 的 /srv/web
docker run --rm -v "$PWD":/app -v pnpm-store:/root/.local/share/pnpm -w /app node:24-bookworm-slim sh -lc \
  "npm i -g pnpm@10 && pnpm install --no-frozen-lockfile && VITE_PREVIEW_BASE_URL=https://preview.xavier2book.site pnpm --filter @phalanx/web build"
mkdir -p data/web && cp -r apps/web/dist/. data/web/

# 5. 构建并启动 api / worker。compose 定义了启动顺序：postgres 健康 → api（先迁移再监听）→ worker
docker compose build --build-arg NPM_CONFIG_REGISTRY=https://registry.npmmirror.com --build-arg APT_MIRROR=mirrors.tencentyun.com
docker compose up -d
docker compose logs -f api            # 看到 "migrations applied" 与 "Server listening"
docker compose logs worker            # 看到 "[worker] started ... staleRuns=0 ..."

# 6. HTTPS：DNS 生效后 Caddy 自动签证书；想立即重试：docker compose restart caddy
curl -fsS https://app.xavier2book.site/api/health      # {"ok":true}

# 7. 生成首个管理员邀请（用浏览器打开输出的链接注册，首个用户自动成为管理员；邀请 7 天有效）
docker compose exec -T api pnpm --filter @phalanx/api create-invite
#    脚本里调用一定要带 -T：否则 docker exec 会吃掉脚本的 stdin

# 8. 备份（可选 cron）
crontab -e   # 30 3 * * * /srv/code-phalanx/deploy/backup.sh >> /srv/code-phalanx/data/backup.log 2>&1
``n
**日常更新**：

```bash
cd /srv/code-phalanx && git pull
docker compose build --build-arg NPM_CONFIG_REGISTRY=https://registry.npmmirror.com --build-arg APT_MIRROR=mirrors.tencentyun.com && docker compose up -d
# runner/ 有改动时还要重建 pi-runner 镜像（步骤 2）并重跑 smoke（步骤 3）；web 有改动时重做步骤 4
```

## 常用命令

| 命令 | 作用 |
|---|---|
| `pnpm typecheck` | 全仓 `tsc --noEmit` |
| `pnpm db:migrate` | 应用未执行的 SQL 迁移（记录在 `_migrations`） |
| `pnpm --filter @phalanx/db generate` | 改完 `schema.ts` 后用 drizzle-kit 生成新迁移 |
| `pnpm build:runner` | 重建运行镜像 `phalanx/pi-runner:local` |
| `docker compose up -d --build api worker` | 更新 API / worker |
| `pnpm --filter @phalanx/worker test:it` | 真实 pi 二进制（RPC 模式）+ 假 provider 的集成测试：守卫拦截/放行/脱敏、`agent_error` 判定、阈值自动压缩（`compaction` 事件与摘要 usage 累计）、思考增量与工具关键参数（`stream` 场景）、pi 早退快速失败。零 token、不联网、不需要 Docker；需本机装有 pi（默认 `~/.pi/agent/bin/pi`，可用 `PI_BIN` 覆盖） |
| `pnpm --filter @phalanx/worker test:unit` | 纯函数与单一来源断言：加固 flag（TS 与 Python 对 `deploy/hardening.json` 的拼装逐字节一致、只有 pi 允许出网）、DLP 规则（8 条各自命中/替换、不误伤、severity 过滤）、启动清理孤儿盘点（`housekeeping`）、`RunRecorder` 增量合并（`text_delta` / `thinking_delta`）、站点门禁（`site-gate`）、事件归一化（`compaction` 事件与摘要 usage 累计、`thinking_delta`、工具关键参数脱敏与截断） |
| `python3 deploy/smoke_runner.py` | 在服务器上对 `phalanx/pi-runner:local` 冒烟（`RUNNER_IMAGE=` 可换镜像）：加固容器里的模板断网构建、pi RPC + 守卫、provider 失败、markitdown |
| `docker compose build --build-arg NPM_CONFIG_REGISTRY=https://registry.npmmirror.com --build-arg APT_MIRROR=mirrors.tencentyun.com` | 重建 api / worker 镜像（国内走镜像源） |

## 当前完成度

**已实现（2026-12-21 已部署到 43.136.46.101 并联调通过）**

- 数据层：完整 DDL、Drizzle schema、迁移执行器与 CLI。
- API：健康检查、邀请注册（首个用户自动管理员）、项目 CRUD、模型 Key 增删改默认与连通性测试（加密存储、脱敏返回；测试时解密后按协议发一次 `ping` 最小请求并回写 `last_test_*`）、材料上传与删除（multipart 流式落盘、校验类型/大小/数量、算 sha256 后以 `pending` 入队；删除时清理原件与转换结果）、生成任务入队/取消/查询、SSE 事件流（断点续传）、版本列表/切换当前/源码 zip 下载、邀请管理、用户列表与用户禁用/启用、改角色（禁止禁用或降级自己，禁用时清除其会话）、用量统计（按 `?days=` 聚合 tokens / 费用 / 成功率，按用户与北京时间日期分组）。
- Worker：材料转换（markitdown 一次性容器）、队列抢占、工作区准备与模板播种、临时 agent 目录生成（内置供应商 `auth.json`、自定义 `models.json`、`APPEND_SYSTEM.md`、`skills/build-site`）、Pi RPC 客户端（LF 分帧）、事件归一化与用量累计（含思考增量、工具关键参数脱敏截断、上下文压缩事件与摘要调用的 usage）、超时/取消/预算中止、发布前三道检查、构建/门禁失败回灌修复、独立构建校验、版本发布与源码打包。
- 前端：登录/注册（`AuthShell` 品牌区背景图，浅色/暗色主题）/项目列表（搜索、进行中/已归档筛选、创建）/项目详情（材料批量上传、删除与勾选、提示词草稿恢复、发起生成、RunStream 实时过程与历史回放：分步进度、工具动作及其关键参数、可折叠思考过程、Markdown 文本、上下文压缩提示、断线重连与轮询兜底；版本切换、预览与源码下载；编辑名称/目标、归档与恢复）/设置（供应商预设、Key 管理、测试连接）/管理（邀请与成员管理：禁用/启用、改角色；用量统计：总览卡片、按成员、按日期；**生成并发数**（1~8，存 `platform_settings`，改完无需重启）。提示词与材料勾选在提交后**保留**（迭代就是在上一版上改），运行记录支持一键「重试 / 以此为基础再改」；顶栏常驻**活跃任务指示器**（任务由 worker 服务端执行，离开页面不会中断，排队时显示前面还有几个、预计等多久）与**完成通知**（浏览器通知 + 站内 toast，失败带下一步建议）；版本列表支持**「从此版本继续」**（把历史版本源码放回工作区并发布为新版本，不调模型、不花 token，换新对话）。
- 运行镜像：Dockerfile、系统提示词、build-site 技能、预装依赖的站点模板。

**状态（2026-12-21）**：全仓已通过 `pnpm typecheck`，`pnpm-lock.yaml` 已提交；worker 的 RPC 链路（守卫、事件归一化、阈值自动压缩与摘要 usage 累计、早退处理）有假 provider 集成测试覆盖；runner 镜像已在服务器构建并通过 `deploy/smoke_runner.py` 冒烟；整套栈在 43.136.46.101 健康运行（启动顺序竞态、web 构建失败、`useradd` UID 冲突、官方源构建过慢等首部署问题均已修复并联调通过）；真实 worker 流水线已在真栈上跑通（材料经 markitdown 转换、run 落 `agent_error` 而非发布空模板），测试数据已清空。`app.xavier2book.site` 与 `preview.xavier2book.site` 的 A 记录已生效，Caddy 已向 Let's Encrypt 签发证书，`https://app.xavier2book.site/api/health` 返回 200。前端已迭代到登录页品牌区背景图、运行过程 Markdown 渲染与上下文压缩提示。**待办**：真实模型的 happy path 待首次 UI 使用；出站网络白名单；api / worker 镜像约 1.2GB（全量 devDependencies）；会话占用展示与手动压缩 / 重置会话入口（pi RPC 的 `get_session_stats` / `compact` / `new_session` 尚未接入）；自定义模型 `models.json` 未写 `contextWindow`（pi 默认 128000）。
