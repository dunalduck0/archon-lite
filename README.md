# archon-lite
Compact, local-first, Linux-first coding-agent harness running 24/7 on Ubuntu 26 Server (sessions-only), accessed via browser over LAN / Tailscale HTTPS.

Each version's working design lives at `docs/design-docs/design.md` and grows toward the read-only v1.0 target in [`docs/target/`](docs/target/README.md).

See the [operator and user guide](docs/user-guide.md) for Ubuntu installation,
service setup, sign-in, admission and everyday workflows. The
[live Edge walkthrough](docs/versions/evidence/e2e/README.md) distinguishes fresh
captures from retained evidence and steps awaiting a human.
The [current acceptance index](docs/versions/walkthrough.md) links the newer
round-4/5 repair, quota-safe CI refresh and container-shell proofs without
relabeling historical screenshots as fresh results.

## Running locally

Requires Node.js 24+, PostgreSQL, rootless Docker, an enabled GitHub OAuth device
app and admitted accounts with Copilot access. Production uses real GitHub and
Copilot adapters. Missing configuration fails startup: there is **no runtime
stand-in, fixture route, in-memory database fallback or host-shell fallback**.
The default listen address is `127.0.0.1:4301`.

```bash
npm start
```

After supplying the configuration below, open
`http://127.0.0.1:4301/login` in Microsoft Edge and use GitHub device sign-in.

### Configuration environment variables

- `HOST`: Explicit listen address (default: `127.0.0.1`). Wildcard addresses (`0.0.0.0`, `::`, `[::]`) are rejected at startup. For Ubuntu LAN deployment on `homeserver-dev`, bind exclusively to `192.168.1.55`.
- `PORT`: Listen port (default: `4301`; use ports in `4300–4399`, e.g. `4343` with TLS on Ubuntu LAN).
- `ARCHON_TLS_CERT` / `ARCHON_TLS_KEY`: Optional paths to PEM TLS certificate and private key files. When both are set, the server listens over `node:https` and automatically adds the `Secure` attribute to session cookies (both issuance and logout clearing). Setting only one of the two variables or providing unreadable, corrupt, or mismatched cert/key material fails fast at startup (`InvalidTlsConfigError`) without downgrading to HTTP or disclosing key material. When both are omitted, the server serves plain HTTP on loopback without `Secure` cookies.
- `DATABASE_URL`: Required PostgreSQL connection string. Startup migrates Identity, Sessions and Memory and reconciles interrupted runs before listening. Unready databases and failed migrations prevent startup.
- `ARCHON_AUTH_MODE`: `"device"` only. Test doubles are injected by tests, not selected by runtime environment.
- `ARCHON_GITHUB_CLIENT_ID`: Required public OAuth app client ID with device flow enabled. A client secret is not needed for this flow.
- `ARCHON_ADMITTED_GITHUB_IDS`: Required comma-separated numeric GitHub IDs seeded on startup. Accounts are never auto-admitted; outsiders receive `"not admitted"` even when capacity remains.
- `ARCHON_OWNER_GITHUB_ID`: Workspace owner GitHub ID (defaults to the first seeded admitted ID). Only the owner may admit members, expand the workspace admission cap (initial `2`, hard max `10`), or revoke another member (self-revocation is rejected).
- `ARCHON_COOKIE_SECRET`: Persistent secret signing HTTP-only `SameSite=Lax` cookies and protecting stored credentials. Preserve it securely across restarts and restores; never commit it.
- `ARCHON_COPILOT_MODE`: `"live"` only (default). Each run uses its original author's isolated Copilot SDK client; missing/revoked access never falls back to another identity.
- `ARCHON_WORKTREES_DIR`: Root directory for per-run isolated Git worktrees (`<ARCHON_WORKTREES_DIR>/<runId>/`). Persisted in `sessions_runs.worktree_path` under PostgreSQL so edits survive dev container removal, Stop/Resume, and server restart.
- `ARCHON_COPILOT_HOMES_DIR`: Isolated author SDK homes (default `<ARCHON_WORKTREES_DIR>/copilot-homes/<githubId>/`). Files are read only from each SDK session's `session-state/<sdkSessionId>/files/`. Artifacts are intentionally unredacted for admitted members; do not generate secrets into them.
- `ARCHON_ARTIFACTS_DIR`: Explicit artifact-root override intended for test injection; ordinary deployment uses the author homes above.
- `ARCHON_GITHUB_MODE`: `"live"` only (default).
- `ARCHON_REPO_PATH`: Optional local Git bare or source repository path cloned with disabled hooks/remotes into each run's isolated worktree; when omitted, each run initializes a standalone Git repository.
- `ARCHON_DEVCONTAINER_IMAGE`: Fixed operator image for commands, default `node@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f` (Node 24 Bookworm with Git/build utilities). Pre-pull it and install the host `acl` utilities. Linux rootless UID mapping and private mode-0700 worktrees parents are required; scoped/default POSIX ACLs allow non-root writes without world-writable permissions. Keep overrides digest-pinned; repository/model image overrides are rejected.
- `ARCHON_DEVCONTAINER_USER`: Non-root user or non-zero UID for `workspace.runCommand` containers (default: `node`; `root` and UID `0` are rejected).
- `ARCHON_DEVCONTAINER_RUNNER`: `"docker"` only. Docker failure blocks the run; commands never fall back to the host.

### PostgreSQL durability and recovery

- Identity, Sessions and Memory are durable PostgreSQL stores. Startup completes migration/reconciliation before listening. A saved SDK session can continue interrupted work without clearing the transcript or repeating the original prompt. Missing continuation state or an uncertain external write blocks automatic replay with a next action.
- Tests explicitly inject in-memory persistence and service doubles from `test/helpers/`; those are not production operating modes.

### Shared sessions, turn ownership, and bookmarkable Home views

- **Per-user authorship & turn ownership**: Every session records its creator, participants (creator plus members who have submitted prompts; viewers and claim-only members are excluded), and current turn holder. Only the turn holder may submit prompts (`403` otherwise); any admitted member may click **Claim turn** (`POST /sessions/:id/turn/claim`) to take the turn without canceling active runs, and live SSE updates all connected tabs.
- **Submitter-only run controls**: **Stop**, **Resume**, and **Answer** are enforced for the run's original submitter (`403` for other members) regardless of who currently holds the turn. Other members see read-only run status and pending-question notices.
- **Bookmarkable Home filters & sorting**: Home (`GET /`) supports combinable `?creator=<id|me>`, `?participant=<id|me>`, `?sort=updated|created|title`, and `?dir=asc|desc` query parameters (default: `sort=updated&dir=desc`).

### Bounded agent tools, shared Memory, live notes, and fail-closed redaction

- **Bounded agent tools (`src/agent-tools/`, C-06):** Each run registers the bounded tools declared by `AGENT_TOOL_NAMES`, on its original author's isolated SDK client and immutable run/worktree context:
  - `sessions.search`, `sessions.query`, `sessions.read`: bounded reads of shared redacted sessions and turn slices (filters applied before limits).
  - `sessions.write`: appends one attributed `agent_note` turn (rendered distinctly with an `Agent note` badge on behalf of `@authorLogin`, never as a human turn and never spawning a new run) strictly to the active run's own `sessionId`, deduplicated by `(runId, requestId)` and fenced by `attemptId`.
  - `github.getPullRequestStatus`: reads the active run's own tracked PR, current head, checks and review feedback with the original author's grant. After opening or repairing a PR, the SDK yields to server-side monitoring rather than polling or attempting an early merge. SDK tool failures retain redacted actionable details.
  - `github.pushBranch`: stages and commits as the original author, also correcting author/committer identity on up to 100 unpublished container-created commits without changing their trees or existing remote ancestors. It never force-pushes.
  - Live monitoring reserves at most one observation per author per 20 seconds. Two of four slots rotate all PRs in visible SSE sessions, one advances waiting runs, and one refreshes the oldest backlog. The shared 900-cost/hour budget and provider backoff still apply.
  - HTTPS negotiates HTTP/2 with Edge, with HTTP/1.1 fallback for other clients. Concurrent session tabs can multiplex their SSE streams instead of exhausting the browser's six HTTP/1.1 connections and leaving PR counts stale.
  - `memory.search`, `memory.query`, `memory.read`, `memory.write`: shared PostgreSQL Memory, filtered search/list/read, idempotent attributed writes and active-attempt commit fencing.
  - `workspace.readFile`, `workspace.writeFile`, `workspace.runCommand`: confined strictly to the run's own `<ARCHON_WORKTREES_DIR>/<runId>/` worktree (rejecting absolute paths, traversal, escaping symlinks/junctions, and stale-attempt writes/reads/commands). `workspace.runCommand` executes exclusively via `DevContainerRunner` (`c3-dev-<runId>-<seq>`, fixed `ARCHON_DEVCONTAINER_IMAGE`, non-root user, `--network=none`, `--memory=512m`, `--cpus=1`, `--pids-limit=128`, bounded timeout, single `/workspace` bind mount, `docker rm -f` on exit/timeout/Stop, startup orphan `c3-dev-*` cleanup, and fail-closed `blocked` transition with redacted explanation and next action on `DevContainerStartupError` with zero host fallback).
    With omitted/empty `args`, `command` is a shell line interpreted by the
    container's `sh -c`. Nonempty `args` selects a direct executable and literal
    arguments, e.g. `command: "node", args: ["--test", "example.test.mjs"]`.
  - Malformed inputs, forged author/session/worktree/image scope overrides, cross-session writes, and control-mutation attempts are rejected with typed errors (`AgentToolInputError`, `AgentToolScopeError`) and redacted error messages.
- **Fail-closed secret redaction (`src/redaction/`, C-07):**
  - Storage, logs, tool outputs, and streaming deltas scrub PEM private keys, credentialed database URLs, GitHub tokens, Bearer tokens, JWTs, AWS/API keys, and secret key-value pairs to `[REDACTED]` (including secrets split across chunk boundaries or interrupted mid-stream).
  - Storage/log redaction fails closed with `RedactionError` without persisting or emitting raw content; display redaction (applied before safe Markdown rendering and SSE serialization, including snapshots and replay) fails closed to `[CONTENT WITHHELD: REDACTION FAILED]`.

### Deterministic offline fixture triggers

These markers are interpreted **only by injected test adapters** under
`test/helpers/`. Production sends them as ordinary text to the real SDK:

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
- `npm run test:e2e` launches disposable headless Edge against the test-only DI application on loopback. GitHub/Copilot/Docker doubles are injected by the harness. These deterministic browser journeys are regression evidence, not live service proof.
- `npm run test:e2e:ubuntu` is the historical LAN regression harness. It includes injected/deterministic service assumptions and must not be reported as live GitHub/Copilot proof. The current live-service producer is `test/e2e/live-scenario-screenshots.ts`; see its [per-step evidence manifest](docs/versions/evidence/e2e/README.md), including exact prerequisites, captured revision and explicit omissions.

To verify a clean offline install once your npm cache is populated:

```bash
npm ci --offline
```
