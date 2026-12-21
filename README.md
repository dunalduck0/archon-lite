# archon-lite
Compact, local-first, Linux-first coding-agent harness running 24/7 on Ubuntu 26 Server (sessions-only), accessed via browser over LAN / Tailscale HTTPS.

This branch is the arena starting point: there is no implementation yet. Each version's working design lives at `docs/design-docs/design.md` and grows toward the read-only v1.0 target in [`docs/target/`](docs/target/README.md).

## Run it (v0.5, Windows)

Needs Node.js 24 or later. There is no build step: Node runs the TypeScript files as written. Only the owner's GitHub account is admitted, and every reply and clone runs on the token that account got from Archon-Lite's own sign-in, never on this machine's `gh` or Copilot login.

Sign-in uses GitHub's device flow with the shared public OAuth app `Ov23lir7EqEd0valI9UY` (no client secret, scope `repo read:org`). `read:org` is requested because the Copilot CLI's own login asks for it; whether replies and clones work without it is not yet established, so it stays until a `repo`-only sign-in proves otherwise. The server logs the scopes GitHub actually granted, never the token, as one `github scopes: <scopes> (sign-in)` line at each sign-in (and once, as `(stored grant)`, for a grant saved before scopes were recorded):

```powershell
npm ci
$env:ARCHON_GITHUB_CLIENT_ID = "Ov23lir7EqEd0valI9UY"
$env:ARCHON_OWNER_GITHUB_ID = "<your numeric GitHub ID>"
npm start
```

Open the printed address, http://127.0.0.1:4100, in Edge. A browser without a session lands on the sign-in page. **Sign in with GitHub** shows a code and a link to GitHub's device page; enter the code there as the owner, and the page moves on by itself (without JavaScript, press **Refresh**). An expired or cancelled code shows why, with **Try again**; another account gets "Not admitted". At most five sign-ins wait at once. The avatar menu holds **Sign out**. `ARCHON_GITHUB_OAUTH_URL` (default https://github.com) and `ARCHON_GITHUB_API_URL` (default https://api.github.com) exist for tests; GitHub is only read.

Set `ARCHON_PORT` to use another port and `ARCHON_DATA_DIR` to keep data somewhere other than `./data`. Sessions, the signed-in owner and browser sign-ins are saved in the data folder and survive a restart; the GitHub token and its expiry are kept there sealed with `<data folder>/secret-key`, and there is no refresh. Deleting `secret-key` signs everyone out and loses the saved token: the next send shows "Your GitHub sign-in for Copilot is missing. Sign out, sign in again, then send again." If the token has expired or GitHub or Copilot rejects it, the turn ends with a notice asking you to sign out and sign in again, and the history stays as it was. Each GitHub account gets its own Copilot home in `<data folder>/copilot/users/<GitHub ID>`; the first v0.4 start moves an older `<data folder>/copilot` there once and logs one line. Copilot replies in chat only: it gets no tools, every permission request is denied, and it works in the empty `workspace` folder inside the data folder. A reply that gets no new text from Copilot for 90 seconds stops with "Copilot could not reply. Send again to retry." instead of waiting for the 10-minute limit.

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
- **No regular database backups** until v1.0: removing `c1-pgdata` or losing the disk loses the sessions created since v0.3. The only backups are the one-time v0.5 ones made before migration 003 (below).
- **Reboots:** `c1-pg` comes back by itself after a host reboot; `c1-archon` does not (run `npm run remote -- restart`).

## GitHub sign-in over HTTPS on Ubuntu (v0.4, device flow since v0.5)

`npm run deploy` serves https://192.168.1.55:4143 with GitHub sign-in, in place of the v0.3 plain-HTTP service on port 4110 (4110 must be closed afterwards or the deploy fails). Since v0.5 the sign-in is GitHub's device flow: the host needs `openssl` only, never a `gh` login, client secret or token file. After `db up` and before it stops anything, the deploy prepares the host; any failure here stops the deploy with one line and leaves the app link and the running service as they were:

- **Preflight (read-only):** `git` 2.31 or newer, the rootless Docker daemon at `/run/user/<uid>/docker.sock` and the pinned `node:24-alpine` image already on the host (inspected by digest; never pulled, tagged or removed). Printed as `deploy: host git=… daemon=rootless dev_image=present`.
- **Certificate:** once, a self-signed P-256 certificate for `IP:192.168.1.55`, valid 825 days: `~/arena/c1/data/tls/cert.pem` and `key.pem` (folder 0700, key 0600). Later deploys keep it and refuse a half pair, a key not 0600, an expired certificate, the wrong address or a key that does not match. To renew, move `data/tls` aside and deploy.

- **Backups before migration 003 (once):** while the database is still at schema version 2, the deploy writes `~/arena/c1/backups/pre-003-data-<UTC time>.tgz` (the whole `data` folder) and `pre-003-archon-<UTC time>.sql` (`pg_dump` of `archon` in `c1-pg`), both 0600 in a 0700 folder. Each is checked before it is kept (the archive lists, the dump is complete, holds the `schema_migrations` and `sessions` tables and as many session rows as `c1-pg`); an existing backup is never overwritten. Once the database is at version 3 the step prints `deploy: backup=not needed`.
- **Stand-in leftovers:** `data/standin-token`, `data/github-client-secret` and `data/git-standin/` are removed if present (`deploy: stand-in leftovers removed: …` or `none`). Nothing else under `data/` is touched: `data/secret-key` (the key that seals the stored GitHub sign-ins), `db-password`, `tls/`, the Copilot homes and the session workspaces stay, and so does `c1-pgdata`. Deploys and restarts therefore keep the owner's stored GitHub sign-in and every browser session.

It then stops `c1-archon` and the withdrawn v0.4 OAuth stand-in `c1-oauth-standin` if it is still running (it is never started again), switches `app`, and starts:

- **`c1-archon`**: `ARCHON_PORT=4143`, `ARCHON_TLS_CERT_FILE`/`ARCHON_TLS_KEY_FILE` above, `ARCHON_OWNER_GITHUB_ID=51274745` and `ARCHON_GITHUB_CLIENT_ID=Ov23lir7EqEd0valI9UY`, with the default GitHub URLs, plus the v0.3 settings, `ARCHON_DEVCONTAINER=docker` and `DOCKER_HOST` for the rootless daemon (so `run_command` runs in `c1-dc-<short-id>-<time>` containers with the pinned image, no network and fixed limits). Secrets reach it only as file paths. Its first v0.5 start applies migration 003 (repository sessions). Its first v0.4 start applied database migration 002 (every existing session became the owner's; `access_tokens` was dropped) and moved `data/copilot` into the owner's Copilot home `data/copilot/users/51274745`.

The health check fetches `/healthz` over HTTPS trusting only the deployed certificate, which it reads over SSH, and the deploy fails if 192.168.1.55:4110 or :4144 still accepts connections. `npm run remote -- status|stop|logs|restart`: status shows both unit states, pinned health and that 4110 and 4144 are closed, and fails while the stand-in still runs; logs prints `c1-archon`'s journal; stop stops both units and checks 4143 and 4144 are closed; restart stops both and starts only `c1-archon`. Status also lists the running `c1-dc-*` dev containers (normally `none`).

Open https://192.168.1.55:4143 in Edge, accept the self-signed certificate warning, press **Sign in with GitHub** and enter the code on GitHub's device page.

- **Rollback is forward-only:** a release refuses a database migrated past it (v0.3 refuses schema 2, v0.4 refuses schema 3). Switching back to a v0.4 release after the v0.5 deploy therefore means restoring both pre-003 backups, by hand, on the host:

  ```bash
  cd ~/arena/c1 && ls backups/pre-003-*            # pick the pair with the same <time>
  # stop the service; c1-pg keeps running
  systemctl --user stop c1-archon
  # the database: recreate archon from the dump
  docker exec c1-pg dropdb -U archon --force archon
  docker exec c1-pg createdb -U archon archon
  docker exec -i c1-pg psql -U archon -d archon -X -q -v ON_ERROR_STOP=1 < backups/pre-003-archon-<time>.sql
  # the data folder: keep the current one aside, unpack the archive
  mv data data.v0.5-<time> && umask 077 && tar -xzf backups/pre-003-data-<time>.tgz
  ln -sfn releases/<v0.4 release> app.new && mv -T app.new app
  ```

  then `npm run remote -- restart` from Windows. Sessions, messages and sign-ins made after the backup are lost; the v0.4 release has no dev containers. Deploying v0.5 again makes a new pair of pre-003 backups (with a new time) and migrates the restored database once more.

### Signing in from Windows for the remote check (v0.5)

```powershell
npm run remote -- signin            # reuse the saved sign-in if the server still accepts it, else one device sign-in
npm run remote -- signin --force    # start a new device sign-in even if the saved one still works
```

`remote -- signin` first loads `data/remote-session` (if any) and asks the deployed server, trusting only its certificate, whether that browser session still works. If it does, it prints `remote: the saved sign-in in data/remote-session still works (GET / 200); no new device flow (npm run remote -- signin --force starts one anyway)` and exits 0. Otherwise (no file, or the server sends it to `/signin`) it opens https://192.168.1.55:4143/signin in headless Edge with a new, empty profile, presses **Sign in with GitHub** and prints one line: `remote: open https://github.com/login/device and enter the code <code> as the owner within 15 minutes`. Enter the code on GitHub as the owner (dunalduck0). It then prints `remote: signed in as dunalduck0; the session cookie is saved in data/remote-session, readable by this account only, and never printed`. Any other answer, a non-owner account or a timeout fails with one line and saves nothing; Edge and its profile are always removed.

- **Cookie handling:** only the `__Host-archon_session` value is saved, in `data/remote-session` (ignored by git through `data/`). The file is created empty, restricted to the current Windows account (`icacls <file> /inheritance:r /grant:r <you>:(F)`, created with mode 0600) and checked with `icacls` to grant no one else access *before* the value is written; if it cannot be made private it is removed and nothing is saved. A saved file that is missing, malformed or readable by others is not reused: `signin` starts a device sign-in and replaces it. `npm run test:remote` refuses to load a file that is missing, malformed or readable by anyone else, with one line naming `npm run remote -- signin`. The cookie is never printed or logged, and is valid for 30 days (the server's browser session).
- **Grants are shared:** all arena services use the same GitHub OAuth app, and GitHub keeps only 10 tokens per user and app (and issues at most 10 an hour), silently revoking the oldest. So `signin` reuses a working saved sign-in instead of starting a new device flow, and nothing signs out by default. Use `--force` only when a fresh sign-in is really needed.


## Checks

- `npm test`: type check (`tsc --noEmit`), structural checks and the offline unit and integration tests. A scripted stand-in replaces Copilot and a fake GitHub (device-flow endpoints and `GET /user`) replaces GitHub, so no network, login or browser is needed. CI runs this on every push.
- `node test/live/device.ts`: the operator's live proof of the device flow (Windows, Edge; never in CI). It starts `node src/main.ts` on 127.0.0.1 with a disposable data folder, the shared client ID and owner 51274745 on a free port from 4100 to 4199, signs in in headless Edge (disposable profile) and prints one line `DEVICE-CODE url=<link> code=<code>`; enter the code on GitHub as the owner within 15 minutes. It then checks a repository session on `dunalduck0/archon-lite-arena` (an authenticated clone, a real Copilot reply with a successful `read_file` entry, `run_command` answered "Dev container unavailable." with no marker file written on this machine, plain `git` working in the working copy, no token-shaped text in the data folder) and a chat-only session with no tool entry, and always stops the server and deletes the data folder and profile. `--url http://127.0.0.1:<port> --cookie-file <file> [--data-dir <dir>]` reuses a server you already signed in to (the file holds a `__Host-archon_session=<value>` line) and skips the sign-in; `--signin-only` stops after the sign-in. It prints one line per check and exits 1 on the first failure, never printing tokens or cookies.
- `npm run test:e2e`: browser tests in headless Microsoft Edge through Playwright (Windows, Edge installed; no browser download). Each run uses a new, empty profile folder in the temp directory and deletes it afterwards, never your everyday profile. The tests start the real server over loopback HTTPS with a throwaway self-signed certificate (Edge is told to accept it) on a free port from 4100 to 4199 (never 4110–4119 or 4190) with the scripted stand-in and an in-process fake GitHub, so no Copilot or GitHub login is needed. They sign in through the device page (status checks, **Refresh** without script, an expired and a cancelled code ending in **Try again**, another account not admitted); one sign-in test uses plain HTTP on 127.0.0.1 to show Edge keeps the `__Host-` cookies there.
- `npm run test:pg`: the store contract, migration and import tests against a real PostgreSQL named by `ARCHON_TEST_DATABASE_URL` (its database name must end in `_test`; it is reset on every run) with `ARCHON_DATABASE_PASSWORD_FILE`. CI runs it against a `postgres:17-alpine` service container. On the Ubuntu host, `npm run remote -- db test` runs it in the deployed app, and `node scripts/test-pg-ubuntu.ts` runs it on the current commit staged in `~/arena/c1/c1-pgtest-*` (removed afterwards); both use `c1_test` in `c1-pg`.
- `npm run test:remote [-- --sign-out]`: the remote check of the deployed v0.5 service (Windows, Edge, `ssh homeserver-dev` working, `c1-archon` healthy, a saved sign-in from `npm run remote -- signin`). It never starts a device flow: a missing or rejected `data/remote-session` stops it at once with one line naming `npm run remote -- signin`. It reads the deployed certificate over SSH and trusts only it for its own requests; headless Edge (a new, empty profile, the saved cookie added to it) accepts the self-signed certificate. It checks `/healthz`, that 192.168.1.55:4110 and :4144 are closed, that the saved cookie is accepted and that a signed-out `GET /` is sent to `/signin`. With read-only SQL over SSH it checks every session's author is the owner and the shown login is the owner's, and that the page lists every session. It opens the newest code-word session made before v0.4 and checks its message count and that it recalls its word. It starts a chat-only session that asks for files and must show no tool entry, and a code-word session. Then Flow 4's repository work: a new session on `dunalduck0/archon-lite-arena` (header `archon/<short-id>`) asked to write `c1-multiply.js` and its test, run `npm test` with `run_command` and commit with `git_commit`; the page must show `write_file`/`edit_file`, `run_command` and `git_commit` entries. Over SSH (read-only, no host git config or credential) it checks the branch, at least one commit no remote has, the author `dunalduck0 <51274745+dunalduck0@users.noreply.github.com>`, both files in `HEAD`, nothing pushed (no `archon/` remote-tracking ref and none on GitHub by an anonymous `ls-remote`) and that `copilot-dev` owns every file; reruns `npm test` in the worktree in a fresh `c1-dc-<short-id>-verify` container (pinned image never pulled, the runner's limits, removed on every exit) which must pass; checks no `c1-dc-*` container is left; and counts token-shaped text in the git dir, its objects, the worktree and `c1-archon`'s journal, which must all be 0 (only counts are shown). It restarts `c1-archon` and checks a new instance, the same history and the same cookie, and a follow-up that recalls the code word without containing it; the repository session, resumed, must run `npm test` in a new dev container and name `multiply`, again leaving no container. Then Flow 5: it stops `c1-pg`, checks a new message still gets a real reply, `/healthz` answers, the unit keeps its instance and the journal logs the failed save, starts it again, sends one more message, restarts and checks the reloaded history. Last, a cross-site sign-out and one without the form token must get 403 and leave the cookie working. The real **Sign out** is **not run** unless `-- --sign-out` is given; then it runs last, the old cookie must be sent to `/signin` and `data/remote-session` is deleted. Sign-out ends only that browser session (the server keeps the owner's stored GitHub sign-in), but the next `remote -- signin` then needs a new device flow, which costs a new token on the shared OAuth app, so use it sparingly. Every prompt starts with `[test:remote]` and the sessions stay on the server (the arena repository's `archon/<short-id>` branches are local to the host and never pushed). Any failure exits 1 with one line (the cookie and form token are never printed); Edge is always closed; on failure or interruption the pending control is settled, `c1-pg` is brought back with `db up` after a started stop, the service is restarted once more if it is not healthy, and the verification container is removed. It refuses to run with debug logging (`DEBUG`, `PWDEBUG`, …) switched on.
- **What the offline checks cannot prove:** `npm test` and `npm run test:e2e` use a scripted Copilot, a fake GitHub and no Docker, so they cannot show that GitHub's device flow, real Copilot replies, the dev containers on the host or the host's git work. Those are proven only by `node test/live/device.ts` (Windows) and, on Ubuntu, `npm run remote -- signin` followed by `npm run test:remote`. Dev containers run with no network, so a repository's `npm test` there cannot install packages.
