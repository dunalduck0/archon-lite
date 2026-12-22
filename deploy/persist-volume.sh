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
  function scan(line, pos, c, escaped) {
    if (quote == "") {
      if (line !~ /^[[:space:]]*(export[[:space:]]+)?[A-Za-z_][A-Za-z0-9_]*[[:space:]]*=/) return
      sub(/^[[:space:]]*(export[[:space:]]+)?[A-Za-z_][A-Za-z0-9_]*[[:space:]]*=[[:space:]]*/, "", line)
      c=substr(line, 1, 1)
      if (c != "\047" && c != "\"") return
      quote=c
      pos=2
    } else pos=1
    for (; pos<=length(line); pos++) {
      c=substr(line, pos, 1)
      if (escaped) { escaped=0; continue }
      if (c=="\\") { escaped=1; continue }
      if (c==quote) { quote=""; return }
    }
  }
  {
    if (quote != "") {
      if (!skip) print
      scan($0)
      if (quote=="") skip=0
      next
    }
  }
  /^[[:space:]]*(export[[:space:]]+)?PG_VOLUME[[:space:]]*=/ {
    if (!found++) print "PG_VOLUME=" volume
    skip=1
    scan($0)
    if (quote=="") skip=0
    next
  }
  { print; scan($0) }
  END {
    if (quote != "") { print "Unterminated quoted value in .env" > "/dev/stderr"; exit 1 }
    if (!found) print "PG_VOLUME=" volume
  }
' "$source_file" > "$temp"
mv -f "$temp" .env
