# archon-lite
Shared Sessions saves text conversations in PostgreSQL. Two initial members share history; the owner can expand the roster to ten.

c2's scratch repository is [`dunalduck0/archon-lite-arena-c2`](https://github.com/dunalduck0/archon-lite-arena-c2). Recreate steps and scenario coverage are in [docs/versions/scratch-c2.md](docs/versions/scratch-c2.md). Do not add c2 files to `dunalduck0/archon-lite-arena`.

## Product sign-in

`npm start` without stand-in variables starts GitHub device flow. The public client defaults to `Ov23lir7EqEd0valI9UY` and can be replaced with `C2_GITHUB_CLIENT_ID` before a sign-in. The scope is `read:user repo`, and there is no client secret or refresh. Identity calls GitHub; the browser shows `https://github.com/login/device` and a one-time user code, then polls Lite only. The access token stays in Identity-owned PostgreSQL. Initial logins are `dunalduck0` (owner) and `dunalduck2`. This is not a live fake and cannot be switched to one.

Stand-in launches still set `C2_OAUTH=standin` together with the other stand-ins below. Those accounts are deterministic fixtures, **not real authentication or Copilot access**. Anyone with access to the fixture can choose a member. Use only synthetic data. SDK tools remain disabled. Serialized input including successful history, answers and tool results over 16 KiB is rejected rather than shortened.

## Interactive synthetic deployment

Use Windows Node 24, Edge, `tar` and trusted noninteractive SSH to `homeserver-dev` (Ubuntu 26, Node 24, OpenSSL, rootless Docker and the two preloaded images listed below). Start in one isolated worktree. Keep ports 4201 and 4202 free. Do not run other launchers in parallel.

1. `npm ci`, then `npm run deploy`. This creates a private `~/arena/c2/c2-<uuid>/`, copies only `src` and the package manifests, installs production dependencies and provisions a fresh loopback PostgreSQL volume. `node src/web/start.js --operator` runs independently of the SSH session and browsers. Wait for **Pinned HTTPS ready**. The launcher checks ownership, access rejection and the certificate before sending the temporary key. Only the stage name is saved in the Windows temp directory.
2. `npm run attach` opens a disposable Edge profile on `https://192.168.1.55:4201`. Run it again from a second terminal in the same worktree for the other member. Sign in as Member 1 (101) and Member 2 (102). The launcher receives the pin and key over SSH and injects the header only for that origin. Use Ctrl-click or middle-click for a new Session tab; browser-managed navigation outside the routed profile can get a 403. Close the profile to detach without stopping the server. `npm run attach -- --check` performs a headless sign-in-page check and detaches.
3. `npm run restart` replaces the worker, keeping the keys, grants, database, revisions and SDK homes. Reattach and sign in again. Keep the deployment private and short-lived (one-day certificate). Never copy keys into browser settings or chat.
4. Close the profiles and run `npm run teardown` from the same worktree, also after errors. This **deletes the disposable deployment**, including its volume and keys. If SSH is interrupted, restore connectivity and retry teardown; never prune shared resources.

With **Repository: None**, submit ordinary text for an attributed reply, `/ask Which colour?` for a durable question, or `/files **Decision**` to create `report.md` and static `page.html` in the bound SDK home. For checked tool calls, send one command per message, replacing example IDs with returned IDs:

```text
/sessions.search {"status":"finished"}
/sessions.search {"text":"colour"}
/passages.search {"text":"blue"}
/sessions.read {"id":"session-id"}
/note.append {"text":"Choose blue"}
/memory.create {"text":"Choose blue"}
/memory.search {"author":"101"}
/memory.search {"text":"blue"}
/memory.read {"id":"entry-id"}
/memory.update {"id":"entry-id","version":1,"text":"Choose navy"}
```

The client retries a note with the same call ID to confirm the receipt. A new message is a new run. The fixture cannot change the task author or grant itself privileges. Select `sample` to edit `value.txt` and run both isolated checks; select **Deliver simulated PR** for the full delivery path. Use `broken-build` or `broken-test` for negative checks.

Private service inputs come from another terminal, not the conversation. `npm run fixture -- deny 101 copilot` removes that author's simulated grant; `npm run fixture -- restore 101 copilot` restores it. Use `merge` instead of `copilot` for the `sample` merge permission. For a waiting PR, copy **Run** and **Head** from the dropdown and issue `npm run fixture -- review RUN repair HEAD`. Wait for a new verified head, then use `npm run fixture -- review RUN pending NEW_HEAD` for passing checks without approval and `npm run fixture -- review RUN approve NEW_HEAD` for approval. Stale heads are refused. These commands use a private Unix socket through SSH; no public management endpoint exists.

### Protected rollback of a synthetic deployment

Use the same worktree, private SSH stage and operator account. Close attached profiles and serialize management commands. This is a cold checkpoint on one host, not a backup against loss of the host. The current database must still be available to fence old executions, check membership and preserve later Stops and repair charges. Do not create new runs or change membership between the checkpoint and rollback.

1. Run `npm run backup`. It stops the owned worker, checks exclusive database ownership and quiescent containers, then saves a PostgreSQL dump, SDK homes, retained revisions and deployment keys (including `C2_FINGERPRINT_KEY`, LAN and TLS material). The stage is owner-only; the backup contains secrets and is **not encrypted**. Keep it there. A separate digest selects the latest complete checkpoint. The command restarts the worker and verifies pinned HTTPS.
2. Run `npm run restore` to return to that checkpoint, not to undo simulator activity. The launcher verifies the image, stops the worker, retires the old database and file roots, and restores into new storage. Grant denials and the authenticated simulator record stay outside the image. Startup checks bindings and retained revisions, rebuilds the service query tables from that independent record, and reconciles writes under the original authors before dispatch. Only after protected readiness, use `npm run attach` and sign in again. Inspect interrupted runs before Stop and deliberate Resume. A pending review is not success.
3. If refused, do not copy receipts into the service, substitute keys, clear suspension or start another worker. Check ownership, checkpoint integrity, current grants, attribution and independent PR evidence. Incompatible changes, unavailable evidence or ambiguity require operator investigation. An incomplete cutover stays locked. For this disposable fixture, run `npm run teardown` even after failure. It removes all owned generations, backups, keys and the independent service. Never prune other stages.

With no deployment running, `npm run remote -- restore` exercises interrupted delivery, newer effects, repeated rollback and unsafe inputs. `npm run edge -- --restored` checks the restored deployment in two fresh profiles against PostgreSQL and the simulator. Both remove their disposable data.

With no deployment running, `npm run edge -- --deployed --force-failure` should fail at forced cleanup. Then `npm run edge -- --deployed` exercises the same lifecycle with two profiles, fresh attach after restart and independent PostgreSQL checks. Both remove their stages.

### Measured admission on homeserver-dev

Run `npm run remote -- capacity` with no other launcher active. The operator and shared proof launchers use **`C2_CAPACITY=4`** for this host. It is a private startup setting, not a browser option. Re-measure before changing host or workload. Legacy loopback installations without the setting retain two slots.

On Ubuntu 26 (8 logical CPUs, 15,221 MiB), a cold restore retained an unanswered question, its queued follower, pending CI and required review. Each batch then ran eight synthetic `sample` builds and tests from two authors, each followed by a same-Session text task. The rate counts verified jobs over the whole batch including follower drain. CPU is host non-idle time from `/proc/stat`; memory is host `MemAvailable`, not process RSS. Queue delay is submission to first observation out of queue, sampled about every 50 ms after submission of the batch.

| Slots / observed peak | CPU | Minimum available MiB | Verified/s | Max observed queue ms |
|---|---:|---:|---:|---:|
| 2 / 2 | 26% | 13,983 | 1.27 | 4,548 |
| 3 / 3 | 35% | 13,941 | 1.73 | 2,953 |
| 4 / 4 | 48% | 13,879 | 2.56 | 1,511 |

All three showed overflow with no batch failures or interruptions. Four was fastest with the shortest queue and satisfied the proof's headroom check (below 80% average host CPU and above 4 GiB available). This is a bounded comparison, not a maximum or a live SDK benchmark. A separate injected interruption after acceptance produced an unknown-result blocker; inspect the last confirmed step, then Stop and Resume. With Docker unavailable the build request blocked before testing; restore isolation before retrying. Neither event counts as successful work.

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

Wait for PostgreSQL to accept connections. Use a fresh database: older anonymous records cannot be attributed and are not migrated. Configure the stand-ins and distinct positive numeric GitHub candidate IDs in stable order on each start:

```sh
export C2_OAUTH=standin C2_SDK=standin
export C2_COPILOT_GRANTS=standin C2_REPOSITORY_GRANTS=standin
export C2_IDS=101,102,103,104,105,106,107,108,109,110,111
read -rsp 'Stable fingerprint key (64 hex digits): ' C2_FINGERPRINT_KEY
export C2_FINGERPRINT_KEY
npm start
```

Open **http://127.0.0.1:4201** on the same host. Member 1 maps to the first configured ID, and so on. Sign in, choose New task and send a message. From another profile choose a different member, open the same conversation and claim the turn to send a follow-up. Claims change only the holder. Accepted work runs as its original author even after sign-out. Restart requires signing in again.

Only the first two IDs are initially admitted. As the first (owner) ID, use same-origin JSON `POST /members` with `{"action":"approve","id":"103"}` or `{"action":"revoke","id":"103"}`. The owner cannot be revoked. Changes survive restart; revocation ends all that member's browser sessions. Sign out in the bottom avatar menu ends only this browser's session. Admission alone never grants service access.

The fixture controller supplies independent synthetic Copilot and repository operation grants. Restore the affected author's grant before Stop and Resume; a claim cannot substitute someone else's grant. An attribution mismatch instead fences execution and suspends the workspace. Restore the isolated fixture bindings, then restart once with `C2_VERIFY_ISOLATION=fixture` to recheck every member before reopening. Unset it on subsequent launches. Do not clear database records to recover.

From Windows Node 24 run `npm ci`, `npm run remote -- postgres`, `npm run edge -- --force-failure` (expected cleanup failure exit 1), then `npm run edge` serially. These use the staged Ubuntu disposable workspace, not real GitHub accounts. The tests exercise the roster race, grant loss and rotation, suspension through restart, protected profile handoff and PostgreSQL-confirmed PR outcomes.

Recent defaults to latest activity first. Sort by title, creation or activity in either direction. Creator and Participant filters combine in the URL. Participants have submitted at least one accepted prompt; reading or claiming alone does not count.

Each Session follows its own FIFO queue. A waiting or blocked task holds its Session but frees a slot for other Sessions. There is no elapsed run deadline during waits. Only the accepted author can answer or Stop, even after someone else claims the turn. Stop frees the Session. Once the queue and active task are gone, the author can Resume the same task with saved answers. An unanswered question gets a new ID.

For a synthetic question on each new task, set `C2_QUESTIONS=fixture` before `npm start` with both shared stand-ins enabled. Unset it for ordinary replies. No message text selects this behavior. The 16 KiB limit includes saved answers. “Answer saved; awaiting capacity” means the answer is committed and will continue ahead of followers without another submission.

Stop the app with Ctrl+C, then `docker stop "$PGDATABASE"`. To restart, restore `PGDATABASE`, `PGUSER` and `PGPASSWORD` in the same directory, run `docker start "$PGDATABASE"`, check readiness and run `npm start`. Only one worker can own the database. Losing its connection stops serving and cancels local calls; restart explicitly. Queues and waits survive. A previously dispatched SDK request may still have run. Uncertain work is blocked, not replayed: inspect it, Stop to release followers, then Resume deliberately when free. Older interrupted records are shown as historical blockers without displacing newer work.

## Shared decisions and content checks

Provision a separate random 32-byte key as 64 hex digits in an operator secret store. Restore the **same** `C2_FINGERPRINT_KEY` on every restart. Changing it breaks retry comparisons. Never put it in source, logs or browser data. Optional `C2_LITERALS` is a JSON array of nonempty strings supplied privately on every start. Complete values are checked for those literals, GitHub tokens, password/token/key labels, authorization headers and PEM private keys. Matches become `[redacted]`; failed checks withhold content. This is not detection of arbitrary unlabeled secrets or a cleanup of old records. Start with fresh synthetic storage.

The operator and shared checks select `C2_TOOLS=fixture` for their synthetic clients. Ordinary `npm start` and the live smoke do not. The fixture searches Session titles by text/status, searches passages, reads Session history, appends literal agent notes to the current Session, and searches, reads, creates or version-updates shared memory. Results identify the source. A run has 16 distinct admitted calls across continuations, 4 KiB per request and 20 items/8 KiB per result (`incomplete` signals truncation). Identical call IDs and arguments reuse committed results, including after Stop/Resume; changed inputs conflict. Stop does not undo a saved note.

## Shared files and Markdown

The operator and shared test controller select `C2_FILES=fixture` with synthetic SDK clients and a fresh staging root. Files live under `<root>/<author>/session-state/<sdk-session-id>/files/`; ordinary `npm start` and the live smoke do not populate them. The same homes and disposable volume survive worker restarts until teardown.

Open **Files** in a Session to follow its tree. Names stay reserved even after removal. Admitted readers can open original, **unredacted** UTF-8 text or PNG, JPEG, GIF and WebP pictures in separate tabs. Unsupported binaries have no link. Use synthetic files only. The Ubuntu reader uses `/proc/self/fd` and refuses symlinks. Markdown in history is checked before rendering; embedded HTML stays literal. Static HTML previews strip active content and automatic loads; follow links explicitly. The sandbox cannot send the Strict cookie, so a user-opened destination checks sign-in again before loading the file.

## Checks

Stop the persistent app and database first. Use synthetic data only. The remote launchers require trusted batch SSH to `homeserver-dev`, rootless Docker and free ports 4201 and 4202. They stage fresh sources under `~/arena/c2/`, explicitly select scripted shared questions for recovery checks and clean up their own app, container, volume, certificates, staging directory and temporary browser profiles on exit, including forced failure.

Run `npm ci` on Windows Node 24, then run the PostgreSQL launcher, `npm run edge -- --force-failure` (expect nonzero at forced cleanup), then the normal Edge launcher, serially. Check for released ports after each run. Edge intercepts public destinations without contacting them.

- `npm test` — offline architecture, content, bounds, naming, rendering and SDK boundary checks.
- `npm run remote -- postgres` — stage from Windows and run `npm ci`, offline checks and `npm run test:postgres` on Ubuntu. Exercises real PostgreSQL, loopback HTTP, competing workers, ownership loss and restart recovery with deterministic replies.
- `npm run edge` — two disposable Windows Edge profiles and a disposable database, shared turn handoff, recovery, filters, sorting, themes, layouts, a literal note and a sourced decision in another Session. The controller generates a disposable fingerprint key and retains it through app/database restarts, as in the PostgreSQL checks.
- `npm run live` — isolated single-user text proof, not shared verification. Windows Edge uses the real SDK on Ubuntu with tools disabled and nonsecret test prompts. Checks native tabs, home filters and themes, lost acknowledgements, browser closure, server and database interruption, FIFO, Stop, explicit Resume and recall. Correlates browser results with PostgreSQL records and SDK send counts. Generated harmless values test input and output redaction, including stored history and snippets. No simulated fallback.

Both browser commands use direct HTTPS only on `192.168.1.55:4201`. OpenSSL generates a temporary certificate with an IP SAN. The launcher passes the public-key pin and a per-run `x-c2-key` over SSH; every LAN request, including static assets, requires the header. Do not log the control stream. PostgreSQL stays on loopback. No SSH forwarding is used. Both commands accept `-- --force-failure` to exercise cleanup before sending messages. Rerun without that flag to verify recovery.

### Synthetic repository verification

The operator and scripted shared clients require both `C2_TOOLS=fixture` and `C2_REPOSITORIES=fixture`. Select `sample`, `broken-build` or `broken-test` to exercise success, build failure or test failure. No target keeps the text workflow. The fixture replaces existing top-level regular files only, with a 4 KiB call limit. A run binds its original snapshot at acceptance. Its private `c2-<uuid>/` revisions are separate from Files; keep them with the database across restarts. Missing or inconsistent revisions block rather than regenerate.

Ubuntu 26 on `homeserver-dev` needs rootless Docker with cgroup v2 enforcement, local `postgres:17-alpine` and the approved local `node@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f` image. Run `npm run remote -- isolation` from Windows for the disposable readiness probe. There is no pull or host execution fallback. Each fixed `node build.js` then `node test.js` step receives a fresh copy on a 16 MiB tmpfs, with a read-only root, 1 MiB shared memory, UID 1000, no network or host mounts, 256 MiB memory, no swap, half a CPU, 32 processes, 64 KiB combined output and a 4.5 second deadline. Output is discarded.

Stop cancels the check. At startup the exclusive worker removes leftover checks labeled for its staging directory before dispatch. After interruption, inspect the last confirmed step, then Stop and deliberately Resume when free. Disposable launchers remove their own containers, volume and staging on exit. Never prune other runs.

### Synthetic PR delivery

The scripted shared launchers also set `C2_DELIVERY=fixture`. This requires the scripted client, tool and repository fixtures above. Select a repository and check **Deliver simulated PR** (`delivery: true` on submission). Omitting the flag keeps verification-only behavior. No repository, Git, GitHub or live SDK operation is involved.

The scripted regression fixture keeps simulated effects in PostgreSQL. The interactive operator uses an independently persisted `c2-service` record for effects, check and review state and PR numbering. PostgreSQL holds the local operation journal, run records and query copies, not the operator's service authority. The service takes scripted, head-specific checks and reviews only; there is no browser action to approve or merge. A pending PR holds its Session, not a worker slot. Questions receive verification details. A failed check or requested change shares a three-pass repair budget with the other findings on that PR. Every changed revision requires another isolated build and test. Only current approval and passing checks on the exact locally verified head allow the simulated merge.

Open **Simulated PRs** in the Session header to see progress, attempts, authors, heads and next steps after handoff. The dot shows the worst status. Each link opens the selected simulated record in a protected local tab, never GitHub. Passing checks after repair three can still await approval; a fourth repair request blocks for manual review. Stop and Resume remain author-only. An interrupted mutation is reconciled on startup, not automatically replayed. Preserve the database and private revisions together until proof finishes.

Use the serial verification commands above. The PostgreSQL proof loses an open response across an app/database restart and exercises Stop, ownership loss, conflicting evidence, rechecks and repair limits. The forced Edge run must fail at `forced cleanup`; the normal run compares both profiles with PostgreSQL. The launchers check their own cleanup, including profiles and staging. Do not start persistent services alongside them.

See the [current design](docs/design-docs/design.md) and [longer-term target](docs/target/README.md).
