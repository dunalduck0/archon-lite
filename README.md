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

Select `C4_HOSTED_MODE=arena` explicitly for the released browser-secret path. With no auth-source setting, neither identity can send. For the authorized arena only, run as `copilot-dev`, leave `C4_COPILOT_LOGIN_DIR` unset and set `C4_COPILOT_AUTH_SOURCE=arena-existing`. This explicitly binds **Alice only** to the existing `gh` login through the official CLI, in place, without importing a token. Any other source or simultaneous login directory is rejected; no default or fallback provider is used. The account's existing user D-Bus session must be available:

```sh
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
test -S "$XDG_RUNTIME_DIR/bus"
unset C4_COPILOT_LOGIN_DIR
export C4_HOSTED_MODE=arena
export C4_COPILOT_AUTH_SOURCE=arena-existing
node tests/c4-restrictions.ts --authenticated  # qualification only; no prompt
node src/server/start-hosted.ts                # direct supervised child; no npm startup writes
```

Run from the matching Ubuntu candidate with the private file variables above set and dependencies already installed with `npm ci --cache "$HOME/arena/c4/<private-run-dir>/npm-cache"`. Wait for the exact `https://192.168.1.55:4434` bind line, then confirm an authenticated Sessions list. Use direct HTTPS and pin only the disposable test certificate's SPKI in Edge; never bypass validation globally. Stop the owned process with SIGTERM, wait for exit and listener release, and use the same private settings and database volume to restart. An uncertain database result blocks workspace access until an explicit restart, which may still leave execution blocked. After restart check both stale cookies fail, then sign in and read the committed history.

### Recover a blocked hosted queue

A normal shutdown records retirement only after the worker, including any still-opening or warm CLI contexts, has retired. If the app cannot record that proof (for example after a kill, writer loss or uncertain commit), restart may serve committed history but cannot open a model or dispatch. An advisory lock becoming free, an empty active slot, a PID or port disappearing, and old runtime or migration markers do not prove retirement.

1. Keep writers stopped while investigating. Verify you are on the correct host and database, and identify the *specific* former app, CLI supervisors, process groups and descendants, including reparented processes, using the original launch and private `C4_RUNTIME_DIR` and OS process identity (PID, start time and group). Retain that runtime for inspection; do not erase it as a substitute for cleanup. Stop only verified owned processes and confirm the old app and all its execution groups/descendants are gone. If you cannot account for them, leave execution blocked. Local retirement does not establish remote cancellation.
2. If necessary start once **without** confirmation to persist the blocked epoch, then stop that read-only instance. With a private connection to the intended database, verify the singleton is blocked and read its current challenge: `SELECT retirement_epoch FROM public.c4_execution WHERE workspace_id = 1 AND blocked;`. Do not share or log it. Only after verifying retirement, put exactly that UUID (optionally followed by a newline) in an owner-only `0600` regular file under `~/arena/c4`, outside the checkout and runtime. Set `C4_RETIREMENT_CONFIRMATION_FILE` to its absolute path for one launch. No browser operation can provide this confirmation.
3. Under exclusive ownership, startup consumes that exact epoch before dispatch. A stale or incorrect file refuses startup; do not retry with a new challenge unless the predecessor has been independently checked. After a successful launch, unset the variable and remove the disposable confirmation file. Preserve the database and intended data.

Recovery finalizes interrupted attempts without replay: a committed send intent means the outcome is unknown, a running attempt without intent is still interrupted, and committed Stops remain stopped. Only already-queued, never-started attempts may drain automatically, FIFO under their stored authors, and recovered work starts without the old context.

The two browser secrets are a local stand-in, not GitHub authentication or Copilot credentials. Both actors belong to the shared workspace; a copied session link is not a credential. Claim controls the next submission, not an accepted turn's author. An unbound Bob can read and claim but cannot send. One turn runs globally; other accepted turns wait in a durable queue. The original author can Stop even after a claim change. Resume confirms a distinct fresh attempt without the original context, and warns if the prior send may have reached the service. The browser polls active work for at most 65 seconds per viewing cycle; use **Refresh** after that. If a submit cannot be confirmed, check saved history and use **Resend same request** to explicitly resend the original ID and text while the page is still open. Reload discards that in-memory option; it does not replay a send. Browser sessions expire after eight hours; sign-out affects only the current browser session, and restarting the app invalidates all browser sessions.

### Share notes in Sessions

On Sessions home, members can save a note, filter by creator or case-sensitive literal text in the current title/body, and read all revisions in pages of 20. Only the original author can edit, regardless of session claims. Review the refreshed note before editing again after a stale or uncertain revision. For an unconfirmed create, use **Resend same note** to reconcile the original ID and text without saving a duplicate. Reload clears that option and never retries a save.

A workspace holds up to 1,000 notes and 50 revisions per note, including creation. Titles have 5–120 characters, bodies 1–4,096 and search terms 1–120 after trimming outer whitespace. Notes do not enter Copilot context. Do not paste credentials: recognizable secrets are refused, but matching is not a guarantee. Each full revision remains attributed and readable by workspace members; there is no delete, retention or erasure guarantee.

### Provision private PostgreSQL

Use the installed `postgres:17-alpine` image in rootless Docker. Choose unused c4-prefixed names for the container, database and private named volume. Mount the persistent volume at `/var/lib/postgresql/data` and publish only `127.0.0.1:4435:5432` (or your chosen free port). Set `--memory 512m` and `--pull=never`. Initialize SCRAM host authentication with `POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256`; mount a private password file read-only and use `POSTGRES_PASSWORD_FILE` pointing to that mount, not the password itself on a command line. Set `POSTGRES_DB` to the chosen database name and keep PostgreSQL's `fsync` and synchronous commit enabled.

Keep SQL and parameter logging disabled: use `-c log_statement=none -c log_min_error_statement=panic -c log_error_verbosity=terse -c log_parameter_max_length=0 -c log_parameter_max_length_on_error=0`. Use a database-local app role that can create and own the transcript table but has no cluster administration privileges. Enter passwords via private files or an interactive `psql` prompt; do not put them in URLs, arguments, browser inputs or logs. Keep private settings and TLS inputs under `~/arena/c4`, outside the checkout and disposable CLI runtime. Confirm the container's actual memory and mount settings, private loopback bind, authenticated TCP access and wrong-password refusal before startup.

### Initialize or upgrade private Sessions storage

- **New, empty database:** Explicitly select it with `C4_DATABASE_FILE` and run `npm run import:hosted -- --init` with a private `npm_config_cache`. Startup does not initialize storage, and `--init` refuses a nonpristine database, including one already initialized.
- **Released v0.6 database:** Stop the app and CLI and keep both writers stopped. Take an authenticated `pg_dump` into a protected location under `~/arena/c4`, outside the checkout. Verify restoration into a separate private database. Point `C4_DATABASE_FILE` explicitly at the intended database, leave `C4_IMPORT_OWNER_FILE` and `C4_IMPORT_SOURCE_FILE` unset, and run `npm run import:hosted` with a private `npm_config_cache`. Under the writer lock the command validates v3 and atomically adds artifact storage and the v4 marker. It does not change notes, queue or retirement state, start dispatch or establish retirement proof. If acknowledgment is lost, the command checks its exact marker, schema and state under reacquired ownership. If it cannot confirm, keep writers stopped and investigate. An explicit repeat validates complete v4 state without rewriting it; incompatible or partial state is refused.
- **Released v0.5 or v0.4 database:** Use the same backup, writer and database-selection procedure. The same command validates v2 or v1 and installs any missing released layers before adding artifacts, in one transaction. The queue marker's `pending_session`/`pending_position`, if present, identifies unchanged v0.4 pending history displayed as interrupted with an unknown send outcome. It has no key, execution attempt or Resume.
- **Earlier history:** Use the [released v0.3 disk import](docs/versions/design-v0.3.md#5-one-time-import-and-rollback) for a v0.2 transcript, then the [released v0.4 singleton cutover](docs/versions/design-v0.4.md#4-cut-over-the-v03-singleton) with the released v0.4 runtime and an explicit owner. This command does not assign an owner or read older sources directly.

Before starting the hosted writer, validate through a separate private SQL connection: require `c4_workspace.version = 4`, exactly one `c4_artifact_upgrade` marker, and an empty `c4_artifact` table on first upgrade. Compare `c4_turn`, `c4_session`, `c4_membership`, and any `c4_cutover`/`c4_transcript` rows with the verified backup. For v0.5 and newer also compare `c4_queue_upgrade`, ordered `c4_attempt` rows and `c4_execution` including its retirement journal. For v0.6 compare `c4_notes_upgrade`, `c4_note` and `c4_note_revision`, including exact revision bytes, keys and attribution. Do not print private row data or digests.

Never start an older runtime against upgraded storage. To roll back, stop the app/CLI, preserve the upgraded database, and restore the verified pre-upgrade backup into a separate private database for the matching earlier runtime. That older database lacks changes made since the backup; there is no downgrade command. `npm run test:cutover`, `node --test tests/c4-notes.ts` and `node --test tests/c4-artifacts.ts` use disposable Ubuntu PostgreSQL.

### Provision a fresh OAuth-only database

On Ubuntu, create a **separate, empty** private PostgreSQL database using the rootless settings above. Do not initialize it with the legacy Sessions importer. Set `C4_DATABASE_FILE` to its private settings file. Set `C4_OAUTH_KEY_FILE` to a new file under `~/arena/c4`, outside the checkout, owned by the operator at mode `0600`. Generate exactly 32 random **binary** bytes directly into the new file without printing them; for example, in a fresh private directory with the path already set:

```sh
node -e "require('node:fs').writeFileSync(process.env.C4_OAUTH_KEY_FILE, require('node:crypto').randomBytes(32), { flag: 'wx', mode: 0o600 })"
node src/server/oauth-provision.ts
node src/server/oauth-provision.ts --upgrade-pending
node src/server/oauth-provision.ts --upgrade-controls
```

The offline command seeds one shared Session for GitHub numeric accounts `51274745` and `371530974`, marks it OAuth-only, and creates empty grant, recovery and validation tables. It does not start HTTPS, exchange codes, or contact GitHub. It refuses to reinitialize or convert any nonempty database. Keep the same key private and available separately from SQL across restarts. A lost key or unconfirmed database operation does not authorize recovery; do not generate a replacement key or rerun provisioning against the existing database.

For an existing marked v0.14 OAuth-only database, stop its app and retain a verified private backup. With `C4_DATABASE_FILE` pointing to that database and `C4_OAUTH_KEY_FILE` still pointing to its **original** key, run `node src/server/oauth-provision.ts --upgrade-validation` offline on Ubuntu. This adds validation storage without reseeding the shared Session or replacing its existing grants or recovery records. It refuses legacy or incomplete storage, the wrong key, another writer, and already-upgraded databases. If confirmation is lost, stop; do not rerun or treat it as confirmed.

For an existing v0.18 OAuth-only provision (including a populated workspace), stop the app and preserve a verified private backup of the database and its original key. Run `node src/server/oauth-provision.ts --upgrade-pending` offline using that provision and key. This adds only the pending table and its indexes. Then run `node src/server/oauth-provision.ts --upgrade-controls`. For a verified v0.19 provision, take the same backup with the app stopped and run only `--upgrade-controls`. It preserves existing requests as pending at version 1 without reseeding, reordering or changing any validation fences. These operations refuse incompatible, partial or already upgraded storage, the wrong key and writer contention. If confirmation is lost, stop; do not retry or repair. The OAuth app refuses to start without verified controls storage, even when Copilot is not configured.

For Workspace Memory on the frozen v0.22, post-controls PostgreSQL 17 provision, stop the app and take a verified private backup of the database and original key. Keep them outside the checkout. Point `C4_DATABASE_FILE` and `C4_OAUTH_KEY_FILE` at the intended provision and its original key, then run `node src/server/oauth-provision.ts --install-memory` offline. Success confirms a committed, empty private `c4_oauth_memory` schema with compatible note and revision tables. The command does not change workspace or provision versions or adopt an existing note store. Wrong keys, another writer, schema drift and any previous or partial install refuse. If confirmation or database object identity is lost, stop; do not rerun or repair. Ordinary OAuth startup does not install Memory. Without verified storage, Memory reads are unavailable; other Sessions behavior is unchanged.

For human saves, stop the app and use a verified private backup and the same two private file settings. On an already installed, verified v0.22 Memory schema, run `node src/server/oauth-provision.ts --upgrade-memory` offline. Do **not** reinstall Memory. A fresh provision needs the empty installation first, then the separate receipt upgrade. The upgrade retains existing notes, revisions, Create keys and unrelated state; older revisions have no Revise key. If the upgrade is refused or cannot be confirmed, stop without retrying, starting the app against uncertain storage, or attempting a repair. Ordinary startup does not upgrade Memory. Saves require effective PostgreSQL diagnostic settings that suppress statements, parameters and row details on the writer. Use the private PostgreSQL guidance above and verify terse stderr logging without duration sampling, statement/debug statistics or preload logging hooks. The app refuses saves rather than changing diagnostic settings.

For OAuth Session artifacts, stop the app and verify a private backup and the original provision key outside the checkout. Use those same private file settings with the stopped OAuth-only PostgreSQL 17 provision already upgraded through Memory receipts. Run `node src/server/oauth-provision.ts --install-artifacts` once. `Private OAuth artifact installation confirmed.` means the empty private schema committed. On refusal or uncertain confirmation, stop; do not retry, adopt, or repair storage. Startup never installs artifacts. Missing or incompatible storage disables only artifact reads. There is no product upload, import, or write path; only the approved disposable fixture may seed entries after proving empty storage. Current members can use **List artifacts**, **Next artifacts**, and **Preview** on a Session without holding it.

### Start OAuth-only Sessions

Use the provisioned OAuth database, its private key file, and the private TLS cert and key files for `192.168.1.55`. Set `C4_HOSTED_MODE=oauth`, `C4_DATABASE_FILE`, `C4_OAUTH_KEY_FILE`, `C4_TLS_CERT_FILE`, `C4_TLS_KEY_FILE` and `C4_OAUTH_CLIENT_ID`, then run `node src/server/start-hosted.ts` on Ubuntu. Supply the GitHub OAuth application's client ID with device flow enabled; no client secret or fallback is used. When switching applications, start with a fresh OAuth-only database, key and browser profiles. Do not copy grants from the previous application.

The two fixture authors retain separate identities and share the [dedicated c4 delivery repository](docs/design-docs/arena-c4-fixture.md). Do not set legacy arena credentials or fixture controls. The app binds only to `https://192.168.1.55:4434`; a failure does not start another listener or mode.

For an explicitly authorized fixture-delivery deployment only, set `C4_OAUTH_PUBLIC_REPO=1` on a fresh isolated OAuth provision. GitHub device consent then requests `public_repo`; sign-in requires exactly that scope and refuses broader grants. GitHub's grant covers public repositories accessible to the author; the product target remains the single c4 fixture. The opt-in does not itself enable dispatch or repository writes. Do not copy or reuse scope-free grants for this deployment.

Opening the sign-in page does not contact GitHub. After the operator confirms the user is ready, use **Sign in with GitHub** in that user's browser profile and enter the displayed code at GitHub. Never put a code or an authorization response in a URL, log, or evidence file. The app verifies the numeric account before admitting the browser. OAuth-only Session history is read-only, with no chat, tools, or delivery controls. For the explicit **Test Copilot access** action, the app checks the selected grant against GitHub again on every attempt. It reports success only after completion and confirmed local retirement while access is still current. No model reply is shown or saved, and nothing retries automatically. After a restart, use **Continue in this browser** in the same profile to revalidate the existing grant; this does not request another device code. **Sign out** removes that browser's recovery permission, not the grant at GitHub.

For a bounded recovery diagnosis, start the OAuth app with `C4_OAUTH_RECOVERY_DIAGNOSTICS=1`, then retry **Continue in this browser** once from the original profile. The operator log records only a fixed outcome label, such as `missing-recovery-cookie` or `recovery-record-unavailable`; it never includes cookie values, account identifiers, or provider responses. Unset the flag after the check. A denial is not permission to start another sign-in.

On an admitted OAuth Session detail, **Queue Copilot validation** saves one fixed request. It is separate from **Test Copilot access** and does not require the tab to stay open after acceptance. Use **Refresh validation status** to see redacted outcomes shared by Session members. If acceptance is not confirmed, use **Check my submission** in the same page. This looks up the original ID and content without sending again. Keep the page open while checking: the lookup data stays in page memory. A missing or unavailable lookup is not permission to submit again.

**Record pending request** is separate from Copilot validation. Only the current holder can record 1–512 UTF-8 bytes of literal text; do not enter credentials. Members can refresh the latest 20 requests and see **Pending — not dispatched** or **Stopped — not dispatched**; a peer never gets the request ID or version. After a Claim handoff the original author, not the new holder, can **Stop** or **Resume** their request. Recording, stopping and resuming never dispatch work, run a model or contact GitHub. After an unconfirmed change, keep the page open and select **Check request status**; the result shows current state, not whether the original action committed. Shared status does not resolve an unconfirmed change. A missing or unavailable check is not permission to retry. **Check my pending request** separately reconciles the exact text of an unconfirmed submission in either state.

For controls upgrade and startup proof, run `C4_PENDING_CHECKOUT=/absolute/private/frozen/v019 node --test --test-concurrency=1 tests/c4-oauth-controls.ts` on Ubuntu, with a matching installed frozen v0.19 stage under `~/arena/c4`. The separate historical pending installation check uses `C4_CLAIM_CHECKOUT=/absolute/private/frozen/v018 node --test --test-concurrency=1 tests/c4-oauth-pending.ts`. Neither points at an existing provision. The controlled pair below drops Alice's committed submission and nonholder Stop responses. It checks peer status, author readback before deliberate Resume, and same-account readback and control from a separately authorized disposable profile.

**Check repository metadata** is a separate action on admitted Session detail. It checks the current GitHub account again, then asks GitHub once for metadata about that account's server-selected repository. The result appears only in the requesting view; reload, exit, logout or denial clears it. Ordinary pages and Copilot actions never request repository metadata. **Matching metadata visible** means GitHub returned the exact repository identity. If GitHub also reports pull permission, that is not proof of content access or write permission. **Not verified** means GitHub did not find the repository or the identity did not match; **Unavailable** means the metadata could not be checked. The action never reads contents, changes a repository or queues work.

For the separate controlled pairing, use matching staged candidate digests and fresh private TLS files outside the candidate checkout. With both fixed ports free and `C4_OAUTH_REHEARSAL` unset on both hosts, run `node tests/c4-oauth-supervisor.ts --controlled "$C4_TLS_DIR"` on Ubuntu (use an absolute TLS directory). Wait for **OAuth direct HTTPS ready**, then set `C4_OAUTH_RUN_ID` and `C4_TLS_SPKI` from that line on Windows and run `node tests\c4-oauth-edge.ts --controlled`. The harness seeds recovery only in its disposable provision and opens two fresh headless Edge profiles pinned to that test SPKI. Only synthetic GitHub transport, SDK and time controls are used: no device codes, external GitHub requests, model process or prior grant state. Both authors explicitly check metadata and queue once; the pair also verifies a redacted metadata failure and a result withheld after logout, redacted peer status, author lookup after a withheld acknowledgment, probe exclusion, restart and explicit recovery past eight hours and at 24 hours. On failure, abort the pair and confirm owned app, database, volume and profiles exit or are removed and both ports are free before removing the disposable stages, cache and TLS files. Check both exit codes and candidate digests. This is not live GitHub evidence; the [fixture pair](#verify-fixture-sign-in) is separate.

On OAuth Sessions home, open **Filter Sessions by holder**, choose **All Sessions** or **Held by me**, and select **Apply Session filter**. Opening or changing the selector does not read. The result reflects the holder at the time of the read; apply again after a Claim. Holder does not grant or remove Session access. An empty result means no matches, not that access was denied or storage was unavailable. The filter returns only safe Session titles and protected links. More than 32 Sessions or one unsafe row makes either scope unavailable. The selection and results stay on the page and are not replayed.

**Search retained Sessions** is a separate action. Enter text and select **Search**. Search is case-sensitive and literal; it reads Session titles and retained prompts/replies only. It submits up to 1024 UTF-8 bytes as same-origin `text/plain; charset=utf-8` to `POST /api/sessions/search`, not in a URL. An expired or stale sign-in is refused without refreshing it. A search returns at most 20 excerpts with protected Session links; a field over 8 KiB or refused by the secret check cannot match, and more than 32 Sessions or 512 turns refuses the whole search. Results stay in the requesting page. The ordinary controlled pair above verifies both profiles, explicit submission, literal display, no matches and guarded navigation. For the real PostgreSQL and HTTPS bounds and authority checks for both actions, run `node --test --test-concurrency=1 tests/c4-oauth-store.ts tests/c4-oauth-validation-http.ts tests/c4-oauth-access.ts tests/c4-oauth-validation-queue.ts tests/c4-oauth-validation-slot.ts` in the matching Ubuntu stage, separately from the browser pair.

On OAuth Sessions home, select **Open Workspace Memory**. Choose **All entries** or **My entries**, optionally enter literal text (up to 64 Unicode code points), then select **Apply filters**. Text matches the current title or body with case, whitespace and Unicode spelling preserved. **My entries** uses your signed-in account, not the Session holder. **Next page** keeps the applied filters; changes require applying again from the beginning. Pages read separate snapshots: restart to see newer IDs, and a revision can change what matches on later pages. Memory refuses the whole list if any head is unsafe, the workspace exceeds the bound, or validation cannot finish; this is not an empty list. Structured selections stay out of URLs and browser storage. The existing `creator` API selector remains exact and cannot be combined with `author`.

Either current member can read a note and its immutable history. Select **Create note** to write a note. Only the original author can select **Revise note** on its current detail, even after handing off the Session. Use a title of 5–120 characters and text of 1–4,096 characters; do not enter credentials. A stale revision must be reviewed against the current note before attempting a new save. Memory never refreshes account proof, takes the Session turn, calls GitHub, or runs a model.

If a save is not confirmed, do not resend it. Keep the page open and select **Check my save** to look up that exact original attempt, not the current head. An unavailable or missing result does not prove that the save failed. Leaving Memory, signing out or losing authority clears the transient attempt and draft; losing the attempt does not erase a committed note. For disposable Ubuntu PostgreSQL and HTTPS verification, set `C4_MEMORY_BASELINE` to the absolute private frozen v0.25 stage at `e6bbc2138a695358741901e3dbce1558494d7d16` and run `node --test tests/c4-oauth-memory.ts`. The ordinary pinned Edge pair uses only synthetic data and includes a nonholder revision, stale tab, withheld save response, and filtered reads in both profiles.

On an authorized OAuth Session detail, **Claim** explicitly makes you the Session's current holder without changing any accepted turn or validation author. If the response is lost, do not resend: select **Check current holder**. This read-only check shows who holds the Session now, not whether a particular claim committed. The result remains unknown if current sign-in or storage cannot be verified. Both operations require recent local account proof and contact neither GitHub nor Copilot. The ordinary controlled pair checks a transferred claim whose HTTP response is withheld, readback by both members, explicit return and logged-out denial. The Ubuntu suite separately checks real PostgreSQL lock waits and a dropped COMMIT acknowledgment.

For the separate same-profile rehearsal, set `C4_OAUTH_REHEARSAL=profile-reopen` on **both** hosts with those same `--controlled` commands. It exercises the product sign-in page with synthetic GitHub transport and a fresh private provision, not seeded recovery. The browser exits without signing out, then reopens the same disposable profile after the app restarts. Only **Continue in this browser** requests recovery. Clipboard checks use a synthetic sink and do not read or write the OS clipboard. Stop on any failure, check the supervisor's abort and cleanup, and do not substitute a retained live profile or grant. This rehearsal does not establish live recovery.

The sign-in page tries to copy the visible user code once when it first appears. **Copy code** tries again on demand. If the browser does not allow clipboard access, select and copy the displayed code manually.

For T-23, repeat that pair twice, setting `C4_OAUTH_REHEARSAL` to `existing` on **both** hosts for one run and `existing-abort` for the other. Keep the ports serialized and use a new disposable provision for each run. Setup delivers synthetic recovery to only the Alice profile over pinned HTTPS; the same profile keeps it through the app and database restart. Bob has no recovery. The supervisor checks that his denied recovery dispatched nothing, and opens the send checkpoint only after this check. The first run withholds Alice's committed acknowledgment, checks the original by its exact ID and content, then verifies one send and retirement. The abort run stops before any provider proof or submission. Unset `C4_OAUTH_REHEARSAL` for the normal controlled pair. A mode, digest or pin mismatch must stop before opening a profile or requesting recovery.

`--queue-existing` is historical evidence for the original app and matching pre-cutover candidate only. Do not run it or the historical `--live` runner to qualify the new app. Use the [new fixture cutover plan](docs/exec-plans/active/arena-c4-fixture.md) for admission rehearsal and the later joint sign-in request; neither uses the original database, key, grants, or profiles.

On mismatched staging, Ctrl+C, a refused approval, or an ambiguous submission, do not restart with another send. Stop only the owned runner and supervisor, verify their exits and the listener release, and retain any original recovery, validation rows and uncertainty fences. Remove only run-owned disposable stages, profiles and database resources. For controlled runs, a failed cleanup is a failed check.

Live requires the complete controlled matrix and the real offline product-runtime qualification on the frozen candidate. Use fresh private roots. Set `C4_OAUTH_ACCESS_CLI` to the qualified native executable before starting the supervisor with `--live`; the supervisor supplies a private attempt directory. Use `--live` on Windows in an interactive private workstation. After **both** pinned pages are ready, the coordinator waits for explicit readiness from both humans, then types `continue both`. The runner does not accept a pre-set relay override or print entry codes. Only the matching human may view the private local dialog. After both authors have explicitly recovered and reopened the same Session, the coordinator separately obtains consent for one Copilot send per author, then types `send once for each`. Alice's confirmed result and server-side retirement evidence must pass before Bob's click. Missing, duplicate, or ambiguous evidence stops the run, with no retries. The live runner does not substitute a different credential or model. Controlled results do not demonstrate live attribution or model access; neither pair authorizes repository writes.

To rehearse the prompts offline in PowerShell, run `$env:C4_OAUTH_COORDINATOR_READY='both'; node tests/c4-oauth-edge.ts --check-gates`, then remove the variable. This checks that neither gate accepts the other gate's phrase, an empty reply or an interruption even with the legacy flag set; it never launches Edge or starts a device flow.

At either live pause, any other answer, EOF, timeout or Ctrl+C aborts. For either mode, check both exits and verify both ports, owned descendants and disposable profiles, checkpoints, runtime, database/volume, stages and caches are gone. Cancel only the exact owned supervisor if the abort checkpoint was not confirmed. Preserve intended live grants and their private provision/key after admission, and preserve an uncertain live retirement fence for review; do not retry. Keep only the matching fingerprint, versions, bounded outcomes and allowed numeric account evidence. Do not retain browser captures, key paths, codes, raw identifiers or provider responses.

On Ubuntu, point `C4_RELEASED_CHECKOUT` to a separate private, installed checkout of `572d146` under `~/arena/c4`. With ports 4434 and 4435 free, run `node --test --test-concurrency=1 tests/c4-oauth-store.ts tests/c4-oauth-validation-store.ts` against disposable PostgreSQL. The tests verify the release digest and use its provision command; no live credentials or existing provision are needed.

### Per-author Copilot access runtime

For OAuth mode only, set both `C4_OAUTH_ACCESS_DIR` (the private runtime directory) and `C4_OAUTH_ACCESS_CLI` (the absolute path to the native executable). Missing or ineligible runtime settings make the explicit action unavailable; sign-in, recovery and authorized Session reads do not depend on them.

This runtime is separate from arena chat and its existing login. It requires Ubuntu x64 with GNU runtime libraries, Linux group supervision and Landlock, Node 24+, SDK `2.0.13-preview.3`, and the explicitly selected native CLI `1.0.129` under `~/arena/c4/c4-tools` (not the npm launcher or bundled CLI). Launch with both process core limits set to zero; do not change shared kernel crash-collector settings. Use a canonical, owner-only `0700` directory on persistent local storage under `~/arena/c4`, outside all checkouts and separate from hosted chat scratch. Reuse that exact directory across process restarts; don't rotate it or use ephemeral storage.

The one-shot and queued validation share `~/arena/c4/copilot-access-ownership`. Both take ownership before checking the fixed queue's durable marker. A possible send, unconfirmed retirement, or unconfirmed database read prevents runtime entry. The runtime also keeps its independent `copilot-access-attempt` fence and process-group retirement proof. The queue retains ownership through local retirement, any late intent, and confirmed settlement by the original writer. A lost settlement acknowledgment can leave SQL clear without proving release; replacing scratch or restarting the app does not override the ownership fence. If ownership remains, stop the app and preserve the fences and original private scratch. There is no manual unfencing or replay in this version. Local retirement does not prove remote cancellation. Keep runtime files and SDK diagnostics private. On Ubuntu, run the offline native qualification from a shell with both core-dump limits disabled (`ulimit -c 0`); the runtime refuses to start otherwise.

### Qualify the offline one-send runner

On actual Ubuntu amd64 with Node 24, use a fresh, private candidate stage under `~/arena/c4`. Install locked dependencies there before isolation and verify `npm run candidate:id` against the source. Make only that disposable candidate tree readable to the container user; keep its enclosing staging directory private. Then run `node --test tests/c4-runner.ts`.

### Controlled OAuth pending dispatch

Pending execution is off by default. In a stopped, disposable OAuth provision on the exact frozen controls, Memory and artifact catalog, run `node src/server/oauth-provision.ts --install-dispatch` with the same private database and grant-key file settings used by the OAuth installer. The additive install does not adopt a partial installation or mark any retained request eligible. No startup or Resume performs installation or backfills eligibility.

Leave `C4_OAUTH_PENDING_DISPATCH` unset or set it to `0`. Production OAuth startup rejects `1` before reading private inputs or opening the LAN listener: there is no qualified author runtime with an approved transport from the hosted app. Installing the schema or supplying a launcher descriptor cannot enable production dispatch. Controlled tests may supply their own runner at the test boundary; this is not live qualification.

Production submissions remain record-only. In the controlled dispatch path only a new holder submission can become eligible. The worker claims it under the shared fixed-path fence and proves the original grant and exact send intent before any send. After claim, Stop and Resume are unavailable; an uncertain result is not permission to resend. Turning off dispatch or restarting does not clear an unresolved claim, intent or ownership fence. No manual unfence is part of this procedure. The redacted status does not contain model replies or any operating credentials. The separate offline runner does not qualify live CAPI, credential source or provider delivery.

The test uses the installed rootless Docker socket, the local immutable image `sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f`, a disposable copy of the arena's pinned native CLI and the host's read-only Ubuntu `setpriv` and matching libraries. It never pulls an image. The container has no external network, uses only a synthetic loopback provider, and checks its own private tmpfs and dedicated zero-swap cgroup before admitting text. The tmpfs permits native library mapping; Landlock still denies executing files from scratch. The unchanged fixed resolver remains separate and refuses the overflow-owned devices in that container.

The test reports application prompt RPCs separately from fixture requests. A missing acknowledgment, incomplete or late reply, or lost authority after send does not mean cancellation and is not retried. Missing confinement or retirement evidence fails qualification; do not clear an uncertain fence or reuse its scratch. No real grant, existing profile, pending dispatch, provider delivery count or remote retention is qualified by this check.

### Share session artifacts

Open a session, enter a synthetic plain-text title and body, then select **Save artifact**. Members can read artifacts in that session, independently of claimant or model binding. The title (120 UTF-8 bytes) and body (8,192 bytes) are stored exactly; only body tab and newline controls are allowed. Artifacts are immutable, limited to 50 per session and 1,000 per workspace, and never enter chat context. There is no file upload, fetch, deletion or retention/erasure guarantee. Never enter secrets; shape-based refusal does not detect every credential.

If a save is unconfirmed, refresh the saved list or explicitly resend the same submission while it remains in page memory. Discard clears the resend option, not a committed artifact. Reload does not send an artifact write.

<a id="verify-v05-with-two-disposable-edge-profiles"></a>

### Verify with two disposable Edge profiles

Use the same `npm run candidate:id` file count and digest on Windows and actual Ubuntu. Run `npm run gate` in each and `npm run test:hosted` on Ubuntu before using the fixed ports for the browser pair. Use `ssh -o BatchMode=yes -o StrictHostKeyChecking=yes homeserver-dev`, no forwarding or sudo. Install Ubuntu dependencies in the isolated checkout with `npm ci --cache "$C4_RUN/npm-cache"`; `C4_RUN` is a private, fresh directory under `~/arena/c4`, containing separate checkout, `tls`, `runtime`, cache, and optional trace directories. The disposable rootless database owns only the new c4-prefixed container and volume; ports 4434 (LAN HTTPS) and 4435 (loopback PostgreSQL) must be free. From the candidate checkout on Ubuntu:

```sh
umask 077
export C4_TLS_DIR="$C4_RUN/tls" C4_RUNTIME_DIR="$C4_RUN/runtime"
mkdir -m 700 "$C4_TLS_DIR" "$C4_RUNTIME_DIR"
openssl req -x509 -newkey rsa:2048 -noenc -days 1 \
  -subj /CN=192.168.1.55 -addext subjectAltName=IP:192.168.1.55 \
  -keyout "$C4_TLS_DIR/key.pem" -out "$C4_TLS_DIR/cert.pem"
chmod 600 "$C4_TLS_DIR/cert.pem" "$C4_TLS_DIR/key.pem"
node tests/c4-restart-hosted.ts --offline "$C4_TLS_DIR"
```

For the **live** pair, use a fresh run root and cert instead. Place a private `identities.json` containing two independently random disposable browser secrets in `C4_TLS_DIR` and make a private copy on Windows; never copy the Copilot login. Set the authorized arena auth and user D-Bus variables from the earlier instructions. Run `node tests/c4-restart-hosted.ts --live "$C4_TLS_DIR"`. The supervisor qualifies restrictions without sending before serving the browser; it verifies local retirement before restarting the same volume and compares history, request keys, authors and claims. To collect the independent confinement evidence, run it under `strace -ff -e trace=%file,%process -o "$C4_RUN/trace/hosted"` with an existing private `trace` directory. Inspect only the owned app/provider/CLI process tree for successful off-arena mutable operations; do not trace read/write payloads or print raw traces. Scoped logs must be removed on retirement. This does not prove remote retention or cancellation.

In Windows PowerShell, set `C4_TLS_SPKI` to the reported certificate pin. For live only, set `C4_BROWSER_IDENTITIES_FILE` to the private local identities file. Set `$supervisor` to the numeric PID reported by this run; then let the runner drive Edge and signal the restart checkpoint automatically:

```powershell
$mode = @('--offline') # Use @() for live.
try {
  node tests/c4-verify-hosted.ts @mode | ForEach-Object {
    $_
    if ($_ -match 'Membership checkpoint now\.$') {
      ssh -o BatchMode=yes -o StrictHostKeyChecking=yes homeserver-dev "kill -USR2 $supervisor"
      if ($LASTEXITCODE -ne 0) { throw 'Could not signal the paired membership checkpoint' }
    } elseif ($_ -match 'Restart checkpoint now\.$') {
      ssh -o BatchMode=yes -o StrictHostKeyChecking=yes homeserver-dev "kill -USR1 $supervisor"
      if ($LASTEXITCODE -ne 0) { throw 'Could not signal the paired restart checkpoint' }
    }
  }
  if ($LASTEXITCODE -ne 0) { throw 'Paired Edge acceptance failed' }
} finally {
  ssh -o BatchMode=yes -o StrictHostKeyChecking=yes homeserver-dev "kill -TERM $supervisor"
}
```

Require both runner exits to be zero and both ports to be released. Offline uses distinct synthetic providers and tests held execution, lost acknowledgement, same-key resend, author controls and fresh Resume. It also withholds real committed note responses, checks explicit create reconciliation and edit refresh, exercises both caps and Bob's read-only access, and compares attributed history after restart. After the restart it injects a missing retirement proof: the child must refuse clean retirement, the browser must show a blocked queue, and the supervisor must verify the durable block and clean up the disposable resources. Live requires two complete contextual Alice turns; Bob reads and claims but cannot submit without a binding. Both pairs verify stale-cookie rejection and restored history without replay. Delete only the disposable run roots/credentials after verification; preserve intended data, login, and existing volumes.

The offline pair also checks committed artifact receipt loss, explicit resend and discard, both artifact caps, original attribution after claim, inert preview and same-volume persistence. The supervisor compares the stored artifact rows and keys independently of Edge. Run the Windows localhost `npm run test:edge` separately. Controlled evidence does not replace a live regression on the matching candidate.

### Check fixed Node work in rootless Docker

From the matching candidate checkout on actual Ubuntu amd64 with Node 24, run `node tests/c4-node-validation.ts` with no arguments. This is separate from the product and browser checks. If using the arena host, connect with `ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ClearAllForwardings=yes homeserver-dev`. The runner requires the c4 root and the current user's fixed rootless Docker socket, cgroup v2 with delegated CPU, memory and PID controllers, and readable memory swap limits. It requires an independently verified, already local official Node 24 OCI index. It never pulls or substitutes a tag.

The runner verifies that the index selects the known Linux amd64 child, creates with that index and `--platform=linux/amd64 --pull=never`, and verifies that the exact owned container reports both the index and the child descriptor before start. It requires numeric nonroot identity, read-only root, loopback-only networking, no capabilities or new privileges, one CPU, 256 MiB memory, no additional swap, 64 PIDs and 16 MiB each for scratch and shared memory. Only then does it run the embedded smoke check, scratch build and artifact test. Nothing copies the checkout or operator environment into the container.

Passing requires three distinct passing stages and confirmed removal. Missing proof, a refusal, a disconnect, the 30-second workload deadline or unconfirmed cleanup fails the check. Supervision and cleanup run on Ubuntu independently of the SSH client. If cleanup is reported unverified, retain the private run evidence and use the recorded full ID to verify the exact container's name and `c4.validation.run` ownership label before considering recovery. Never adopt a name collision, remove by prefix or prune the daemon. The stall and disconnect scripts are verification fixtures, not operator workload selectors.

### Verify real scratch worktrees

On the same Ubuntu setup as fixed Node validation, run `node tests/c4-worktree-validation.ts` with no arguments. This is an operator check, not a Sessions execution feature. It reads only `main` from the designated public `dunalduck0/archon-lite-arena`, requires reviewed commit `0023d7347ec1ada83502a4da4ac4fd184689c3a6`, and refuses a changed tip. It uses no GitHub credentials and performs no remote writes.

The check prepares two private detached worktrees with distinct harmless tracked markers. It tests each with the repository's real `npm test` command in a nonroot container with networking disabled. Only that run's read-only worktree is mounted, with its Git pointer masked. It removes the first container, verifies the same edited worktree and tests it in a fresh container. A pass requires successful repository tests and exact teardown; there is no host fallback. On uncertain cleanup, use the exact recorded ID and ownership label to investigate, never delete by prefix. This does not qualify arbitrary code, per-user authorization or GitHub delivery.

### Verify fixture sign-in

The **GitHub sign-in fixture — no GitHub connection.** exercises browser-bound state and a private synthetic exchange, not GitHub authentication. It has no provider site, app registration, credentials, browser provider tokens, or live model binding. The controlled launcher injects the fixture in process; `start-hosted.ts` by itself refuses fixture mode. Start again after a failed or abandoned return. In fixture mode, `/login` can start a new sign-in while already signed in; success rotates the current session. Logout cancels any unfinished fixture sign-in for that browser.

Use a fresh private `c4-` run root and cert as above, after releasing both fixed ports. Stage the exact released `c2684ec` allowlist (`src`, `tests`, `package.json`, `package-lock.json`, `tsconfig.json`) separately, verify its 68-input digest against the [M-09 log](docs/exec-plans/active/delivery.md#progress-log), and install it with its own run-private npm cache. The supervisor uses that checkout to prepare populated released v4 storage; v0.10 adds no migration.

```sh
export C4_HOSTED_MODE=fixture
unset C4_BROWSER_IDENTITIES_FILE C4_COPILOT_AUTH_SOURCE C4_COPILOT_LOGIN_DIR
export C4_FIXTURE_CONTROL_DIR="$C4_RUN/control"
mkdir -m 700 "$C4_FIXTURE_CONTROL_DIR"
# C4_RELEASED_CHECKOUT is the absolute path of the private released checkout.
node tests/c4-restart-hosted.ts --fixture "$C4_TLS_DIR"
```

Wait for **Fixture direct HTTPS ready**; that line follows an authenticated Sessions read. On Windows, set `C4_FIXTURE_RUN_ID` to the basename of `C4_RUN` and `C4_TLS_SPKI` to the reported pin. Use the polling and signaling wrapper above with `$mode = @('--fixture')`, adding `-o ClearAllForwardings=yes` to SSH. The browser runner uses the same strict SSH alias to wait for a private, empty exchange checkpoint file. It never transfers a session, a callback URL or credentials. The wrapper signals only this run's reported supervisor, with `SIGUSR1` for restart and `SIGTERM` when the browser runner exits. Check both exits, profiles, and listener cleanup before removing the disposable roots. This is separate from the controlled and live previous-mode pairs.

On fixture-mode Session detail, **Synthetic PR status — fixture only** displays synthetic rows and checks. The page reads once after detail loads and again only when you select **Refresh status**. An empty list and an unavailable read are distinct. Nothing is shown on Sessions home or in arena mode. The launcher supplies local synthetic data and never contacts GitHub.

Only the owner of an open row with passing build and test checks, approval and clean threads for the current head can select **Simulate delivery**. The prompt identifies the exact Session, row and head; cancel sends nothing. Confirming never updates an actual PR. Another Session member can read the receipt but cannot confirm the owner's row, even as claimant. If confirmation is refused or the acknowledgment is lost, select **Refresh status** before making another choice. A receipt names the recorded head even if the current head changed. If nothing was recorded and the row is ready, make a fresh explicit confirmation; the page never retries a POST. Restart invalidates browser sessions and confirmation references and clears these in-memory receipts while preserving workspace data. A fresh sign-in cannot recover an earlier process's outcome.
