# archon-lite
Compact, local-first, Linux-first coding-agent harness running 24/7 on Ubuntu 26 Server (sessions-only), accessed via browser over LAN / Tailscale HTTPS.

This branch is the arena starting point: there is no implementation yet. Each version's working design lives at `docs/design-docs/design.md` and grows toward the read-only v1.0 target in [`docs/target/`](docs/target/README.md).

## Run it (v0.4, Windows)

Needs Node.js 24 or later and the GitHub CLI (`gh`) logged in as you, the owner. There is no build step: Node runs the TypeScript files as written. Only the owner's GitHub account is admitted, and every reply runs on that account's own GitHub token, never on this machine's Copilot login.

There is no real GitHub OAuth app yet, so sign-in goes through a local OAuth stand-in. In one terminal:

```powershell
npm ci
npm run standin
```

It writes `data/standin-token` from `gh auth token` (mode 0600, never printed; rerun it after `gh auth refresh`), creates `data/github-client-secret` once, serves http://127.0.0.1:4101 and prints the settings `npm start` needs. In a second terminal:

```powershell
$env:ARCHON_OWNER_GITHUB_ID = gh api user --jq .id
$env:ARCHON_GITHUB_CLIENT_ID = "archon-lite-standin"
$env:ARCHON_GITHUB_CLIENT_SECRET_FILE = "$PWD\data\github-client-secret"
$env:ARCHON_GITHUB_OAUTH_URL = "http://127.0.0.1:4101"
npm start
```

Open the printed address, http://127.0.0.1:4100, in Edge. A browser without a session lands on the sign-in page: **Sign in with GitHub** goes to the stand-in, **Authorize (stand-in)** comes back signed in, and the avatar menu holds **Sign out**. `GET /user` still goes to the real GitHub API (`ARCHON_GITHUB_API_URL`, default https://api.github.com), read-only. The stand-in hands out your token to whoever presses its button, so it listens on 127.0.0.1 only; stop both with Ctrl+C when done. The stand-in's settings can also come from arguments or the environment (`--host`/`STANDIN_HOST`, `--port`/`STANDIN_PORT` in 4100–4199, `--client-id`, `--client-secret-file`, `--redirect-uri`, `--token-file`, `--data-dir`); `npm start` on another port needs `--redirect-uri http://127.0.0.1:<port>/auth/github/callback`.

Set `ARCHON_PORT` to use another port and `ARCHON_DATA_DIR` to keep data somewhere other than `./data`. Sessions, the signed-in owner and browser sign-ins are saved in the data folder and survive a restart; the GitHub token is kept there sealed with `<data folder>/secret-key`. Deleting `secret-key` signs everyone out and loses the saved token: the next send shows "Your GitHub sign-in for Copilot is missing. Sign out, sign in again, then send again." If GitHub rejects the token, the notice asks you to sign in again. Each GitHub account gets its own Copilot home in `<data folder>/copilot/users/<GitHub ID>`; the first v0.4 start moves an older `<data folder>/copilot` there once and logs one line. Copilot replies in chat only: it gets no tools, every permission request is denied, and it works in the empty `workspace` folder inside the data folder. A reply that gets no new text from Copilot for 90 seconds stops with "Copilot could not reply. Send again to retry." instead of waiting for the 10-minute limit.

On 127.0.0.1 HTTPS is optional: set `ARCHON_TLS_CERT_FILE` and `ARCHON_TLS_KEY_FILE` (PEM, both or neither) and the server serves https:// instead. By default the server listens on 127.0.0.1, this machine only. To use it from another device, set `ARCHON_HOST` to one of this machine's IPv4 addresses (the wildcard `0.0.0.0` is refused); the TLS pair is then required, and the GitHub URLs may use http only on 127.0.0.1 or `ARCHON_HOST`.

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

- **Switch back by hand:** `ssh homeserver-dev 'cd ~/arena/c1 && ls releases && ln -sfn releases/<earlier release> app.new && mv -T app.new app'`, then `npm run remote -- restart`. Since v0.4 only another v0.4 release can be switched back to (see v0.4 below).
- **Access key (v0.2–v0.3 only):** v0.4 replaced it with GitHub sign-in over HTTPS on port 4143; port 4110 is closed.
- **Reboots:** the units are transient and do not come back after the host reboots. Run `npm run remote -- restart` (or deploy again) afterwards.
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

- **Sign out every browser:** `ssh homeserver-dev 'docker exec c1-pg psql -U archon -d archon -c "DELETE FROM browser_sessions"'`, then `npm run remote -- restart` (the service keeps the valid browser sessions in memory until it restarts). v0.4 dropped the v0.3 `access_tokens` table.
- **Database outage:** while `c1-pg` is stopped the service keeps answering and replying; each failed save logs `session <id> save failed: <code>`, and the next change after `db up` saves the whole session.
- **Rollback to a v0.2 release** lists no sessions until `sessions.imported-<time>` is renamed back to `sessions` by hand; sessions created since v0.3 exist only in the database.
- **No database backups** until v1.0: removing `c1-pgdata` or losing the disk loses the sessions created since v0.3.
- **Reboots:** `c1-pg` comes back by itself after a host reboot; `c1-archon` does not (run `npm run remote -- restart`).

## GitHub sign-in over HTTPS on Ubuntu (v0.4)

`npm run deploy` now serves https://192.168.1.55:4143 with GitHub sign-in through the OAuth stand-in, in place of the v0.3 plain-HTTP service on port 4110 (the `c1-archon` unit is replaced; 4110 must be closed afterwards or the deploy fails). The host needs `openssl` and `gh` logged in as the owner (GitHub ID 51274745). After `db up` and before it stops anything, the deploy prepares the host:

- **Certificate:** once, a self-signed P-256 certificate for `IP:192.168.1.55`, valid 825 days: `~/arena/c1/data/tls/cert.pem` and `key.pem` (folder 0700, key 0600). Later deploys keep it and refuse a half pair, a key not 0600, an expired certificate, the wrong address or a key that does not match. To renew, move `data/tls` aside and deploy.
- **Client secret:** once, `~/arena/c1/data/github-client-secret` (0600), shared by the service and the stand-in.
- **Stand-in token:** every deploy rewrites `~/arena/c1/data/standin-token` (0600, umask 077) from `gh auth token` on the host, never printing it, then checks that `gh api user` with that very token returns the owner's ID. If it does not (another login or none), the deploy stops with one line and nothing running changes.

It then stops `c1-archon` and `c1-oauth-standin`, switches `app`, and starts:

- **`c1-oauth-standin`** (transient user unit, `Restart=on-failure`): `test/standin/oauth-standin.ts` from the release on http://192.168.1.55:4144, client ID `archon-lite-standin`, redirecting to `https://192.168.1.55:4143/auth/github/callback`, handing out the token file.
- **`c1-archon`**: `ARCHON_PORT=4143`, `ARCHON_TLS_CERT_FILE`/`ARCHON_TLS_KEY_FILE` above, `ARCHON_OWNER_GITHUB_ID=51274745`, `ARCHON_GITHUB_CLIENT_ID=archon-lite-standin`, `ARCHON_GITHUB_CLIENT_SECRET_FILE`, `ARCHON_GITHUB_OAUTH_URL=http://192.168.1.55:4144` and `ARCHON_GITHUB_API_URL=https://api.github.com`, plus the v0.3 settings. Secrets reach it only as file paths. Its first start applies database migration 002 (every existing session becomes the owner's; `access_tokens` is dropped) and moves `data/copilot` into the owner's Copilot home `data/copilot/users/51274745`.

The health check fetches `/healthz` over HTTPS trusting only the deployed certificate, which it reads over SSH. `npm run remote -- status|stop|logs|restart` covers both units: status shows both, pinned health, the stand-in answering and 4110 closed; logs prints a section per unit; stop checks 4143 and 4144 are closed; restart starts the stand-in first.

Open https://192.168.1.55:4143 in Edge, accept the self-signed certificate warning, press **Sign in with GitHub**, then **Authorize (stand-in)**. Edge may warn that the form is sent over an insecure connection (the stand-in is plain HTTP on the LAN); continue.

- **The stand-in admits anyone on the home LAN who can reach port 4144** as the owner, with the owner's token. It is a stand-in until a real GitHub OAuth app exists; stop it with `npm run remote -- stop` when the service is not needed.
- **Rollback is forward-only:** a v0.3 release refuses the migrated database. Before the first v0.4 deploy, back up the data folder (`umask 077; tar czf ~/arena/c1/backups/<name>.tgz -C ~/arena/c1 data`) and the database (`docker exec c1-pg pg_dump -U archon archon`); going back to v0.3 means restoring both.

## Checks

- `npm test`: type check (`tsc --noEmit`), structural checks and the offline unit and integration tests. A scripted stand-in replaces Copilot and a fake GitHub replaces GitHub (including the OAuth stand-in's token-file mode), so no network, login or browser is needed. CI runs this on every push.
- `npm run smoke:live`: real conversations through the production adapter and the Copilot SDK (Windows, `gh` logged in). It takes the token from `gh auth token` into memory only (never printed or saved) and runs on a per-user client with its own Copilot home in a temporary data folder: a fresh reply, a resume on a second client that recalls an earlier code word, and a turn with a bad token that must end in the "did not accept your GitHub sign-in" notice with no reply. It fails if Copilot runs any tool or creates the requested marker file.
- `npm run test:e2e`: browser tests in headless Microsoft Edge through Playwright (Windows, Edge installed; no browser download). Each run uses a new, empty profile folder in the temp directory and deletes it afterwards, never your everyday profile. The tests start the real server over loopback HTTPS with a throwaway self-signed certificate (Edge is told to accept it) on a free port from 4100 to 4199 (never 4110–4119 or 4190) with the scripted stand-in and an in-process fake GitHub, so no Copilot or GitHub login is needed; one sign-in test uses plain HTTP on 127.0.0.1 to show Edge keeps the `__Host-` cookie there.
- `npm run test:pg`: the store contract, migration and import tests against a real PostgreSQL named by `ARCHON_TEST_DATABASE_URL` (its database name must end in `_test`; it is reset on every run) with `ARCHON_DATABASE_PASSWORD_FILE`. CI runs it against a `postgres:17-alpine` service container. On the Ubuntu host, `npm run remote -- db test` runs it in the deployed app, and `node scripts/test-pg-ubuntu.ts` runs it on the current commit staged in `~/arena/c1/c1-pgtest-*` (removed afterwards); both use `c1_test` in `c1-pg`.
- `npm run test:remote`: the remote check of the deployed v0.4 service (Windows, Edge, `ssh homeserver-dev` working, both units healthy). It reads the deployed certificate over SSH and trusts only it for its own requests; headless Edge (disposable profile) accepts the self-signed certificate. It checks `/healthz` and that 192.168.1.55:4110 is closed, that a signed-out `GET /` is sent to `/signin`, then signs in through the stand-in as a person would. With read-only SQL over SSH it checks every session's author is the owner and the signed-in login is the owner's, and that the page lists every session. It opens the newest code-word session made before v0.4, checks its message count and that it recalls its word (proving the moved Copilot home), then asks Copilot in a new session to remember a new random code word with the owner's token, restarts both units and checks a new instance, the same history and the same cookie without signing in again, and asks for the word in a follow-up that does not contain it; only that new reply counts. Then it stops `c1-pg`, checks a new message still gets a real reply, `/healthz` answers, the unit keeps its instance and the journal logs the failed save, starts it again, sends one more message, restarts and checks the reloaded history. Last, a cross-site sign-out and one without the form token must get 403, **Sign out** must land on `/signin` and the old cookie must no longer sign in. Every prompt starts with `[test:remote]` and the sessions stay on the server. Any failure exits 1 with one line (the cookie and form token are never printed); Edge is always closed; after a started database stop `c1-pg` is brought back with `db up`, and after a started restart or outage the units are restarted once more if the service is not healthy. It refuses to run with debug logging (`DEBUG`, `PWDEBUG`, …) switched on.
