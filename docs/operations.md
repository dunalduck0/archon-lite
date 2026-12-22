# Archon-Lite operations

This is the operator guide for setup, secrets, sign-in, deployment, live checks, backup, restoration and rollback. The [README](../README.md) covers development and CI; the [design](design-docs/design.md) defines the product and its invariants.

## Conversation redaction

Identity and future Sessions callers use the shared redaction boundary before storage, logging or display; artifacts are never redacted. The MIT-licensed `redact` v0.2.0 dependency is pinned to the [GitHub release asset](https://github.com/dunalduck0/redact/releases/download/v0.2.0/redact-0.2.0.tgz), not an npm package. Its lockfile SHA-512 is `W4299Dfdxl04tYLBa8qtXreVngMZBQa/da04MBqj5MnxKm9X7optPKTqW74izLPzplWOgKczQkQYG7+kbQlTIg==`. Other locked tarballs must come from public npm; use `npm_config_replace_registry_host=npmjs` so npm does not rewrite the GitHub asset to the npm registry. CI and Docker use that setting.

The default text limit is 16,384 UTF-16 code units. Decoded JSON also defaults to 64 levels and counts strings and object keys against the same text limit; it bounds total traversal work and rejects invalid values, including cycles, sparse arrays and custom array prototypes. Callers can lower but not raise these defaults and may supply known exact secrets (at least four UTF-16 code units). Invalid or oversized content is withheld; failed logging emits only a fixed fallback, never the original content or error. Do not put secrets in command output or operator reports.

## Deploy on `homeserver-dev`

The only host is Ubuntu 26, with rootless Docker 29 and key-only, non-interactive SSH. The candidate owns `/home/copilot-dev/archon-lite-r1-m01` (source and operator files), Docker Compose project `archon-lite-r1-m01`, its `pgdata` volume (default `archon-lite-r1-m01_pgdata`), LAN port `192.168.1.55:4543` (override `APP_PORT`), temporary restore containers/volumes prefixed `archon-lite-r1-m01-restore-`, and retained recovery volumes prefixed `archon-lite-r1-m01-recovery-`. The application publishes **only HTTPS**. PostgreSQL is on an internal network, has no published port and is not on the Web network. The app and readiness command use the shared private socket and restricted runtime role; roster admission uses a separate operator role and password on the private database network. Privileged setup and migrations use separate credentials and that network. No Docker socket or host networking is mounted.

### Operator prerequisites

The workspace owner must provide or authorize setup of a self-signed certificate for `192.168.1.55` (SAN `IP:192.168.1.55`), the matching private key and Windows trust for that certificate. The owner also manages database secrets; no secret belongs in Git, logs or this document. Under the candidate directory, create the protected files:

```sh
mkdir -p /home/copilot-dev/archon-lite-r1-m01/deploy/secrets
chmod 700 /home/copilot-dev/archon-lite-r1-m01/deploy/secrets
# Operator places the supplied certificate/key and independent random passwords here:
# deploy/secrets/tls-cert.pem
# deploy/secrets/tls-key.pem
# deploy/secrets/postgres-password
# deploy/secrets/postgres-migration-password
# deploy/secrets/postgres-operator-password
# deploy/secrets/github-client-id   (public OAuth client ID; see GitHub sign-in)
chmod 644 /home/copilot-dev/archon-lite-r1-m01/deploy/secrets/tls-cert.pem
chmod 644 /home/copilot-dev/archon-lite-r1-m01/deploy/secrets/tls-key.pem
chmod 644 /home/copilot-dev/archon-lite-r1-m01/deploy/secrets/postgres-password
chmod 644 /home/copilot-dev/archon-lite-r1-m01/deploy/secrets/postgres-migration-password
chmod 644 /home/copilot-dev/archon-lite-r1-m01/deploy/secrets/postgres-operator-password
chmod 644 /home/copilot-dev/archon-lite-r1-m01/deploy/secrets/github-client-id
```

The candidate and `deploy/secrets` parents are `0700`: only the candidate owner can reach these files; `0644` lets the non-root container users read the individual mounted files. Docker rootless maps the host owner to container root, not the non-root service users. Do not make either parent publicly traversable. The Git-ignored `deploy/secrets/` is the exact location Compose mounts; the public client ID is separate from the protected TLS key and passwords. Back up the protected deployment key and certificate separately in the workspace owner's protected store; never include them in database backups or Git. Retain their restricted access and test restoration separately. The candidate TLS key is not a GitHub credential. GitHub sign-in uses only the OAuth app's public client ID and no client secret.

Secret recipients:

| File | Recipients |
|---|---|
| `deploy/secrets/tls-cert.pem`, `deploy/secrets/tls-key.pem` | `app` only; mounted read-only at `/run/archon/tls/` |
| `deploy/secrets/github-client-id` | `app` only; public OAuth client ID, no client secret |
| `deploy/secrets/postgres-password` | PostgreSQL and `db-setup` only; existing superuser password, never the app |
| `deploy/secrets/postgres-migration-password` | `db-setup` (sets it) and `db-migrate` (uses it) only; must differ from the superuser password |
| `deploy/secrets/postgres-operator-password` | `db-setup` (sets it) and `identity-admin` (uses it) only; must differ from the other passwords |

The app and `db-check` use `archon_app` through the private Unix socket without passwords. The socket accepts only `archon_app` for database `archon`; it rejects `archon`, `archon_migrate` and `archon_operator` there, even with a valid password. `identity-admin` uses `archon_operator` and its separate password on the private database network. `archon_migrate` owns Identity tables and can migrate; `archon_app` can update member logins and use session data but cannot admit members or change account IDs. The superuser is reserved for setup and backup/restore. Do not give it to Web or Identity.

### Transfer, start and verify

From Windows in the feature worktree (only the pinned commit is transferred):

```powershell
git -c core.autocrlf=false archive --format=tar -o "$env:TEMP\archon-lite-r1-m01.tar" HEAD
ssh homeserver-dev 'mkdir -p /home/copilot-dev/archon-lite-r1-m01 && chmod 700 /home/copilot-dev/archon-lite-r1-m01'
scp "$env:TEMP\archon-lite-r1-m01.tar" homeserver-dev:/home/copilot-dev/archon-lite-r1-m01/source.tar
ssh homeserver-dev 'tar -xf /home/copilot-dev/archon-lite-r1-m01/source.tar -C /home/copilot-dev/archon-lite-r1-m01'
```

After the owner supplies the protected files, from Windows:

```powershell
ssh homeserver-dev 'cd /home/copilot-dev/archon-lite-r1-m01 && docker compose -f deploy/compose.yaml up -d --build'
ssh homeserver-dev 'cd /home/copilot-dev/archon-lite-r1-m01 && docker compose -f deploy/compose.yaml ps -a'
ssh homeserver-dev 'cd /home/copilot-dev/archon-lite-r1-m01 && docker compose -f deploy/compose.yaml --profile operator run --rm db-check'
ssh homeserver-dev 'cd /home/copilot-dev/archon-lite-r1-m01 && docker compose -f deploy/compose.yaml ps'
ssh homeserver-dev 'curl -fsS --cacert /home/copilot-dev/archon-lite-r1-m01/deploy/secrets/tls-cert.pem https://192.168.1.55:4543/health'
```

`db-setup` and `db-migrate` must exit successfully; `db-check` must print `PostgreSQL 17 ready` using the same socket and role as the app. It verifies denied privileged operations and refused superuser/migration socket logins. The HTTPS health response is `{"status":"ok"}` and intentionally exposes no database or container state. For an upgrade, back up first, supply the new independent migration password, then run the same commands. Setup transfers ownership of existing Identity tables, preserves the roster and grants only runtime data access; it does not reinitialize PostgreSQL or delete any volume. To open the real application on Windows, launch a **new disposable Edge profile**, never the everyday one:

```powershell
$profile = Join-Path $env:TEMP ("archon-edge-" + [guid]::NewGuid())
New-Item -ItemType Directory $profile | Out-Null
Start-Process 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe' -ArgumentList @("--user-data-dir=$profile", '--no-first-run', '--no-default-browser-check', 'https://192.168.1.55:4543/')
```

Verify the padlock/trusted certificate and `Sign in with GitHub` as the only provider. Sign-in and admission are described under [GitHub sign-in](#github-sign-in). Check the collapsible sidebar and that `/health` is generic. Close the disposable Edge process and remove its profile when finished, unless a user-sign-in pause is active.

### Restart and restore

Restart both services in the documented candidate without changing the host:

```powershell
ssh homeserver-dev 'cd /home/copilot-dev/archon-lite-r1-m01 && docker compose -f deploy/compose.yaml restart app postgres'
ssh homeserver-dev 'cd /home/copilot-dev/archon-lite-r1-m01 && docker compose -f deploy/compose.yaml --profile operator run --rm db-check'
ssh homeserver-dev 'curl -fsS --cacert /home/copilot-dev/archon-lite-r1-m01/deploy/secrets/tls-cert.pem https://192.168.1.55:4543/health'
```

Back up PostgreSQL (custom format; file mode `0600`):

```powershell
ssh homeserver-dev 'cd /home/copilot-dev/archon-lite-r1-m01 && bash deploy/backup.sh'
```

Verify an isolated restore. The script starts PostgreSQL 17 on `--network none`, with a new temporary volume, bootstraps restricted roles (database backups do not include cluster roles), restores the backup, reapplies role grants and checks runtime socket access and refused privileged logins. It waits for TCP loopback, not PostgreSQL's temporary socket-only initialization server. It deletes only its own temporary container and volume on exit. To verify a known data row too, set `RESTORE_CHECK_SQL` to a read-only Boolean query that must return exactly one `t` (true); empty, false or multiple results fail. The query is not logged by the script.

```powershell
ssh homeserver-dev 'cd /home/copilot-dev/archon-lite-r1-m01 && bash deploy/restore-check.sh deploy/backups/<backup-file>.dump'
```

For full recovery, use the separate executable `deploy/recover.sh`. It restores to a new, retained candidate-prefixed volume and verifies PostgreSQL 17 plus optional data. The previous volume is never deleted. With `ACTIVATE=1`, it stops only the candidate app/PostgreSQL, recreates both against the retained volume and runs the private database readiness check:

```powershell
ssh homeserver-dev 'cd /home/copilot-dev/archon-lite-r1-m01 && ACTIVATE=1 RESTORE_CHECK_SQL="SELECT true" bash deploy/recover.sh deploy/backups/<backup-file>.dump'
```

For a known record use a Boolean SQL check instead of `SELECT true`. The script prints the retained volume name, e.g. `archon-lite-r1-m01-recovery-<id>`, and, when activating, the exact previous mounted volume as `Rollback volume: <name>`. It stops the isolated PostgreSQL instance before activating the retained volume. It explicitly reruns setup and migrations on the activated cluster so the protected migration password is restored, then starts the app and verifies runtime access. After the private database readiness check passes, the script owns candidate-only, Git-ignored `deploy/.env`: it rewrites that file with only `PG_VOLUME=<retained-volume>`. Do not put other settings there. Compose reads the file automatically for later commands from the candidate root; no manual update is needed. To roll back, run from the candidate root:

```sh
export PG_VOLUME=<printed-rollback-volume>
docker compose -f deploy/compose.yaml stop app postgres
docker compose -f deploy/compose.yaml up -d --force-recreate postgres
docker compose -f deploy/compose.yaml run --rm db-setup
docker compose -f deploy/compose.yaml run --rm db-migrate
docker compose -f deploy/compose.yaml up -d --force-recreate app
docker compose -f deploy/compose.yaml --profile operator run --rm db-check
bash deploy/persist-volume.sh "$PG_VOLUME"
```

This works after successive recoveries, not just the initial `archon-lite-r1-m01_pgdata` volume. The candidate's keys/certificate must be restored separately from the protected operator store. PostgreSQL superuser password changes after initialization require coordinated database/secret rotation by the owner; editing only the mounted file is not sufficient. The migration password is set from its separate file whenever setup runs. Do not delete any volume without a verified backup.

**DECISION:** Node terminates TLS directly; no proxy is needed for one application. `GET /health` is deliberately independent of PostgreSQL, and `db-check` is a private operator command; Web itself never queries the database (Identity reaches it through the socket described under GitHub sign-in). The signed-out page follows the OS theme by default and also offers an explicit theme choice.

## GitHub sign-in

Identity signs members in with GitHub's [device flow](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#device-flow). It requests **no scopes**, so sign-in grants no Copilot or repository access, and it needs no client secret or callback URL. Identity keeps the GitHub token only long enough to read the account's numeric ID and login, then discards it. PostgreSQL stores the admitted account IDs, each member's last login and SHA-256 hashes of browser session tokens, never GitHub tokens. Logs pass through redaction first; if redaction fails, the content is withheld.

1. **OAuth app (workspace owner).** Register a GitHub OAuth app with **Enable Device Flow** checked; no callback is used. Put its client ID on one line in `deploy/secrets/github-client-id` (mode `0644`). The client ID is public, not a secret; the app needs no client secret. Restart the app after changing it.
2. **Sign in.** In Edge, open `https://192.168.1.55:4543/` and select **Sign in with GitHub**. Lite shows a one-time code and an **Open GitHub** link that opens `https://github.com/login/device` in a new tab. Lite tries to copy the code automatically; if clipboard access is denied, select **Copy code** or copy the displayed code manually. **Open GitHub** also retries copying when needed. Paste the code in GitHub and authorize there; do not share the code in chat or logs. The Lite tab checks GitHub every few seconds and continues by itself; if you manually select the code, polling pauses until you copy it or clear the selection or focus. An account that is not on the roster sees only **Not admitted**; the app log records `GitHub account <id> is not admitted`, which gives the operator the verified account ID (`ssh homeserver-dev 'cd /home/copilot-dev/archon-lite-r1-m01 && docker compose -f deploy/compose.yaml logs app | grep "not admitted"'`).
3. **Admit (workspace owner).** Admission uses the verified numeric GitHub account ID, never a login:

   ```powershell
   ssh homeserver-dev 'cd /home/copilot-dev/archon-lite-r1-m01 && docker compose -f deploy/compose.yaml --profile operator run --rm identity-admin admit <github-account-id>'
   ssh homeserver-dev 'cd /home/copilot-dev/archon-lite-r1-m01 && docker compose -f deploy/compose.yaml --profile operator run --rm identity-admin list'
   ```

   The roster starts limited to two accounts. Only the workspace owner may approve more, by running `admit` with `ROSTER_LIMIT=<n>` set in the same shell command; values above 10 are rejected (INV-7). Concurrent admissions are serialized in PostgreSQL, so two requests cannot both take the last place. Member removal is deferred by the design.
4. **Stay signed in and sign out.** Sign-in lasts 30 days in that browser, across refreshes, tabs and restarts, and is rechecked against the roster on every protected request. The avatar at the bottom of the sidebar opens a menu with the login and **Sign out**. Sign out ends the sign-in in this browser only. It requires a per-session form value and a same-origin request, so another site cannot trigger it. Signing out also cancels a GitHub sign-in this browser started but has not finished. While a browser is signed in, **Sign in with GitHub** starts nothing and returns to the workspace.

### Theme and clipboard checks

The **Theme** control is available before sign-in and in the account menu after sign-in. **System** is the default and follows OS theme changes without reloading; **Light** and **Dark** override the OS. The choice is remembered in the browser and synchronized across same-origin tabs. It is not tied to a GitHub account.

Use a fresh disposable Edge profile for the live checks, not the everyday profile. Open two tabs on the same candidate origin and confirm that a theme change updates both without a reload, survives a refresh and follows OS changes only when **System** is selected. Check a paste-only GitHub sign-in in that profile: select **Sign in with GitHub**, then **Open GitHub**, and paste in GitHub without manually selecting or copying the code. In another clean disposable profile, deny clipboard writes for the candidate origin and confirm that manual copying still completes sign-in. Only the user handles GitHub authorization; never paste a device code, token or cookie into chat or logs. The clipboard is not repeatedly overwritten while polling; manual selection pauses polling until copying or clearing selection/focus.

Browsers scope cookies to the host, not the port. Deployments that share `192.168.1.55` on different ports therefore share sign-in cookies within one browser profile: one deployment receives the other's cookie, and signing in or out of one can sign the browser out of the other. Use a separate Edge profile for each deployment on the same address, such as a fresh disposable profile per candidate.

See [operator prerequisites](#operator-prerequisites) for the role and secret recipients. The app's outbound HTTPS reaches `github.com` and `api.github.com`.

**DECISION:** Sign-in uses GitHub's device flow, not the web redirect flow. The workspace's OAuth app is shared with other candidates and has no client secret, and its callback URL belongs to another deployment. The device flow needs neither, and the pending sign-in stays bound to the browser that started it. **DECISION:** The app server connects to PostgreSQL through the private socket volume, so the web-facing container stays off the database network.