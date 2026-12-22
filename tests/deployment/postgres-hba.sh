#!/usr/bin/env bash
set -euo pipefail
image=${POSTGRES_IMAGE:?POSTGRES_IMAGE is required}
suffix=$(openssl rand -hex 6)
container="archon-hba-test-$suffix"
volume="archon-hba-test-$suffix"
cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
  docker volume rm "$volume" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker volume create "$volume" >/dev/null
docker run -d --name "$container" --network none \
  -e POSTGRES_USER=archon -e POSTGRES_DB=archon -e POSTGRES_PASSWORD=ci-only \
  -e PGDATA=/var/lib/postgresql/data/pgdata -v "$volume:/var/lib/postgresql/data" \
  -v "$PWD/deploy/pg_hba.conf:/etc/postgresql/archon_hba.conf:ro" \
  -v "$PWD/deploy/pg_ident.conf:/etc/postgresql/archon_ident.conf:ro" \
  "$image" postgres -c hba_file=/etc/postgresql/archon_hba.conf -c ident_file=/etc/postgresql/archon_ident.conf >/dev/null
ready() {
  for ((i=0; i<60; i++)); do
    if docker exec "$container" pg_isready -h 127.0.0.1 -U archon -d archon >/dev/null 2>&1; then return; fi
    sleep 1
  done
  echo 'Fresh PostgreSQL did not become ready' >&2
  return 1
}
sql() { docker exec -e PGPASSWORD=ci-only "$container" psql -X -h 127.0.0.1 -U archon -d archon -w -At -v ON_ERROR_STOP=1 -c "$1"; }
socket() { docker exec -u "$1" "$container" psql -X -h /var/run/postgresql -U "$2" -d "$3" -w -At -v ON_ERROR_STOP=1 -c 'SELECT current_user'; }
ready
[[ $(sql 'SELECT current_database()') == archon ]]
[[ $(socket postgres archon postgres) == archon ]]
sql 'CREATE ROLE archon_app LOGIN; CREATE ROLE archon_migrate LOGIN'
[[ $(socket 1000 archon_app archon) == archon_app ]]
if socket 1000 archon postgres >/dev/null 2>&1 || socket 1000 archon archon >/dev/null 2>&1 || socket 1000 archon_migrate archon >/dev/null 2>&1; then
  echo 'Privileged socket access unexpectedly succeeded' >&2; exit 1
fi
docker restart "$container" >/dev/null
ready
[[ $(sql 'SELECT current_database()') == archon ]]
[[ $(socket postgres archon postgres) == archon ]]
[[ $(socket 1000 archon_app archon) == archon_app ]]
if socket 1000 archon postgres >/dev/null 2>&1 || socket 1000 archon archon >/dev/null 2>&1 || socket 1000 archon_migrate archon >/dev/null 2>&1; then
  echo 'Privileged socket access unexpectedly succeeded after restart' >&2; exit 1
fi
