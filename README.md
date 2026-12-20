# archon-lite
Compact, local-first, Linux-first coding-agent harness running 24/7 on Ubuntu 26 Server (sessions-only), accessed via browser over LAN / Tailscale HTTPS.

This branch implements v0.2, retaining v0.1 Windows behavior. Each version's working design lives at `docs/design-docs/design.md` and grows toward the read-only v1.0 target in [`docs/target/`](docs/target/README.md).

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

`start` transfers an allowlisted source snapshot (including package/lock) via scp, verifies its checksums, installs locked dependencies and starts the same service at `http://192.168.1.55:4501/`. It reports the unique `c5-` ID/PID and readiness only after Ubuntu and Windows both see `/health`. The default is explicit Fixture mode; use `start --mode sdk` for a separate real SDK attempt, then stop/restart with Fixture as needed. `stop --id <id>` can target an explicit ID; ordinary stop preserves disk for manual durability. The scripts never take over an occupied port or unrelated process. LAN HTTP is not TLS: use only the trusted operator LAN, not a public endpoint.

The Ubuntu test uses real disposable Windows Edge, independent SSH disk/backend observations and a run-specific nonce. It checks ordered progress, Stop/late state, fixture failure, restart/history, competing start and mismatched ownership. It separately attempts real SDK execution and reports the safe reason if unavailable; Fixture is never real SDK proof. It removes only its own process, listener, transfer, data and browser profile. The forced-failure argument is expected to exit nonzero after a real Edge nonce submission and must still clean up.
