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

## Arena c4: Ubuntu HTTPS chat

On `homeserver-dev`, deploy under `~/arena/c4` without sudo. Use Node 24+, the installed arena CLI at `~/arena/c4/c4-tools/node_modules/.bin/copilot`, and the pinned SDK. Set these variables to absolute paths within the arena:

| Variable | Input |
| --- | --- |
| `C4_DATABASE_FILE` | Owner-only `0600` JSON file with exactly `port`, `database`, `user` and `password`. The host is fixed to `127.0.0.1`; choose port `4435` or another free port in 4400–4499 other than 4434. Use a c4-prefixed database and a separate random database password (32–512 printable non-space ASCII characters). |
| `C4_RUNTIME_DIR` | Separate private `0700` directory for disposable CLI state. |
| `C4_TLS_CERT_FILE`, `C4_TLS_KEY_FILE` | Owner-only TLS files; the certificate must identify `192.168.1.55`. |
| `C4_OPERATOR_SECRET_FILE` | Owner-only file containing a random web login secret. |

For the authorized arena only, set `C4_COPILOT_AUTH_SOURCE=arena-existing` as `copilot-dev` and leave `C4_COPILOT_LOGIN_DIR` unset. It uses the existing `gh` login through the official CLI, in place, without importing a token. The default `scoped` source instead needs its own private `C4_COPILOT_LOGIN_DIR`; that production login is not qualified.

### Provision private PostgreSQL

Use the installed `postgres:17-alpine` image in rootless Docker. Choose unused c4-prefixed names for the container, database and private named volume. Mount the persistent volume at `/var/lib/postgresql/data` and publish only `127.0.0.1:4435:5432` (or your chosen free port). Set `--memory 512m` and `--pull=never`. Initialize SCRAM host authentication with `POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256`; mount a private password file read-only and use `POSTGRES_PASSWORD_FILE` pointing to that mount, not the password itself on a command line. Set `POSTGRES_DB` to the chosen database name and keep PostgreSQL's `fsync` and synchronous commit enabled.

Keep SQL and parameter logging disabled: use `-c log_statement=none -c log_min_error_statement=panic -c log_error_verbosity=terse -c log_parameter_max_length=0 -c log_parameter_max_length_on_error=0`. Use a database-local app role that can create and own the transcript table but has no cluster administration privileges. Enter passwords via private files or an interactive `psql` prompt; do not put them in URLs, arguments, browser inputs or logs. Keep private settings and TLS inputs under `~/arena/c4`, outside the checkout and disposable CLI runtime. Confirm the container's actual memory and mount settings, private loopback bind, authenticated TCP access and wrong-password refusal before startup.

### Import v0.2 before the first v0.3 start

1. Stop both app versions. Preserve v0.2's private `transcript.json` and set `C4_IMPORT_SOURCE_FILE` to its absolute path. It must be a regular `0600` file owned by the app user, not a symlink or hard link. PostgreSQL JSONB requires valid Unicode without U+0000; the importer refuses an unrepresentable transcript rather than changing it.
2. Set `C4_DATABASE_FILE` for the intended, unused destination and run `npm run import:hosted` with a private `npm_config_cache`. Check exit status and compare the reported SHA-256 with `sha256sum` on the source. Before starting the new app, use a separate authenticated SQL connection to verify the following without displaying the transcript:

   ```sql
   SELECT version, source_digest,
          jsonb_array_length(payload->'messages') AS messages,
          (payload->>'pending')::boolean AS pending
   FROM public.c4_transcript WHERE singleton;
   ```

   Expect one version-1 row, the same digest, and the expected count and pending state. Retrying the identical source is a no-op even after history advances. A different source or an initialized database without that marker is refused. If an import cannot be confirmed, keep both apps stopped and inspect the database under the same operator procedure before trying again; never infer rollback from a lost connection.
3. Start with `node src/server/start-hosted.ts` (or `npm run start:hosted` with the scoped npm cache). Open `https://192.168.1.55:4434` directly over the LAN. The disposable Edge runner accepts only the test certificate's SPKI. Restart requires another web login; saved history is visible, but Copilot context is not restored and pending prompts become interrupted without replay.

If storage becomes unavailable, the running app shows only last confirmed history and refuses new turns. Restore the intended database and restart the app explicitly; it neither reconnects as writer nor falls back to disk. For manual rollback, stop v0.3, preserve the database volume, and restart the released v0.2 only against the untouched source if discarding visibility of subsequent DB turns is acceptable. There is no reverse migration.

Ubuntu `npm run test:hosted` uses only synthetic data and creates and cleans up its own disposable PostgreSQL container and volume. For supervised live Edge acceptance, run `node tests/c4-restart-hosted.ts` with fresh private runtime, TLS and operator inputs and both fixed ports available; it provisions its own disposable database settings. At the Edge checkpoint send `SIGUSR1` to the reported supervisor PID. It independently checks committed PostgreSQL contents across the container and direct-Node app restarts. Stop with SIGTERM after Edge verifies the retained history. [Release evidence](docs/versions/report.md) distinguishes live acceptance, local CLI logs, and unknown service retention.
