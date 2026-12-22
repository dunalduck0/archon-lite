#!/usr/bin/env bash
set -euo pipefail
work=$(mktemp -d)
suffix=$(openssl rand -hex 6)
image="archon-context-test-$suffix"
container="archon-context-test-$suffix"
cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
  docker image rm "$image" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
mkdir -p "$work/deploy/secrets" "$work/deploy/backups"
cp deploy/Dockerfile.dockerignore "$work/Dockerfile.dockerignore"
cp deploy/database-roles.sql "$work/deploy/database-roles.sql"
printf 'synthetic\n' > "$work/deploy/secrets/postgres-password"
printf 'synthetic\n' > "$work/deploy/backups/example.dump"
printf 'synthetic\n' > "$work/deploy/compose.yaml"
printf 'FROM scratch\nCOPY . /context\nCMD ["/unused"]\n' > "$work/Dockerfile"
docker build -q -t "$image" -f "$work/Dockerfile" "$work" >/dev/null
docker create --name "$container" "$image" >/dev/null
docker cp "$container:/context" "$work/out"
[[ -f $work/out/deploy/database-roles.sql ]]
[[ ! -e $work/out/deploy/secrets && ! -e $work/out/deploy/backups && ! -e $work/out/deploy/compose.yaml ]]
