# archon-lite
Compact, local-first, Linux-first coding-agent harness running 24/7 on Ubuntu 26 Server (sessions-only), accessed via browser over LAN / Tailscale HTTPS.

Each version's working design lives at `docs/design-docs/design.md` and grows toward the read-only v1.0 target in [`docs/target/`](docs/target/README.md).

## Running locally

Requires Node.js 24+. By default the server binds to loopback `127.0.0.1:4301` and uses the deterministic offline adapter stand-in when no live Copilot token is configured:

```bash
npm start
```

Open `http://127.0.0.1:4301/` in Microsoft Edge.

### Configuration environment variables

- `HOST`: Explicit listen address (default: `127.0.0.1`). Wildcard addresses (`0.0.0.0`, `::`, `[::]`) are rejected at startup. For Ubuntu LAN deployment on `homeserver-dev`, bind exclusively to `192.168.1.55`.
- `PORT`: Listen port (default: `4301`; use ports in `4300–4399`, e.g. `4302` on Ubuntu LAN).
- `ARCHON_DATA_DIR`: Optional directory for atomic JSON disk persistence (`sessions` index, per-session state, turns, runs, pending questions, and 500-event replay log). When set, startup runs `sessions.recover()` before listening. When omitted, sessions run in memory.
- `ARCHON_COPILOT_MODE`: Optional `"offline"` or `"live"`. Without a token, startup selects `"offline"`. Setting `"live"` without `ARCHON_COPILOT_TOKEN` fails explicitly (host login fallback is disabled, `useLoggedInUser: false`).
- `ARCHON_COPILOT_TOKEN`: Explicit GitHub token for live `@github/copilot-sdk` runs.

### Deterministic offline fixture triggers

When running in `"offline"` mode, prompts containing these markers exercise deterministic flows without live Copilot calls:

- `[fixture:slow-stream]`: Streams 6 chunks slowly so partial streaming, disconnect durability, and Stop/Resume can be observed.
- `[fixture:waiting]`: Transitions the run to `waiting` with a pending question and resumes cleanly once answered.
- `[fixture:blocked]`: Transitions the run to `blocked` and yields FIFO capacity.
- `[fixture:fail-mid-run]`: Emits partial chunks then fails with a redacted error message.
- `[fixture:hostile-markdown]`: Emits raw `<script>`, inline handlers, and disallowed `javascript:`/`data:` links to verify safe Markdown rendering (A-03).

## Development and verification commands

```bash
npm ci
npm run typecheck
npm test
npm run test:e2e
npm run test:e2e:ubuntu
```

- `npm test` runs offline architecture, core, and loopback HTTP/SSE tests without launching a browser or SSH (matching `.github/workflows/ci.yml`).
- `npm run test:e2e` launches Playwright headless Microsoft Edge (`channel: "msedge"`) with a fresh disposable user-data directory against a local loopback server on ports `4310–4329`.
- `npm run test:e2e:ubuntu` (alias: `npm run test:e2e:lan`) deploys the current source via SSH/tar to `~/arena/c3/app` on `homeserver-dev`, starts the server bound strictly to `192.168.1.55:4302` with `ARCHON_DATA_DIR=~/arena/c3/data`, runs Windows Playwright headless Edge against `http://192.168.1.55:4302` (including disconnect durability, Waiting/Answer, Stop/Resume, real Ubuntu server restart recovery, and forced-failure cleanup), and always stops the remote server and removes temporary profiles/data.

To verify a clean offline install once your npm cache is populated:

```bash
npm ci --offline
```
