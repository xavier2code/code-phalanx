# AGENTS.md

给在本仓库里干活的编码代理（包括 pi 自己——pi 会自动读取本文件）。面向人的完整说明见 `README.md`，前端设计契约见 `DESIGN.md`，后端数据模型 / 运行生命周期 / API 见 `docs/backend.md`，Pi 1.10.0 机制参考见 `docs/pi-agent/`。各文档的职责边界见 `README.md` 的「文档地图」。

## 这是什么

云端演示站生成平台：用户上传材料 + 写提示词，`pi-coding-agent`（1.10.0）在隔离容器里生成 Vite + React 静态站。pnpm monorepo，TypeScript，全部跑在 Docker Compose 里（Caddy + Postgres + api + worker）。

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
pnpm --filter @phalanx/worker test:it          # 真实 pi + 假 provider 的 RPC 集成测试；零 token，需本机装有 pi
python3 deploy/smoke_runner.py                 # 服务器上：在加固容器里验证 runner 镜像（需 Docker 与已构建的镜像）
pnpm build:runner                              # 重建 runner 镜像（国内加镜像源 build-arg，见 README「部署」）
```

集成测试不联网、不调真实模型：`apps/worker/test/fixtures/fake-provider.ts` 用 `registerProvider + streamSimple` 按脚本返回带工具调用的消息。新增 worker 行为时，先在这里加场景再改代码。

**CI 已自动化这些检查**（`.github/workflows/ci.yml`，push / PR 触发，零 secrets）：typecheck + web 打包、worker RPC 集成测试与单测、真实 Postgres 的 API 冒烟、runner 镜像构建 + 加固容器冒烟、Caddyfile 校验。改 `runner/`、守卫扩展或 Caddyfile 后不必手动找 Docker 验证，看 CI 即可；但 `docker compose` 栈本身的联调仍要在服务器上做。

## 不可违反的规则

这些都是联调中真实踩过的，每条都有对应的提交。

1. **`@phalanx/shared` 的桶文件被浏览器引用**。任何依赖 `node:crypto` / Node API 的东西不能从 `packages/shared/src/index.ts` re-export，否则 `vite build` 失败。Node 端走深路径 `@phalanx/shared/crypto`。
2. **`agent_settled{aborted:false}` 不等于成功**。provider 失败、模型只回文字、被守卫全部拦掉，都会正常 settle。发布前必须过三道检查：最后一条 assistant 的 `stopReason`、是否有响应、`site/` 内容指纹是否变化（`executor.ts`）。不要为了"提高成功率"绕过它们。
3. **pi 早退是常态路径**。`PiRpc` 监听了 `stdin` 的 `error` 与 `stdout` 的 `end`，并在流关闭时拒绝所有 pending 命令、resolve `closed`。调用方必须让 `agent_settled` 与 `rpc.closed` 竞速，不能只等 settled。不要在没有 error 监听的情况下向 `child.stdin` 写数据——会以未捕获异常拖垮整个 worker。
4. **RPC 分帧只按 `\n`**，不要用 `readline`（它把 U+2028/U+2029 也当行边界）。命令带 `id`，按 `id` 关联响应；`prompt` 的 response 只代表受理。
5. **守卫扩展（`runner/resources/extensions/phalanx-guard.ts`）在容器里由 pi 的 jiti 运行时编译**，不在 `tsc` 范围内。只能 import `@earendil-works/pi-coding-agent`（类型）、`@earendil-works/pi-ai`、Node 内置模块和 `/opt/pi-resources` 下的同级文件（import 要带 `.ts` 后缀）；没有 `node_modules`。它只做纵深防御，不假设自己是安全边界（出站白名单仍是 TODO）。拦截与脱敏必须 `pi.appendEntry("phalanx.audit", …)` 留痕；无 UI 时一律 fail closed。
6. **解密后的模型 Key 只存在于 `.pi-run/agent/`**。它必须在本轮 `finally` 删除、worker 启动时兜底清理；守卫拦截对该目录的一切读写；不要把它写进日志、事件、审计条目或错误信息。
7. **自定义端点的 `cost` 为 0**，费用熔断对它无效。预算必须有 token 与轮次两道独立于单价的闸（`RUN_MAX_TOKENS` / `RUN_MAX_TURNS`）。
8. **compose 启动顺序是契约**：postgres 健康 → api（CMD 先迁移再监听，`/api/health` 健康即迁移完成）→ worker。worker 依赖迁移先完成，不要改回 `depends_on: [postgres]`。
9. **`.dockerignore` 必须排除 `data/` 与 `.env`**：api / worker 的 Dockerfile 都是 `COPY . .`，而 `data/` 是 Postgres 卷和用户上传。
10. **脚本里调用 `docker compose exec` 必须带 `-T`**，否则它会吃掉脚本的 stdin（`bash -s` 的剩余内容会被吞掉，表现为脚本"中途静默结束"）。
11. **`runner/` 下任何改动都要重建 `phalanx/pi-runner:local` 并重跑 `deploy/smoke_runner.py`**；api / worker 的改动要 `docker compose build` 后 `up -d`；web 的改动要重新构建并拷到 `data/web/`。
12. **构建走镜像源**：Dockerfile 都支持 `APT_MIRROR` / `PIP_INDEX_URL` / `NPM_CONFIG_REGISTRY` build-arg，国内云服务器上用内网源；不传则官方源（apt 实测 6 分钟以上）。runner Dockerfile 已分层，不要把 apt / pip / npm 合并回一个 RUN。
13. **基础镜像 `node:24-bookworm-slim` 自带 uid 1000 的 `node` 用户**，直接复用，不要 `useradd`。worker 的 `RUNNER_UID` 必须与之同步。
14. **新错误码不加 CHECK**：`runs.error_code` 是自由文本，前端直接显示 `errorMessage`；新增错误码只需在 `executor.ts` 里带上可读的中文 `errorMessage`。
15. **容器加固 flag 与 runner uid/gid 只在 `deploy/hardening.json` 改**。`sandbox.ts` / `convert.ts` 经 `hardening.ts` 读它，`smoke_runner.py` 也读它；不要在任何一侧再硬编码。`test:unit` 守着两侧拼装结果逐字节一致，以及"只有 pi 容器允许出网"。
16. **DLP 规则只在 `runner/resources/extensions/dlp-rules.ts` 改**（纯 RegExp，不 import 任何 Node/浏览器 API）。守卫（写入拦截 / 工具输出脱敏）、worker（markitdown 材料脱敏后落盘，命中存 `materials.dlp_hits`）、api（提示词含高危密钥 → 400）三处共用这一份；worker / api 通过相对路径 import 它。`test:unit` 里的 `dlp.test.ts` 守住语义。
17. **产物是"先写盘、后写库"**（发布 / 转换 / 上传都是）。中途崩溃会留下没有 DB 行的孤儿文件，只在 worker **启动时**盘点删除（`housekeeping.ts`，纯函数 `planOrphanArtifacts` 有单测）。`storage/uploads/` 是 api 写的，正可能有上传在落盘，必须保留 10 分钟宽限期；不要把它改成运行时的周期清理——会和正在进行的发布竞争。纯函数模块不要顶层 import `./db` / `./paths`（加载时就解析 `process.env`，单测会炸）。
18. **发布门禁在 `site-gate.ts`，构建/门禁失败必须走回灌而不是直接发布**。`evaluateSiteFiles` 是纯函数（有单测）；`publishVersion` 独立 build 后调用 `assertSiteGate`。executor 对 `build_failed` / `gate_failed` 用 **`prompt`** 回灌同一会话（不要用 `follow_up`：`agent_settled` 后它只排队、不开新 run，实测会卡死），最多两轮修复（共 3 次尝试）；修复期间 run 状态回到 `running`，超时/预算/取消计时器全程有效。不要为了提高成功率而放宽门禁或跳过回灌后的独立构建。
19. **生成站点的设计语言放在 `runner/resources/design-language.md`，不要写进本文件**。本文件约束平台开发；`APPEND_SYSTEM.md` 与 `build-site` skill 负责把设计语言注入生成过程。改设计语言或 `APPEND_SYSTEM.md` 后必须重建 runner 镜像并重跑冒烟。
20. **模型 Key 是每人各自的 BYOK，这是有意的产品决策，不要改成共享 Key**。`provider_credentials` 严格按 `user_id` 隔离（`routes/credentials.ts` 每一处查询都带 `userId`），管理员也不能替成员配置或代管 Key。理由：每个人用自己的 API Key，模型的**用量与并发能力由各自的账号额度承担**——共用一个 Key 会互相挤占并发、撞供应商限流，费用与责任也说不清。任何「组织级 Key 池」「管理员给成员分配 Key」「平台内置公共 Key」的改动都要先和用户确认，不要当作待办顺手做掉。
21. **「从历史版本继续」必须走 worker 队列并复用 `publishVersion`，不要在 API 里直接改工作区**。`runs.kind = 'restore'` 的运行不绑凭据、不调模型，但仍经 `claimNextRun` 抢占（与生成互斥靠 `runs_one_active_per_project`）；`restore.ts` 先把现有 `site/` 原子 rename 到备份，任何一步失败都要把备份挪回去；发布后必须换新的 `projects.agent_session_id`（旧会话记忆里的代码与新工作区不一致）。不要绕过独立构建与门禁。
22. **`WORKER_CONCURRENCY` 的真实值在 `platform_settings` 单行表，`.env` 只是初始默认**。worker 在 `index.ts` 的 `currentConcurrency()` 最多每 2s 读一次 DB，读失败沿用上次值；api 的 `readConcurrency()` 行不存在时回退 env。改并发数的入口只有管理页（`PATCH /api/admin/settings`），不要在别处再写这张表。
23. **平台登录 cookie 绝不能共享到预览域**。生成页面是不可信代码；better-auth cookie 不要配父域 Domain。平台预览走 `/api/.../preview` 签 5 分钟 grant，预览域 `/access` 直接由 API 响应并种独立的 `phalanx_preview` cookie；不要指望 forward_auth 把子请求的 Set-Cookie 转给浏览器。`/s/<token>` 同理种 `phalanx_share`。静态文件仍由 Caddy 直出，`/p/` 必须过 forward_auth，撤销/过期必须每次查库。访问统计只算版本根文档，不能把每个 JS/CSS 请求计成一次访问。
24. **手动 compact / reset 只能经 `session_operations` 队列在 worker 里执行**，API 不能直接碰工作区或会话 JSONL。与 runs 的互斥按 `claim.ts`：操作等待所有活跃 run；run 只排除 running 操作，不能被 queued 操作卡死。不要在两侧都排除 queued，否则会死锁。统计与操作 result 不存摘要原文；reset 后必须用 `get_session_stats` 返回的新 ID 更新项目。
25. **提示词向导是纯函数并放 `@phalanx/shared/prompt-wizard`**，前端预览和最终填入共用 `buildGuidedPrompt`，不要在组件里另拼一套。项目自定义模板走 `prompt_templates`，内置模板不写库；模板只是填入创作区，不得自动发起生成。
26. **平台技能必须同时走前台、API 与 worker，不能只写库**。`/skills` 所有成员可读、仅 admin 写；内置技能从 `runner/resources/skills` 只读展示。生成与会话操作每轮都要 `syncPlatformSkills` + `syncSkills`，pi 参数顺序固定为内置 `/opt/pi-resources/skills` → 平台 `/workspace/platform-skills` → 项目 `/workspace/skills`，重名先加载者胜。不要改回把技能放进 `.pi-run/agent`（守卫会挡住模型 read）。添加 Key 是两步：先供应商 + Key 在线发现模型，再选择模型保存；catalog 回退必须明确标未在线验证。
26. **技能只走 `--skill` 整目录加载，不要把 SKILL.md 拷进 `.pi-run/agent/`**。内置技能在 `runner/resources/skills/`（镜像内 `/opt/pi-resources/skills`，目前只有 `build-site`）；项目自定义技能是标准技能目录：根 `SKILL.md` 存 `project_skills.content`（每项目 ≤ 10 个、≤ 64KB），其余脚本 / 参考文档 / 素材按相对路径与原始字节存 `project_skill_files`（每技能 ≤ 50 个文件含 SKILL.md、总大小 ≤ 5MB、单个附带文件 ≤ 2MB，zip 压缩包 ≤ 6MB）。三种上传入口（`.md`、`.zip`、文件夹 `files` + `paths`）走同一管线：路径规范化与校验只在 `@phalanx/shared/skills`（`normalizeSkillBundle` / `inspectSkillEntryPath`，纯字符串/数组，web 预校验、api 校验、worker 写盘前复用）——拒绝 `..` / 绝对路径 / 隐藏文件 / 符号链接 / 重复文件 / 嵌套 `SKILL.md` / 可执行与压缩包扩展名，忽略 `.DS_Store` / `__MACOSX`，zip 与文件夹可剥离唯一一层顶层目录。worker 每轮 `syncSkills` 先 `rm` 再重建 `/workspace/skills/<name>/` 整棵目录树（写盘前再防一次路径穿越）。`executor.ts` 与 `session.ts` 的 pi 参数都必须带 `--skill /opt/pi-resources/skills --skill /workspace/skills`：内置在前，pi 重名时先加载者胜，所以 API 禁止上传保留名 `build-site`；pi 把技能索引注入系统消息的 `sections.skills`（不是 `content`），探测 / 测试技能时要连 `sections` 一起看。`.pi-run/` 受守卫保护模型 read 不到，技能目录必须留在它之外；`/workspace/skills` 也不在守卫可写的 `site/` 内。frontmatter 解析校验只在 `@phalanx/shared/skills`（`test:unit` 的 `skills.test.ts` 守着）；SKILL.md 与附带文本文件（严格 UTF-8）都过 `dlpScan(content, "high")` 拒绝高危密钥，二进制文件跳过 DLP。脚本执行信任策略与出站白名单属于后续工作，不要在文档里声称技能附带脚本会被沙箱执行或不会被执行。

## 代码约定

- 提交：conventional commits，中文标题（`feat:` / `fix:` / `test:` / `docs:` / `build:` / `chore:`），正文写"为什么"和"怎么验证的"。
- 面向用户的文案一律简体中文；`run_events` 是给非技术用户看的，工具动作要翻译成人话（`events.ts` 的 `TOOL_LABELS`）。
- 不引入 Redis / MQ / 外部 SaaS：队列就是 `runs` 表 + `FOR UPDATE SKIP LOCKED`，并发靠部分唯一索引兜底。
- 不要信任 agent 自报的构建结果：发布前由 worker 在断网容器里重跑 `npm run build`。
- 密钥、Token、服务器口令、服务器公网 IP、ssh 别名不进代码、文档、提交信息和对话；需要时走环境变量、服务器上的 `.env` 或本机 `docs/ops.local.md`（已 gitignore）。

## 部署速查

服务器地址、ssh 别名等私有信息只记录在本机 `docs/ops.local.md`（已 gitignore）——**不要写进仓库里的任何文档、代码或提交信息**；代码在 `/srv/code-phalanx`，`origin` 指向 GitHub。日常更新：`git fetch origin main && git merge --ff-only origin/main`（服务器到 GitHub 偶尔很慢，`git pull` 会超时，分开跑更稳）→ `docker compose build --build-arg NPM_CONFIG_REGISTRY=https://registry.npmmirror.com --build-arg APT_MIRROR=mirrors.tencentyun.com && docker compose up -d`。`runner/` 有改动必须先重建 `phalanx/pi-runner:local`（见 README「部署」步骤 2）并重跑 `smoke_runner.py`；`web` 有改动要重新构建并拷到 `data/web/`；`deploy/Caddyfile` 有改动要 `docker compose restart caddy`。api 容器启动时自动跑新迁移。部署后验证：`/api/health` 返回 200，新接口未登录返回 401 而非 404。完整步骤见 `README.md`「部署」。
