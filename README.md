# archon-lite
Compact, local-first, Linux-first coding-agent harness running 24/7 on Ubuntu 26 Server (sessions-only), accessed via browser over LAN / Tailscale HTTPS.

This branch implements v0.1. Each version's working design lives at `docs/design-docs/design.md` and grows toward the read-only v1.0 target in [`docs/target/`](docs/target/README.md).

## v0.1 local setup

Use Node 24+ and npm. From the worktree root:

```sh
npm ci
npm start
```

Open `http://127.0.0.1:4500/`. The service binds only to loopback; `PORT` accepts `4500`–`4599` (`HOST` accepts `127.0.0.1`, `::1` or `localhost`). Data defaults to `c5-data/` (ignored by Git); set `DATA_DIR` to an external persistent directory when desired. The server must be able to create and rename files there. The UI uses ordinary session links and committed HTTP polling; restarting the service marks active runs interrupted, without retry. Stop commits before cancellation; subsequent callbacks cannot change history.

`AGENT_MODE=auto` (default) attempts the real `@github/copilot-sdk` 1.0.34 adapter. It is response-only: tools and repository actions are disabled. The adapter accepts explicit `COPILOT_GITHUB_TOKEN`, `GH_TOKEN` or `GITHUB_TOKEN` credentials (no host-login fallback); it never logs token values or raw SDK errors. If runtime startup or usable authentication is unavailable, auto mode explicitly selects the labeled Fixture and shows a safe reason. An SDK execution failure after selection is not rerun as Fixture. `AGENT_MODE=sdk` requires SDK mode and reports unavailability as failure; `AGENT_MODE=fixture` explicitly selects the disclosed test stand-in. The Fixture produces `Fixture progress 1`, `Fixture progress 2` and `Fixture response: <task>` at one-third, two-thirds and final intervals (default 900ms, configurable with `FIXTURE_DELAY`). `FIXTURE_FAIL=<text>` makes matching tasks deterministically fail; it never calls GitHub. Stop is supported in Fixture.

```sh
npm test
npm run typecheck
npm run test:browser
npm run smoke:sdk
```

The browser test requires Windows Microsoft Edge, or set `EDGE_PATH` to its executable. It starts a real fixture service and opens disposable headless Edge on an available port from `4500`–`4599`; it tears down only its own process, data and profile (also on failure). The offline Node tests substitute only the external SDK client. The separate default-mode SDK smoke must be reported independently from Fixture success.
