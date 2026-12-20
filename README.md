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
- `PORT`: Listen port (default: `4301`; use ports in `4300–4399`, e.g. `4343` with TLS on Ubuntu LAN).
- `ARCHON_TLS_CERT` / `ARCHON_TLS_KEY`: Optional paths to PEM TLS certificate and private key files. When both are set, the server listens over `node:https` and automatically adds the `Secure` attribute to session cookies (both issuance and logout clearing). Setting only one of the two variables or providing unreadable, corrupt, or mismatched cert/key material fails fast at startup (`InvalidTlsConfigError`) without downgrading to HTTP or disclosing key material. When both are omitted, the server serves plain HTTP on loopback without `Secure` cookies.
- `DATABASE_URL`: Optional PostgreSQL connection string (`postgres://...`). When set, startup runs C-04 `identity_*` and C-02 `sessions_*` migrations and `sessions.recover()` before listening; an unready database or failed migration prevents startup and **never** falls back to memory. When omitted, both `identity` and `sessions` run in non-durable in-memory mode for local development and offline tests.
- `ARCHON_AUTH_MODE`: `"github"` or `"standin"`. Defaults to `"github"` when `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` are set, otherwise `"standin"`. In `"github"` mode, stand-in sign-in routes (`POST /auth/standin`) are disabled (`404`).
- `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`: Live GitHub OAuth app credentials (required when `ARCHON_AUTH_MODE=github`).
- `ARCHON_ADMITTED_GITHUB_IDS`: Comma-separated list of admitted GitHub account IDs seeded on startup (default in stand-in mode: `1001`). Accounts are **never** auto-admitted on sign-in; outsiders see only `"not admitted"` even when capacity is spare.
- `ARCHON_OWNER_GITHUB_ID`: Workspace owner GitHub ID (defaults to the first seeded admitted ID). Only the owner may admit members, expand the workspace admission cap (initial `2`, hard max `10`), or revoke another member (self-revocation is rejected).
- `ARCHON_COOKIE_SECRET`: Secret used to sign HTTP-only `SameSite=Lax` browser session cookies and CSRF tokens (auto-generated ephemerally when omitted in local stand-in mode).
- `ARCHON_COPILOT_MODE`: Optional `"offline"` or `"live"` (default: `"offline"`). In `"live"` mode, `@github/copilot-sdk` runs use isolated per-user SDK clients keyed by each run author's `copilotToken` credential grant from C-04 (`useLoggedInUser: false`, no shared process token and no host login fallback). Missing or revoked `copilotToken` grants fail only that author's runs with a redacted `Copilot authorization failed` message; `githubToken` grants remain independent.
- `ARCHON_WORKTREES_DIR`: Root directory for per-run isolated Git worktrees (`<ARCHON_WORKTREES_DIR>/<runId>/`). Persisted in `sessions_runs.worktree_path` under PostgreSQL so edits survive dev container removal, Stop/Resume, and server restart.
- `ARCHON_ARTIFACTS_DIR`: Optional root directory for SDK-only session artifact files (`<ARCHON_ARTIFACTS_DIR>/<sdkSessionId>/files/`). Defaults to `<ARCHON_WORKTREES_DIR>/session-state` when omitted. The Files panel and `GET /sessions/<id>/files/<path>` viewer strictly confine reads to these SDK-managed directories (never exposing `.git/` or arbitrary worktree internals), deterministically rename path collisions (`report.md`, `report-2.md`), and serve viewable artifacts **unredacted** to admitted workspace members while keeping conversation turns, PR metadata, SSE, and logs C-07 redacted.
- `ARCHON_GITHUB_MODE`: `"standin"` (default) for deterministic offline/local/Ubuntu GitHub stand-in adapter (`C-08`).
- `ARCHON_REPO_PATH`: Optional local Git bare or source repository path cloned with disabled hooks/remotes into each run's isolated worktree; when omitted, each run initializes a standalone Git repository.
- `ARCHON_DEVCONTAINER_IMAGE`: Fixed operator-configured Docker image for `workspace.runCommand` (default: `node:24-alpine`). Repository `.devcontainer/devcontainer.json` files and model image overrides are ignored/rejected.
- `ARCHON_DEVCONTAINER_USER`: Non-root user or non-zero UID for `workspace.runCommand` containers (default: `node`; `root` and UID `0` are rejected).
- `ARCHON_DEVCONTAINER_RUNNER`: `"docker"` (default, selected independently of `ARCHON_COPILOT_MODE`) or `"standin"` (explicit offline/Windows test injection only; never used as an automatic fallback when Docker fails).

### PostgreSQL durability, readiness, restart recovery, and local mode

- **Durable mode (`DATABASE_URL` set):** Both `identity_*` (admission roster, browser sessions, credentials) and `sessions_*` (sessions, participants, turns, runs, pending questions, `requestId` index, FIFO queue order, and 500-event replay log) are stored transactionally in PostgreSQL. Startup awaits both migrations and `sessions.recover()` before listening. On restart, interrupted `running` runs requeue with a fresh `attemptId` under their original author's credential, `queued` runs finish once in FIFO order, `waiting` runs stay answerable only by their author, and `stopped`/`blocked`/`finished`/`failed` runs stay in their committed state. Failed writes roll back cleanly and emit zero uncommitted state or SSE events.
- **Non-durable local mode (`DATABASE_URL` omitted):** Both `identity` and `sessions` run in memory so local development and offline CI tests require no external database service. State is discarded when the process exits.

### Shared sessions, turn ownership, and bookmarkable Home views

- **Per-user authorship & turn ownership**: Every session records its creator, participants (creator plus members who have submitted prompts; viewers and claim-only members are excluded), and current turn holder. Only the turn holder may submit prompts (`403` otherwise); any admitted member may click **Claim turn** (`POST /sessions/:id/turn/claim`) to take the turn without canceling active runs, and live SSE updates all connected tabs.
- **Submitter-only run controls**: **Stop**, **Resume**, and **Answer** are enforced for the run's original submitter (`403` for other members) regardless of who currently holds the turn. Other members see read-only run status and pending-question notices.
- **Bookmarkable Home filters & sorting**: Home (`GET /`) supports combinable `?creator=<id|me>`, `?participant=<id|me>`, `?sort=updated|created|title`, and `?dir=asc|desc` query parameters (default: `sort=updated&dir=desc`).

### Bounded agent tools, shared Memory, live notes, and fail-closed redaction

- **Bounded agent tools (`src/agent-tools/`, C-06):** Every agent run registers all 11 bounded tools on the original run author's isolated Copilot SDK client (`createSession` and `resumeSession`) bound to immutable run context (`sessionId`, `runId`, `attemptId`, `authorId`, `authorLogin`, `worktreePath`, `signal`):
  - `sessions.search`, `sessions.query`, `sessions.read`: bounded reads of shared redacted sessions and turn slices (filters applied before limits).
  - `sessions.write`: appends one attributed `agent_note` turn (rendered distinctly with an `Agent note` badge on behalf of `@authorLogin`, never as a human turn and never spawning a new run) strictly to the active run's own `sessionId`, deduplicated by `(runId, requestId)` and fenced by `attemptId`.
  - `memory.search`, `memory.query`, `memory.read`, `memory.write`: shared workspace Memory (`memory_entries` in PostgreSQL when `DATABASE_URL` is set, atomic in-memory otherwise) supporting full-text + substring search, metadata-only listing without a search term, idempotent `(sourceRunId, requestId)` writes, and active-attempt commit fencing (`StaleAttemptError` rolls back competing writes if Stop wins the race).
  - `workspace.readFile`, `workspace.writeFile`, `workspace.runCommand`: confined strictly to the run's own `<ARCHON_WORKTREES_DIR>/<runId>/` worktree (rejecting absolute paths, traversal, escaping symlinks/junctions, and stale-attempt writes/reads/commands). `workspace.runCommand` executes exclusively via `DevContainerRunner` (`c3-dev-<runId>-<seq>`, fixed `ARCHON_DEVCONTAINER_IMAGE`, non-root user, `--network=none`, `--memory=512m`, `--cpus=1`, `--pids-limit=128`, bounded timeout, single `/workspace` bind mount, `docker rm -f` on exit/timeout/Stop, startup orphan `c3-dev-*` cleanup, and fail-closed `blocked` transition with redacted explanation and next action on `DevContainerStartupError` with zero host fallback).
  - Malformed inputs, forged author/session/worktree/image scope overrides, cross-session writes, and control-mutation attempts are rejected with typed errors (`AgentToolInputError`, `AgentToolScopeError`) and redacted error messages.
- **Fail-closed secret redaction (`src/redaction/`, C-07):**
  - Storage, logs, tool outputs, and streaming deltas scrub PEM private keys, credentialed database URLs, GitHub tokens, Bearer tokens, JWTs, AWS/API keys, and secret key-value pairs to `[REDACTED]` (including secrets split across chunk boundaries or interrupted mid-stream).
  - Storage/log redaction fails closed with `RedactionError` without persisting or emitting raw content; display redaction (applied before safe Markdown rendering and SSE serialization, including snapshots and replay) fails closed to `[CONTENT WITHHELD: REDACTION FAILED]`.

### Deterministic offline fixture triggers

When running in `"offline"` mode, prompts containing these markers exercise deterministic flows without live Copilot calls:

- `[fixture:slow-stream]`: Streams 6 chunks slowly so partial streaming, disconnect durability, and Stop/Resume can be observed.
- `[fixture:waiting]`: Transitions the run to `waiting` with a pending question and resumes cleanly once answered.
- `[fixture:blocked]`: Transitions the run to `blocked` and yields FIFO capacity.
- `[fixture:fail-mid-run]`: Emits partial chunks then fails with a redacted error message.
- `[fixture:hostile-markdown]`: Emits raw `<script>`, inline handlers, and disallowed `javascript:`/`data:` links to verify safe Markdown rendering (A-03).
- `[fixture:tool-workflow]`: Invokes the real registered C-06 tool handlers (`sessions.search`, `sessions.read`, `memory.write`, `memory.read`, `memory.query`, and two idempotent `sessions.write` calls with the same `requestId`) to exercise Alice's v1.0 §6 decision-and-note workflow offline.
- `[fixture:split-secret]`: Streams synthetic GitHub tokens and credentialed database URLs split across adjacent chunks to verify fail-closed streaming and storage redaction to `[REDACTED]`.
- `[fixture:workspace-edit-and-run]`: Writes a file in the run's worktree via `workspace.writeFile`, reads it back via `workspace.readFile`, and runs a check via `workspace.runCommand`.
- `[fixture:workspace-interruptible]`: Writes an edit and starts an interruptible container command on first attempt; on Resume or restart recovery, verifies the surviving edit in a fresh container **without rewriting**.
- `[fixture:workspace-resume-test]`: Reads an existing worktree edit without rewriting and runs a verification command in a fresh container.
- `[fixture:workspace-startup-fail]`: Invokes `workspace.runCommand` to exercise fail-closed `DevContainerStartupError` -> `blocked` transition with redacted guidance and zero host fallback.
- `[fixture:pr-workflow]`: Exercises `github.pushBranch`, `github.openPullRequest`, PR waiting/polling, 3-attempt automatic repair on `ci_failed`/`changes_requested`, 4th-failure `blocked`, and SHA-pinned `github.mergePullRequest` on `approved`.
- `[fixture:artifacts]`: Writes deterministic SDK-only session artifact files (`report.md`, `preview.html`, `src/example.ts`, `pixel.png`, `diagram.svg`, `archive.bin`, plus Bob's colliding `report.md` -> `report-2.md`) under `<ARCHON_ARTIFACTS_DIR>/<sdkSessionId>/files/` to exercise the collapsible Files panel and safe new-tab viewer.

## Development and verification commands

```bash
npm ci
npm run typecheck
npm test
npm run test:e2e
npm run test:e2e:ubuntu
```

- `npm test` runs offline architecture, core, and loopback HTTP/SSE tests without launching a browser, SSH, or database service (matching `.github/workflows/ci.yml`).
- `npm run test:e2e` launches Playwright headless Microsoft Edge (`channel: "msedge"`) with a fresh disposable user-data directory against a local loopback server (`npm start` without inheriting `DATABASE_URL`, with `ARCHON_DEVCONTAINER_RUNNER=standin` and a unique temporary `ARCHON_WORKTREES_DIR`) on `127.0.0.1:4301` (with collision refusal) and fallback ports `4310–4329`, covering Flows 1–6 including Alice's v1.0 §6 decision workflow, Bob's worktree edit surviving Stop/Resume + simulated container removal with redacted stdout, dev container startup failure -> `blocked` with zero host fallback, and forced-failure cleanup.
- `npm run test:e2e:ubuntu` (alias: `npm run test:e2e:lan`) verifies Git, rootless Docker 29, `node:24-alpine`, and zero pre-existing `c3-dev-*` conflicts on `homeserver-dev` (`ssh -o BatchMode=yes homeserver-dev`), provisions `c3-postgres` (`postgres:16-alpine`, `--memory=1g`, bound strictly to `127.0.0.1:4332`), deploys the current source via SSH/tar to `~/arena/c3/app`, runs remote PostgreSQL integration checks (C-04 identity + C-02 sessions including `sessions_runs.worktree_path` and `sessions_pull_requests` + C-08 `github_pull_requests` crash/restart intent reconciliation, 3-attempt repair cap, and SHA-pinned merge + C-05 memory migrations, trigger-induced rollback, reopen recovery with per-author grants, and unready DB rejection) against a fresh per-run database, generates an ephemeral self-signed TLS certificate (`SAN IP:192.168.1.55`) inside `~/arena/c3/runs/<runId>/tls/`, starts the HTTPS server bound strictly to `192.168.1.55:4343` with private `DATABASE_URL`, `ARCHON_TLS_CERT`/`ARCHON_TLS_KEY`, `ARCHON_GITHUB_MODE=standin`, unique `ARCHON_WORKTREES_DIR=~/arena/c3/runs/<runId>/worktrees`, and real `ARCHON_DEVCONTAINER_RUNNER=docker`, runs Windows Playwright headless Edge (`ignoreHTTPSErrors: true`) directly against `https://192.168.1.55:4343` (verifying `Secure` cookies, Flows 1–6 including Alice's v1.0 §6 workflow, Bob's worktree edit surviving real rootless Docker `c3-dev-*` removal + Stop/Resume + real server restart, live container inspection and isolation checks for non-root UID, `--network=none`, `--memory=512m`, no Docker socket/host credentials/sibling worktrees, stdout secret redaction, invalid-image startup failure -> `blocked` with zero host fallback, PR lifecycle / 3-attempt repair cap / PRs (n) dropdown / Home PR marks over HTTPS SSE / PostgreSQL restart recovery / SHA-pinned merge, Files merged SDK-only artifact tree + safe new-tab viewer over HTTPS + restart persistence, and forced-failure cleanup including temporary TLS certs), and always verifies zero `c3-dev-*`/`c3-postgres` containers and zero `c3` processes remain on `homeserver-dev` on exit (never running `docker system prune` or touching non-`c3-` resources).

To verify a clean offline install once your npm cache is populated:

```bash
npm ci --offline
```
