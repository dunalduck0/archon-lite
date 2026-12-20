# archon-lite
Compact, local-first, Linux-first coding-agent harness running 24/7 on Ubuntu 26 Server (sessions-only), accessed via browser over LAN / Tailscale HTTPS.

This branch implements v0.3, retaining v0.1 Windows disk behavior and explicit v0.2 Ubuntu disk hosting. Each version's working design lives at `docs/design-docs/design.md` and grows toward the read-only v1.0 target in [`docs/target/`](docs/target/README.md).

## v0.1 local setup

Use Node 24+ and npm. From the worktree root:

```sh
npm ci
npm start
```

Open `http://127.0.0.1:4500/`. The Windows service defaults to loopback; `PORT` accepts `4500`–`4599` (`HOST` accepts `127.0.0.1`, `::1` or `localhost`). The only LAN exception is `HOST=192.168.1.55 PORT=4501`; wildcard/other addresses and all other LAN ports are rejected. Configured `PORT=0` is rejected; ephemeral ports are reserved for internal tests. Data defaults to `c5-data/` (ignored by Git); set `DATA_DIR` to an external persistent directory when desired. The server must be able to create and rename files there. The UI uses ordinary session links and committed HTTP polling; restarting the service marks active runs interrupted, without retry. Stop commits before cancellation; subsequent callbacks cannot change history.

`AGENT_MODE=auto` (default) attempts the real `@github/copilot-sdk` 1.0.34 adapter. It is response-only: tools and repository actions are disabled. The adapter accepts explicit `COPILOT_GITHUB_TOKEN`, `GH_TOKEN` or `GITHUB_TOKEN` credentials (no host-login fallback); it never logs token values or raw SDK errors. If runtime startup or usable authentication is unavailable, auto mode explicitly selects the labeled Fixture and shows a safe reason. An SDK execution failure after selection is not rerun as Fixture. `AGENT_MODE=sdk` requires SDK mode and reports unavailability as failure; `AGENT_MODE=fixture` explicitly selects the disclosed test stand-in. The Fixture produces `Fixture progress 1`, `Fixture progress 2` and `Fixture response: <task>` at one-third, two-thirds and final intervals (default 900ms, configurable with `FIXTURE_DELAY`). `FIXTURE_FAIL=<text>` makes matching tasks deterministically fail; it never calls GitHub. Stop is supported in Fixture.

```sh
npm test
npm run typecheck
npm run test:browser
npm run smoke:sdk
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

Ubuntu deployment/test defaults to explicit `STORE_BACKEND=postgres`; `--database` is accepted for compatibility. To preserve the prior disk flow without Docker, set `STORE_BACKEND=disk` for `deploy:ubuntu` or `test:ubuntu` (PowerShell: `$env:STORE_BACKEND='disk'`; remove with `Remove-Item Env:STORE_BACKEND`). The standalone database check needs Ubuntu Node 24, strict SSH/scp and **rootless Docker 29**, but does not need a PostgreSQL application or an npm install on Ubuntu. It requires the already-cached standard `postgres:17-alpine` digest `sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325`; it never pulls or retags an image. The private listener must be free at `127.0.0.1:4502`; no sudo, forwarding or public bind is used. The container memory and swap limit are 1 GB. Only these exact owned resources are managed: `c5-postgres-<deployment-id>`, `c5-postgres-<deployment-id>-data`, database `c5-postgres`, and unique staging under `~/arena/c5/`. The generated database password is stored only in Ubuntu staging outside transferred source, with owner-only permissions; it is never transferred to Windows or printed. SQL readiness authenticates as `c5-postgres` over TCP inside the owned container.

```sh
npm run test:ubuntu -- --database-only
npm run test:ubuntu -- --database-only --force-failure
npm run test:ubuntu -- --store-only
npm run deploy:ubuntu -- database-start
npm run deploy:ubuntu -- database-status --id <deployment-id>
npm run deploy:ubuntu -- database-restart --id <deployment-id>
npm run deploy:ubuntu -- database-stop --id <deployment-id>
npm run deploy:ubuntu -- database-cleanup --id <deployment-id>
```

The standalone test verifies real Docker/SQL, authenticated readiness (and wrong-password rejection), an independent nonce write across a same-volume restart, competing allocation, mismatched ownership and a bounded readiness timeout after allocation. The forced variant must exit nonzero after an independent SQL nonce with the database live; finally verifies by fresh SSH that the exact container, volume, private listener and staging are gone. Manual `database-stop` preserves the volume; `database-restart` reuses it and `database-cleanup` removes it. Ordinary `start` selects PostgreSQL; `STORE_BACKEND=disk` explicitly chooses the prior flow without Docker. Manual `stop` stops only the owned Web and database and preserves the volume; automated test cleanup removes the volume. Cleanup never prunes Docker or touches unrelated resources; an ownership mismatch or unverified cleanup fails closed.

Standalone application selection is explicit: unset `STORE_BACKEND` means disk; `STORE_BACKEND=disk` is standalone; `STORE_BACKEND=postgres` requires `DATABASE_URL` (a PostgreSQL URL) and never falls back. The Ubuntu launcher generates that URL locally on Ubuntu; it is never returned to Windows. PostgreSQL startup applies the idempotent schema and recovers active runs before readiness; live `/health` and storage requests return 503 when the database is unavailable. `npm run test:ubuntu` includes `--store-only` checks before LAN interaction, then independently compares SQL by session ID (never passing the expected nonce to the observer) with Ubuntu HTTP and the Edge POST. The explicit `--store-only` flag transfers this source, runs locked `npm ci` on Ubuntu and runs the real PostgreSQL/HTTP/Sessions/AgentAdapter integration with a controlled external SDK client. It checks independent connections, SQL uniqueness, request idempotency and active conflicts, rollback/no dispatch, ordered events, late Stop callbacks, live outage/restoration and restart recovery, then removes only its owned database resources. The `--database-only` flag skips Web/Edge and checks only disposable database ownership.
