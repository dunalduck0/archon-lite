# archon-lite
Compact, local-first, Linux-first coding-agent harness running 24/7 on Ubuntu 26 Server (sessions-only), accessed via browser over LAN / Tailscale HTTPS.

Each version's working design lives at `docs/design-docs/design.md` and grows toward the read-only v1.0 target in [`docs/target/`](docs/target/README.md).

## Running locally

Requires Node.js 24+. By default the server binds to loopback `127.0.0.1:4301`, uses in-memory storage when `DATABASE_URL` is omitted, uses the deterministic offline adapter stand-in when no live Copilot token is configured, and uses stand-in GitHub sign-in (`ARCHON_AUTH_MODE=standin`) when live GitHub OAuth credentials are omitted:

```bash
npm start
```

Open `http://127.0.0.1:4301/login` in Microsoft Edge and sign in with an admitted stand-in account (default seeded owner: `1001` / `alice`).

### Configuration environment variables

- `HOST`: Explicit listen address (default: `127.0.0.1`). Wildcard addresses (`0.0.0.0`, `::`, `[::]`) are rejected at startup. For Ubuntu LAN deployment on `homeserver-dev`, bind exclusively to `192.168.1.55`.
- `PORT`: Listen port (default: `4301`; use ports in `4300–4399`, e.g. `4302` on Ubuntu LAN).
- `DATABASE_URL`: Optional PostgreSQL connection string (`postgres://...`). When set, startup runs C-04 `identity_*` and C-02 `sessions_*` migrations and `sessions.recover()` before listening; an unready database or failed migration prevents startup and **never** falls back to memory. When omitted, both `identity` and `sessions` run in non-durable in-memory mode for local development and offline tests.
- `ARCHON_AUTH_MODE`: `"github"` or `"standin"`. Defaults to `"github"` when `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` are set, otherwise `"standin"`. In `"github"` mode, stand-in sign-in routes (`POST /auth/standin`) are disabled (`404`).
- `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`: Live GitHub OAuth app credentials (required when `ARCHON_AUTH_MODE=github`).
- `ARCHON_ADMITTED_GITHUB_IDS`: Comma-separated list of admitted GitHub account IDs seeded on startup (default in stand-in mode: `1001`). Accounts are **never** auto-admitted on sign-in; outsiders see only `"not admitted"` even when capacity is spare.
- `ARCHON_OWNER_GITHUB_ID`: Workspace owner GitHub ID (defaults to the first seeded admitted ID). Only the owner may admit members, expand the workspace admission cap (initial `2`, hard max `10`), or revoke another member (self-revocation is rejected).
- `ARCHON_COOKIE_SECRET`: Secret used to sign HTTP-only `SameSite=Lax` browser session cookies and CSRF tokens (auto-generated ephemerally when omitted in local stand-in mode).
- `ARCHON_COPILOT_MODE`: Optional `"offline"` or `"live"` (default: `"offline"`). In `"live"` mode, `@github/copilot-sdk` runs use isolated per-user SDK clients keyed by each run author's `copilotToken` credential grant from C-04 (`useLoggedInUser: false`, no shared process token and no host login fallback). Missing or revoked `copilotToken` grants fail only that author's runs with a redacted `Copilot authorization failed` message; `githubToken` grants remain independent.

### PostgreSQL durability, readiness, restart recovery, and local mode

- **Durable mode (`DATABASE_URL` set):** Both `identity_*` (admission roster, browser sessions, credentials) and `sessions_*` (sessions, participants, turns, runs, pending questions, `requestId` index, FIFO queue order, and 500-event replay log) are stored transactionally in PostgreSQL. Startup awaits both migrations and `sessions.recover()` before listening. On restart, interrupted `running` runs requeue with a fresh `attemptId` under their original author's credential, `queued` runs finish once in FIFO order, `waiting` runs stay answerable only by their author, and `stopped`/`blocked`/`finished`/`failed` runs stay in their committed state. Failed writes roll back cleanly and emit zero uncommitted state or SSE events.
- **Non-durable local mode (`DATABASE_URL` omitted):** Both `identity` and `sessions` run in memory so local development and offline CI tests require no external database service. State is discarded when the process exits.

### Shared sessions, turn ownership, and bookmarkable Home views

- **Per-user authorship & turn ownership**: Every session records its creator, participants (creator plus members who have submitted prompts; viewers and claim-only members are excluded), and current turn holder. Only the turn holder may submit prompts (`403` otherwise); any admitted member may click **Claim turn** (`POST /sessions/:id/turn/claim`) to take the turn without canceling active runs, and live SSE updates all connected tabs.
- **Submitter-only run controls**: **Stop**, **Resume**, and **Answer** are enforced for the run's original submitter (`403` for other members) regardless of who currently holds the turn. Other members see read-only run status and pending-question notices.
- **Bookmarkable Home filters & sorting**: Home (`GET /`) supports combinable `?creator=<id|me>`, `?participant=<id|me>`, `?sort=updated|created|title`, and `?dir=asc|desc` query parameters (default: `sort=updated&dir=desc`).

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

- `npm test` runs offline architecture, core, and loopback HTTP/SSE tests without launching a browser, SSH, or database service (matching `.github/workflows/ci.yml`).
- `npm run test:e2e` launches Playwright headless Microsoft Edge (`channel: "msedge"`) with a fresh disposable user-data directory against a local loopback server (`npm start` without `DATABASE_URL`) on ports `4310–4329`.
- `npm run test:e2e:ubuntu` (alias: `npm run test:e2e:lan`) verifies rootless Docker on `homeserver-dev`, provisions `c3-postgres` (`postgres:16-alpine`, `--memory=1g`, bound strictly to `127.0.0.1:4332`), deploys the current source via SSH/tar to `~/arena/c3/app`, runs remote PostgreSQL integration checks (C-04 identity + C-02 sessions migrations, trigger-induced rollback, reopen recovery with per-author grants, and unready DB rejection) against a fresh per-run database, starts the server bound strictly to `192.168.1.55:4302` with private `DATABASE_URL` and unique `~/arena/c3/runs/<runId>/` paths, runs Windows Playwright headless Edge directly against `http://192.168.1.55:4302` (Flow 1 admission/login/logout, Flow 3 disconnect/Waiting/Answer/Stop/FIFO/Resume, real Ubuntu multi-user Alice & Bob PostgreSQL restart recovery, and forced-failure cleanup), and always stops the remote server, drops per-run databases, removes run directories and Edge profiles, and stops/removes `c3-postgres` on exit.

To verify a clean offline install once your npm cache is populated:

```bash
npm ci --offline
```
