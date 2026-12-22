# 自动发布（CD）

`.github/workflows/ci.yml` 的 `deploy` job 在 **main 分支 push 且四个检查 job 全部成功**后执行。PR 与手动 workflow_dispatch 只验证，不部署。部署使用 GitHub-hosted runner，不使用 public 仓库风险较高的自托管 runner。

## 发布保证

- 部署精确触发本次 CI 的 commit，而不是服务器临时 `git pull` 到的其他版本。
- 通过 git bundle 传输代码，不依赖服务器访问 GitHub。
- SSH 使用独立 ed25519 key 与固定 host key；`StrictHostKeyChecking=yes`。
- main 的新 push 不会取消正在进行的部署；GitHub 与服务器 flock 双重防止并发发布。
- `runner/` 变化才重建 runner 镜像并冒烟；web、api、worker 每次构建。
- api 启动自动执行迁移，worker 等 api 健康后启动。
- 发布时先等 api 与 worker 健康检查通过，再替换 `data/web/` 前端静态文件，避免新前端请求旧 API 在发布窗口内出现 404。
- 重启前等待活跃生成 / 会话操作结束，再优雅停止 worker；等待超时则保留旧服务并让发布失败。
- 只有完整健康检查通过才写 `data/last-deployed-sha`。失败重试以上次成功点为构建基线，不会漏掉上次未完成的 runner 构建。
- 服务器保留最近 10 份 `data/deploy-logs/` 日志。
- 远端脚本中的 `docker compose exec` 必须同时使用 `-T` 与 `</dev/null`，避免读取并吞掉后续发布脚本；job 最后还会独立核对成功标记，不能把提前 EOF 当成成功。

## 所需 GitHub Secrets

| Secret | 内容 |
|---|---|
| `DEPLOY_HOST` | 服务器 SSH 地址（私有，不写进仓库） |
| `DEPLOY_PORT` | SSH 端口，通常 22 |
| `DEPLOY_USER` | 能访问项目目录与 Docker 的 SSH 用户 |
| `DEPLOY_SSH_KEY` | 专用于部署的 OpenSSH ed25519 私钥 |
| `DEPLOY_KNOWN_HOSTS` | 已核验的服务器 host public key，不能用运行时无条件 ssh-keyscan 替代 |

服务器安全组必须允许 GitHub-hosted runner 连接 SSH 端口；若只允许固定管理 IP，deploy job 会在连接阶段失败。可根据 GitHub Meta API 的 `actions` 网段限制来源，或改为带访问控制的私有网络方案。

## 环境与分支保护

job 使用 `production` environment。可在 GitHub 仓库 Settings → Environments → production 配置 required reviewers；配置后 main push 会在部署前等待人工批准。默认未启用审批，即全自动发布。

建议同时给 main 配置分支保护，禁止 force push，并要求 CI 检查通过。部署 job 自身只监听受信任的 main push，不给 PR secrets。

## 失败与重试

- 构建阶段失败：旧容器继续运行。
- 等待活跃任务超时：尚未重启容器，可在任务结束后 re-run deploy。
- 容器 / 健康检查失败：job 输出服务器 api / worker 最近日志；修复后 re-run。
- 数据库迁移失败：不会自动回滚数据库。先按迁移语义人工判断，不能盲目回滚镜像。
- 回滚应用代码：用 `git revert` 生成新 commit 并 push main，让同一 CD 流程发布；不要在服务器强行 reset。

## 紧急关闭或轮换

- 关闭自动发布：删除 / 禁用 `DEPLOY_SSH_KEY` secret，或临时禁用 workflow 的 deploy job。
- 轮换 key：生成新 ed25519 key，更新 secret 与服务器 authorized_keys，再删除旧公钥。
- 紧急撤销服务器访问：从服务器 authorized_keys 删除注释为 `github-actions-code-phalanx-deploy` 的公钥。

私有服务器地址、ssh 别名、DNS 与运维细节仍只放本机 `docs/ops.local.md`，不要写进本文件、workflow 或提交信息。
