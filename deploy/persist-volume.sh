#!/usr/bin/env bash
set -euo pipefail
umask 077
volume=${1:?Usage: persist-volume.sh volume}
[[ $volume =~ ^archon-lite-r1-m01(_pgdata|-recovery-[a-zA-Z0-9_-]+)$ ]] ||
  { echo 'Candidate database volume is outside this project' >&2; exit 1; }
cd "$(dirname "$0")"
temp=$(mktemp .env.XXXXXX)
trap 'rm -f "$temp"' EXIT
source_file=.env
[[ -f $source_file ]] || source_file=/dev/null
awk -v volume="$volume" '
  /^[[:space:]]*(export[[:space:]]+)?PG_VOLUME[[:space:]]*=/ {
    if (!found++) print "PG_VOLUME=" volume
    next
  }
  { print }
  END { if (!found) print "PG_VOLUME=" volume }
' "$source_file" > "$temp"
mv -f "$temp" .env
