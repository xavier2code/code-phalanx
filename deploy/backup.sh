#!/usr/bin/env bash
# 每日备份：Postgres 逻辑备份 + 存储/产物/源码快照（可在宿主机 crontab 里跑）
set -euo pipefail

DEPLOY_DIR="${DEPLOY_DIR:-/srv/code-phalanx}"
BACKUP_DIR="${BACKUP_DIR:-/srv/code-phalanx/backups}"
KEEP_DAYS="${KEEP_DAYS:-14}"
STAMP="$(date +%Y%m%d-%H%M%S)"

mkdir -p "$BACKUP_DIR"
cd "$DEPLOY_DIR"

set -a
# shellcheck disable=SC1091
source .env
set +a

docker compose exec -T postgres pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc \
	> "$BACKUP_DIR/db-$STAMP.dump"

tar -czf "$BACKUP_DIR/data-$STAMP.tar.gz" \
	--exclude='./data/postgres' \
	--exclude='./data/caddy' \
	--exclude='./data/workspaces' \
	./data/storage ./data/previews

find "$BACKUP_DIR" -type f -mtime +"$KEEP_DAYS" -delete
echo "backup done: $BACKUP_DIR/db-$STAMP.dump, data-$STAMP.tar.gz"
