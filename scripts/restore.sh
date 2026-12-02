#!/bin/sh
# Restore OpenTipsoi from a backup made by the backup service.
#   sh scripts/restore.sh backups/opentipsoi-2026-12-02-0200.dump
# This REPLACES everything in the database with the backup. The server is
# stopped while it runs and started again afterwards. Run it from the folder
# with docker-compose.yml.
set -eu
file="${1:-}"
if [ -z "$file" ] || [ ! -f "$file" ]; then
  echo "Usage: sh scripts/restore.sh backups/opentipsoi-YYYY-MM-DD-HHMM.dump" >&2
  echo "Newest backups:" >&2
  ls -1t backups/opentipsoi-*.dump 2>/dev/null | head -10 >&2 || true
  exit 1
fi
printf 'Replace ALL current data with %s? Type yes: ' "$file"
read -r answer
[ "$answer" = "yes" ] || { echo "Stopped. Nothing changed."; exit 1; }

docker compose stop server
docker compose exec -T db pg_restore --clean --if-exists --no-owner -U opentipsoi -d opentipsoi < "$file"
docker compose start server
echo "Restored from $file. The server is running again."
