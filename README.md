# Archon-Lite

Self-hosted coding agent for a small team. Release 1 provides a private workspace that admitted members sign in to with GitHub; Sessions arrive in Release 2. The only browser interface is Sessions; the application is deployed on Ubuntu, not Windows.

## Development and gate

Use Node.js 24 and npm. From the repository root:

```sh
npm ci
npm run gate
```

The gate typechecks, builds and tests. Integration tests require real PostgreSQL 17; they never fake it. For a standalone local PostgreSQL 17 (no host port needed when using a container network), set `PGHOST`, `PGPORT` (default `5432`), `PGUSER=archon`, `PGDATABASE=archon` and `PGPASSWORD` or `PGPASSWORD_FILE`. The CI service uses a disposable test-only database credential. Web-only tests can run with `npm run build && node --test tests/web/*.test.mjs`. To force the public registry if a developer npmrc points elsewhere, set `npm_config_registry=https://registry.npmjs.org` and `npm_config_replace_registry_host=always`; CI and Docker set both explicitly. The gate rejects non-public tarballs and non-SHA-512 integrity values.

## PostgreSQL 17 and CI mirror

Both deployment and CI use the official `postgres:17-bookworm` multi-platform image, pinned to `sha256:b05ed042e6779f57c6a9b67eb475035c254a7ac8b6dfb1280491aa5bd83da3b8`. The application image is `node:24-bookworm-slim`, pinned in `deploy/Dockerfile`. No PostgreSQL 16 or pgvector image is required. The CI **PostgreSQL mirror** job uses `skopeo copy --all` to preserve that digest and all architectures in `ghcr.io/dunalduck0/archon-lite/postgres:17-bookworm`; **Linux Verification Gate (Offline + Docker/Postgres Integration)** consumes that mirror and runs the policy hooks, `npm ci` and `npm run gate`. Publication is restricted to a push of `main`, with its login action pinned by commit SHA; feature branches and PRs only read the mirror. The mirror is linked to this repository through GitHub Actions on first publication; if GitHub does not automatically link it, the package owner must grant this repository Actions **Read** access in Package settings → Manage Actions access. Set the package public if fork PRs must pull it; fork tokens cannot publish to this package. The mirror job is idempotent and verifies the index digest after copying. For a new digest, update both `deploy/compose.yaml` and `.github/workflows/ci.yml` together.

`pg_textsearch` compatibility checked against its [upstream README](https://github.com/timescale/pg_textsearch#postgresql-version-compatibility): it supports PostgreSQL 17, 18 and 19; Linux prebuilt binaries exist for amd64 and arm64. The host is x86_64 (amd64); the chosen official PostgreSQL 17 image is multi-platform, including amd64 and arm64. Source builds use `pg_config`/PGXS and matching PostgreSQL 17 development headers (`postgresql-server-dev-17`), `make` and a compiler; the official runtime image alone is not a build environment. The extension must be in `shared_preload_libraries` and the server restarted, then `CREATE EXTENSION pg_textsearch` in the target database. R1 does not install or enable it; R5 should build it into a dedicated PostgreSQL 17 image with matching headers or use a compatible prebuilt binary, verify it on amd64 and preserve the digest. The version and ABI must match PostgreSQL 17.

## Deploy on `homeserver-dev`

The only host is Ubuntu 26, with rootless Docker 29 and key-only, non-interactive SSH. The candidate owns `/home/copilot-dev/archon-lite-r1-m01` (source and operator files), Docker Compose project `archon-lite-r1-m01`, its `pgdata` volume (default `archon-lite-r1-m01_pgdata`), LAN port `192.168.1.55:4543` (override `APP_PORT`), temporary restore containers/volumes prefixed `archon-lite-r1-m01-restore-`, and retained recovery volumes prefixed `archon-lite-r1-m01-recovery-`. The application publishes **only HTTPS**. PostgreSQL is on an internal network, has no published port and is not on the Web network. The operator readiness service is separate, profile `operator`, and only it receives the database secret. No Docker socket or host networking is mounted.

### Operator prerequisites

The workspace owner must provide or authorize setup of a self-signed certificate for `192.168.1.55` (SAN `IP:192.168.1.55`), the matching private key and Windows trust for that certificate. The owner also manages database secrets; no secret belongs in Git, logs or this document. Under the candidate directory, create the protected files:

```sh
mkdir -p /home/copilot-dev/archon-lite-r1-m01/deploy/secrets
chmod 700 /home/copilot-dev/archon-lite-r1-m01/deploy/secrets
# Operator places the supplied certificate/key and a random database password here:
# deploy/secrets/tls-cert.pem
# deploy/secrets/tls-key.pem
# deploy/secrets/postgres-password
# deploy/secrets/github-client-id   (public OAuth client ID; see GitHub sign-in)
chmod 644 /home/copilot-dev/archon-lite-r1-m01/deploy/secrets/tls-cert.pem
chmod 644 /home/copilot-dev/archon-lite-r1-m01/deploy/secrets/tls-key.pem
chmod 644 /home/copilot-dev/archon-lite-r1-m01/deploy/secrets/postgres-password
chmod 644 /home/copilot-dev/archon-lite-r1-m01/deploy/secrets/github-client-id
```

The host parent is `0700`: only the candidate owner can reach these files; `0644` lets the non-root container users read the individual mounted files. Docker rootless maps the host owner to container root, not the non-root service users. Do not make the parent publicly traversable or put keys in the Compose project checkout. Back up the protected deployment key and certificate separately in the workspace owner's protected store; never include them in database backups or Git. Retain their restricted access and test restoration separately. The candidate TLS key is not a GitHub credential. GitHub sign-in uses only the OAuth app's public client ID and no client secret.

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
ssh homeserver-dev 'cd /home/copilot-dev/archon-lite-r1-m01 && docker compose -f deploy/compose.yaml --profile operator run --rm db-check'
ssh homeserver-dev 'cd /home/copilot-dev/archon-lite-r1-m01 && docker compose -f deploy/compose.yaml ps'
ssh homeserver-dev 'curl -fsS --cacert /home/copilot-dev/archon-lite-r1-m01/deploy/secrets/tls-cert.pem https://192.168.1.55:4543/health'
```

`db-check` must print `PostgreSQL 17 ready`; the HTTPS health response is `{"status":"ok"}` and intentionally exposes no database or container state. To open the real application on Windows, launch a **new disposable Edge profile**, never the everyday one:

```powershell
$profile = Join-Path $env:TEMP ("archon-edge-" + [guid]::NewGuid())
New-Item -ItemType Directory $profile | Out-Null
Start-Process 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe' -ArgumentList @("--user-data-dir=$profile", '--no-first-run', '--no-default-browser-check', 'https://192.168.1.55:4543/')
```

Verify the padlock/trusted certificate and `Sign in with GitHub` as the only provider. Sign-in and admission are described under [GitHub sign-in](#github-sign-in). Check the collapsible sidebar and that `/health` is generic. Close the disposable Edge process and remove its profile when finished, unless a user-sign-in pause is active (not applicable to M-01).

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

Verify an isolated restore. The script starts PostgreSQL 17 on `--network none`, with a new temporary volume, restores the backup and queries its version/database. It waits for TCP loopback, not PostgreSQL's temporary socket-only initialization server. It deletes only its own temporary container and volume on exit. To verify a known data row too, set `RESTORE_CHECK_SQL` to a read-only Boolean query that must return exactly one `t` (true); empty, false or multiple results fail. The query is not logged by the script.

```powershell
ssh homeserver-dev 'cd /home/copilot-dev/archon-lite-r1-m01 && bash deploy/restore-check.sh deploy/backups/<backup-file>.dump'
```

For full recovery, use the separate executable `deploy/recover.sh`. It restores to a new, retained candidate-prefixed volume and verifies PostgreSQL 17 plus optional data. The previous volume is never deleted. With `ACTIVATE=1`, it stops only the candidate app/PostgreSQL, recreates both against the retained volume and runs the private database readiness check:

```powershell
ssh homeserver-dev 'cd /home/copilot-dev/archon-lite-r1-m01 && ACTIVATE=1 RESTORE_CHECK_SQL="SELECT true" bash deploy/recover.sh deploy/backups/<backup-file>.dump'
```

For a known record use a Boolean SQL check instead of `SELECT true`. The script prints the retained volume name, e.g. `archon-lite-r1-m01-recovery-<id>`, and, when activating, the exact previous mounted volume as `Rollback volume: <name>`. It stops the isolated PostgreSQL instance before activating the retained volume. After the private database readiness check passes, the script owns candidate-only, Git-ignored `deploy/.env`: it rewrites that file with only `PG_VOLUME=<retained-volume>`. Do not put other settings there. Compose reads the file automatically for later commands from the candidate root; no manual update is needed. To roll back, run `PG_VOLUME=<printed-rollback-volume> docker compose -f deploy/compose.yaml up -d --force-recreate postgres app`, then run `bash deploy/persist-volume.sh <printed-rollback-volume>` from the candidate root to persist that selection for later commands. This works after successive recoveries, not just the initial `archon-lite-r1-m01_pgdata` volume. The candidate's keys/certificate must be restored separately from the protected operator store. PostgreSQL password changes after initialization require coordinated database/secret rotation by the owner; editing only the mounted file is not sufficient. Do not delete any volume without a verified backup.

**DECISION:** Node terminates TLS directly; no proxy is needed for one application. `GET /health` is deliberately independent of PostgreSQL, and `db-check` is a private operator command; Web itself never queries the database (Identity reaches it through the socket described under GitHub sign-in). The R1 signed-out page follows system light/dark preference without introducing a theme control; M-02 owns authentication.

## GitHub sign-in

Identity signs members in with GitHub's [device flow](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#device-flow). It requests **no scopes**, so sign-in grants no Copilot or repository access, and it needs no client secret or callback URL. Identity keeps the GitHub token only long enough to read the account's numeric ID and login, then discards it. PostgreSQL stores the admitted account IDs, each member's last login and SHA-256 hashes of browser session tokens, never GitHub tokens. Logs pass through redaction first; if redaction fails, the content is withheld.

1. **OAuth app (workspace owner).** Register a GitHub OAuth app with **Enable Device Flow** checked; no callback is used. Put its client ID on one line in `deploy/secrets/github-client-id` (mode `0644`). The client ID is public, not a secret; the app needs no client secret. Restart the app after changing it.
2. **Sign in.** In Edge, open `https://192.168.1.55:4543/` and select **Sign in with GitHub**. Lite shows a one-time code and an **Open GitHub** link that opens `https://github.com/login/device` in a new tab. Enter the code there and authorize. The Lite tab checks GitHub every few seconds and continues by itself. An account that is not on the roster sees only **Not admitted**; the app log records `GitHub account <id> is not admitted`, which gives the operator the verified account ID (`ssh homeserver-dev 'cd /home/copilot-dev/archon-lite-r1-m01 && docker compose -f deploy/compose.yaml logs app | grep "not admitted"'`).
3. **Admit (workspace owner).** Admission uses the verified numeric GitHub account ID, never a login:

   ```powershell
   ssh homeserver-dev 'cd /home/copilot-dev/archon-lite-r1-m01 && docker compose -f deploy/compose.yaml --profile operator run --rm identity-admin admit <github-account-id>'
   ssh homeserver-dev 'cd /home/copilot-dev/archon-lite-r1-m01 && docker compose -f deploy/compose.yaml --profile operator run --rm identity-admin list'
   ```

   The roster starts limited to two accounts. Only the workspace owner may approve more, by running `admit` with `ROSTER_LIMIT=<n>` set in the same shell command; values above 10 are rejected (INV-7). Concurrent admissions are serialized in PostgreSQL, so two requests cannot both take the last place. Member removal is deferred by the design.
4. **Stay signed in and sign out.** Sign-in lasts 30 days in that browser, across refreshes, tabs and restarts, and is rechecked against the roster on every protected request. The avatar at the bottom of the sidebar opens a menu with the login and **Sign out**. Sign out ends the sign-in in this browser only. It requires a per-session form value and a same-origin request, so another site cannot trigger it. Signing out also cancels a GitHub sign-in this browser started but has not finished. While a browser is signed in, **Sign in with GitHub** starts nothing and returns to the workspace.

Browsers scope cookies to the host, not the port. Deployments that share `192.168.1.55` on different ports therefore share sign-in cookies within one browser profile: one deployment receives the other's cookie, and signing in or out of one can sign the browser out of the other. Use a separate Edge profile for each deployment on the same address, such as a fresh disposable profile per candidate.

PostgreSQL, the `db-check` readiness command and the operator-only `identity-admin` service receive the database password file and join the private database network. The app receives neither: it reaches PostgreSQL only through a Unix socket in the `pgsocket` volume shared with the PostgreSQL container, and no database port is published. The app's outbound HTTPS reaches `github.com` and `api.github.com`.

**DECISION:** Sign-in uses GitHub's device flow, not the web redirect flow. The workspace's OAuth app is shared with other candidates and has no client secret, and its callback URL belongs to another deployment. The device flow needs neither, and the pending sign-in stays bound to the browser that started it. **DECISION:** The app server connects to PostgreSQL through the private socket volume, so the web-facing container stays off the database network.