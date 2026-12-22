#!/usr/bin/env bash
set -euo pipefail
umask 077
volume=${1:?Usage: persist-volume.sh volume}
[[ $volume =~ ^archon-lite-r1-m01(_pgdata|-recovery-[a-zA-Z0-9_-]+)$ ]] ||
  { echo 'Candidate database volume is outside this project' >&2; exit 1; }
cd "$(dirname "$0")"
temp=$(mktemp .env.XXXXXX)
trap 'rm -f "$temp"' EXIT
printf 'PG_VOLUME=%s\n' "$volume" > "$temp"
mv -f "$temp" .env
