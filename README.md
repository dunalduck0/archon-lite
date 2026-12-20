# archon-lite
Sessions v0.2 saves text conversations in PostgreSQL. Copilot receives the current text and prior successful turns in this conversation. Tools are disabled. Serialized context over 16 KiB is rejected rather than shortened. Choose New task to start over. Do not enter secrets.

## Persistent loopback service

Use Node.js 24 on `homeserver-dev` in a dedicated `~/arena/c2/c2-<uuid>` source directory. Use rootless Docker with memory limits enforced and a fresh PostgreSQL 17 database. Do not use a shared database or a connection pooler. The app uses one dedicated connection at `127.0.0.1:4202`. Existing SQLite files are not read or migrated.

For example, in Bash, provision once with a unique workspace name and a password from the operator's secret store. Keep that password for later starts. Do not run the disposable checks alongside this service.

```bash
npm ci
export PGDATABASE="${PWD##*/}" PGUSER="${PWD##*/}"
read -rsp 'Database password: ' PGPASSWORD
export PGPASSWORD POSTGRES_PASSWORD="$PGPASSWORD"
mkdir -m 700 c2-data
docker run -d --name "$PGDATABASE" --memory=512m --memory-swap=512m \
  -p 127.0.0.1:4202:5432 -v "$PWD/c2-data:/var/lib/postgresql/data" \
  -e POSTGRES_PASSWORD -e POSTGRES_USER="$PGUSER" -e POSTGRES_DB="$PGDATABASE" postgres:17-alpine
unset POSTGRES_PASSWORD
docker exec "$PGDATABASE" pg_isready -U "$PGUSER" -d "$PGDATABASE"
```

Wait for PostgreSQL to accept connections. With the operator's existing Copilot sign-in:

```sh
npm start
```

Open **http://127.0.0.1:4201** on the same host. Choose New task, send a message, and return via Recent to see the reply or add a follow-up. Closing the page does not stop the queue.

Stop the app with Ctrl+C, then `docker stop "$PGDATABASE"`. To restart, restore `PGDATABASE`, `PGUSER` and `PGPASSWORD` in the same directory, run `docker start "$PGDATABASE"`, check readiness and run `npm start`. Only one worker can own the database. Losing its connection stops serving; restart explicitly. Queued tasks continue, while interrupted messages must be resubmitted deliberately. A previously dispatched SDK request may still have run.

## Checks

Stop the persistent app and database first. Use synthetic data only. The remote launchers require trusted batch SSH to `homeserver-dev`, rootless Docker and free ports 4201 and 4202. They stage fresh sources under `~/arena/c2/` and remove their disposable database on exit.

- `npm test` — offline architecture and SDK boundary checks.
- `npm run remote -- postgres` — stage from Windows and run `npm ci`, offline checks and `npm run test:postgres` on Ubuntu. Exercises real PostgreSQL, loopback HTTP, competing workers, ownership loss and restart recovery with deterministic replies.
- `npm run edge` — Windows headless Microsoft Edge, disposable profile and database, deterministic return and restart recovery.
- `npm run live` — Windows Edge with the real SDK on Ubuntu using existing operator authentication. Sends only a generated synthetic label and a recall question. No simulated fallback.

Both browser commands use direct HTTPS only on `192.168.1.55:4201`. OpenSSL generates a temporary certificate with an IP SAN. The launcher passes the public-key pin and a per-run `x-c2-key` over SSH; every LAN request, including static assets, requires the header. Do not log the control stream. PostgreSQL stays on loopback. No SSH forwarding is used. Both commands accept `-- --force-failure` to exercise cleanup before sending messages. Rerun without that flag to verify recovery.

See the [current design](docs/design-docs/design.md) and [longer-term target](docs/target/README.md).
