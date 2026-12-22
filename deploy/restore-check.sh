#!/usr/bin/env bash
set -euo pipefail
umask 077
retain=false
if [[ ${1:-} == --retain ]]; then retain=true; shift; fi
backup=$(realpath -e "${1:?Usage: restore-check.sh backup-file}") || { echo 'Backup not found' >&2; exit 1; }
[[ -f $backup ]] || { echo 'Backup not found' >&2; exit 1; }
cd "$(dirname "$0")"
[[ -f "$PWD/pg_hba.conf" && -f "$PWD/pg_ident.conf" ]] || { echo 'PostgreSQL authentication configuration is unavailable' >&2; exit 1; }
password_file=${POSTGRES_PASSWORD_FILE:-$PWD/secrets/postgres-password}
[[ -f $password_file ]] || { echo 'PostgreSQL password file is unavailable' >&2; exit 1; }
suffix=$(openssl rand -hex 6)
container="archon-lite-r1-m01-restore-$suffix"
volume="archon-lite-r1-m01-restore-$suffix"
if $retain; then
  volume=${2:-archon-lite-r1-m01-recovery-$suffix}
  [[ $volume =~ ^archon-lite-r1-m01-recovery-[a-zA-Z0-9_-]+$ ]] || { echo 'Recovery volume must use the candidate prefix' >&2; exit 1; }
  if docker volume inspect "$volume" >/dev/null 2>&1; then echo 'Recovery volume already exists' >&2; exit 1; fi
fi
image=${POSTGRES_IMAGE:-'postgres:17-bookworm@sha256:b05ed042e6779f57c6a9b67eb475035c254a7ac8b6dfb1280491aa5bd83da3b8'}
docker volume create "$volume" >/dev/null
keep=false
cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
  if ! $keep; then docker volume rm "$volume" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
docker run -d --name "$container" --network none \
  -e POSTGRES_USER=archon -e POSTGRES_DB=archon -e POSTGRES_PASSWORD_FILE=/run/secrets/postgres-password \
  -e PGDATA=/var/lib/postgresql/data/pgdata \
  -v "$volume:/var/lib/postgresql/data" \
  -v "$password_file:/run/secrets/postgres-password:ro" \
  -v "$PWD/pg_hba.conf:/etc/postgresql/archon_hba.conf:ro" \
  -v "$PWD/pg_ident.conf:/etc/postgresql/archon_ident.conf:ro" "$image" postgres -c hba_file=/etc/postgresql/archon_hba.conf -c ident_file=/etc/postgresql/archon_ident.conf >/dev/null
for ((i=0; i<60; i++)); do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U archon -d archon >/dev/null 2>&1; then break; fi
  if ((i == 59)); then echo 'Isolated PostgreSQL did not become ready' >&2; exit 1; fi
  sleep 1
done
docker exec -i "$container" sh -c 'export PGPASSWORD="$(cat /run/secrets/postgres-password)"; exec psql -h 127.0.0.1 -U archon -d archon -v ON_ERROR_STOP=1' < database-roles.sql >/dev/null
docker exec -i "$container" sh -c 'export PGPASSWORD="$(cat /run/secrets/postgres-password)"; exec pg_restore -h 127.0.0.1 -U archon -d archon --exit-on-error' < "$backup"
docker exec -i "$container" sh -c 'export PGPASSWORD="$(cat /run/secrets/postgres-password)"; exec psql -h 127.0.0.1 -U archon -d archon -v ON_ERROR_STOP=1' < database-roles.sql >/dev/null
docker exec "$container" sh -c 'export PGPASSWORD="$(cat /run/secrets/postgres-password)"; exec psql -h 127.0.0.1 -U archon -d archon -At -v ON_ERROR_STOP=1 -c "SELECT current_database(), current_setting('\''server_version_num'\'')::int / 10000"' |
  grep -Fx 'archon|17'
docker exec "$container" psql -h /var/run/postgresql -U archon_app -d archon -w -At -v ON_ERROR_STOP=1 \
  -c "SELECT current_user, (SELECT NOT rolsuper FROM pg_roles WHERE rolname = current_user)" | grep -Fx 'archon_app|t'
if docker exec "$container" psql -h /var/run/postgresql -U archon -d archon -w -At -c 'SELECT 1' >/dev/null 2>&1; then
  echo 'Privileged socket login unexpectedly succeeded' >&2; exit 1
fi
if docker exec "$container" psql -h /var/run/postgresql -U archon_migrate -d archon -w -At -c 'SELECT 1' >/dev/null 2>&1; then
  echo 'Migration socket login unexpectedly succeeded' >&2; exit 1
fi
if [[ -n ${RESTORE_CHECK_SQL:-} ]]; then
  result=$(docker exec -i "$container" sh -c 'export PGPASSWORD="$(cat /run/secrets/postgres-password)"; exec psql -h 127.0.0.1 -U archon -d archon -At -P null=NULL -v ON_ERROR_STOP=1' <<< "$RESTORE_CHECK_SQL")
  [[ $result == t ]] || { echo 'Restored data did not match the expected true result' >&2; exit 1; }
fi
if $retain; then
  keep=true
  printf 'Isolated restore verified; retained volume: %s\n' "$volume"
  if [[ ${ACTIVATE:-0} == 1 ]]; then
    docker stop --time 30 "$container" >/dev/null
    previous=$(docker compose ps -a -q postgres)
    if [[ -n $previous ]]; then
      previous=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' "$previous")
    fi
    previous=${previous:-archon-lite-r1-m01_pgdata}
    [[ $previous == archon-lite-r1-m01_pgdata || $previous =~ ^archon-lite-r1-m01-recovery-[a-zA-Z0-9_-]+$ ]] ||
      { echo 'Candidate database volume is outside this project' >&2; exit 1; }
    printf 'Rollback volume: %s\n' "$previous"
    export PG_VOLUME="$volume"
    docker compose stop app postgres
    docker compose up -d --force-recreate postgres
    docker compose run --rm db-setup
    docker compose run --rm db-migrate
    docker compose up -d --force-recreate app
    docker compose --profile operator run --rm db-check
    bash ./persist-volume.sh "$volume"
    printf 'Persisted PG_VOLUME in deploy/.env: %s\n' "$volume"
  fi
else
  printf 'Isolated restore verified; temporary database removed on exit.\n'
fi
