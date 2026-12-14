# 开发桌面端 · 进程架构与鉴权链路设计

> 版本：v0.1 · 日期：2026-12-14  
> 上游架构：[架构总览](./architecture.md) · 视图文件：[desktop-process-and-auth.svg](./desktop-process-and-auth.svg)

![开发桌面端进程拓扑与鉴权吊销链路](./desktop-process-and-auth.svg)

---

## 1. 已拍板的核心设计决策

| 决策项 | 拍板方案 | 核心理由 |
| :--- | :--- | :--- |
| **Layer 1 外层壳形态** | **Tauri（或 Go 托盘）+ 唤起系统默认浏览器** | 安装包轻、内存占用低；复用开发者常用浏览器与 SSO 会话，无需额外维护 Chromium |
| **平台 Token 隔离模式** | **Layer 1 Local Auth Broker 代理模式** | 平台 Access/Refresh Token 永不离开 Layer 1，不进子进程环境变量或磁盘明文，防范 `bash` 脚本或 Prompt Injection 窃取 |
| **Token 吊销本地策略** | **锁平台通信 + 断隧道 + `pi-web` 切登录门禁 + 优雅中止活跃 Agent 工具回合 + 保留本地磁盘文件** | 既保证平台资产/中间件访问秒级阻断，又不误毁开发者未保存的本地代码 |

---

## 2. 进程拓扑、目录隔离与防僵尸规范

### 2.1 进程树与职责

```text
Layer 1 · Desktop Launcher（托盘常驻进程 · 单实例锁）
 ├── Auth Manager       ：OAuth2 + PKCE 登录、Access Token 内存托管、Refresh Token 存系统钥匙串
 ├── Local Auth Broker  ：本地受限 IPC 服务，白名单代发平台业务请求，拒绝任何导出 Token 能力
 ├── Control WS Client  ：与平台保持轻量 WSS 长连接，接收吊销、任务派发、需求变更 Diff 推送
 ├── Tunnel Manager     ：按项目/环境动态建立与销毁平台中间件（DB/Redis/MQ）安全隧道
 ├── Auto Updater       ：后台检查/下载/验签更新包，提示确认后优雅停机替换并自启
 └── Managed Child Group（受控子进程组，绑定父进程生命周期）
      ├── pi-web sessiond ：管理本地会话与 pi-agent 子进程生命周期（独立 PI_WEB_DATA_DIR）
      └── pi-web server   ：仅监听 127.0.0.1:<随机空闲端口>，承载薄改造登录门禁与工作区 UI
           └── pi-agent (+ Layer 2 平台插件 Extension / MCP)
```

### 2.2 本地目录隔离规范

完全隔离宿主机全局 Node/npm 与开发者自有的 `~/.pi` 目录：

- **macOS**：`~/Library/Application Support/<AppName>/`
- **Windows**：`%LOCALAPPDATA%\<AppName>\`

```text
<AppRoot>/
├── runtime/            # 内置固定版本 Node/Bun、pi-agent、pi-web、Layer 2 官方插件包（只读）
├── data/               # 注入为子进程的 PI_WEB_DATA_DIR（会话记录、工作区索引）
├── telemetry/          # 按 user_id 分片的离线遥测队列（SQLite/JSONL，断网续传）
├── run/                # 运行期临时文件：单实例锁 app.lock、Broker Socket（权限 0600）
└── logs/               # 轮转日志（脱敏，严禁记录 Token / API Key）
```

### 2.3 单实例、动态端口与防僵尸进程

1. **单实例锁**：启动时独占 `run/app.lock`（Windows 用命名 Mutex）。重复双击图标时，向已运行实例发送 `FOCUS_BROWSER` 指令并立即退出，避免起双份 `sessiond`。
2. **动态端口分配**：由 Layer 1 绑定 `127.0.0.1:0` 探测空闲端口后释放/转交 `pi-web`（或由 `pi-web` 监听 `0` 端口并通过 stdout/IPC 回报实际端口），彻底避免与开发者本机 `3000/8080` 等服务冲突。
3. **父死自停（Parent-Death Guard）**：
   - Layer 1 拉起子进程时创建一条专用匿名管道（`stdin` 或独立控制 fd），子进程后台持续读该管道；一旦管道遇到 `EOF`（Layer 1 崩溃或被 `SIGKILL`），子进程在 **3 秒内** 自动优雅退出。
   - Windows 侧同步绑定 `Job Object`（设置 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`），保证无孤儿进程残留。

---

## 3. 鉴权体系与 Local Auth Broker 安全协议

### 3.1 平台侧双 Token 与会话模型

- **Access Token**：极短时效（**10~15 分钟**），包含 `sub`（用户 ID）、`sid`（`device_session_id`）、`did`（设备指纹哈希）、`scope`。
- **Refresh Token**：中长时效（**7~30 天**），仅存 OS 钥匙串（macOS Keychain / Windows Credential Manager），绑定 `device_id`，启用 **Refresh Token Rotation**（每次刷新旧值即废，检测到重放立刻整条会话链吊销）。
- **Redis 活跃会话表**：Key 为 `auth:session:<sid>`，记录 `{ user_id, device_id, status, project_roles_ver, updated_at }`。网关鉴权时实时校验 `sid` 存在且 `status == active`。

### 3.2 Local Auth Broker（核心凭证隔离层）

**原则**：子进程（`pi-web` / `sessiond` / `pi-agent` / Layer 2 插件）**永远拿不到平台 Access Token 或 Refresh Token**。

1. **传输与 OS 级访问控制**：
   - macOS：Unix Domain Socket `<AppRoot>/run/broker.sock`，目录权限 `0700`，Socket 权限 `0600`（仅当前 OS 用户可连）。
   - Windows：Named Pipe `\\.\pipe\<AppName>-broker-<pid>-<rand>`，DACL 仅授予当前登录用户 SID（拒绝 `Everyone` / 其他会话）。
2. **两级本地密钥分离（防止子进程 bash 越权）**：
   - **`CONTROL_SECRET`（高权，仅给 `pi-web` 进程）**：通过 `stdin` 一次性握手管道传给 `pi-web`（**不放进环境变量**），用于调用 Ticket 校验、接收吊销/锁屏控制指令。
   - **`PLUGIN_SECRET`（受限，给 Layer 2 插件）**：随每次会话由受控通道注入，仅能调用 Broker 的**业务白名单动作**，**不能**调用通用 HTTP 代理、**不能**读取原始 Token、**不能**管理隧道或认证状态。
3. **Broker 白名单能力（严禁做透明通配转发）**：

| Broker IPC 端点 | 调用方 | 转发目标（由 Layer 1 自动附带 Bearer Token） |
| :--- | :--- | :--- |
| `POST /broker/auth/exchange-ticket` | 仅 `pi-web`（需 `CONTROL_SECRET`） | 本地校验一次性 Ticket，返回脱敏用户信息（`user_id`, `name`, `avatar`） |
| `GET /broker/auth/status` | `pi-web` / Layer 2 | 返回本地认证态（`READY` / `OFFLINE_DEGRADED` / `REVOKED`） |
| `POST /broker/tasks/list` / `claim` / `detail` | Layer 2 插件 | 平台 `/api/v1/tasks/*` |
| `POST /broker/sync/draft` / `asset-upload-url` | Layer 2 插件 | 平台 `/api/v1/sync/*`（Broker 侧二次校验脱敏规则） |
| `POST /broker/preview/trigger` / `status` | Layer 2 插件 / `pi-web` | 平台 `/api/v1/previews/*` |
| `POST /broker/telemetry/batch` | Layer 2 插件 | 平台 `/api/v1/telemetry/usage` |

> **为什么不做透明代理？** 即使 `pi-agent` 执行的第三方脚本意外获取到 `PLUGIN_SECRET`，它也只能触发受限业务动作且受平台 RBAC + 审计日志约束，无法拿去调用管理接口或脱离本机在外部复用。

---

## 4. 冷启动、登录与本地 `pi-web` 门禁时序

### 4.1 端到端启动步骤

1. **单实例检查与凭证恢复**：
   - 已有实例运行 → 直接生成新的 30 秒一次性 `ticket` 并唤起系统浏览器。
   - 首次启动 → 读取系统钥匙串中的 `Refresh Token`，调用 `POST /api/v1/auth/refresh` 静默换取 `Access Token`。
2. **首次登录 / 凭证失效 → OAuth2 + PKCE**：
   - Layer 1 在 `127.0.0.1:<ephemeral_port>` 临时起一个 120 秒超时的本地回调服务；
   - 生成 `code_verifier` / `code_challenge`（S256）与随机 `state`，拉起默认浏览器打开平台 SSO 授权页；
   - 授权完成后浏览器重定向回 `http://127.0.0.1:<ephemeral_port>/auth/callback?code=...&state=...`；
   - Layer 1 校验 `state`、用 `code + code_verifier` 换取双 Token 与 `device_session_id`，写入系统钥匙串，立即关闭临时回调端口。
3. **启动基础设施**：
   - 启动 `Local Auth Broker`、建立 `Control WS` 长连接（携带 `Bearer <AccessToken>`）；
   - 启动子进程组（`sessiond` + `pi-web HTTP Server`），经 `stdin` 管道传入 `CONTROL_SECRET` 与 `broker.sock` 路径，轮询 `http://127.0.0.1:<port>/healthz` 就绪。
4. **一次性 Ticket 换 Cookie 进入工作区**：
   - Layer 1 在内存生成随机 32 字节一次性 `ticket`（**TTL 30 秒，验证一次立即销毁**）；
   - 打开系统浏览器访问 `http://127.0.0.1:<port>/auth/exchange?ticket=<ticket>`；
   - `pi-web` 经 Broker 校验 `ticket` 通过后，签发仅本地有效的随机 `local_session_id`，设置 `Set-Cookie: pi_local_sid=<id>; HttpOnly; SameSite=Strict; Path=/`，随后 `302` 重定向至 `/`（地址栏不残留 `ticket`）。

### 4.2 本地 `pi-web` 的 4 条防越权底线

1. **仅监听 `127.0.0.1`**，禁止绑定 `0.0.0.0` 或局域网 IP。
2. **`Host` 与 `Origin` 白名单强校验**：HTTP 与 WebSocket 握手均强制校验 `Host === 127.0.0.1:<port>`；非空 `Origin` 必须严格等于 `http://127.0.0.1:<port>`，彻底阻断 DNS Rebinding 与跨站 WebSocket 劫持（CSWSH）。
3. **Cookie + CSRF 防护**：本地会话 Cookie 强制 `HttpOnly; SameSite=Strict`，状态变更接口附带自定义头 `X-Pi-Local-CSRF` 校验。
4. **所有非公开路由强门禁**：除 `/healthz`、`/auth/exchange`、`/auth/locked` 外，所有 HTTP/WS 请求均校验 `pi_local_sid` 有效且 Layer 1 状态不为 `REVOKED`。

---

## 5. 本地状态机与 Token 即时吊销联动

### 5.1 Layer 1 认证与运行状态机

```text
                  启动无凭证 / 刷新失败
  [INIT] ──────────────────────────────► [UNAUTHENTICATED]
    │                                         │     ▲
    │ 静默刷新成功                      OAuth  │     │ 登录取消/超时
    ▼                                   登录  ▼     │
  [READY] ◄────────────────────────── [AUTHENTICATING]
    │  ▲  ▲
    │  │  │ 重连成功（Token 仍有效）
    │  │  └──────────────┐
    │  │                 ▼
    │  │        [OFFLINE_DEGRADED]  ◄── 普通网络超时 / 断网（不锁屏、不中断本地工作）
    │  │
    │  └── 重新登录成功
    ▼  收到 Control WS SESSION_REVOKED 或 401 TOKEN_REVOKED
  [REVOKED_LOCKING] ──► 清凭证 + 断隧道 + 优雅中止 Agent + 锁 pi-web ──► [UNAUTHENTICATED]
```

> **关键区分**：普通网络抖动/切换 Wi-Fi 只进入 `OFFLINE_DEGRADED`（托盘与 `pi-web` 顶部黄条提示“离线模式，平台同步暂停”），**绝不误触锁屏或中止 Agent**；仅当服务端明确返回 `401 TOKEN_REVOKED` / `DEVICE_DISABLED` 或推送 `SESSION_REVOKED` 时才进入 `REVOKED_LOCKING`。

### 5.2 即时吊销 5 步端到端联动

当管理员在平台执行「离职禁用 / 踢下线 / 强制登出」时：

- **Step 0（平台侧，权威生效）**：
  1. 删除 Redis `auth:session:<sid>`（并废除该设备关联的 Refresh Token 家族）→ 网关后续请求毫秒级返回 `401 TOKEN_REVOKED`；
  2. 平台隧道网关主动断开该 `sid` 对应的全部中间件连接；
  3. 经 `Control WS` 下发 `{ type: "SESSION_REVOKED", reason, revoked_at }`。
- **Step 1（Layer 1 清凭证并锁 Broker）**：
  - 状态切为 `REVOKED_LOCKING`；立刻清空内存 `Access Token` 与系统钥匙串 `Refresh Token`；
  - `Local Auth Broker` 对一切业务转发直接返回 `401 AUTH_REVOKED`。
- **Step 2（Tunnel Manager 断隧道）**：
  - 立刻关闭本机全部中间件转发监听端口，销毁动态凭证，正在进行的 DB/Redis/MQ 会话立即断开。
- **Step 3（优雅中止活跃 `pi-agent` 工具回合，保留本地文件）**：
  - Layer 1 向 `pi-web` / `sessiond` 发送 `POST /internal/control/revoke`（携带 `CONTROL_SECRET`）；
  - `sessiond` 向所有运行中的 `pi-agent` 会话发送 **Graceful Abort**（中止当前 LLM 流与正在执行的工具子进程，等待最多 **5 秒** 清理子进程句柄；超 5 秒仅对未退出的工具子进程发 `SIGTERM/SIGKILL`）；
  - **严格保证**：不删除、不 `git reset`、不修改开发者本机代码仓的任何磁盘文件。
- **Step 4（`pi-web` 切登录门禁）**：
  - `pi-web` 立即销毁全部内存 `local_session_id` 并通过前端 WS 广播 `AUTH_LOCKED`；
  - 浏览器页面立即弹出全屏门禁遮罩（显示吊销原因与“重新登录”按钮），无法继续发消息或操作工作区。
- **Step 5（冻结遥测与同步队列，按账号隔离）**：
  - Layer 2 停止草稿同步与遥测上报；本地未上报遥测队列保留在 `telemetry/<user_id>.db` 中。若后续**同一账号**重登则继续补报；若**换账号**登录则只读写新账号分片，避免串号污染统计。

> **局部降权场景（移出单个项目，而非全账号禁用）**：平台经 `Control WS` 下发 `PROJECT_ACCESS_REVOKED { project_id }`，Layer 1 仅断开该项目对应的中间件隧道并通知前端刷新项目列表，无需全局踢下线。

---

## 6. 中间件安全隧道与自动升级流程

### 6.1 中间件动态隧道（DB / Redis / MQ）

1. 开发者在 `pi-web` 或托盘选择进入某迭代项目 → Layer 1 向平台 `POST /api/v1/tunnels/ticket` 申请该项目开发环境的短时效隧道凭证（TTL 30 分钟，含 mTLS 短期证书或 WireGuard 临时会话密钥 + 隔离库/Topic 路由信息）。
2. Layer 1 本地监听 `127.0.0.1:<映射端口>`，将流量经加密隧道转发至平台隧道网关；凭证到期前 5 分钟自动续期。
3. 切换项目、退出客户端、或收到 `SESSION_REVOKED` / `PROJECT_ACCESS_REVOKED` 时立即销毁隧道与凭证。

### 6.2 客户端自动升级（零中断工作流）

1. Layer 1 定时（如每 4 小时 + 启动时）请求 `GET /api/v1/client/releases/latest?os=...&arch=...&ver=...`。
2. 有新版本时后台静默下载，**强制校验 SHA256 与代码签名**（macOS Developer ID / Windows Authenticode）。
3. 校验通过后，在托盘菜单与 `pi-web` 顶栏展示温和提示：“新版本 vX.Y.Z 已就绪，重启后生效”（重大安全补丁支持平台标记 `force_after` 截止时间）。
4. 开发者点击“立即更新”：检测若有活跃 Agent 回合则弹出二次确认 → 优雅停机（`pi-web` → `sessiond` → 隧道）→ 原子替换安装包/二进制 → 自动拉起并恢复登录态与浏览器页面。

---

## 7. 核心接口契约与错误码清单

### 7.1 平台控制面接口（供 Layer 1 调用）

| 接口 | 说明 |
| :--- | :--- |
| `POST /api/v1/auth/oauth/token` | PKCE 授权码换取 `access_token`、`refresh_token`、`device_session_id` |
| `POST /api/v1/auth/refresh` | Refresh Token Rotation 静默换新双 Token |
| `POST /api/v1/auth/logout` | 主动登出，服务端删除 `device_session_id` |
| `WSS /api/v1/control/ws` | 长连接通道，服务端下行事件：`SESSION_REVOKED`、`PROJECT_ACCESS_REVOKED`、`TASK_ASSIGNED`、`SPEC_UPDATED`、`FORCE_UPDATE` |
| `POST /api/v1/tunnels/ticket` | 申请指定项目/环境的中间件安全隧道短时效凭证 |
| `GET /api/v1/client/releases/latest` | 检查客户端更新与签名元数据 |

### 7.2 Layer 1 → `pi-web` 本地控制接口（需 `CONTROL_SECRET`）

| 接口 | 说明 |
| :--- | :--- |
| `GET /healthz` | 启动就绪探针，返回 `pi-web` 与 `sessiond` 状态 |
| `POST /internal/control/revoke` | 吊销联动：优雅中止活跃 `pi-agent` 回合（超时 5s）、销毁全部本地 Cookie、广播 `AUTH_LOCKED` |
| `POST /internal/control/state` | 推送 Layer 1 状态变更（如 `OFFLINE_DEGRADED` / `READY` / `PROJECT_ACCESS_REVOKED`） |
| `POST /internal/control/shutdown` | 升级或退出前的优雅停机指令 |

### 7.3 统一错误码约定

| 错误码 | HTTP 状态 | 触发场景 | 客户端标准动作 |
| :--- | :---: | :--- | :--- |
| `TOKEN_EXPIRED` | 401 | Access Token 正常 15 分钟过期 | Layer 1 无感用 Refresh Token 刷新并重试原请求 |
| `TOKEN_REVOKED` | 401 | 管理员吊销会话 / Refresh 重放检测触发 | **立即触发 5.2 吊销联动流程** |
| `DEVICE_DISABLED` | 403 | 该设备被安全中心拉黑 | 立即触发吊销联动并提示联系管理员 |
| `PROJECT_ACCESS_REVOKED` | 403 | 账号被移出指定项目 | 仅断开该项目隧道并刷新本地项目列表 |
| `TICKET_INVALID` | 401 | 一次性 Ticket 过期或已被消费 | 前端提示通过托盘重新打开工作区 |
| `BROKER_UNAUTHORIZED` | 401 | 本地 IPC 握手密钥缺失/不匹配 | 拒绝请求并记录本地安全告警日志 |
| `AUTH_OFFLINE` | 503 | 本地处于 `OFFLINE_DEGRADED` 态 | 业务提示离线稍后重试，遥测写入本地离线队列 |
