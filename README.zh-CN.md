<p align="center">
  <img src="docs/assets/logo.svg" alt="Code Phalanx" width="560">
</p>

<p align="center">
  <a href="https://github.com/xavier2code/code-phalanx/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/xavier2code/code-phalanx/ci.yml?branch=main&style=flat-square&logo=githubactions&logoColor=white&label=CI" alt="CI 状态"></a>
  <a href="https://github.com/xavier2code/code-phalanx/stargazers"><img src="https://img.shields.io/github/stars/xavier2code/code-phalanx?style=flat-square&logo=github&color=1961d3&label=stars" alt="GitHub stars"></a>
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A524-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 24">
  <img src="https://img.shields.io/badge/pnpm-10-F69220?style=flat-square&logo=pnpm&logoColor=white" alt="pnpm 10">
  <img src="https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5">
  <img src="https://img.shields.io/badge/PostgreSQL-16-4169E1?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL 16">
  <img src="https://img.shields.io/badge/Docker%20Compose-ready-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Docker Compose">
  <img src="https://img.shields.io/badge/BYOK-bring%20your%20own%20key-1961d3?style=flat-square" alt="BYOK">
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

面向团队的多人协作 Agent 开发平台：成员围绕共享项目持续协作，使用各自的模型 Key、参考材料、提示词模板与可复用技能，通过 [pi-coding-agent](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) 的连续会话构建和迭代交互式 Web 成果。平台保留运行历史与版本，支持成果分享和源码下载，Agent 工作区在隔离容器内运行。

- 模型 Key **完全 BYOK**：平台不内置任何公共 Key，用户在「设置」里配置自己的 Anthropic / OpenAI / Google / DeepSeek / OpenRouter / 智谱 Z.AI / MiniMax / Kimi / Qwen 或自定义 OpenAI 兼容端点（后四家使用 pi 内置的国内 provider 配置）。
  - **每人各自配 Key 是有意的设计，不要改成共享 Key 池或管理员代配**：模型的用量与并发能力由每个人自己的账号额度承担，共用一个 Key 会互相挤占并发、撞供应商限流，费用与责任也说不清。`provider_credentials` 因此严格按 `user_id` 隔离，管理员也无法替成员配置（见 `AGENTS.md` 规则 20）。
- 所有数据库、中间件全部自托管在同一台服务器（Postgres + Caddy + Docker Compose），无外部 SaaS 依赖。
- 认证为邮箱 + 密码，邀请制注册（管理员生成邀请链接），不接公司 SSO。

> 默认英文版见 [README.md](README.md)，本文件为完整中文译本。内部工程文档（`AGENTS.md`、`DESIGN.md`、`docs/backend.md`、`docs/pi-agent/`）目前均为简体中文。

## 文档地图

| 文档 | 读者 | 职责 |
|---|---|---|
| `README.md` / `README.zh-CN.md`（本文件） | 使用者 / 贡献者 | 项目门面：定位、架构、核心设计摘要、本地开发、部署步骤、命令与路线图 |
| `AGENTS.md` | 编码代理、维护者 | 仓库约束：必须遵守的规则（联调踩坑）、常用命令、代码与提交约定 |
| `DESIGN.md` | 前端开发者 | `apps/web` 设计契约：token、组件、页面规则与动效 |
| [docs/backend.md](docs/backend.md) | 后端开发者、排障 | 后端单一事实来源：数据模型与状态机、存储布局、运行生命周期、预览鉴权、API 一览 |
| [docs/architecture.svg](docs/architecture.svg) | 维护者、新成员 | 系统架构图（SVG）：四层结构、运行与发布链路、预览隔离、出站边界 |
| [docs/evolution.md](docs/evolution.md) | 维护者、架构设计者 | 从静态交付到通用代码工作区、单机全栈预览和外部分布式运行环境的演进路线 |
| [docs/feature-backlog.md](docs/feature-backlog.md) | 产品、接手的开发者 | Agent 能力增强的设计记录与验收参考（追问建议、提示词优化、目标驱动执行、Skill 自进化）——全部已于 2026-12-25 实现并上线 |
| [docs/pi-agent/](docs/pi-agent/README.md) | 需要了解 Pi 的开发者 | 第三方依赖 Pi 1.10.0 的中文参考（非本项目代码文档） |
| `runner/resources/*.md` | 生成站点时的运行时注入 | 不属于项目文档：系统提示与默认设计语言；通用交付规则集中在这里，不再使用内置技能 |

服务器的真实地址、ssh 别名、DNS 记录等私有部署实况不写进本仓库，只记录在本机被 `.gitignore` 排除的 `docs/ops.local.md`。

## 架构

![Code Phalanx 系统架构图](docs/architecture.svg)

关键设计（摘要；表结构、状态机、运行生命周期与接口细节以 [docs/backend.md](docs/backend.md) 为准）：

| 关注点 | 方案 |
|---|---|
| 任务队列 | 不用 Redis/MQ，直接 `runs` 表 + `FOR UPDATE SKIP LOCKED`，部分唯一索引保证每项目同时只有一个活跃运行 |
| Pi 沙箱 | Pi 没有内置沙箱，整个 `pi --mode rpc` 跑在一次性容器里（只读根、cap-drop ALL、no-new-privileges、内存/CPU/pids 限额，uid 1000） |
| 凭据安全 | `api_key_enc` 用 AES-256-GCM 加密存库；只在 worker 内存与当次运行的临时 agent 目录出现，`finally` 中立即删除 |
| 进度展示 | worker 把 Pi 原始事件归一化成面向非技术用户的事件流（阶段、工具动作及其脱敏后的关键参数、文字增量、思考过程、上下文压缩），API 用 SSE 回放，支持 `Last-Event-ID`；pi 自动压缩摘要调用的 usage 也计入本次运行用量与预算闸 |
| 产物发布 | 不信任 agent 自报的构建结果：worker 用断网容器重跑 `npm run build`，通过后才拷 `dist/` 到 `previews/` 并生成源码 zip |
| 预览隔离 | 独立子域名 `preview.xavier2book.site` + 严格 CSP；站点模板 `base: "./"` 且不做路径路由，所以能挂在 `/p/<pid>/<runId>/` 下。平台登录 cookie **不共享到预览域**：平台入口签发 5 分钟一次性 grant，预览域 `/access` 换发自己的 2 小时 HttpOnly cookie；静态请求由 Caddy `forward_auth` 校验，文件仍由 Caddy 直出 |
| 对外分享 | `/s/<随机 token>` 链接支持 4~8 位数字密码、1~365 天有效期与撤销。token 存 SHA-256 索引 + AES-GCM 密文（不明文），密码 scrypt 哈希；连续错 5 次锁 10 分钟。撤销/过期在每次 forward_auth 查库，立即生效；只把预览根文档计为一次访问，按北京时间日期聚合，不记 IP / UA。前端可生成二维码、复制链接与查看按天统计 |
| 持续迭代 | 每个用户在项目内拥有独立会话。每个会话有自己的 Pi `agent_session_id`，存放在项目工作区 `.pi-sessions/`；每次提示词创建新 Run，但继续同一个会话。只能从会话派生，点击时固定来源 Session / leaf，worker 只 clone 该 Pi 上下文快照，不回滚源码。上下文过长时 pi 自动压缩历史，`compaction` 事件在运行过程展示（摘要原文不写入事件） |
| 守卫扩展 | worker 用 `pi -e` 加载 `runner/resources/extensions/phalanx-guard.ts`：拦截对 `.pi-run/**`（解密后的 Key）与 `.pi-sessions/**` 的读写、`site/` 与 `/tmp` 之外的写入、`bash` 的联网/下载安装/`git push`；写入内容含密钥形态 → block，工具输出含密钥形态 → 脱敏后回灌；所有动作以 `phalanx.audit` 自定义条目落进会话 JSONL。这是纵深防御的一层；开启下方的出站白名单后才是网络层边界。 |
| 出站白名单（默认关闭） | **默认不限制，Agent 容器可访问任意外网。** 管理员在平台设置开启后，worker 每分钟把白名单解析成 IP，并在 iptables 的 `DOCKER-USER` 链里只放行固定容器网段（Pi `172.18.250.0/24`、技能导入 `172.18.251.0/24`）的 DNS 与目标 IP 的 TCP 443，其余全部拒绝。内置域名覆盖全部模型供应商、GitHub、npm 与 pypi；自定义模型的 `baseUrl` 主机名自动加入。管理员可添加内网主机或网段，但回环、云元数据（169.254.169.254）与链路本地永远拒绝。DNS 解析失败时保留上一次的规则而不是清空。开启期间全部 IPv6 转发被拒绝，避免将来打开 `enable_ipv6` 后静默绕过。平台容器（api / worker / postgres / caddy）不在固定网段内，不受影响。 |
| 入口 DLP | 同一份规则（`dlp-rules.ts`，8 类密钥形态）用在三处：材料经 markitdown 转换后**脱敏再给模型**（原件不动，命中明细存 `materials.dlp_hits`，UI 标注）；提示词含高危密钥 → 400；守卫的写入拦截与输出脱敏 |
| 发布前三道检查 | `agent_settled{aborted:false}` ≠ 成功：最后一条 assistant `stopReason=error` → `failed/agent_error`；没有任何响应 → `no_response`；`site/` 内容指纹（排除 node_modules/dist）未变 → `no_changes`。防止把未改动的模板占位页当成成功版本发布 |
| 构建门禁与失败回灌 | 独立 `npm run build` 后执行 `site-gate.ts`：无外部 URL / 网络请求、无路径路由、中文 lang 与文案、至少一个交互、`base:"./"` 与 build 脚本未被改。构建或门禁失败时把结构化诊断用 `prompt` 回灌同一 pi 会话（`agent_settled` 后 `follow_up` 只排队不开新 run），最多两轮修复（共 3 次尝试），仍失败才落 `build_failed` / `gate_failed`；修复期间状态回到 `running`，超时/预算/取消全程有效 |
| 超时与预算 | 超时、取消、费用、总 token、轮次五道闸，任一触发即 RPC `abort`。自定义端点的 `models.json` 里 cost 为 0，费用闸对它无效，所以 token / 轮次闸是必需的 |
| 启动顺序 | compose：postgres `pg_isready` 健康 → api（CMD 先迁移再监听，`/api/health` 健康即迁移完成）→ worker。worker 等 api 健康后才启动，且启动清理带重试 |
| worker 重启清理 | 启动时把非终态 run 标 `failed/worker_restarted`、卡在 `converting` 的材料标失败、删除所有残留的 `.pi-run/`（含解密 Key）、强删 `phalanx-run-*` 孤儿容器；并盘点没有 DB 行的孤儿产物（previews / run 文件 / 材料 md / 幽灵项目的 workspace）——产物都是先写盘后写库，崩溃会留孤儿；api 写的 uploads 可能正在落盘，留 10 分钟宽限 |
| 个人长期记忆 | 跨项目的个人偏好，**默认关闭且仅支持手动维护**。每条独立作用域：`private` 只在发起者同时是项目 owner 时使用；`shared` 经明确警告和确认后才可用于协作项目。任何成员都不能读取或代管他人的个人记忆；关闭时系统提示明确禁止假设个人偏好。 |
| 项目长期记忆 | 每个项目都有团队共享、可启停的长期记忆。只有手动添加或成员采纳的条目才注入下一次任务系统提示。Agent 通过 `suggest_project_memory` 提交待确认建议，成员可修改后采纳或拒绝；关闭记忆后既不读取，也不允许更新。会话是短期执行上下文，记忆沉淀团队长期规则、决策与经验。 |
| 并发与可选生成限制 | 并发、超时和 Token 设置存在 `platform_settings`。**生成超时与总 Token 上限默认都关闭**，管理员可在平台设置里分别开启。worker 调度前读取，新任务启动时快照规则，修改不影响在途任务；费用与轮次安全闸仍保留。 |
| 后台执行与通知 | 任务由 worker 在服务端执行，**离开页面不会中断**。顶栏常驻「进行中 N」指示器（`GET /api/runs/active`），自己的任务结束时发浏览器通知 + 站内 toast，失败带下一步建议 |
| 迭代体验 | 提示词与材料勾选在提交后**保留**（迭代就是在上一版上改）；运行记录一键「重试 / 以此为基础再改」把 prompt 与材料回填创作区 |
| 模板与生成向导 | 内置客户方案 / 产品介绍 / 数据汇报 / 活动页四类向导，把受众、场景、卖点、页面结构与风格组成中文提示词；`buildGuidedPrompt` 在 `@phalanx/shared` 纯函数同源。项目可保存最多 50 个共享模板，editor+ 维护、viewer 使用，填入创作区后仍可编辑 |
| 会话管理 | 生成结束通过 Pi `get_session_stats` 保存上下文占用、消息数、累计 token / 费用；顶栏显示百分比。手动 `compact` 可附整理重点，`new_session` 开始全新对话并更新当前会话的 Pi Session ID。操作按会话归属走独立 `session_operations` 队列，与生成严格互斥；摘要原文不进统计，整理费用并入管理页用量 |
| 自定义技能 | **不再内置技能**；通用规则只维护在 `APPEND_SYSTEM.md`。平台管理员与项目 editor+ 可上传 `.md` / 文件夹 / `.zip`，也可从公开 GitHub 仓库安装：worker 在一次性加固容器里运行固定 `skills@1.12.2` programmatic API（不在运行时 npx），发现候选后异步安装，记录 URL / commit / 路径 / CLI 版本，并复用上传相同的 `validateSkillUpload` 结构、大小与 DLP 校验。平台技能仅 admin 写，项目技能 editor+ 写，viewer 只读。worker 每轮重建独立的 `/workspace/platform-skills/` 与 `/workspace/skills/`，pi 按平台 → 项目加载 |

数据表、状态机、存储布局、预览鉴权与 API 一览详见 [docs/backend.md](docs/backend.md)。

## 仓库结构

```text
.
├── package.json / pnpm-workspace.yaml / pnpm-lock.yaml / tsconfig.base.json / .env.example / .dockerignore
├── docker-compose.yml                # caddy + postgres + api + worker，含健康检查与启动顺序
├── deploy/
│   ├── Caddyfile                     # app 与 preview 两个站点
│   ├── Dockerfile.api / Dockerfile.worker   # 支持 NPM_CONFIG_REGISTRY / APT_MIRROR build-arg
│   ├── smoke_runner.py               # 构建完镜像后跑：加固容器里验证 pi + 守卫 + 模板构建 + 技能加载 + provider 失败 + markitdown + 断网仓库导入 + 固定 IP 出站前置
│   ├── hardening.json               # 容器加固 flag 与 runner uid/gid 的唯一来源（worker / api / smoke 共读）
│   └── backup.sh                     # pg_dump + storage/previews 打包，14 天保留
├── packages/
│   ├── shared/                       # @phalanx/shared：供应商预设、运行状态与常量、DTO、AES-GCM 工具（node:crypto 只走深路径 /crypto，桶文件被浏览器引用）
│   └── db/                           # @phalanx/db：Drizzle schema、迁移 SQL、迁移执行器
│       └── migrations/              # 0000~0015：截至个人记忆的全部迁移
├── apps/
│   ├── api/                          # @phalanx/api：Fastify 5 + better-auth + zod 4
│   │   ├── src/routes/               # register / projects / credentials / materials / conversations / runs / shares / preview / admin / skills
│   │   ├── src/lib/                  # access（项目角色）/ platform-settings（并发）/ preview-access（预览凭证与分享密码）/ provider-test / storage
│   │   ├── test/smoke.test.ts        # 真实 Postgres 上的 API 冒烟（app.inject → 路由 → SQL）
│   │   └── src/scripts/create-invite.ts
│   ├── worker/                       # @phalanx/worker：队列抢占、事件归一化、容器编排、发布
│   │   ├── src/{index,claim,executor,run-session,session,session-stats,convert,publish,rpc,events,sandbox,workspace,site-gate,housekeeping,hardening,run-limits,file-snapshots,skills,skill-import,skill-import-errors,memory,memory-prompt,egress-*,platform-settings}.ts
│   │   └── test/                    # pi-rpc.it.ts（真实 pi + 假 provider）+ fixtures/fake-provider.ts + 纯函数单测
│   └── web/                          # @phalanx/web：React 19 + Vite 7 + Tailwind v4 + React Query
│       ├── src/pages/{Login,Register,Projects,ProjectDetail,Settings,Admin}.tsx
│       ├── src/components/           # ui/ 设计系统组件、RunStream、ActiveRunsIndicator、ShareDialog、MaterialUploader、SkillUploader、SkillDialog 等
│       └── src/hooks/                # use-active-runs、use-url-state
├── runner/                           # 运行镜像 phalanx/pi-runner:local
│   ├── Dockerfile                    # node:24-slim + pi CLI + markitdown + unzip + 模板依赖；分层，支持镜像源 build-arg
│   ├── resources/                    # APPEND_SYSTEM.md、可选设计参考、守卫扩展与 DLP 规则（无内置技能）
│   └── template/                     # Vite + React 19 + Tailwind v4 + lucide-react + recharts 站点模板
└── docs/
    ├── assets/                       # logo.svg、logo-mark.svg
    ├── backend.md                   # 后端单一事实来源：表、状态机、存储布局、运行生命周期、预览鉴权、API 一览
    └── pi-agent/                    # Pi 1.10.0 中文参考文档（12 章，第三方依赖参考）

AGENTS.md                              # 给编码代理的仓库约束与踩坑规则
DESIGN.md                              # 前端设计契约（颜色 / 字体 / 组件 / 各页面规则），改前端先读它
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
pnpm --filter @phalanx/worker test:unit  # 纯函数与单一来源断言，零依赖
pnpm --filter @phalanx/api test          # 真实 Postgres 上的 API 冒烟（默认连 127.0.0.1:5433/phalanx_test，TEST_DATABASE_URL 可覆盖）

pnpm --filter @phalanx/api create-invite   # 生成首个管理员邀请链接（SELECT users 为空时注册即为 admin）
pnpm dev:api                          # :3000
pnpm dev:worker                       # 轮询转换材料 + 执行 runs（DATA_DIR 指向本机绝对路径）
pnpm dev:web                          # :5173，/api 代理到 :3000
```

本地联调登录时注意：better-auth 校验 `trustedOrigins = APP_BASE_URL`，开发环境把 `.env` 里的 `APP_BASE_URL` 改成 `http://localhost:5173`；`DATA_DIR` 必须是宿主机绝对路径（worker 拉起容器时要挂载它）。

## 部署

> 真实服务器地址、ssh 别名与 DNS 记录只保存在本机 `docs/ops.local.md`（已 gitignore），不写入仓库。

**前提**：一台装有 docker-ce 与 docker compose 的 Linux 服务器（建议 ≥ 2 核 4G，配好 swap 与容器日志轮转），安全组放行 80/443。

**DNS**：两条 A 记录指向服务器公网 IP：主机记录 `app` 与 `preview`。记录生效后 Caddy 自动向 Let's Encrypt 签证书（http-01 / tls-alpn-01）。核对是否生效：

```bash
dig +short app.xavier2book.site        # 应返回服务器公网 IP
dig +short preview.xavier2book.site
```

> 下文以 `xavier2book.site` 为例；换成自己的域名时，同步修改 `deploy/Caddyfile` 的站点地址与 `.env` 里的 `APP_BASE_URL` / `PREVIEW_BASE_URL`。

```bash
# 1. 放置代码：约定目录 /srv/code-phalanx（使 DATA_DIR 与宿主机 ./data 路径一致）
git clone https://github.com/xavier2code/code-phalanx.git /srv/code-phalanx
cd /srv/code-phalanx
cp .env.example .env && vim .env       # 生成密钥：openssl rand -base64 32 / openssl rand -hex 32
#    （服务器到 GitHub 不稳时：本地 git bundle create x.bundle --all → scp → 在服务器 git fetch <bundle> 'refs/heads/*:refs/remotes/origin/*'）

# 2. 构建运行镜像（pi + markitdown + 模板依赖）。国内服务器走内网镜像源约 2 分钟；不传 build-arg 则走官方源（apt 实测 6 分钟以上）
docker build -t phalanx/pi-runner:local \
  --build-arg APT_MIRROR=mirrors.tencentyun.com \
  --build-arg PIP_INDEX_URL=https://mirrors.tencentyun.com/pypi/simple \
  --build-arg NPM_CONFIG_REGISTRY=https://registry.npmmirror.com runner

# 3. 镜像冒烟（推荐）：在与 worker 相同的加固 flag 下验证 7 条路径——模板断网构建、pi RPC + 守卫、`--skill` 技能加载（平台与项目技能）、provider 失败、markitdown、技能仓库导入（固定 CLI + 本地 fixture 断网发现与安装）、出站白名单前置（固定 IP + 完整加固 flag）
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
```

**日常更新**：

```bash
cd /srv/code-phalanx && git fetch origin main && git merge --ff-only origin/main   # 服务器到 GitHub 偶尔很慢，pull 超时就分开跑
docker compose build --build-arg NPM_CONFIG_REGISTRY=https://registry.npmmirror.com --build-arg APT_MIRROR=mirrors.tencentyun.com && docker compose up -d
# runner/ 有改动时还要重建 pi-runner 镜像（步骤 2）并重跑 smoke（步骤 3）；web 有改动时先做步骤 4 的 docker run 构建，等 /api/health 健康后再执行 mkdir -p data/web && cp -r apps/web/dist/. data/web/（避免新页面请求旧接口出现 404）
# api 容器启动时自动跑新迁移，不用手动 db:migrate
# 验证：curl -fsS https://app.xavier2book.site/api/health；新接口未登录应 401（不是 404）
```

## 常用命令

| 命令 | 作用 |
|---|---|
| `pnpm typecheck` | 全仓 `tsc --noEmit` |
| `pnpm db:migrate` | 应用未执行的 SQL 迁移（记录在 `_migrations`） |
| `pnpm --filter @phalanx/db generate` | 改完 `schema.ts` 后用 drizzle-kit 生成新迁移 |
| `pnpm build:runner` | 重建运行镜像 `phalanx/pi-runner:local` |
| `docker compose up -d --build api worker` | 更新 API / worker |
| `pnpm --filter @phalanx/worker test:it` | 真实 pi + 假 provider 的 RPC 集成测试（守卫、`agent_error`、自动/手动压缩、会话统计与重置、流式增量、pi 早退、`--skill` 技能加载）。零 token、不联网、不需要 Docker；需本机装有 pi（默认 `~/.pi/agent/bin/pi`，可用 `PI_BIN` 覆盖） |
| `pnpm --filter @phalanx/worker test:unit` | 纯函数与单一来源断言：加固 flag 双侧逐字节一致、DLP 规则、孤儿产物盘点、`RunRecorder` 合并、站点门禁、事件归一化、会话统计解析、提示词向导、SKILL.md frontmatter 解析、多文件技能包路径校验与 `syncSkills` 整目录同步 |
| `pnpm --filter @phalanx/api test` | 真实 Postgres 上的 API 冒烟：完整迁移后走真实路由与 SQL，含模板 CRUD、单文件与多文件技能包（文件夹 / zip）的上传校验 / 存储 / 权限 / 级联删除、会话操作入队、生成与会话队列互斥、整理费用并入用量 |
| `python3 deploy/smoke_runner.py` | 在服务器上对 `phalanx/pi-runner:local` 冒烟（`RUNNER_IMAGE=` 可换镜像）：加固容器里的模板断网构建、pi RPC + 守卫、`--skill` 技能加载、provider 失败、markitdown、技能仓库导入（固定 CLI + 本地 fixture 断网发现与安装）、出站白名单前置（固定 IP + 完整加固 flag） |
| `docker compose build --build-arg NPM_CONFIG_REGISTRY=https://registry.npmmirror.com --build-arg APT_MIRROR=mirrors.tencentyun.com` | 重建 api / worker 镜像（国内走镜像源） |

## 当前完成度

**已实现（2026-12-23）**

- 数据层：完整 DDL、Drizzle schema、迁移执行器与 CLI；迁移已覆盖到 `0015_personal_memories`（含 workbench、个人资料、仓库技能、项目 / 个人记忆、可选运行限制与出站白名单）。
- API：健康检查、邀请注册（首个用户自动管理员）、项目 CRUD 与成员角色（owner / editor / viewer，服务端 `access.ts` 强制）、模型 Key 增删改默认与连通性测试（加密存储、脱敏返回）、模型在线发现、提示词优化（个人中心按人开关、每日上限、DLP 拦截、原文与结果落库）、目标驱动执行（目标归属于会话、每轮推进 = 同一会话下的新 Run、Agent 自报状态、累计上限 50 次运行 / 24 小时）、Skill 自进化建议（项目级开关、Agent 提交技能建议、30 天未采纳自动过期、采纳后新会话起草）、材料上传与删除（校验类型/大小/数量、sha256、入队转换）、**项目自定义技能上传 / 列表 / 查看 / 编辑 / 删除**（支持单个 `.md`、`.zip` 技能包或文件夹 multipart `files` + `paths`；共用 `normalizeSkillBundle` 校验路径与目录结构，防 zip-slip / 符号链接 / 隐藏文件 / 可执行扩展名 / 重复文件，卡文件数与大小上限；SKILL.md 解析校验、保留名与 DLP 拦截（附带文本文件同样过 DLP）；同事务写入 `project_skills` + `project_skill_files`；列表与写响应带 `fileCount`；单条详情返回完整正文与附带文件清单；在线编辑 SKILL.md 复用上传校验与重名检查；删除级联清理附带文件）、**平台级技能**（无内置技能；所有成员可查看全局技能，管理员上传 / 仓库安装 / 编辑 / 删除，最多 20 个）、生成任务入队/取消/查询、跨项目活跃任务（`/runs/active`，带排队位置与 ETA）、SSE 事件流（断点续传）、按用户隔离的会话（列表 / 新建 / 重命名 / 软删除）、从 Conversation 当前上下文派生会话（`POST /conversations/:conversationId/derive`，固定 Session / Entry 快照，只 clone Pi 上下文）、Run 详情、当前工作区 `source.zip` 下载、**分享链接**（随机 token、数字密码、有效期、撤销、按天访问统计）、预览换证与 forward_auth、**项目提示词模板与生成向导**、**会话统计与手动整理 / 重置**、平台并发设置（管理员改、任意登录用户读）、**项目与个人记忆 API**、**个人资料与活跃用量**（`GET/PATCH /api/settings/profile`：昵称 1~40 字、简介 ≤ 200 字，返回按北京时间统计的近一年 Token 构成与估算费用、逐日序列 `daily`（365 天补零）、日峰值、连续活跃、累计活跃；`POST/DELETE /api/settings/avatar` 与 `GET /api/users/:id/avatar`：头像 ≤ 1MB，仅按文件头识别 PNG / JPEG / WebP，拒绝 SVG 与伪造类型，版本号防缓存）、邀请管理、用户管理与用量统计、服务器资源监控（仅管理员，实时采集宿主机 CPU / 内存 / 磁盘 / 负载 / 运行时间，不落库）。
- Worker：材料转换（markitdown 一次性容器 + DLP 脱敏）、队列抢占、工作区准备与模板播种、临时 agent 目录、**项目与平台技能同步**（`syncSkills` / `syncPlatformSkills` 分别重建独立目录树并再次校验附带路径；pi 按平台 → 项目顺序经 `--skill` 加载，同名先加载者生效）、**仓库技能导入**（`skill_imports` 队列、公开 GitHub 发现 / 选择 / 安装、固定 CLI、来源元数据、重启清理）、Pi RPC 客户端（LF 分帧）、事件归一化与用量累计（思考增量、工具关键参数脱敏截断、上下文压缩）、超时/取消/预算中止、发布前三道检查、构建/门禁失败回灌修复、追问建议落库（`suggest_follow_ups`，DLP 过滤、最后一次成功调用为准）、独立构建校验、版本发布与源码打包、**restore 运行**（重放历史版本源码并发布为新版本，失败回滚工作区，换新会话）、**会话与记忆管理**（生成后采集统计，手动 compact / new_session 与生成互斥；已确认项目记忆与按作用域过滤的个人记忆注入）、**可调并发**（调度前读 `platform_settings`）、启动清理（stale run / 材料 / agent 目录 / 容器 / 孤儿产物）。
- 前端：登录/注册（全屏 hero `AuthShell`）、项目工作台（搜索、筛选、创建、默认项目图标、含所有者的参与人数、角色 Badge）、项目详情（材料批量上传与勾选、**头部「项目技能 / 项目记忆」弹窗（文件 / 文件夹 / zip / 公开 GitHub 安装、编辑删除；手动记忆与 Agent 建议）**、按需加载的 Prism 代码语法高亮与行号预览，提示词草稿、发起生成、RunStream 实时过程与历史回放、**追问建议**（成功 Run 的最终回复下显示 Agent 提交的下一步建议；点击填入创作区或在新会话中继续，不自动发起）、会话列表（搜索 / 新建 / 重命名 / 软删除 / 多次派生定位）、预览与文件面板互斥切换与分类文件页签、当前工作区源码下载、**分享弹窗（密码/有效期/二维码/撤销/按天统计）**、**模板与向导**、**会话上下文与整理/重置**、编辑/归档/成员管理）、顶栏活跃任务指示器、完成通知与头像个人中心入口、个人中心（`/account`，「个人资料 / 模型与 Key / 个人记忆」分区：头像上传 / 移除、昵称与个人简介，四张活跃与用量指标卡与每日 Token 热力图（默认近 3 个月、可切近一年，按当前范围自适应 4 档色阶，悬停 / 点按 / 键盘查看详情）；模型与 Key 含供应商预设、两步添加 Key（供应商与 Key → 在线发现模型 → 选择并保存）、测试连接）、技能（`/skills`，成员查看全局技能，管理员上传 / 编辑 / 删除）、管理二级导航（`/admin/members` 成员与邀请、`/admin/monitoring` 用量与服务器资源、`/admin/settings` 并发、可选运行限制与出站白名单）。提示词与材料提交后保留；运行记录一键「重试 / 以此为基础再改」。
- 运行镜像：Dockerfile（pi + markitdown + unzip + 模板依赖）、精简系统提示与可选设计参考（无内置技能或强制配色主题）、守卫扩展与 DLP 规则。
- 工程：CI 四个验证 job（typecheck + web 打包 / worker RPC 集成 + 单测 / API 冒烟（postgres:16 service）/ runner 镜像构建 + 8 场景冒烟），全部通过后 main 自动部署生产；验证 job 零 secrets，`PI_OFFLINE=1` 禁止自动联网；`deploy/hardening.json` 是加固 flag 唯一来源，TS 与 Python 拼装结果逐字节一致有单测守着。

**状态（2026-12-25）**：`pnpm typecheck` 全绿；API 测试 28/28、worker 单测（含追问建议与技能导入错误归一化）、pi RPC 集成测试（含手动 compact / new_session、`--skill` 技能加载、`suggest_follow_ups` 工具）、runner 冒烟（7 条路径）与 Caddyfile 校验均在 CI 通过。、worker 单测 60 条、pi RPC 集成测试（含手动 compact / new_session 与 `--skill` 技能加载）与 runner 8 场景冒烟、Caddyfile 校验在 CI 执行；其中自定义技能相关改动已在本地通过 typecheck、worker 单测、pi RPC 集成测试与 API 冒烟（未在本机跑 Docker 版 runner 冒烟）。服务器资源监控已通过 typecheck、API 测试与本地浏览器 UI 验证（5 秒自动刷新、立即刷新、暗色模式、窄屏）。项目技能查看与在线编辑已通过 typecheck、web 构建、API 冒烟与本地浏览器 UI 验证（头部技能弹窗、编辑保存后列表与详情同步、只读成员只读查看）。多文件技能包（文件夹 / `.zip` 上传、`project_skill_files` 存储、弹窗附带文件清单、`fileCount` 徽标、编辑 SKILL.md 保留附带文件、级联删除）已通过 typecheck、web 构建、worker 单测、pi RPC 集成测试、API 冒烟与本地浏览器 UI 验证。平台级技能（前台页面、管理员管理接口、worker 同步与无内置技能的平台 → 项目优先级）已通过 typecheck、API 冒烟、worker 单测与真实 pi 技能加载测试。真实模型的生成 → 迭代链路已通过 UI 验收；会话派生（Pi 上下文 clone）已通过真实 Pi RPC 集成测试与浏览器核心交互验证；个人记忆（作用域过滤、本人隔离与共享项目隐私）已通过 typecheck、web build、API 冒烟和 worker 单测。项目卡片默认图标与参与人数已通过 API / web typecheck、web build，以及桌面明暗主题和 390px 移动端 Playwright 检查，无横向溢出或页面错误。个人资料、头像与近一年活跃用量统计已通过 typecheck、web 构建、API 冒烟（含格式 / 大小限制与统计隔离）与本地浏览器 UI 验证；线上 `https://app.xavier2book.site/api/health` 返回 200。

**待办（按优先级）**：

1. 按用户配额：目前只有全局费用与轮次安全闸；超时与 Token 上限为管理员按需开启，默认关闭。
2. 材料类型扩到 pptx / xlsx / 图片（白名单硬编码在 `packages/shared/src/runs.ts`，markitdown 本身支持）；材料解析结果（DLP 脱敏后的 Markdown）预览。
3. 按用户配额（只有全局 `RUN_MAX_*`）；api / worker 镜像约 1.2GB 可拆 multi-stage；自定义模型 `models.json` 未写 `contextWindow`（pi 默认 128000）。
4. 多 worker 租约心跳、SSE 换 `LISTEN/NOTIFY`、用量统计加索引——数据量大了再说。
