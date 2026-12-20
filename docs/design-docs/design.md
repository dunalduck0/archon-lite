# Archon-Lite design

**Version v0.3: on the Ubuntu home server, sessions and sign-in tokens move from disk into PostgreSQL 17; Windows development keeps the file store.** Each version grows this file toward the [v1.0 target design](../target/design-v1.0.md) and [UI design](../target/ui-v1.0.md); [v0.1](../versions/design-v0.1.md) and [v0.2](../versions/design-v0.2.md) are kept in `docs/versions/`. Decisions are the user's. Anything marked **Proposal** came up in the design discussion; the user accepted every v0.1–v0.3 proposal.

## Scope and assumptions

The engineer still deploys with `npm run deploy` and chats in Edge at http://192.168.1.55:4110, but the Ubuntu service now keeps conversations and sign-in tokens in PostgreSQL, in a rootless Docker container on the same host. The first PostgreSQL start imports the v0.2 session files, so the sidebar and sign-ins carry over. A database outage at runtime costs only logged saves, caught up at the next change.

### Decisions

- **Goal, in the user's words:** "replace disk with postgres on ubuntu", with real tables rather than a JSON blob, heading toward v1.0.
- **PostgreSQL 17 in rootless Docker on `homeserver-dev`:** image `postgres:17-alpine`, pinned by digest in the scripts; container `c1-pg` (`--memory 1g`, restart `unless-stopped`) published only on `127.0.0.1:4132`, never the LAN; data in the named volume `c1-pgdata`; database and role `archon`. Containers and volumes without the `c1-` prefix belong to other contestants and are never touched. `npm run remote -- db up|status|stop` creates or starts the container idempotently and checks it with `pg_isready`.
- **Secrets:** the database password is generated once into `~/arena/c1/data/db-password` (0600). The server reads it from the file named by `ARCHON_DATABASE_PASSWORD_FILE`; it never appears in the unit's command line, environment or logs. `ARCHON_STORE=postgres` selects the database and `ARCHON_DATABASE_URL` locates it, without a password (`postgres://archon@127.0.0.1:4132/archon`).
- **Driver:** `pg` (node-postgres) is the only new dependency, with `@types/pg` for development; only the Postgres store imports it.
- **Schema:** tables `sessions` (UUID key, title, state, SDK session ID, created and updated times, …), `messages` (session, sequence, role, text, notice kind, created time; unique per session and sequence) and `access_tokens` (hash, expiry); the access key stays a 0600 file. Numbered SQL migrations in `src/store/migrations/` run in order at startup in a transaction under an advisory lock and are recorded in `schema_migrations`; a schema newer than the code knows stops startup with one line.
- **Same store boundary:** `SessionStore` keeps its load-all/save shape, plus what tokens need; Sessions and Web keep their behavior, including saving partial replies at most every 5 seconds. Each save is one transaction per session. An unreachable database at startup exits with one line; a failure at runtime logs one line (session ID and error code, never SQL or content) and the next change retries.
- **Which store runs where:** Ubuntu uses `ARCHON_STORE=postgres`; Windows has no Docker and keeps the default `file`; offline `npm test` needs no database. `npm run test:pg` runs the same store contract tests against `ARCHON_TEST_DATABASE_URL` (plus a password file): in CI with a `postgres:17-alpine` service container, and on Ubuntu over SSH against a throwaway `c1_test` in `c1-pg`. Windows cannot reach the Ubuntu database, by design.
- **One-time import:** on the first PostgreSQL start, if the database has no sessions and `<dataDir>/sessions/` exists, every valid session file and the token hashes in `access-tokens.json` are imported in one transaction (`ON CONFLICT DO NOTHING`), the folder is renamed `sessions.imported-<UTC time>`, never deleted, and one log line reports the counts.
- **Done means:** offline `npm test` and Windows `npm run test:e2e` stay green; `npm run test:pg` passes in CI and on Ubuntu; the deployed service runs on PostgreSQL; `npm run test:remote` passes and shows the v0.2 sessions were imported and are visible; restarting `c1-pg` under the running service costs at most a logged failed save, recovered at the next change; `node scripts/smoke-ubuntu.ts --deployed` still passes. Environments are in [AGENTS.md](../../AGENTS.md#environments).

### Carried over from v0.2

The user kept these unchanged; the code and README hold the details.

- **Host and service:** `homeserver-dev` (user `copilot-dev`, Ubuntu 26.04, Node 24.24, no sudo, systemd user manager with linger). `npm run deploy` ships the local commit into a new release folder, switches the `app` symlink, starts the transient user unit `c1-archon` on 192.168.1.55:4110 and waits for `/healthz`; `npm run remote -- status|stop|logs|restart` manages it. Settings `ARCHON_HOST`, `ARCHON_PORT` and `ARCHON_DATA_DIR` are as in v0.2.
- **Chat:** the chat-only agent with SDK home `<dataDir>/copilot` and copilot-dev's gh login, restart notices and resume, and the interim access key off loopback (hashed 30-day tokens, 10 wrong keys a minute). The [v0.2 report](../versions/report.md) demonstrated the SDK home and resume on Ubuntu; [the Edge and SSH probe](edge-ssh-probe.md) demonstrated disposable headless Edge and SSH from Windows.

### Assumptions and boundaries

- **Trusted:** the operator who can SSH to `homeserver-dev` (and so reach Docker and the database) and whoever holds the access key. **Untrusted:** everyone else on the LAN, other websites in the same Edge, the model's output and other contestants' containers.
- **Plain HTTP, accepted until v0.4:** the key and cookie cross the LAN unencrypted.
- **Outside the arena, by decision:** the `c1-pg` container and `c1-pgdata` volume live in rootless Docker's storage in the home folder; the journal and, if needed, the default Copilot home are the other exceptions.
- **Assumed, not demonstrated:** the image is already pulled on the host (the user says so); rootless Docker enforces the memory cap; port 4132 is free.
- **Left to later versions** (see the target): GitHub sign-in, HTTPS and per-user SDK credentials (v0.4); repositories and the dev container (v0.5); background runs, queue, Stop/Resume, questions, recovery (v0.6); PRs (v0.7–v0.8); members (v0.9); Memory, session tools, files, backups, operations (v1.0). Unscheduled: Markdown, themes, sidebar sorting, restart after a host reboot.

## Component dependency diagram

```mermaid
flowchart TD
  Main --> Web
  Main --> Sessions
  Main --> SDKAdapter["SDK adapter"]
  Main --> Store["Session store"]
  Main --> PgStore["Postgres store"]
  Main --> Import["Store import"]
  Main --> Access
  Web --> Sessions
  Web --> Access
  Sessions --> SDKAdapter
  Sessions --> Store
  Access --> Store
  PgStore --> Store
  Import --> Store
  Import --> PgStore
  Deploy
```

Sessions and Access depend only on interfaces (the SDK adapter's and the Session store's); Main picks the file or Postgres store from `ARCHON_STORE`, and tests pass a stand-in agent and a memory store or temporary folder. Deploy runs on Windows, imports nothing from `src/` and reaches the host only over SSH and HTTP.

## Components and contracts

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | Main | `src/main.ts` | `npm start`, the `c1-archon` unit; tests | `startServer({ host, port, dataDir, store, agent, log }) → { url, close() }`; the command line opens the store named by `ARCHON_STORE` (`file` or `postgres`, which also runs the import) before Access, Sessions and Web. Every startup problem exits non-zero with one line, e.g. `archon-lite: could not reach the database at 127.0.0.1:4132 (<code>). Run npm run remote -- db up.` **Proposal:** a database URL containing a password is refused. Ctrl+C or SIGTERM saves running sessions, then closes the store and the adapter. |
| C-02 | Web | `src/web/` (static files in `src/web/static/`) | Main | Unchanged: routes, request checks, `GET /healthz` (200 `ok`) and the key form off loopback. **Proposal:** `/healthz` never queries the database, so a database restart does not make the service look down. |
| C-03 | Sessions | `src/sessions/` | Web, Main | Unchanged: a session saved as running loads as failed with the restart notice; partial text is saved at most every 5 seconds; saves run one at a time per session, each with the whole state; a failed save logs `session <id> save failed: <code>` and the next change retries. **Proposal:** each notice message carries its kind (`restart`, `resume` or the failure category) for `messages.notice_kind`. |
| C-04 | SDK adapter | `src/agent/` (real one in `src/agent/copilot.ts`; stand-in in `test/support/`) | Sessions (interface only), Main | Unchanged from v0.2. |
| C-05 | Session store | `src/store/store.ts`, `src/store/file-store.ts` | Sessions and Access (interfaces only), Main, Postgres store, Store import | `loadAll() → records`; `save(record)` replaces the saved copy of one session and rejects with an error carrying only a code. A record holds ID, title, state, messages (role, text, notice kind), partial text, last activity and SDK session ID. **Proposal:** for tokens, `loadTokens() → { hash, expiresAt }[]` (unexpired only) and `addToken(entry)`, which also drops expired ones. The file store keeps v0.2's files: atomic `<id>.json`, unusable ones skipped with `session file skipped: <name> (<reason>)` and left alone. **Proposal:** its tokens stay in `<dataDir>/access-tokens.json` (0600), moved here from Access. |
| C-06 | Access | `src/access/` | Web, Main | Exists only off loopback; the key file, `redeem`, `check`, the cookie and the attempt limit are as in v0.2, but token hashes go through the store. **Proposal:** Access loads the unexpired hashes at startup and checks them in memory, so a database outage signs nobody out; a failed `addToken` logs one line and that browser stays signed in until the next restart. |
| C-07 | Deploy | `scripts/` | `npm run deploy`, `npm run remote`, `npm run test:remote` | Runs on Windows; each command exits non-zero with one clear line; deploy and service control as in v0.2. **Proposal:** deploy runs `db up` before stopping the old unit and gives the unit the store settings with `ARCHON_DATABASE_PASSWORD_FILE=~/arena/c1/data/db-password`. `db up` creates whatever is missing (password file, volume, container from the pinned image, `c1_test`), starts a stopped container and waits up to 60 seconds for `pg_isready`; the password reaches the container only as a read-only mounted file (`POSTGRES_PASSWORD_FILE`). `db status` shows state, digest, port and readiness; `db stop` keeps the volume; `db test` runs `npm run test:pg` in the deployed app against `c1_test`. Every Docker command names `c1-pg` or `c1-pgdata`. |
| C-08 | Postgres store | `src/store/postgres-store.ts`, `src/store/migrations/` | Main, Store import | `openPostgresStore({ url, passwordFile, log }) → store` with `close()`, implementing C-05. Opening reads the password file, connects and applies the migrations (A-15), or rejects with one safe line. `save` is one transaction: upsert the `sessions` row (title, state, partial text, SDK session ID, `updated_at` = last activity), then insert the messages not yet saved, since Sessions only appends them. Errors carry only a SQLSTATE or Node code. **Proposal:** at most 5 connections, 5-second connect and statement timeouts, and a dropped idle connection logs `database connection lost (<code>)` instead of crashing. |
| C-09 | Store import | `src/store/import.ts` | Main | `importFiles({ dataDir, database, log })`, under the one-time import decision: it reads the folder through the file store (same skip rules) and `access-tokens.json`, inserts in one transaction and logs `store import: <n> sessions, <m> messages, <t> tokens`. **Proposal:** the tokens file becomes `access-tokens.imported-<UTC time>.json`; imported rows take the session's last activity as their created time. A failed transaction stops startup and leaves the files alone; a failed rename after the commit only logs. |

### Why these boundaries

Each component alone knows:

- **Main:** the settings, the data folder layout, which store runs and the wiring.
- **Web:** HTTP, HTML, cookies, server-sent events, escaping and the request checks.
- **Sessions:** turns, the busy rule, the fixed notices and SDK session IDs; never HTTP, SDK types, files or SQL.
- **Session store:** the store interfaces and the files. **Postgres store:** the driver, SQL, the schema, migrations and the password. **Store import:** how v0.2 files become rows; it can go once no v0.2 data remains.
- **Access:** the key, the token checks and the attempt limit; Identity replaces it in v0.4. **SDK adapter:** the SDK. **Deploy:** SSH, systemd, Docker and release folders.

## End-to-end flows

### 1. Chat on Windows

`npm start` uses the file store in `./data` and serves http://127.0.0.1:4100 with no key; chat behaves as in v0.2, and every change is saved to that session's file.

### 2. Deploy and first start on PostgreSQL

1. `npm run deploy` installs the release, runs `db up` (the first time it creates the password file, volume, container and `c1_test`), switches `app` and starts `c1-archon` with the store settings.
2. The service applies the migrations, finds an empty database and the v0.2 `sessions` folder, imports it with the token hashes, renames it and logs the counts. Browsers signed in under v0.2 stay signed in, and every session loads.
3. The health check passes and Edge shows the same sidebar.
4. If `db up` fails, deploy stops before touching the running service. If the service cannot reach the database or the import fails, it exits with one line, deploy prints the journal lines, and the files stay as they were.

### 3. Restart

As in v0.2, with sessions loaded from the database: partial text and the restart notice show, old links work, and the next message resumes the SDK session.

### 4. Remote check

1. `npm run test:remote` reads the access key over SSH, in memory only. **Proposal:** it also reads the session IDs in the newest `sessions.imported-*` folder and one file's message count.
2. Headless Edge with a disposable profile signs in with the key. Every imported ID is in the sidebar, and that session shows the same number of messages.
3. As in v0.2, a new session remembers a random code word across a service restart, with no key needed after it.
4. Flow 5 follows. Test prompts start with "[test:remote]"; their sessions stay.

### 5. Database restart under a running service

1. **Proposal:** `test:remote` stops `c1-pg` with `npm run remote -- db stop` and sends a message in its session. The reply still arrives; the failed saves are logged, and the unit's instance does not change.
2. After `db up`, the next message's save writes the whole session, including the reply from the outage.
3. A service restart and reload show every message.

## Architecture invariants

- **A-01 Configured address only.** The server listens only on `ARCHON_HOST`, never 0.0.0.0, and rejects a foreign Host or cross-site Origin. *Behavior test.*
- **A-02 Chat-only agent.** SDK sessions get no tools and the empty working folder; permission requests are denied. *Adapter unit test; live smoke.*
- **A-03 Text never becomes markup.** All text is escaped, with no inline script and a strict content security policy. *End-to-end test.*
- **A-04 One turn per session.** A send during a turn returns "busy" and changes nothing; a loaded session is never running. *Behavior test.*
- **A-05 No raw errors or secrets.** Users see only fixed texts. Logs never hold prompts, replies, raw error text, SQL, the access key, tokens, cookies or the database password; stored sessions hold no credentials. *Behavior test with a stand-in error carrying a fake token.*
- **A-06 SDK behind the adapter.** Only `src/agent/copilot.ts` imports `@github/copilot-sdk`, and imports follow the diagram. *Structural check.*
- **A-07 No build step.** Erasable TypeScript only, `.ts` extensions on imports, `tsc --noEmit` in `npm test`. *Type check.*
- **A-08 Tests leave real data alone.** `npm test` and `npm run test:e2e` use the stand-in agent and temporary folders or a memory store, never real data; `npm test` needs no network, login, browser or database. **Proposal:** `test:pg` refuses a database whose name does not end in `_test`, and resets it by dropping what the test role owns. *Structural check; `test:pg` self-check.*
- **A-09 Storage behind the store.** Only `src/store/` reads or writes session and token data, in files or tables; Sessions and Access depend only on the store interfaces. *Structural check.*
- **A-10 Atomic, forgiving storage.** A save leaves the old or the new state of a session, never a mix: a file rename, or one transaction. An unreadable file is skipped with one log line, never deleted, and the server still starts. *Behavior tests offline and in `test:pg`.*
- **A-11 Restart keeps sessions.** After a restart every saved session is listed and its link works; a cut-off turn shows the restart notice. *Offline behavior test; `npm run test:remote`.*
- **A-12 Key required off loopback.** Every request except `/healthz` and `/access` needs a valid cookie; keys compare in constant time, attempts are limited, only token hashes are stored and the key file is 0600. *Behavior test.*
- **A-13 Stay inside the arena.** On Ubuntu, deploy, the service and the tests write only under `~/arena/c1` (plus the journal, the Copilot home fallback, `c1-pg` and `c1-pgdata`), use ports 4100–4199 and `c1-` names, and name every Docker object they touch. *Structural check of the deploy constants; `npm run test:remote`.*
- **A-14 Driver behind the Postgres store.** Only `src/store/postgres-store.ts` imports `pg`. *Structural check.*
- **A-15 Forward-only migrations.** Numbered files run in order, each once, in a transaction under an advisory lock, and are recorded in `schema_migrations`; an applied file is never edited; a newer schema stops startup with one line. *`test:pg`, including two servers starting at once.*
- **A-16 Database private, password in its file.** `c1-pg` is published only on 127.0.0.1:4132. The password lives only in its 0600 file and the database, never in a URL, command line, unit or container environment, log or error text. *`test:pg`; structural check of the deploy commands; `db status`.*
- **A-17 Import keeps the files.** The import runs only into a database without sessions, in one transaction, is safe to repeat and never deletes a file. *`test:pg`; `npm run test:remote`.*
- **A-18 A database outage is not a crash.** Unreachable at startup: exit with one line. At runtime: failed saves are logged, the service keeps serving, and the next change saves the whole session. *`test:pg` with dropped connections; Flow 5.*

## Open questions and risks

- **No database backups until v1.0:** sessions created from v0.3 on exist only in `c1-pgdata`; removing that volume or losing the disk loses them.
- **Rollback to a v0.2 release** lists no sessions until the renamed folder is renamed back by hand; v0.3 sessions stay only in the database.
- **Password file under rootless Docker:** the container's postgres user maps to another host user and may not read a 0600 file. **Proposal:** if so, `db up` sets the password once with `ALTER ROLE` read from standard input through `docker exec -i`, still never visible in `docker inspect`.
- **Memory cap:** `--memory` needs cgroup v2 delegation under rootless Docker. **Proposal:** if refused, `db up` fails with one line rather than run uncapped.
- **Reboot:** `c1-pg` returns after a host reboot (`unless-stopped`, linger); `c1-archon` does not.
- **CI password, Proposal:** the CI service container gets a fixed throwaway password in `ci.yml`; it exists only for the job.
- **Disk and errors:** nothing is pruned and failed saves are only logged, so a full disk loses changes quietly; SDK error categories are still assumed separable.
