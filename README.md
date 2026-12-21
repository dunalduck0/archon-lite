# archon-lite
Compact, local-first, Linux-first coding-agent harness running 24/7 on Ubuntu 26 Server (sessions-only), accessed via browser over LAN / Tailscale HTTPS.

Start with the [user guide](docs/user-guide.md) for installation, sign-in, sharing, PRs, Files and Memory; the [Edge walkthrough evidence](docs/versions/evidence/e2e/README.md) maps screenshots to live sessions and GitHub.

The [owned scratch repository setup](docs/scratch-repository.md) documents c5's disposable GitHub fixture, required checks and reviewer workflow.

This branch implements v0.9 opt-in PR following and Alice gated automatic merge, retaining v0.8 PR lifecycle status, configured reviewer requests, explicit merge and bounded repair, v0.7 PR delivery, v0.6 session artifacts, v0.5 shared PostgreSQL Memory and session agent tools, v0.4 shared identity, explicit v0.1 Windows disk behavior and v0.2 Ubuntu disk hosting. Independent v1 work adds SDK files, theme/navigation and isolated worktrees. Each version's working design lives at `docs/design-docs/design.md` and grows toward the read-only v1.0 target in [`docs/target/`](docs/target/README.md).

## v0.1 local setup

Use Node 24+ and npm. From the worktree root:

```sh
npm ci
$env:IDENTITY_MODE='standalone'; npm start
```

Open `http://127.0.0.1:4500/`. The Windows service defaults to loopback; `PORT` accepts `4500`–`4599` (`HOST` accepts `127.0.0.1`, `::1` or `localhost`). The only LAN exception is `HOST=192.168.1.55 PORT=4501`; wildcard/other addresses and all other LAN ports are rejected. Configured `PORT=0` is rejected; ephemeral ports are reserved for internal tests. Data defaults to `c5-data/` (ignored by Git); set `DATA_DIR` to an external persistent directory when desired. The server must be able to create and rename files there. The UI uses ordinary session links and committed HTTP polling; restarting the service marks active runs interrupted, without retry. Stop commits before cancellation; subsequent callbacks cannot change history. `IDENTITY_MODE` defaults to `shared`, which requires PostgreSQL and never silently selects disk. The explicit `standalone` command above preserves the prior local disk flow; `npm test`, `npm run test:browser` and `npm run smoke:sdk` select it explicitly in their harnesses. On POSIX use `IDENTITY_MODE=standalone npm start`.

`AGENT_MODE=auto` (default only in explicit standalone) attempts the real `@github/copilot-sdk` 1.0.34 adapter and fails explicitly when credentials or runtime are unavailable; it never selects Fixture or global host tokens. Shared mode defaults to `sdk`, rejects `auto` and global credentials; credentials are resolved separately per original author. `npm run start:test` is a separate test launcher: only it injects the disclosed Fixture or synthetic OAuth. Ordinary Fixture produces `Fixture progress 1`, `Fixture progress 2` and `Fixture response: <task>` at one-third, two-thirds and final intervals (default 900ms, configurable with `FIXTURE_DELAY`). `FIXTURE_FAIL=<text>` makes matching tasks deterministically fail; it never calls GitHub. The production `npm start` rejects `AGENT_MODE=fixture` and `GITHUB_OAUTH_MODE=standin`. Stop/Resume is supported; only the original author controls a shared run.

Shared production requires HTTPS: set `TLS_CERT_FILE` and `TLS_KEY_FILE` together, and `PUBLIC_ORIGIN` to the exact HTTPS origin when exposed through a fixed hostname. Partial or invalid configuration refuses startup; standalone and explicit test-only OAuth retain default HTTP and reject TLS files unless `WEB_PROTOCOL=https`. Shared production rejects `WEB_PROTOCOL=http`. Cookies are secure on HTTPS, and mutation origin checks still apply. TLS tests generate disposable certificates with OpenSSL; no certificate or key is committed.

```sh
npm test
npm run typecheck
npm run test:browser
npm run smoke:sdk
npm run test:sdk-lifecycle
```

The browser test requires Windows Microsoft Edge, or set `EDGE_PATH` to its executable. It starts a real fixture service and opens disposable headless Edge on an available port from `4500`–`4599`; it tears down only its own process, data and profile (also on failure). The offline Node tests substitute only the external SDK client. The separate default-mode SDK smoke must be reported independently from Fixture success.

## v0.2 Ubuntu hosting from Windows

Use strict, noninteractive SSH/scp to `homeserver-dev` only. The host must already be trusted and writable at `~/arena/c5/`; Node 24 and `npm ci` are verified remotely. The scripts use the Windows OpenSSH-compatible `ClearAllForwardings=yes` (the host configuration also disables forwarding); no sudo, tunnel or Git worktree is used on Ubuntu.

```sh
npm run deploy:ubuntu -- start
npm run deploy:ubuntu -- status
npm run deploy:ubuntu -- stop
npm run test:ubuntu
npm run test:ubuntu -- --force-failure
```

`start` transfers an allowlisted source snapshot (including package/lock) via scp, verifies its checksums, installs locked dependencies and starts the same service at `http://192.168.1.55:4501/`. It reports the unique `c5-` ID/PID and readiness only after Ubuntu and Windows both see `/health`. The default is explicit Fixture mode; use `start --mode sdk` for a separate real SDK attempt, then stop/restart with Fixture as needed. `stop --id <id>` can target an explicit ID; ordinary stop preserves disk or the PostgreSQL volume for manual durability. `status --id <id>` identifies the owned Web PID/listener and, when present, database container/volume/readiness. The scripts never take over an occupied port or unrelated process. LAN HTTP is not TLS: use only the trusted operator LAN, not a public endpoint.

The Ubuntu test defaults to PostgreSQL. It uses real disposable Windows Edge, independent SSH SQL and Ubuntu HTTP observations, and a run-specific nonce. It checks ordered progress, Stop/late state, fixture failure, an active interruption on Web restart, PostgreSQL restart on the same volume with Web stopped, same-request retries without duplicates, competing start and mismatched ownership. Fixture is never real SDK proof. The separately recorded Ubuntu SDK runtime starts but usable credentials were not found; `--sdk` optionally makes a separate safe SDK attempt (no credential transfer or host-login fallback). The forced-failure argument is expected to exit nonzero after an Edge nonce submission and must still clean up owned Web, database, volume, staging and browser profile.

## v0.3 Ubuntu database lifecycle and Store

Ubuntu deployment/test defaults to explicit `STORE_BACKEND=postgres` and shared identity; `--database` is accepted for compatibility. To preserve the prior disk flow without Docker, explicitly set both `IDENTITY_MODE=standalone` and `STORE_BACKEND=disk` for `deploy:ubuntu` or `test:ubuntu` (PowerShell: `$env:IDENTITY_MODE='standalone'; $env:STORE_BACKEND='disk'`; remove with `Remove-Item Env:IDENTITY_MODE,Env:STORE_BACKEND`). The standalone database check needs Ubuntu Node 24, strict SSH/scp and **rootless Docker 29**, but does not need a PostgreSQL application or an npm install on Ubuntu. It requires the already-cached standard `postgres:17-alpine` digest `sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325`; it never pulls or retags an image. The private listener must be free at `127.0.0.1:4502`; no sudo, forwarding or public bind is used. The container memory and swap limit are 1 GB. Only these exact owned resources are managed: `c5-postgres-<deployment-id>`, `c5-postgres-<deployment-id>-data`, database `c5-postgres`, and unique staging under `~/arena/c5/`. The generated database password is stored only in Ubuntu staging outside transferred source, with owner-only permissions; it is never transferred to Windows or printed. SQL readiness authenticates as `c5-postgres` over TCP inside the owned container.

```sh
npm run test:ubuntu -- --database-only
npm run test:ubuntu -- --database-only --force-failure
npm run test:ubuntu -- --store-only
npm run test:ubuntu -- --store-only --https
npm run deploy:ubuntu -- database-start
npm run deploy:ubuntu -- database-status --id <deployment-id>
npm run deploy:ubuntu -- database-restart --id <deployment-id>
npm run deploy:ubuntu -- database-stop --id <deployment-id>
npm run deploy:ubuntu -- database-cleanup --id <deployment-id>
```

The standalone test verifies real Docker/SQL, authenticated readiness (and wrong-password rejection), an independent nonce write across a same-volume restart, competing allocation, mismatched ownership and a bounded readiness timeout after allocation. The forced variant must exit nonzero after an independent SQL nonce with the database live; finally verifies by fresh SSH that the exact container, volume, private listener and staging are gone. Manual `database-stop` preserves the volume; `database-restart` reuses it and `database-cleanup` removes it. Ordinary `start` selects PostgreSQL; `STORE_BACKEND=disk` explicitly chooses the prior flow without Docker. Manual `stop` stops only the owned Web and database and preserves the volume; automated test cleanup removes the volume. Cleanup never prunes Docker or touches unrelated resources; an ownership mismatch or unverified cleanup fails closed.

Standalone application selection is explicit: unset `STORE_BACKEND` means disk only with `IDENTITY_MODE=standalone`; `STORE_BACKEND=postgres` requires `DATABASE_URL` (a PostgreSQL URL) and never falls back. The Ubuntu launcher generates that URL locally on Ubuntu; it is never returned to Windows. PostgreSQL startup applies the idempotent schema and recovers active runs before readiness; live `/health` and storage requests return 503 when the database is unavailable. `npm run test:ubuntu` includes `--store-only` checks before LAN interaction, then independently compares SQL by session ID (never passing the expected nonce to the observer) with Ubuntu HTTP and the Edge POST. The explicit `--store-only` flag transfers this source, runs locked `npm ci` on Ubuntu and runs the real PostgreSQL/HTTP/Sessions/AgentAdapter integration with a controlled external SDK client plus Identity integration. It checks independent connections, SQL uniqueness, request idempotency and active conflicts, rollback/no dispatch, ordered events, late Stop callbacks, live outage/restoration and restart recovery, opaque hashed cookies, stable account IDs, browser-only logout, invalid/expired/replayed OAuth state, invalid PKCE, failed OAuth, origin rejection, racing roster cap and revoked polling. It removes only its owned database resources. The `--database-only` flag skips Web/Edge and checks only disposable database ownership.

## v0.4 shared identity

Shared mode protects pages, APIs and polling: anonymous 401, unadmitted/revoked 403; public `/health` exposes only readiness. Browser sessions use opaque, HTTP-only SameSite=Lax cookies and PostgreSQL hashes; sign-out ends only that browser. Mutations require exact origin. The actor and admitted roster are visible; legacy runs remain unattributed and cannot be controlled in shared mode.

Operator-only OAuth configuration is `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, optional fixed `GITHUB_CALLBACK_URL` (path `/auth/callback`) and `PUBLIC_ORIGIN`; no token is returned to browsers/history/logs. `IDENTITY_ROSTER` is operator-only JSON, e.g. `[{"id":"123","login":"Alice"},{"id":"456","login":"Bob"}]`; IDs are stable and expansion beyond the initial two requires owner approval, with an enforced maximum ten. No public enrollment exists. For explicit test-only OAuth, use `npm run start:test` with `GITHUB_OAUTH_MODE=standin` and `IDENTITY_SEED=synthetic` (Alice/Bob); production never accepts these. The test stand-in can select Bob with `/auth/login?account=bob`; this is not live GitHub proof.

## v0.5 shared Memory and session tools

Home provides redacted session/transcript search, Creator/Participant (including Me), status and date filters, and activity/creation/title ordering in either direction; controls are encoded in ordinary URLs. The session creator is independent of the turn holder; submitting members are participants. Shared Memory is PostgreSQL-only; explicit standalone supports session tools but does not register Memory. Memory has no separate UI. Agent tools are scoped to the original actor, current run and session: `session_search`, `session_query`, `session_read`, `session_note`, `memory_search`, `memory_query`, `memory_read`, `memory_create` and `memory_update`. Notes append only to the current session; Memory writes are attributed and idempotent. Model-supplied actor/session arguments cannot impersonate users, cross-write notes or execute raw SQL. Secret-like values are redacted before storage, logs or display; a redaction failure returns 503 without an unsafe commit.

For a repeatable test without live SDK credentials, explicit Fixture mode accepts `fixture:tools <JSON array of {name,args}>` to invoke the same handlers. GitHub OAuth/operator setup, live HTTPS and authenticated Ubuntu SDK remain outstanding; Fixture is not proof of either external service.

## v0.6 session artifacts

Runs can explicitly create immutable Markdown or JSON artifacts using `artifact_create {requestId,title,type,content}`; `artifact_list` and `artifact_read` expose bounded metadata and typed content. IDs are server-generated; identical retries return the same ID, and conflicts return 409. Shared PostgreSQL and explicit standalone disk both persist artifacts. They are separate from Memory and never created automatically. The protected session UI provides ordinary artifact list/detail links; raw HTML/scripts, forms, iframes and images are inert, and only `http`, `https` and `mailto` links are allowed. JSON is displayed as text. Artifact routes are `/sessions/:id/artifacts` and `/sessions/:id/artifacts/:artifactId`; corresponding APIs are under `/api/sessions/:id/artifacts`. Browser writes are not exposed.

## v0.7 scratch PR delivery

Shared mode defaults to GitHub DEVICE OAuth. Set `GITHUB_CLIENT_ID` to the public client ID and `IDENTITY_ROSTER` to stable GitHub account IDs/logins. The login page issues a device code; the operator enters it at `https://github.com/login/device`. Grants are encrypted per admitted author in PostgreSQL, using an owner-only key in `DATA_DIR`; retain that directory and database across restarts. No grant, browser cookie or secret is logged or transferred between machines. Shared SDK uses the original author's grant; explicit Fixture remains tests-only.

The scoped tools `pr_open` and `pr_observe` open/reconcile a run's intent and explicitly observe exact-SHA CI. `pr_status` refreshes linked status, checks and reviews; `pr_review_request`, `pr_repair` and `pr_merge` explicitly request the configured reviewer, repair bounded failures or merge passing gates. GitHub operations are restricted to Alice `dunalduck0/archon-lite-arena` and Bob `dunalduck2/archon-lite-arena-bob`, base `main`, branch `c5/...`. The Bob repository is selected through `GITHUB_BOB_LOGIN` and `GITHUB_BOB_REPOSITORY`. The protected `GET /api/sessions/:id/pull-requests` exposes bounded safe metadata; browser mutation routes are absent. A linked PR opens GitHub in a new tab. Automatic repair/merge and dev containers are not implemented.

## v0.8 live status runner

`npm run test:ubuntu -- --live-status` is a separate operator-run status path (it can also explicitly open supplied existing heads, but never creates a branch, commit, or ref). It requires an existing owned PostgreSQL/grant deployment ID and either an existing session or both Alice and Bob existing scratch heads with their exact SHAs:

```sh
npm run test:ubuntu -- --live-status --id <owned-deployment-id> --session <session-id> --number <optional-linked-pr-number>
npm run test:ubuntu -- --live-status --id <owned-deployment-id> --alice-head c5/existing-alice --alice-sha <40-hex-sha> --bob-head c5/existing-bob --bob-sha <40-hex-sha>
```

For the already-persisted operator deployment, supply `--id c5-78dc4bdcc6094e38b08bc9308f4ac5b0` and an explicit session; `--number 3` is optional when that PR is linked and the session contains multiple PRs. No PR number or branch is hard-coded. `--refresh` optionally replaces only owned transferred source (with Web stopped) and runs locked installation; it preserves the same database/volume and grant-key directory. `--restart` restarts an existing helper-owned Web service; after a Web-down same-volume restart the runner rechecks persisted grants. `--browser-timeout <milliseconds>` bounds real DEVICE browser authorization (default 180000). The runner opens separate disposable Windows Edge profiles; authorize each displayed device code as the named account in that profile's separate GitHub sign-in flow. No cookie, token or grant is transferred from Windows to Ubuntu or printed. Independent SSH HTTP mints and logs out separate observer sessions on Ubuntu; independent SSH SQL receives only a session ID. It independently verifies stored grants via GitHub `GET /user`, scratch targets and supplied refs, and compares GitHub PR/SHA/status with SDK, Edge, HTTP and SQL. Bob's no-CI stays `unknown`; Alice's passing test/review/gates are checked independently. The ordinary offline harness does not invoke this mode. Cleanup closes disposable Edge profiles and stops only Web that the runner started or explicitly restarted; an operator-supplied existing database/volume/grant key is preserved. Existing unowned Web/listener conflicts fail closed.

## v0.9 read-only follow preflight

```sh
npm run test:ubuntu -- --follow-preflight --id <owned-deployment-id>
npm run test:ubuntu -- --follow-preflight --id <owned-deployment-id> --alice-head c5/existing-alice --alice-sha <40-hex-sha> --bob-head c5/existing-bob --bob-sha <40-hex-sha>
```

This operator command is independent from live status: it never opens a browser, runs the SDK, starts/stops Web, creates refs or writes GitHub. It reads the owned ready PostgreSQL and existing DEVICE grants without seeding accounts or creating a grant key; it verifies both account IDs/logins, repository owner/default `main`, existing `c5/` refs and exact SHAs versus `main`. Without supplied candidates it enumerates existing owned `c5/` heads; with supplied candidates it checks only those, while still verifying both accounts. Alice's historical PR gates require a passing test, exact approval and an up-to-date branch if a PR exists; an unused candidate does not require a PR. Bob's CI stays `unknown`. PR #3/#5 and heads with PR history are consumed, not disposable; no legacy ref creation is invoked. The JSON reports each grant (`valid`, `missing`, `expired` with sanitized expiry, `invalid` or `unavailable`), inventory and candidates. Exit 2 means explicit `no_candidate`; exit 1 means an unavailable/invalid grant or a failed ownership/readiness/GitHub check. Existing grants, volume and Web are never cleaned up or restarted by this command. The parent owns real preflight and any later sign-in/publication.

Use `--account bob` or `--account alice` to preflight only that account when the other author is unavailable. The live follow runners require an existing owned deployment and a disposable head with exact SHA; `--session <id>` observes an existing follow without opening another PR. Bob's `--stop` stops only his original run. No new DEVICE code is requested unless the operator explicitly supplies `--signin` after authorization; unavailable stored grants fail closed.

```sh
npm run test:ubuntu -- --live-follow-bob --id <owned-deployment-id> --head c5/existing-bob --sha <40-hex-sha>
npm run test:ubuntu -- --live-follow-alice --id <owned-deployment-id> --head c5/existing-alice --sha <40-hex-sha>
```

Worktree execution is opt-in through `WORKTREE_SOURCES` (JSON mapping each allowed repository to an operator-owned checkout). It never runs builds or tests on the host; fixed commands use the disposable `node:24-bookworm` container, UID `1000:1000`, no network, no credentials or Docker socket. Real owned Ubuntu proof can run `node scripts/worktree-proof.js /home/copilot-dev/arena/c5/<owned-deployment-id>` from transferred source; it verifies separate Alice/Bob Git fixtures, retained Bob edits across restart, fixed status/diff/test/build/typecheck, and owned cleanup without contacting GitHub.

Operator backup/restore: stop shared Web before backup, then run `npm run backup -- backup --container c5-postgres-c5-<owned-id> --data <absolute-data-dir> --destination <new-absolute-backup-dir>` on the Ubuntu host. The backup stores PostgreSQL custom format plus the protected identity grant key, retained worktrees and SDK homes; it is sensitive and must stay outside source control with restricted access. Restore with `npm run backup -- restore --container c5-postgres-c5-<owned-id> --data <original-absolute-data-dir> --destination <backup-dir>` into an empty owned PostgreSQL database; restore refuses an existing data target, so move the old target aside first and retain the original worktree source checkout/path. Reconcile GitHub before resuming writes. The backup verifies file integrity before restore and never overwrites an existing database schema.

## Morning live operators

Run these from Windows against the preserved owned deployment; the ID defaults to `c5-78dc4bdcc6094e38b08bc9308f4ac5b0`. These actions are not invoked by offline tests. `signin bob` is queued for the operator; Alice steps assume a fresh grant after the shared OAuth limit is reset. The actions use separate persistent Edge profiles for morning only; no cookies, grants or tokens are transferred or logged. `signin` reuses an authenticated browser if present; otherwise it prints a public DEVICE URL/code and verifies the product's `GET /user` identity. No second code is issued implicitly by follow/request/merge.

```sh
npm run morning -- signin bob
npm run morning -- signin alice
npm run morning -- preflight
npm run morning -- preflight bob
npm run morning -- request --head c5/unused-alice --sha <40-hex-sha> --restart
npm run morning -- review --number <pr> --event APPROVE --body "c5 morning proof"
npm run morning -- merge --session <session-from-request>
npm run morning -- bob --head c5/unused-bob --sha <40-hex-sha>
npm run morning -- alice --head c5/unused-alice --sha <40-hex-sha>
npm run morning -- bob --session <follow-session> --stop
npm run morning -- alice --session <follow-session>
npm run morning -- refresh
npm run morning -- cleanup
```

`request` opens a fresh disposable Alice PR via the real SDK and asks the configured reviewer (default `github-actions[bot]`); it then leaves that original run waiting for an explicit author answer. `--reviewer dunalduck2` overrides the default, but GitHub previously returned 422 for that reviewer; the operator's separate workflow approval does not establish configured reviewer eligibility. `review` is operator-only and dispatches the Alice scratch workflow; it is not an agent publication operation. Run `merge` only after the operator has confirmed a passing exact-head test, approval and up-to-date branch; it answers the original waiting run and invokes explicit `pr_merge` on that same run. It fails closed when no original waiting run exists; it never opens another PR or bypasses the product gate. `alice`/`bob` are M-22/M-21 durable follow actions; Alice's `pr_follow` can auto-merge, Bob never merges. `--session` observes an existing follow; Bob's `--stop` stops only his original run. `preflight` is read-only and never starts Web, opens Edge or writes GitHub. `refresh` transfers this checkpoint to the owned Ubuntu source only while Web is stopped; `--restart` on a live action restarts owned Web and preserves the database/volume/grants. `cleanup` removes only the morning browser profile after all live steps; it refuses while owned Web is running. Stop owned Web separately if needed; never remove the preserved database/grant key.

Sanitized `PASS`, sign-in verification and preflight lines are appended to the printed `c5-morning-*-evidence.log` path under the Windows temp directory. DEVICE codes and raw stderr are never recorded; the live action still prints the code for the operator. The log is not committed.
