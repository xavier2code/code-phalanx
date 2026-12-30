# AGENTS.md

给在本仓库里干活的编码代理（包括 pi 自己——pi 会自动读取本文件）。面向人的完整说明见 `README.md`，前端设计契约见 `DESIGN.md`，后端数据模型 / 运行生命周期 / API 见 `docs/backend.md`，Pi 1.10.0 机制参考见 `docs/pi-agent/`。各文档的职责边界见 `README.md` 的「文档地图」。

## 这是什么

多人协作的 Agent 开发平台：团队围绕共享项目持续协作，使用材料、提示词模板、可复用技能与 `pi-coding-agent`（1.10.0）连续会话构建和迭代 Web 应用、内部工具与交互原型。pnpm monorepo，TypeScript，全部跑在 Docker Compose 里（Caddy + Postgres + api + worker）。

- `apps/api` Fastify 5 + better-auth + Drizzle：所有 HTTP 接口与 SSE
- `apps/worker` 队列抢占、工作区准备、拉起 pi 容器、RPC 客户端、事件归一化、发布
- `apps/web` React 19 + Vite 7 + Tailwind v4
- `packages/shared` 浏览器与 Node 共用；`packages/db` Drizzle schema + 原生 SQL 迁移
- `runner/` 运行镜像 `phalanx/pi-runner:local`：pi + markitdown + 站点模板 + 守卫扩展
- `deploy/` compose 用的 Dockerfile、Caddyfile、冒烟脚本、备份

## 常用命令

```bash
pnpm install                                   # 已有 pnpm-lock.yaml，--frozen-lockfile 可过
pnpm typecheck                                 # 全仓 tsc --noEmit；提交前必须绿
pnpm lint                                      # Biome 正确性与可达性检查；CI 同跑
pnpm format                                    # Biome 格式化（单独提交，不与功能改动混在一起）
pnpm --filter @phalanx/worker test:it          # 真实 pi + 假 provider 的 RPC 集成测试；零 token，需本机装有 pi
python3 deploy/smoke_runner.py                 # 服务器上：在加固容器里验证 runner 镜像（需 Docker 与已构建的镜像）
pnpm build:runner                              # 重建 runner 镜像（国内加镜像源 build-arg，见 README「部署」）
```

集成测试不联网、不调真实模型：`apps/worker/test/fixtures/fake-provider.ts` 用 `registerProvider + streamSimple` 按脚本返回带工具调用的消息。场景拆在 `apps/worker/test/it-*.ts`，共享启动 / 断言在 `it-harness.ts`，`pi-rpc.it.ts` 保持原执行顺序；新增 worker 行为时，先在这里加场景再改代码。API 冒烟按业务域拆在 `apps/api/test/*.test.ts`，共享 `harness.ts`；默认串行，避免共享 Postgres 的竞态。

**CI 已自动化这些检查**（`.github/workflows/ci.yml`，push / PR 触发，零 secrets）：typecheck + web 打包、worker RPC 集成测试与单测、真实 Postgres 的 API 冒烟、runner 镜像构建 + 加固容器冒烟、Caddyfile 校验。改 `runner/`、守卫扩展或 Caddyfile 后不必手动找 Docker 验证，看 CI 即可；但 `docker compose` 栈本身的联调仍要在服务器上做。

## 不可违反的规则

这些都是联调中真实踩过的，每条都有对应的提交。

1. **`@phalanx/shared` 的桶文件被浏览器引用**。任何依赖 `node:crypto` / Node API 的东西不能从 `packages/shared/src/index.ts` re-export，否则 `vite build` 失败。Node 端走深路径 `@phalanx/shared/crypto` 或 `@phalanx/shared/skill-validation`。
2. **`agent_settled{aborted:false}` 不等于成功**。provider 失败、模型只回文字、被守卫全部拦掉，都会正常 settle。发布前必须过三道检查：最后一条 assistant 的 `stopReason`、是否有响应、`site/` 内容指纹是否变化（`executor.ts`）。不要为了"提高成功率"绕过它们。
3. **pi 早退是常态路径**。`PiRpc` 监听了 `stdin` 的 `error` 与 `stdout` 的 `end`，并在流关闭时拒绝所有 pending 命令、resolve `closed`。调用方必须让 `agent_settled` 与 `rpc.closed` 竞速，不能只等 settled。不要在没有 error 监听的情况下向 `child.stdin` 写数据——会以未捕获异常拖垮整个 worker。
4. **RPC 分帧只按 `\n`**，不要用 `readline`（它把 U+2028/U+2029 也当行边界）。命令带 `id`，按 `id` 关联响应；`prompt` 的 response 只代表受理。
5. **守卫扩展（`runner/resources/extensions/phalanx-guard.ts`）在容器里由 pi 的 jiti 运行时编译**，不在 `tsc` 范围内。只能 import `@earendil-works/pi-coding-agent`（类型）、`@earendil-works/pi-ai`、Node 内置模块和 `/opt/pi-resources` 下的同级文件（import 要带 `.ts` 后缀）；没有 `node_modules`。它只做纵深防御，不假设自己是安全边界（出站白名单仍是 TODO）。拦截与脱敏必须 `pi.appendEntry("phalanx.audit", …)` 留痕；无 UI 时一律 fail closed。
6. **解密后的模型 Key 只存在于 `.pi-run/agent/`**。它必须在本轮 `finally` 删除、worker 启动时兜底清理；守卫拦截对该目录的一切读写；不要把它写进日志、事件、审计条目或错误信息。
7. **自定义端点的 `cost` 为 0**，费用熔断对它无效。轮次闸始终保留；Token 闸由管理员在平台设置开启，默认关闭，不能再用 env 假设它必然存在。
8. **compose 启动顺序是契约**：postgres 健康 → api（CMD 先迁移再监听，`/api/health` 健康即迁移完成）→ worker。worker 依赖迁移先完成，不要改回 `depends_on: [postgres]`。
9. **`.dockerignore` 必须排除 `data/` 与 `.env`**：api / worker 的 Dockerfile 都是 `COPY . .`，而 `data/` 是 Postgres 卷和用户上传。
10. **脚本里调用 `docker compose exec` 必须带 `-T`**，否则它会吃掉脚本的 stdin（`bash -s` 的剩余内容会被吞掉，表现为脚本"中途静默结束"）。
11. **`runner/` 下任何改动都要重建 `phalanx/pi-runner:local` 并重跑 `deploy/smoke_runner.py`**；api / worker 的改动要 `docker compose build` 后 `up -d`；web 的改动要重新构建并拷到 `data/web/`。
12. **构建走镜像源**：Dockerfile 都支持 `APT_MIRROR` / `PIP_INDEX_URL` / `NPM_CONFIG_REGISTRY` build-arg，国内云服务器上用内网源；不传则官方源（apt 实测 6 分钟以上）。runner Dockerfile 已分层，不要把 apt / pip / npm 合并回一个 RUN。
13. **基础镜像 `node:24-bookworm-slim` 自带 uid 1000 的 `node` 用户**，直接复用，不要 `useradd`。worker 的 `RUNNER_UID` 必须与之同步。
14. **新错误码不加 CHECK**：`runs.error_code` 是自由文本，前端直接显示 `errorMessage`；新增错误码只需在 `executor.ts` 里带上可读的中文 `errorMessage`。
15. **容器加固 flag 与 runner uid/gid 只在 `deploy/hardening.json` 改**。`sandbox.ts` / `convert.ts` 经 `hardening.ts` 读它，`smoke_runner.py` 也读它；不要在任何一侧再硬编码。`test:unit` 守着两侧拼装结果逐字节一致，以及"只有 pi / skillImport / dependencyInstall 容器允许出网，且 dependencyInstall 始终只允许 ChangeSet 绑定的受信仓库与显式内网 CIDR"。
16. **DLP 规则只在 `runner/resources/extensions/dlp-rules.ts` 改**（纯 RegExp，不 import 任何 Node/浏览器 API）。守卫（写入拦截 / 工具输出脱敏）、worker（markitdown 材料脱敏后落盘，命中存 `materials.dlp_hits`）、api（提示词含高危密钥 → 400）三处共用这一份；worker / api 通过相对路径 import 它。`test:unit` 里的 `dlp.test.ts` 守住语义。
17. **产物是"先写盘、后写库"**（发布 / 转换 / 上传都是）。中途崩溃会留下没有 DB 行的孤儿文件，只在 worker **启动时**盘点删除（`housekeeping.ts`，纯函数 `planOrphanArtifacts` 有单测）。`storage/uploads/` 是 api 写的，正可能有上传在落盘，必须保留 10 分钟宽限期；不要把它改成运行时的周期清理——会和正在进行的发布竞争。运行历史保留策略单独在 `run-retention.ts` 每日批处理，不要与孤儿清理混用。纯函数模块不要顶层 import `./db` / `./paths`（加载时就解析 `process.env`，单测会炸）。
18. **发布门禁在 `site-gate.ts`，构建/门禁失败必须走回灌而不是直接发布**。`evaluateSiteFiles` 是纯函数（有单测）；`publishVersion` 独立 build 后调用 `assertSiteGate`。executor 对 `build_failed` / `gate_failed` 用 **`prompt`** 回灌同一会话（不要用 `follow_up`：`agent_settled` 后它只排队、不开新 run，实测会卡死），最多两轮修复（共 3 次尝试）；修复期间 run 状态回到 `running`，超时/预算/取消计时器全程有效。不要为了提高成功率而放宽门禁或跳过回灌后的独立构建。
19. **生成站点的可选设计风格放在 `runner/resources/design-language.md`，不要写进本文件，也不得在 `APPEND_SYSTEM.md` 里设成强制默认**。本文件约束平台开发；`APPEND_SYSTEM.md` 只注入目录、交付验收与通用设计质量契约。固定配色 / 字体 / 页面结构属于可选任务风格，未明确选择时不得注入。改设计资源或 `APPEND_SYSTEM.md` 后必须重建 runner 镜像并重跑冒烟。
20. **模型 Key 是每人各自的 BYOK，这是有意的产品决策，不要改成共享 Key**。`provider_credentials` 严格按 `user_id` 隔离（`routes/credentials.ts` 每一处查询都带 `userId`），管理员也不能替成员配置或代管 Key。理由：每个人用自己的 API Key，模型的**用量与并发能力由各自的账号额度承担**——共用一个 Key 会互相挤占并发、撞供应商限流，费用与责任也说不清。任何「组织级 Key 池」「管理员给成员分配 Key」「平台内置公共 Key」的改动都要先和用户确认，不要当作待办顺手做掉。
21. **会话按用户隔离，派生只复制 Pi 上下文，不做源码回滚**。`project_conversations` 同时按 `project_id + user_id + deleted_at` 过滤；每次提示词在选中会话下新建 Run，并复用该会话的 Pi Session。只能从 Conversation 派生，API 在点击时固定来源 `agentSessionId + currentEntryId`；派生会话首次运行由 worker 在该固定 Session / Entry 快照上执行 `navigateTree + clone`，写回新 session ID 与 leaf，不再从 Run 派生；API 不直接读写 JSONL。所有会话共享项目当前工作区，切换、派生、软删除都不恢复历史源码。项目只通过 `current_preview_run_id` 维护当前预览，不重新引入版本树或 restore 路径。
22. **`WORKER_CONCURRENCY` 与生成限制的真实值在 `platform_settings`，`.env` 只是初始默认**。worker 在 `index.ts` 读取并缓存运行时设置，新 run 启动时快照；超时与 Token 开关默认 false，不能给它们再加一个隐式 env 强制闸。设置入口只有平台设置页（`PATCH /api/admin/settings`）。
23. **平台登录 cookie 绝不能共享到预览域**。生成页面是不可信代码；better-auth cookie 不要配父域 Domain。平台预览走 `/api/.../preview` 签 5 分钟 grant，预览域 `/access` 直接由 API 响应并种独立的 `phalanx_preview` cookie；不要指望 forward_auth 把子请求的 Set-Cookie 转给浏览器。`/s/<token>` 同理种 `phalanx_share`。静态文件仍由 Caddy 直出，`/p/` 必须过 forward_auth，撤销/过期必须每次查库。访问统计只算版本根文档，不能把每个 JS/CSS 请求计成一次访问。
24. **手动 compact / reset 只能经 `session_operations` 队列在 worker 里执行**，API 不能直接碰工作区或会话 JSONL。与 runs 的互斥按 `claim.ts`：操作等待所有活跃 run；run 只排除 running 操作，不能被 queued 操作卡死。不要在两侧都排除 queued，否则会死锁。统计与操作 result 不存摘要原文；reset 后必须用 `get_session_stats` 返回的新 ID 更新项目。
25. **提示词向导是纯函数并放 `@phalanx/shared/prompt-wizard`**，前端预览和最终填入共用 `buildGuidedPrompt`，不要在组件里另拼一套。项目自定义模板走 `prompt_templates`，内置模板不写库；模板只是填入创作区，不得自动发起生成。
26. **技能只走 `--skill` 整目录加载，不要把 SKILL.md 拷进 `.pi-run/agent/`**。通用生成与验收规则只在 `APPEND_SYSTEM.md`，不再内置 `build-site` skill；`build-site` 是允许上传的普通名称。平台与项目技能的 frontmatter / 多文件路径校验只在 `@phalanx/shared/skills`，上传复用同一管线；worker 每轮分别重建 `/workspace/platform-skills` 与 `/workspace/skills`。`executor.ts`、`session.ts` 的参数顺序固定为平台 → 项目，重名先加载者胜；目录必须在受保护的 `.pi-run/` 外且不在可写的 `site/` 内。探测技能时系统消息的 `sections.skills` 与 content 要一起看。
27. **仓库技能导入只能经 `skill_imports` 队列在 worker 的一次性容器中执行**，不得在 API / 宿主机直接 npx。CLI 固定 `skills@1.12.2` 并用 programmatic API；第一版只接受公开 GitHub，禁止 SSH / 本地路径 / 凭据 URL。CLI 输出只是候选与临时文件，写库前必须调用 Fastify 无关的 `skill-validation.ts` 完整校验，保存 commit / source path / CLI 版本并清理临时目录。普通新增出网用途只能加 `skillImport`；依赖安装是独立的 `dependencyInstall` 用途，只能经平台依赖 MCP 工具、系统 URL 白名单 / 一次性授权、ChangeSet 审批和最小出站网络执行，不要给其他断网容器开口。导入容器经 `GIT_CONFIG_*` 环境变量强制 git 走 HTTP/1.1，并按 `skill-import-errors.ts` 对瞬态网络错误重跑（最多 3 次，单次 150 秒）——国内到 GitHub 的 HTTP/2 克隆会报 framing 错误、链路会中途卡死；不要改回 HTTP/2 或去掉重试，也不要把整条 docker 命令行原样抛给前端。
28. **正式项目记忆与 Agent 建议必须分离**。只有 `project_memories` 能经 `memory-prompt.ts` 注入后续系统提示；`project_memory_suggestions` 永远 pending 到成员采纳。Agent 只能用 `suggest_project_memory` 工具提交建议，worker 必须防重放、DLP 与开关检查；关闭 `memory_enabled` 时既不读取也不更新。纯提示函数不得顶层 import DB / env。追问建议（`suggest_follow_ups`）同此模式：守卫与 worker 共用 `follow-up-rules.ts` 做形状校验（先丢弃含密钥条目再截断到 3 条），worker 只在工具执行成功时整组替换落库（回灌重做后以最终回复为准），API 只对 `succeeded` 的 Run 返回，前端 chips 只填入创作区、不自动发起。Skill 自进化建议（`suggest_skill`）同此模式：只做项目级，开关 `projects.skill_evolution_enabled` 默认关，30 天未采纳自动过期；采纳后由前端新建会话起草，起草完成后走现有技能上传接口入库（同一套 `validateSkillUpload` 校验），Agent 不能直接写技能目录。目标驱动执行（`goals` + `runs.goal_id`）：目标归属于会话，每轮推进 = 同一会话下的新 Run；Agent 通过 `report_goal_status` 自报状态；「不限」只去掉目标级轮数上限，每个 Run 的费用 / Token / 轮次闸照旧生效；目标级累计上限 50 次运行 / 24 小时是唯一安全网。依赖申请（`mcp__phalanx_dependencies__request_download`）只走系统级 URL 白名单 / 一次性候选授权 / ChangeSet 人工决策与独立安装容器，不能因目标自动推进而绕过审批；不存在项目级仓库白名单。同步 MCP 必须在原工具调用上等待依赖流程结束，审批等待不得释放 Pi、另起会话或先用 `rpc.prompt` 回灌；只有旧 `execution_mode=legacy` 申请允许异步恢复。
29. **出站白名单默认关闭，开启后靠固定容器 IP 隔离**。规则只匹配 `172.18.250.0/24`（Pi）与 `172.18.251.0/24`（技能导入），所以这两个容器必须经 `egress-ip.ts` 拿固定 IP；Worker 必须运行在 host 网络并具备 `NET_ADMIN`，镜像内置 `iptables`（含 legacy/nft 两个后端），按 legacy 优先探测拥有宿主机 `DOCKER-USER` 链的后端并统一使用，compose 通过 `127.0.0.1:15432` 发布 Postgres 供 Worker 连接，否则规则会写入错误的网络命名空间或报 `spawn iptables ENOENT`；依赖安装另用 `172.18.252.0/24` 与独立 `PHALANX_DEP_INSTALL` 链，始终只允许 ChangeSet 命中的系统级 URL 白名单规则、artifact hosts 与显式私有 CIDR，不受全局开关关闭影响。不要改回默认 IP 分配，否则白名单对它们无效。纯逻辑只在 `@phalanx/shared/egress`（无 Node API，浏览器也用）；`egress-rules.ts` 只做 DNS 解析。解析失败保持现有规则，不要改成清空。回环 / 云元数据 / 链路本地永远拒绝，即使管理员显式填写。识别不到宿主 DNS 时拒绝启用。IPv6 转发在开启期间全拒，扩展 v6 支持前不要放宽。
30. **个人记忆默认关闭、仅本人手动维护，shared 暴露必须显式确认**。`loadPersonalMemoryState` 的 SQL 必须保留「owner 项目可读 private + shared，协作项目只读 shared」；不要按项目成员身份放开 private。`personalMemoryPrompt` 要禁止把偏好外泄到产物 / 项目建议。API 先 `ownMemory` 再查开关，不能通过错误码泄露他人 ID；管理员也没有代管入口。
31. **系统提示词按 base + runtime profile + 任务 / 设计 + 记忆组合，不得重新堆成单一巨型文件**。base 只放跨项目类型的安全、真实性、验证与审批契约，禁止固定配色和 static / fullstack / distributed 专属规则；项目类型规则互相隔离，视觉风格独立注入。组合逻辑必须是纯函数并有 profile 隔离测试；密钥与生产凭据不得进入组合结果。详见 `docs/evolution.md` 7.5。

## 代码约定

- 提交：conventional commits，中文标题（`feat:` / `fix:` / `test:` / `docs:` / `build:` / `chore:`），正文写"为什么"和"怎么验证的"。
- 规范工具链是 Biome（`biome.json`）：`pnpm lint` 必须与 typecheck 一起通过；`pnpm format` 只做格式化并单独提交。CI 暂不做全库格式检查，避免把历史样式差异变成阻塞项。
- 页面组件只负责查询、路由状态与布局组装；业务面板 / 弹窗与 mutation 放 `components/` 或 `hooks/`，不要把成员、邀请、Key、会话操作继续堆回 `Admin.tsx` / `Settings.tsx` / `ProjectDetail.tsx`。
- 数据表按领域拆在 `packages/db/src/schema/*.ts`，`schema.ts` 只负责 re-export；前端与 shared 的领域类型同理（`lib/types.ts` / `packages/shared/src/types.ts` 保持入口不变）。技能校验走 Node 专用 `@phalanx/shared/skill-validation`，不要重新 import API 内部路径。
- 面向用户的文案一律简体中文；`run_events` 是给非技术用户看的，工具动作要翻译成人话（`events.ts` 的 `TOOL_LABELS`）。
- 不引入 Redis / MQ / 外部 SaaS：队列就是 `runs` 表 + `FOR UPDATE SKIP LOCKED`，并发靠部分唯一索引兜底。
- 不要信任 agent 自报的构建结果：发布前由 worker 在断网容器里重跑 `npm run build`。
- 新增 SQL 迁移：编号 = `packages/db/migrations` 现有最大编号 + 1（当前从 **0032** 起），文件名一旦上线不得改名（运行器按文件名在 `_migrations` 判重，改名会被当成新迁移重跑）。开分支前先 pull，合并时撞号就改编号；CI 会拒绝 0016 起的重复前缀（0002 / 0014 / 0015 各两份是历史遗留，豁免）。
- 密钥、Token、服务器口令、服务器公网 IP、ssh 别名不进代码、文档、提交信息和对话；需要时走环境变量、服务器上的 `.env` 或本机 `docs/ops.local.md`（已 gitignore）。

## 部署速查

服务器地址、ssh 别名等私有信息只记录在本机 `docs/ops.local.md`（已 gitignore）——**不要写进仓库里的任何文档、代码或提交信息**；代码在 `/srv/code-phalanx`，`origin` 指向 GitHub。日常更新：`git fetch origin main && git merge --ff-only origin/main`（服务器到 GitHub 偶尔很慢，`git pull` 会超时，分开跑更稳）→ `docker compose build --build-arg NPM_CONFIG_REGISTRY=https://registry.npmmirror.com --build-arg APT_MIRROR=mirrors.tencentyun.com && docker compose up -d`。`runner/` 有改动必须先重建 `phalanx/pi-runner:local`（见 README「部署」步骤 2）并重跑 `smoke_runner.py`；`web` 有改动要重新构建并拷到 `data/web/`；`deploy/Caddyfile` 有改动要 `docker compose restart caddy`。api 容器启动时自动跑新迁移。部署后验证：`/api/health` 返回 200，新接口未登录返回 401 而非 404。完整步骤见 `README.md`「部署」。
