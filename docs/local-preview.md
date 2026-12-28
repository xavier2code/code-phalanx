# 本地创作页预览（模拟数据）

用于在本地查看真实前端 + API + Postgres + 静态文件预览。数据与线上、项目现有 `data/` 完全隔离，不启动 Worker，不调用真实模型。

## 访问

- 创作页：http://localhost:5174/projects/10000000-0000-4000-8000-000000000001
- API 健康检查：http://localhost:3000/api/health
- 静态预览：http://localhost:8080/p/10000000-0000-4000-8000-000000000001/40000000-0000-4000-8000-000000000004/
- 演示账号：`demo@phalanx.local` / `Preview123!`

模拟内容包括一个含多次成功 / 失败 Run 的主会话、两个从同一会话派生的会话（一个已有独立上下文、一个尚未初始化）、Pi 条目映射、思考 / 工具事件、源码 Diff、材料、附件和当前预览文件。模型 Key 是加密的假值，不能用于真实调用。

## 资源与数据

- Postgres 容器：`code-phalanx-preview-postgres`
- Docker 卷：`code-phalanx-preview-postgres-data`
- 本地文件：`.local-preview/data/`
- 日志：`.local-preview/logs/`

## 重建模拟数据

确保 API 正在运行，然后执行：

```bash
cd apps/worker
pnpm exec tsx ../../scripts/seed-local-preview.mts
```

脚本只允许连接本机 `55432` 端口，只重建固定 UUID 的演示项目；账号已存在时不会重复注册。

## 启动命令参考

```bash
# 已有容器时
docker start code-phalanx-preview-postgres

# 首次需执行迁移
DATABASE_URL='postgresql://phalanx_preview:local_preview_only@127.0.0.1:55432/phalanx_preview' pnpm db:migrate

# 静态预览（独立终端）
node scripts/local-preview-static.mjs

# Web（独立终端）
VITE_PREVIEW_BASE_URL='http://localhost:8080' pnpm --filter @phalanx/web dev -- --host 127.0.0.1 --port 5174 --strictPort
```

API 使用 `pnpm dev:api`，需要设置 `DATABASE_URL`、`.local-preview/data` 的绝对 `DATA_DIR`、`APP_BASE_URL=http://localhost:5174`、`PREVIEW_BASE_URL=http://localhost:8080`、本地 `BETTER_AUTH_SECRET` 与 64 位十六进制 `CREDENTIALS_ENC_KEY`。不要使用生产密钥。静态服务会把 `/access`、`/s` 与 `/api/preview/auth` 转发到 API，`/p/` 仍由本地静态服务器直出。

## 停止

API、Web 和静态服务在各自终端按 Ctrl+C。Postgres 可执行：

```bash
docker stop code-phalanx-preview-postgres
```

停止不会删除 Docker 卷或 `.local-preview/data/`。
