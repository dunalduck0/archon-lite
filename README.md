# archon-lite
Compact, local-first, Linux-first coding-agent harness running 24/7 on Ubuntu 26 Server (sessions-only), accessed via browser over LAN / Tailscale HTTPS.

This branch is the arena starting point: there is no implementation yet. Each version's working design lives at `docs/design-docs/design.md` and grows toward the read-only v1.0 target in [`docs/target/`](docs/target/README.md).

## Run it (v0.1, Windows)

Needs Node.js 24 or later and the Copilot CLI logged in as you. There is no build step: Node runs the TypeScript files as written.

```powershell
npm ci
npm start
```

Open the printed address, http://127.0.0.1:4100, in Edge. Set `ARCHON_PORT` to use another port (`$env:ARCHON_PORT = 4150; npm start`) and `ARCHON_DATA_DIR` to keep data somewhere other than `./data`. Press Ctrl+C to stop it; sessions are saved in the data folder and come back after a restart. Copilot replies in chat only: it gets no tools, every permission request is denied, and it works in the empty `workspace` folder inside the data folder. A reply that gets no new text from Copilot for 90 seconds stops with "Copilot could not reply. Send again to retry." instead of waiting for the 10-minute limit.

By default the server listens on 127.0.0.1, this machine only. To use it from another device, set `ARCHON_HOST` to one of this machine's IPv4 addresses (for example `ARCHON_HOST=192.168.1.55`; the wildcard `0.0.0.0` is refused). The server then requires an access key: it creates one in `<data folder>/access-key` and prints that path (never the key) at startup. Open the address, paste the key into the form, and the browser stays signed in for 30 days, across restarts. After ten wrong keys in a minute every attempt is refused until the minute passes. To sign out every browser with the default file store, delete `<data folder>/access-tokens.json` and restart (with PostgreSQL, see v0.3 below); delete `access-key` and restart for a new key.

Replies appear as they arrive, and every open tab keeps its session list in order of latest activity without reloading. If the connection drops, the page shows that it is reconnecting and then catches up. Pages still work with JavaScript turned off: send with the form and reload to see new text.

## Deploy to the Ubuntu home server (v0.2)

From the Windows checkout, with `ssh -o BatchMode=yes homeserver-dev` working:

```powershell
npm run deploy                  # ship the current local commit and start it
npm run remote -- status        # unit state, current release, /healthz from this machine
npm run remote -- logs [lines]  # last journal lines (default 50), with secrets redacted
npm run remote -- stop          # stop the service and check the port is closed
npm run remote -- restart       # recreate the service on the current release and wait for health
```

`npm run deploy` ships the last commit (`git archive HEAD`), not uncommitted changes; it warns when there are some. On the host it unpacks into `~/arena/c1/releases/<UTC time>-<commit>`, runs `npm ci --omit=dev` with npm's cache in `~/arena/c1/npm-cache`, stops the old service, switches the `~/arena/c1/app` link atomically and starts the transient systemd user unit `c1-archon` (`Restart=on-failure`) with `ARCHON_HOST=192.168.1.55`, `ARCHON_PORT=4110`, `ARCHON_DATA_DIR=~/arena/c1/data`, and temp and cache folders inside `~/arena/c1`. It then waits up to 30 seconds for `http://192.168.1.55:4110/healthz` from Windows, keeps the current release and the two before it, and prints the commit and URL. If `npm ci` fails, nothing else changes. If the health check fails, the new release stays current, nothing is removed or rolled back, and the last 20 journal lines are printed. Only one deploy or service command runs at a time (`~/arena/c1/deploy.lock`). The first deploy moves the v0.1 checkout that was in `app` to `~/arena/c1/legacy-v0.1-<time>`.

- **Switch back by hand:** `ssh homeserver-dev 'cd ~/arena/c1 && ls releases && ln -sfn releases/<earlier release> app.new && mv -T app.new app'`, then `npm run remote -- restart`.
- **Access key:** `ssh homeserver-dev cat ~/arena/c1/data/access-key`, then open http://192.168.1.55:4110 in Edge and paste it. Never paste it into chats, files or logs.
- **Plain HTTP:** the key and the sign-in cookie cross the home LAN unencrypted until HTTPS arrives in v0.4; anyone watching that traffic could copy them. To sign every browser out, see v0.3 below.
- **Reboots:** the unit is transient and does not come back after the host reboots. Run `npm run remote -- restart` (or deploy again) afterwards.
- **Live smoke on the deployed app:** `node scripts/smoke-ubuntu.ts --deployed` runs `npm run smoke:live` over SSH in `~/arena/c1/app` with the service's temp and cache folders and its own temporary data folder. Without `--deployed` it stages a copy in `~/arena/c1/c1-smoke-*` instead.

## Sessions in PostgreSQL (v0.3)

On the Ubuntu host the service keeps sessions and sign-in tokens in PostgreSQL 17, in the private rootless Docker container `c1-pg` (image `postgres:17-alpine` pinned by digest, `--memory 1g`, restart `unless-stopped`, data in the volume `c1-pgdata`, published only on 127.0.0.1:4132). Windows keeps the default file store.

- **Settings:** `ARCHON_STORE=file|postgres` (default `file`), `ARCHON_DATABASE_URL` without a password (`postgres://archon@127.0.0.1:4132/archon`; a URL with a password is refused) and `ARCHON_DATABASE_PASSWORD_FILE`, the file holding the password (`~/arena/c1/data/db-password`, mode 0600, created once by `db up`). The password never appears in the unit, the container's environment or any log. If the database cannot be reached at startup the server exits with one line naming `npm run remote -- db up`.
- **Deploy:** `npm run deploy` now runs `db up` after `npm ci` and before it stops the old service; if the database is not ready, the app link and the running service are left unchanged. The unit gets the three settings above.
- **One-time import:** the first start on an empty database imports every valid file in `~/arena/c1/data/sessions/` and the token hashes in `access-tokens.json` in one transaction and logs `store import: <n> sessions, <m> messages, <t> tokens` (see `npm run remote -- logs`). The files are renamed, never deleted: `sessions.imported-<UTC time>/` and `access-tokens.imported-<UTC time>.json`. A database that already has sessions is never imported into again. If the import fails, startup stops and the files stay as they were.

```powershell
npm run remote -- db up         # create or start c1-pg (password file, volume, container, c1_test) and wait for pg_isready
npm run remote -- db status     # state, image digest, port, memory limit, readiness, c1_test, password file mode
npm run remote -- db stop       # stop c1-pg; the volume and data stay
npm run remote -- db test       # npm run test:pg in the deployed ~/arena/c1/app against c1_test
```

- **Sign out every browser:** `ssh homeserver-dev 'docker exec c1-pg psql -U archon -d archon -c "DELETE FROM access_tokens"'`, then `npm run remote -- restart` (the service keeps the valid tokens in memory until it restarts).
- **Database outage:** while `c1-pg` is stopped the service keeps answering and replying; each failed save logs `session <id> save failed: <code>`, and the next change after `db up` saves the whole session.
- **Rollback to a v0.2 release** lists no sessions until `sessions.imported-<time>` is renamed back to `sessions` by hand; sessions created since v0.3 exist only in the database.
- **No database backups** until v1.0: removing `c1-pgdata` or losing the disk loses the sessions created since v0.3.
- **Reboots:** `c1-pg` comes back by itself after a host reboot; `c1-archon` does not (run `npm run remote -- restart`).

## Checks

- `npm test`: type check (`tsc --noEmit`), structural checks and the offline unit and integration tests. A scripted stand-in replaces Copilot, so no network, login or browser is needed. CI runs this on every push.
- `npm run smoke:live`: one real conversation through the production adapter and the Copilot SDK (Windows, logged in). It fails if Copilot runs any tool or creates the requested marker file.
- `npm run test:e2e`: browser tests in headless Microsoft Edge through Playwright (Windows, Edge installed; no browser download). Each run uses a new, empty profile folder in the temp directory and deletes it afterwards, never your everyday profile. The tests start the real server on a free port from 4100 to 4199 with the scripted stand-in, so no Copilot login is needed; the access-key test binds the first LAN IPv4 address of this machine (127.0.0.2 when there is none).
- `npm run test:pg`: the store contract, migration and import tests against a real PostgreSQL named by `ARCHON_TEST_DATABASE_URL` (its database name must end in `_test`; it is reset on every run) with `ARCHON_DATABASE_PASSWORD_FILE`. CI runs it against a `postgres:17-alpine` service container. On the Ubuntu host, `npm run remote -- db test` runs it in the deployed app, and `node scripts/test-pg-ubuntu.ts` runs it on the current commit staged in `~/arena/c1/c1-pgtest-*` (removed afterwards); both use `c1_test` in `c1-pg`.
- `npm run test:remote`: the remote check of the deployed service (Windows, Edge, `ssh homeserver-dev` working, the service healthy). It reads the access key over SSH into memory only (never printed or saved), opens http://192.168.1.55:4110 in headless Edge with a disposable profile, checks the key form, signs in, asks Copilot in a new session to remember a random code word, restarts the service with `npm run remote -- restart` and checks the unit came back as a new instance, reloads the same history without the key, and asks for the word in a follow-up that does not contain it; only that new reply counts. Before that it reads the session IDs and message counts in the newest `~/arena/c1/data/sessions.imported-*` folder over SSH (read-only) and checks every imported session is listed and one shows its message count. Then it stops `c1-pg` with `npm run remote -- db stop`, checks a new message still gets a real reply, `/healthz` answers, the unit keeps its instance and the journal logs the failed save, starts it again with `db up`, sends one more message, restarts the service and checks the reloaded history matches, the reply from the outage included. Every prompt starts with `[test:remote]` and the session stays on the server. Any failure (missing word, the fresh-conversation notice, a timeout, a failed restart) exits 1 with one line; Edge is always closed; after a started database stop `c1-pg` is brought back with `db up`, and after a started restart or outage the service is restarted once more if it is not healthy. It refuses to run with debug logging (`DEBUG`, `PWDEBUG`, …) switched on.
