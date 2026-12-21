#!/usr/bin/env bash
# 每日数据库 + 文件备份（crontab 示例见 backend/README.md）
# 用法：bash backend/scripts/backup.sh
set -euo pipefail

BACKEND_DIR="$(cd "$(dirname "$0")/.." && pwd)"
if [ -f "$BACKEND_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$BACKEND_DIR/.env"
  set +a
fi

if [ -z "${DATABASE_URL:-}" ]; then
  echo "[backup] DATABASE_URL 未设置" >&2
  exit 1
fi

BACKUP_DIR="${BACKUP_DIR:-/var/backups/xinnan}"
KEEP_DAYS="${KEEP_DAYS:-14}"
STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP_DIR"

# 1) 数据库逻辑备份（自定义格式，便于 pg_restore）
pg_dump --format=custom --no-owner --no-privileges --dbname="$DATABASE_URL" \
  --file="$BACKUP_DIR/xinnan-$STAMP.dump"
gzip -f "$BACKUP_DIR/xinnan-$STAMP.dump"

# 2) 上传文件（人脸/头像）打包
STORAGE_DIR="${STORAGE_DIR:-$BACKEND_DIR/storage}"
if [ -d "$STORAGE_DIR" ]; then
  tar -czf "$BACKUP_DIR/storage-$STAMP.tar.gz" -C "$STORAGE_DIR" .
fi

# 3) 清理超过保留天数的旧备份
find "$BACKUP_DIR" -type f -name '*.dump.gz' -mtime +"$KEEP_DAYS" -delete
find "$BACKUP_DIR" -type f -name 'storage-*.tar.gz' -mtime +"$KEEP_DAYS" -delete

echo "[backup] 完成: $BACKUP_DIR/xinnan-$STAMP.dump.gz"
