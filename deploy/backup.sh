#!/usr/bin/env bash
set -euo pipefail
umask 077
target=${1:-}
if [[ -n $target ]]; then target=$(realpath -m "$target"); fi
cd "$(dirname "$0")"
mkdir -p backups
target=${target:-backups/archon-$(date -u +%Y%m%dT%H%M%SZ).dump}
if [[ -e $target ]]; then echo 'Backup already exists; choose a new path' >&2; exit 1; fi
if ! docker compose exec -T postgres sh -c 'export PGPASSWORD="$(cat /run/secrets/postgres-password)"; exec pg_dump -h 127.0.0.1 -U archon -d archon --format=custom' > "$target"; then
  rm -f -- "$target"
  echo 'Backup failed' >&2
  exit 1
fi
chmod 600 "$target"
printf 'Backup written: %s\n' "$(realpath "$target")"
