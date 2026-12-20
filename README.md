# archon-lite
Compact, local-first, Linux-first coding-agent harness running 24/7 on Ubuntu 26 Server (sessions-only), accessed via browser over LAN / Tailscale HTTPS.

Each version's working design lives at `docs/design-docs/design.md` and grows toward the read-only v1.0 target in [`docs/target/`](docs/target/README.md).

## Arena c4: Windows localhost chat

Requires Node 24 or newer, Windows, and the authenticated `copilot.exe` 1.0.129 on `PATH`. The project pins `@microsoft/copilot-sdk` 2.0.13-preview.3; this official preview supports the installed CLI's protocol 4. The older `@github/copilot-sdk` stable package supports only protocol 3.

```powershell
npm ci --cache .\node_modules\.cache\c4-npm
npm start
```

Open the exact `127.0.0.1` URL printed on startup. The server prefers port 4401 and stays in 4400–4499. Stop it with Ctrl+C. Tabs share a single conversation, and restoring a pending turn does not send the prompt again. If Copilot is missing, unauthenticated, or cannot be safely restricted, the app reports unavailability without a fallback. A timed-out or uncertain turn keeps visible history but discards model context. Only your next explicit submission starts a fresh context.

The app keeps its transcript in memory. The CLI/SDK was observed writing synthetic conversation content to a local event log inside the disposable runtime directory. The app removes that directory when it retires the runtime during normal cleanup. An abrupt termination may leave it behind. Copilot service-side retention was not verified.

### Verification

```powershell
npm run gate                 # Credential-free typecheck and deterministic HTTP and lifecycle tests
npm run test:edge            # Windows: deterministic app fixture in fresh headless Microsoft Edge
npm run verify:restrictions  # Windows: production restriction readback without using login or sending a prompt
npm run verify:live          # Windows: authenticated synthetic first reply and contextual follow-up
```

The restriction check reads back the empty tool and MCP registries, manual permission posture, and non-Git workspace from the actual CLI. It exercises the configured denial callback directly; it does not observe a permission request from the CLI. The live runner uses only synthetic text and is separate from the credential-free gate.

## Arena c4: Ubuntu HTTPS Sessions

On `homeserver-dev`, deploy under `~/arena/c4` without sudo. Use Node 24+, the installed arena CLI at `~/arena/c4/c4-tools/node_modules/.bin/copilot`, and the pinned SDK. Set these variables to absolute paths within the arena:

| Variable | Input |
| --- | --- |
| `C4_DATABASE_FILE` | Owner-only `0600` JSON file with exactly `port`, `database`, `user` and `password`. The host is fixed to `127.0.0.1`; choose port `4435` or another free port in 4400–4499 other than 4434. Use a c4-prefixed database and a separate random database password (32–512 printable non-space ASCII characters). |
| `C4_RUNTIME_DIR` | Separate private `0700` directory for disposable CLI state. |
| `C4_TLS_CERT_FILE`, `C4_TLS_KEY_FILE` | Owner-only TLS files; the certificate must identify `192.168.1.55`. |
| `C4_BROWSER_IDENTITIES_FILE` | Owner-only `0600` JSON file with exactly `alice` and `bob`, each a different independently generated, random, 32–512 character printable non-space ASCII secret. Keep it outside the checkout and runtime. |

With no auth-source setting, neither identity can send. For the authorized arena only, run as `copilot-dev`, leave `C4_COPILOT_LOGIN_DIR` unset and set `C4_COPILOT_AUTH_SOURCE=arena-existing`. This explicitly binds **Alice only** to the existing `gh` login through the official CLI, in place, without importing a token. Any other source or simultaneous login directory is rejected; no default or fallback provider is used. The account's existing user D-Bus session must be available:

```sh
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
test -S "$XDG_RUNTIME_DIR/bus"
unset C4_COPILOT_LOGIN_DIR
export C4_COPILOT_AUTH_SOURCE=arena-existing
node tests/c4-restrictions.ts --authenticated  # qualification only; no prompt
node src/server/start-hosted.ts                # direct supervised child; no npm startup writes
```

Run from the matching Ubuntu candidate with the private file variables above set and dependencies already installed with `npm ci --cache "$HOME/arena/c4/<private-run-dir>/npm-cache"`. Wait for the exact `https://192.168.1.55:4434` bind line, then confirm an authenticated Sessions list. Use direct HTTPS and pin only the disposable test certificate's SPKI in Edge; never bypass validation globally. Stop the owned process with SIGTERM, wait for exit and listener release, and use the same private settings and database volume to restart. An uncertain database result blocks all workspace access until an explicit restart. After restart check both stale cookies fail, then sign in and read the committed history; pending turns are marked interrupted and no SDK context is opened on restart.

The two browser secrets are a local stand-in, not GitHub authentication or Copilot credentials. Both actors belong to the shared workspace; a copied session link is not a credential. Claim controls the next submission, not an accepted turn's author. An unbound Bob can read and claim but cannot send. One accepted turn runs globally; failures and restarts preserve history without replay. Browser sessions expire after eight hours; sign-out affects only the current browser session, and restarting the app invalidates all browser sessions.

### Provision private PostgreSQL

Use the installed `postgres:17-alpine` image in rootless Docker. Choose unused c4-prefixed names for the container, database and private named volume. Mount the persistent volume at `/var/lib/postgresql/data` and publish only `127.0.0.1:4435:5432` (or your chosen free port). Set `--memory 512m` and `--pull=never`. Initialize SCRAM host authentication with `POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256`; mount a private password file read-only and use `POSTGRES_PASSWORD_FILE` pointing to that mount, not the password itself on a command line. Set `POSTGRES_DB` to the chosen database name and keep PostgreSQL's `fsync` and synchronous commit enabled.

Keep SQL and parameter logging disabled: use `-c log_statement=none -c log_min_error_statement=panic -c log_error_verbosity=terse -c log_parameter_max_length=0 -c log_parameter_max_length_on_error=0`. Use a database-local app role that can create and own the transcript table but has no cluster administration privileges. Enter passwords via private files or an interactive `psql` prompt; do not put them in URLs, arguments, browser inputs or logs. Keep private settings and TLS inputs under `~/arena/c4`, outside the checkout and disposable CLI runtime. Confirm the container's actual memory and mount settings, private loopback bind, authenticated TCP access and wrong-password refusal before startup.

### Cut over the v0.3 singleton before starting Sessions

1. Stop the v0.3 writer and keep both versions stopped through verification. Back up the intended private database with an authenticated `pg_dump` to a protected location outside the checkout. Verify that the dump restores into a separate private database; preserve the backup unchanged. For a v0.2 disk transcript, first follow the [released v0.3 import](docs/versions/design-v0.3.md#5-one-time-import-and-rollback) using v0.3. The Sessions importer does not accept `C4_IMPORT_SOURCE_FILE` or read disks for history.
2. Set `C4_DATABASE_FILE` to settings for the **same database** as the v0.3 singleton. Set `C4_IMPORT_OWNER_FILE` to an absolute path inside `~/arena/c4`, outside the checkout, to an app-user-owned `0600` regular file with no hard links. Its entire contents must be `alice` or `bob` (an optional final newline is accepted). Choose the owner deliberately: the imported turns are legacy history attributed to that owner, not verified per-message identities. Run `npm run import:hosted` with a private `npm_config_cache`. It refuses a missing or malformed singleton rather than creating an empty workspace.
3. Require a successful exit. From a separate private SQL connection, check that the version-1 source is unchanged and the marker points to one `Imported transcript` session with the intended claimant and legacy attribution. Before first startup, compare message counts and pending state without printing any message or digest:

   ```sql
   SELECT version, jsonb_array_length(payload->'messages') AS messages,
          (payload->>'pending')::boolean AS pending
   FROM public.c4_transcript WHERE singleton;

   SELECT m.owner, s.claimant, count(t.position) + count(t.reply) AS messages,
          coalesce(bool_or(t.status = 'pending'), false) AS pending,
          coalesce(bool_and(t.legacy AND t.author = m.owner), true) AS legacy_attribution
   FROM public.c4_cutover m JOIN public.c4_session s ON s.id = m.session_id
   LEFT JOIN public.c4_turn t ON t.session_id = s.id
   GROUP BY m.owner, s.claimant;
   ```

   Both result rows must agree on message count and pending state. Confirm the two member rows and compare saved order and final failure, if any, against the backup using private SQL without logging content. An identical retry is a no-op even after later turns or claims. A different source, owner, or preinitialized unmarked destination is refused. If the import cannot be confirmed, keep both versions stopped and inspect rather than assuming rollback. On Sessions startup, pending history is interrupted before serving and never replayed.

Never start v0.3 against a cut-over database. To roll back, stop Sessions, preserve the post-cutover database, and explicitly restore the pre-cutover backup into a separate private database for v0.3. The restore excludes later Sessions turns and claims; there is no reverse migration. Ubuntu `npm run test:cutover` exercises the boundary only on a disposable PostgreSQL instance.

Ubuntu `npm run test:hosted` runs cutover and actual HTTPS tests serially on disposable PostgreSQL. For the offline browser checkpoint, run `npm run verify:restart:hosted -- --offline /absolute/path/to/private-c4-tls-dir` on Ubuntu with both fixed ports free. The disposable directory must be under `~/arena/c4`, outside the checkout, with owner-only `cert.pem` and `key.pem`, and reserved for this run. Set `C4_TLS_SPKI` in Windows to the supervisor's printed pin and run `npm run verify:hosted -- --offline`. At the browser checkpoint signal only the reported Ubuntu supervisor PID with `SIGUSR1`. The supervisor checks relational history and claims independently across restarts. Stop it with `SIGTERM` once both profiles verify stale-session rejection and restored history. This offline path uses only synthetic identities and does not qualify Copilot.

For the live checkpoint, add a disposable `identities.json` to the same private TLS directory and configure the authorized arena provider and private `C4_RUNTIME_DIR`. Run `node tests/c4-restart-hosted.ts --live /absolute/path/to/private-c4-tls-dir` on Ubuntu. In Windows, set `C4_TLS_SPKI` and `C4_BROWSER_IDENTITIES_FILE` (a private copy of the disposable web credentials only), then run `node tests\c4-verify-hosted.ts` without `--offline`. The same signals coordinate an app and database restart. The new session must contain exactly two completed Alice turns; Bob's claim cannot make his unbound send succeed. Delete the disposable web credentials after verified shutdown.
