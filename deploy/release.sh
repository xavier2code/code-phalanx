#!/usr/bin/env bash
# 在服务器上执行：由 .github/workflows/ci.yml 通过 stdin 传入，不依赖服务器访问 GitHub。
# 用法：bash release.sh <commit-sha> <bundle-path>
set -Eeuo pipefail

TARGET=${1:?commit sha required}
BUNDLE=${2:?bundle path required}
PROJECT_DIR=${PROJECT_DIR:-/srv/code-phalanx}
LOG_DIR="$PROJECT_DIR/data/deploy-logs"
mkdir -p "$LOG_DIR"
LOG_FILE="$LOG_DIR/$(date +%Y%m%d-%H%M%S)-${TARGET:0:8}.log"
exec > >(tee -a "$LOG_FILE") 2>&1

exec 9>/tmp/code-phalanx-deploy.lock
if ! flock -n 9; then
  echo "另一个发布正在执行，本次退出"
  exit 1
fi

cleanup() {
  local status=$?
  rm -f "$BUNDLE"
  if (( status != 0 )); then
    echo "发布失败（状态 $status）。代码构建失败时旧容器仍在；若迁移已执行，不自动回滚数据库。"
    cd "$PROJECT_DIR" 2>/dev/null && docker compose logs --tail=60 api worker 2>&1 || true
  fi
  exit "$status"
}
trap cleanup EXIT

cd "$PROJECT_DIR"
# 只允许干净 tracked tree；.env、data/ 与 node_modules 都被 ignore，不影响发布
if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "服务器仓库有未提交的 tracked 改动，拒绝覆盖"
  exit 1
fi
[[ "$TARGET" =~ ^[0-9a-f]{40}$ ]] || { echo "commit sha 格式无效"; exit 1; }
git bundle verify "$BUNDLE"
PREVIOUS_HEAD=$(git rev-parse HEAD)
LAST_SUCCESS=""
if [[ -f data/last-deployed-sha ]]; then
  CANDIDATE=$(cat data/last-deployed-sha)
  if [[ "$CANDIDATE" =~ ^[0-9a-f]{40}$ ]] && git cat-file -e "$CANDIDATE^{commit}" 2>/dev/null; then
    LAST_SUCCESS=$CANDIDATE
  fi
fi

# 通过 CI runner 传来的 bundle 更新，不依赖服务器到 GitHub 的脆弱网络
git fetch "$BUNDLE" refs/heads/release-to-deploy:refs/remotes/origin/main
git merge --ff-only "$TARGET"
[[ $(git rev-parse HEAD) == "$TARGET" ]]

# 以上一次完整成功的发布为基线：上次在 build / up 中途失败时，重试仍会重建相关镜像
BASE=${LAST_SUCCESS:-$PREVIOUS_HEAD}
if ! git merge-base --is-ancestor "$BASE" "$TARGET"; then
  BASE=$PREVIOUS_HEAD
fi
CHANGED=$(git diff --name-only "$BASE" "$TARGET" || true)
echo "发布 $PREVIOUS_HEAD → $TARGET；构建基线 $BASE"
# 构建缓存收敛（上半场）：上一轮发布刚构建的层在末尾 prune 时还被当作"使用中"而跳过，到下一次发布前已闲置。
# 此时先清一次，再在末尾清一次，两头夹住缓存增长；保留 8G 让增量构建仍有加速。
docker builder prune -af --max-used-space 8GB 2>&1 | tail -1 || true

if grep -q '^runner/' <<< "$CHANGED"; then
  echo "[1/5] runner/ 有改动：重建并冒烟"
  docker build -t phalanx/pi-runner:local \
    --build-arg APT_MIRROR=mirrors.tencentyun.com \
    --build-arg PIP_INDEX_URL=https://mirrors.tencentyun.com/pypi/simple \
    --build-arg NPM_CONFIG_REGISTRY=https://registry.npmmirror.com runner
  PHALANX_SMOKE_ROOT=/tmp/phalanx-smoke-deploy python3 deploy/smoke_runner.py
else
  echo "[1/5] runner/ 无改动，复用现有镜像"
fi

echo "[2/5] 构建前端"
docker run --rm \
  -v "$PROJECT_DIR":/app \
  -v phalanx-pnpm-store:/root/.local/share/pnpm \
  -w /app \
  -e NPM_CONFIG_REGISTRY=https://registry.npmmirror.com \
  node:24-bookworm-slim sh -lc \
  "npm i -g pnpm@10 >/dev/null && pnpm install --frozen-lockfile >/dev/null && pnpm --filter @phalanx/web build"

echo "[3/5] 构建 api / worker"
docker compose build \
  --build-arg NPM_CONFIG_REGISTRY=https://registry.npmmirror.com \
  --build-arg APT_MIRROR=mirrors.tencentyun.com api worker

echo "[4/5] 更新服务；api 启动时自动执行迁移，worker 等 api 健康后启动"
# 不在生成 / 会话操作进行中重启 worker。等待期间旧服务继续工作，超时尚未重启任何容器。
for _ in $(seq 1 60); do
  ACTIVE_RUNS=$(docker compose exec -T postgres psql -U phalanx -d phalanx -tA -c \
    "SELECT count(*) FROM runs WHERE (status IN ('queued','preparing','running','waiting_approval') AND cancel_requested_at IS NULL) OR status = 'publishing';" </dev/null 2>/dev/null || echo 1)
  ACTIVE_SESSIONS=0
  if ACTIVE_SESSIONS_RAW=$(docker compose exec -T postgres psql -U phalanx -d phalanx -tA -c \
    "SELECT count(*) FROM session_operations WHERE status IN ('queued','running');" </dev/null 2>/dev/null); then
    ACTIVE_SESSIONS=${ACTIVE_SESSIONS_RAW:-0}
  fi
  if [[ ${ACTIVE_RUNS:-1} == 0 && ${ACTIVE_SESSIONS:-0} == 0 ]]; then
    break
  fi
  echo "等待活跃任务结束：runs=${ACTIVE_RUNS:-?}, session=${ACTIVE_SESSIONS:-?}"
  sleep 10
done
[[ ${ACTIVE_RUNS:-1} == 0 && ${ACTIVE_SESSIONS:-0} == 0 ]] || { echo "等待活跃任务超时，取消本次重启"; exit 1; }
# 先阻止旧 worker 再接新任务；SIGTERM 后它会等在途任务结束
docker compose stop -t 120 worker
if grep -q '^docker-compose.yml$' <<< "$CHANGED"; then
  docker compose up -d
else
  docker compose up -d api worker
fi

for _ in $(seq 1 60); do
  API_HEALTH=$(docker inspect --format '{{.State.Health.Status}}' code-phalanx-api-1 2>/dev/null || true)
  WORKER_STATE=$(docker inspect --format '{{.State.Status}}' code-phalanx-worker-1 2>/dev/null || true)
  if [[ "$API_HEALTH" == healthy && "$WORKER_STATE" == running ]]; then
    break
  fi
  sleep 3
done
[[ ${API_HEALTH:-} == healthy ]] || { echo "api 未进入 healthy"; exit 1; }
[[ ${WORKER_STATE:-} == running ]] || { echo "worker 未运行"; exit 1; }
docker compose exec -T api node -e "fetch('http://127.0.0.1:3000/api/health').then(async r=>{if(!r.ok)process.exit(1);console.log(await r.text())}).catch(()=>process.exit(1))" </dev/null

# 新前端依赖新接口，必须等 api 健康后再替换静态文件，否则发布窗口内会出现 404
echo "[5/5] 更新前端并记录成功点"
mkdir -p data/web
cp -r apps/web/dist/. data/web/

if grep -q '^deploy/Caddyfile$' <<< "$CHANGED"; then
  docker compose restart caddy
fi

[[ $(git rev-parse HEAD) == "$TARGET" ]]
printf '%s\n' "$TARGET" > data/last-deployed-sha
[[ $(cat data/last-deployed-sha) == "$TARGET" ]] || { echo "成功标记写入失败"; exit 1; }
docker compose ps
# 日志只保留最近 10 份
find "$LOG_DIR" -maxdepth 1 -type f -name '*.log' -print0 | xargs -0 ls -1t | tail -n +11 | xargs -r rm -f
# 构建缓存收敛（下半场）：每次发布都重建镜像，BuildKit 缓存会无限增长（实测一个月 66G，把 80G 的盘占到 71%）。
# 保留 8G 让增量构建仍有加速；刚构建的层此时仍算"使用中"，剩下的交给下一轮开头的 prune。失败不影响发布结果。
# --max-used-space 是 Docker 29 buildx prune 的参数（旧版叫 --keep-storage，已不再列出）。
docker builder prune -af --max-used-space 8GB 2>&1 | tail -1 || true
echo "发布成功：$TARGET"
