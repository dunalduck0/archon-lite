#!/usr/bin/env bash
set -euo pipefail
umask 077
backup=$(realpath -e "${1:?Usage: restore-check.sh backup-file}") || { echo 'Backup not found' >&2; exit 1; }
[[ -f $backup ]] || { echo 'Backup not found' >&2; exit 1; }
cd "$(dirname "$0")"
suffix=$(openssl rand -hex 6)
container="archon-lite-r1-m01-restore-$suffix"
volume="archon-lite-r1-m01-restore-$suffix"
image='postgres:17-bookworm@sha256:b05ed042e6779f57c6a9b67eb475035c254a7ac8b6dfb1280491aa5bd83da3b8'
docker volume create "$volume" >/dev/null
cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
  docker volume rm "$volume" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker run -d --name "$container" --network none \
  -e POSTGRES_USER=archon -e POSTGRES_DB=archon -e POSTGRES_PASSWORD_FILE=/run/secrets/postgres-password \
  -e PGDATA=/var/lib/postgresql/data/pgdata \
  -v "$volume:/var/lib/postgresql/data" \
  -v "$PWD/secrets/postgres-password:/run/secrets/postgres-password:ro" "$image" >/dev/null
for ((i=0; i<60; i++)); do
  if docker exec "$container" pg_isready -U archon -d archon >/dev/null 2>&1; then break; fi
  if ((i == 59)); then echo 'Isolated PostgreSQL did not become ready' >&2; exit 1; fi
  sleep 1
done
docker exec -i "$container" pg_restore -U archon -d archon --exit-on-error < "$backup"
docker exec "$container" psql -U archon -d archon -At -v ON_ERROR_STOP=1 \
  -c "SELECT current_database(), current_setting('server_version_num')::int / 10000" |
  grep -Fx 'archon|17'
if [[ -n ${RESTORE_CHECK_SQL:-} ]]; then
  docker exec -i "$container" psql -U archon -d archon -At -v ON_ERROR_STOP=1 <<< "$RESTORE_CHECK_SQL"
fi
printf 'Isolated restore verified; temporary database removed on exit.\n'
