#!/bin/sh
# Nightly PostgreSQL backup with retention.
#
# Writes a compressed dump into /backups and removes dumps older than
# BACKUP_KEEP_DAYS. Restoring is a separate, deliberate act — see
# docs/DEPLOYMENT.md.

set -eu

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TARGET="/backups/greenwave-${STAMP}.sql.gz"

echo "[backup] dumping ${DB_NAME} to ${TARGET}"
pg_dump -h postgres -U "${DB_USER}" -d "${DB_NAME}" --no-owner --no-privileges | gzip -9 > "${TARGET}"

# A dump that is suspiciously small almost certainly failed part-way.
SIZE="$(wc -c < "${TARGET}")"
if [ "${SIZE}" -lt 1024 ]; then
  echo "[backup] dump is only ${SIZE} bytes; treating as a failure"
  rm -f "${TARGET}"
  exit 1
fi

echo "[backup] wrote ${TARGET} (${SIZE} bytes)"
find /backups -name 'greenwave-*.sql.gz' -type f -mtime +"${BACKUP_KEEP_DAYS}" -print -delete
echo "[backup] retention applied (${BACKUP_KEEP_DAYS} days)"
