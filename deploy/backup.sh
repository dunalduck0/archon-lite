#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
mkdir -p backups
target=${1:-backups/archon-$(date -u +%Y%m%dT%H%M%SZ).dump}
if [[ -e $target ]]; then echo 'Backup already exists; choose a new path' >&2; exit 1; fi
if ! docker compose exec -T postgres pg_dump -U archon -d archon --format=custom > "$target"; then
  rm -f -- "$target"
  echo 'Backup failed' >&2
  exit 1
fi
chmod 600 "$target"
printf 'Backup written: %s\n' "$target"
