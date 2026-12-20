# Archon-Lite v0.5 design

## Scope and assumptions

Admitted engineers sign in with GitHub and open **Sessions** in Microsoft Edge against one Node.js 24+ TypeScript server on Windows (`127.0.0.1:4301`) or Ubuntu (`homeserver-dev`, exclusively `192.168.1.55:4302` in `4300–4399`, never `0.0.0.0`; direct LAN access, no SSH tunnel). Members share sessions, memory, and live SSE streams, sort/filter Home, claim the turn for idempotent prompts, answer waiting questions, and stop/resume their own runs. Each run binds to its author's isolated Copilot SDK client with bounded **Sessions**, **Memory**, and **Workspace** tools, a per-run Git worktree, and disposable non-root Docker dev containers for builds/tests. All stored content, logs, command output, and displays pass through fail-closed secret redaction. PostgreSQL (`DATABASE_URL`) provides restart persistence; omitting it uses in-memory storage.

### Decisions

- **Incremental v0.5 slice:** Evolve v0.4 toward [v1.0 design](../target/design-v1.0.md) and [v1.0 UI](../target/ui-v1.0.md) by adding per-run Git worktrees (`C-02`, `C-06`), bounded workspace file tools (`workspace.readFile`, `workspace.writeFile`), disposable non-root Docker dev containers (`workspace.runCommand`, `A-08`, `INV-6`), an injectable offline `DevContainerRunner` stand-in, and real Ubuntu rootless Docker verification. **Deferred:** PR lifecycle, 3-attempt repair budget, artifacts file tree & safe viewer, and HTTPS (v0.6/v1.0).
- **Single server and UI foundations:** Keep `web`, `identity`, `sessions`, `copilot-adapter`, `memory`, `agent-tools`, and `redaction` in one process (`C-01`..`C-07`, acyclic `A-01`). Retain server-rendered HTML, lightweight CSS/JS, real `<a href="/sessions/:id">` links, collapsible sidebar, no-FOUC System/Light/Dark cross-tab theme, blank-title default, safe Markdown (`A-03`), and wildcard-bind rejection (`0.0.0.0`/`::`).
- **PostgreSQL ownership (`A-01-DB-BOUNDARY`):** Configure via `DATABASE_URL` (Ubuntu rootless Docker `c3-postgres`, `--memory=1g`, bound to `127.0.0.1:4332` only). Only `identity` (`identity_*`), `sessions` (`sessions_*`, including `sessions_runs.worktree_path`), and `memory` (`memory_*`, including `memory_entries`) import `pg` and migrate on startup; omitting `DATABASE_URL` uses in-memory fallback.
- **GitHub OAuth, admission cap, and cookies (`C-04`, `INV-7`):** `identity` admits by verified GitHub ID (`githubId`, `login`, `avatarUrl`), never auto-admitting. Seed via `ARCHON_ADMITTED_GITHUB_IDS` / `ARCHON_OWNER_GITHUB_ID` or owner-only `admitMember`. Only the owner admits, adjusts the race-safe cap (`setAdmissionCap`, 2..10), or revokes another member (`revokeAdmission`, no self-revoke; immediately blocks HTTP/SSE while accepted runs continue). `/login` shows **Sign in with GitHub** and theme switcher; outsiders see `"not admitted"` and `401`/`403`. Signed HTTP-only `SameSite=Lax` cookie; **Sign out** (`POST /logout`, CSRF) ends only that browser session. `ARCHON_AUTH_MODE=standin` provides offline auth.
- **Per-user SDK isolation, authorship, and turn ownership (`INV-1`, `INV-3`):** `identity` stores independently revocable `copilotToken`/`githubToken` grants. Runs bind to original `authorId`, resolve that author's `copilotToken`, and run on a per-user `copilot-adapter` client (`useLoggedInUser: false`). Revocation retires the client and fails only that user's runs with redacted `Copilot authorization failed` (no host fallback). All members read all sessions/SSE; each session has one turn holder (initially creator; any member may **Claim turn** via `POST /sessions/:id/turn/claim`). Only the turn holder prompts (`403` otherwise); only original `authorId` Stops, Resumes, or Answers (`403` otherwise).
- **Home rows, sorting, and filtering (`ui-v1.0.md` §5):** `GET /` shows **New session** above rows (title, creator, participant avatars/badges, run state, last activity) with URL-backed sort (`updated` default, `created`, `title`; `asc`/`desc`) and combinable **Creator**/**Participant** filters with **Me** shortcuts (`creator`, `participant`, `sort`, `dir`).
- **Durable run lifecycle and recovery (`INV-4`, `A-05`):** Retain 7 states (`queued`, `running`, `waiting`, `stopped`, `blocked`, `finished`, `failed`), per-session FIFO queue, idempotent `requestId` (`409` on mismatch), 500-event log (`id: <seq>`), `Last-Event-ID` + `session.snapshot`, `attemptId` fence, `AbortSignal` Stop, FIFO Resume, Waiting/Answer capacity release, and startup recovery (requeue `running` under original `authorId` preserving `worktreePath`; restore `waiting`/`queued`; never restart `stopped`).
- **Fail-closed secret redaction (`C-07`, `A-07`, `INV-8`):** Redact GitHub tokens (`ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_`/`github_pat_`), Bearer tokens, JWTs, AWS/API keys, PEM keys, credentialed DB URLs, and `token=`/`secret=`/`api_key=` values to `[REDACTED]` before persistence, command output emission, logging, or UI display. **Fail-closed:** throw `RedactionError` for storage/logs; render `[CONTENT WITHHELD: REDACTION FAILED]` for display (no override).
- **Shared Memory (`C-05`):** Owns `memory_entries`, shared across admitted members (`INV-1`), no run control. Ops: `search` (PG FTS + substring), `query` (`authorId`, `createdAfter`/`createdBefore`, `sourceSessionId`; filters **before** `limit`, no text required), `read` (with attribution), `write` (`C-07` redacted, idempotent by `(sourceRunId, requestId)`).
- **Per-run Git worktrees (`C-02` + `C-06`):** Each run records optional `worktreePath` (persisted in `sessions_runs` under PostgreSQL) at `<ARCHON_WORKTREES_DIR>/<runId>/`, initialized from a configured local Git bare/source path or isolated run repo directory. `workspace.readFile`/`workspace.writeFile` scope strictly to the run's `worktreePath` (rejecting path traversal, escaping symlinks, and stale-attempt writes). Edits survive dev container removal, Stop, Resume, and restarts.
- **Disposable non-root Dev Container execution (`C-06`, `A-08`, `INV-6`):** `workspace.runCommand(command, args)` runs builds/tests **only** inside a disposable non-root Docker container (`c3-dev-<runId>-<seq>`) from fixed trusted `ARCHON_DEVCONTAINER_IMAGE` (default `node:24-alpine`); repo configs (e.g., `.devcontainer/devcontainer.json`) and model image args are ignored/rejected. Profile: non-root user (`node`/non-zero UID), `--network=none` (blocks `127.0.0.1:4332` PostgreSQL and LAN), `--memory=512m`, `--cpus=1`, `--pids-limit=128`, bounded timeout, single rw mount of ONLY `worktreePath` at `/workspace` (no Docker sockets, host credentials, server env vars, or other worktrees). Always removed (`docker rm -f`) on exit, timeout, or Stop (`AbortSignal`); after removal + Resume, the next build/test spawns a fresh container against preserved `worktreePath`. **Fail-closed:** startup failure throws `DevContainerStartupError` and `sessions` marks the run `blocked` with redacted explanation and next action (zero host fallback). Stdout/stderr redacts via `C-07`.
- **Agent Tools (`C-06`):** Implements the 8 [v1.0 design](../target/design-v1.0.md) §3 tools (`sessions.{search,query,read,write}`, `memory.{search,query,read,write}`) plus `workspace.{readFile,writeFile,runCommand}`. Handlers bind immutable `sessions`-supplied context (`sessionId`, `runId`, `attemptId`, `authorId`, `authorLogin`, `worktreePath`) wired via `src/index.ts` — never model args. Models cannot alter `authorId`, impersonate humans, rewrite history, claim turns, escape `worktreePath`, override images, or mutate run state. `sessions.write` appends an attributed `kind: 'agent_note'` to the current session, `C-07`-redacted, `attemptId`-fenced, idempotent by `(runId, requestId)`.
- **Web UI notes and redaction (`C-01`):** Session page renders `agent_note` entries distinctly (attributed on behalf of `@authorLogin`, never impersonating a person) live via SSE and on reload, plus `[REDACTED]`/`[CONTENT WITHHELD: REDACTION FAILED]` and redacted `blocked` explanations/next actions.
- **Verification evidence:** Offline tests (`npm test`, Windows `npm run test:e2e`) inject a `DevContainerRunner` stand-in (no Docker on Windows) testing isolation args, fail-closed `blocked` transition, worktree persistence across simulated removal, and redaction. Ubuntu (`homeserver-dev`, rootless Docker 29) `npm run test:e2e:ubuntu` runs real `c3-dev-*` containers (`node:24-alpine`, `--network=none`, `--memory=512m`) proving Bob's edits survive removal + Stop/Resume, no credentials/Docker socket/network/other worktrees leak, startup failure blocks runs in Edge UI with zero host fallback, and zero `c3-dev-*` containers remain on exit. [edge-ssh-probe.md](edge-ssh-probe.md) **demonstrated** Windows headless Edge and noninteractive Ubuntu SSH; v0.5 real Ubuntu `c3-dev-*` execution/cleanup, worktree restart persistence, and live GitHub OAuth sign-in remain **assumed** until verified.

### Assumptions and boundaries

- **Trust boundary:** Admitted GitHub accounts on loopback or private LAN (`192.168.1.55:4302`); wildcard binds rejected; `c3-postgres` on `127.0.0.1:4332` only; dev containers run non-root with `--network=none` and only `/workspace` mounted. Markdown, model output, notes, memory, repo files/configs, and command output are untrusted. HTTPS deferred to v0.6/v1.0.
- **Durability and offline tests:** PostgreSQL and `ARCHON_WORKTREES_DIR` provide single-host restart durability (not HA); in-memory mode is non-durable. Unit, CI, and Windows E2E tests run offline via `standin` auth, offline `copilot-adapter`, and the `DevContainerRunner` stand-in.

## Component dependency diagram

```mermaid
flowchart TD
  web --> identity
  web --> sessions
  web --> redaction
  sessions --> identity
  sessions --> copilot-adapter
  sessions --> redaction
  memory --> redaction
  agent-tools --> sessions
  agent-tools --> memory
  agent-tools --> redaction
  copilot-adapter --> redaction
```

## Components and contracts

| Contract ID | Component | Path | Callers | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | web | `src/web/` | `src/index.ts` | `createWebServer({ identity, sessions, host, port })`; rejects `0.0.0.0`/`::`. Signed HTTP-only `SameSite=Lax` cookie + admission checks on pages, APIs, and active SSE (`401`/`403`; `"not admitted"` on `/login`). Routes: `/login`, OAuth/`standin` callback, `POST /logout` (CSRF), `GET /` (sort/filter), `POST /sessions`, `GET /sessions/:id`, `/turn/claim`, `/prompts`, `/runs/:runId/stop`, `/resume`, `/answer`, `/events` (`Last-Event-ID`, `session.snapshot`), `/assets/*`. Renders distinct `agent_note` entries, redacted `blocked` reasons, `C-07` display redaction, safe Markdown (`A-03`), avatar menu, no-FOUC theme. Errors map to `400`/`401`/`403`/`404`/`409`/safe `500`. |
| C-02 | sessions | `src/sessions/` | `web`, `agent-tools`, `src/index.ts` | Owns `sessions_*` PG tables (startup migrations, incl. `sessions_runs.worktree_path`; in-memory fallback). Manages sessions (nullable `repository`), turn holder, turns (`user`, `assistant`, `agent_note`), 7-state runs bound to `authorId` with `worktreePath` (`<ARCHON_WORKTREES_DIR>/<runId>/`), pending questions, idempotent `requestId`, 500-event log, FIFO queue, `attemptId` fence (`A-05`), recovery. Redacts via `C-07`; passes immutable run context to tools; marks runs `blocked` (redacted reason + next action) on `DevContainerStartupError`; enforces turn-holder prompts and submitter-only Stop/Resume/Answer. Ops: `createSession`, `listSessions`, `getSession`, `searchSessions`, `querySessions`, `readSessionSlice`, `appendAgentNote`, `assertActiveAttempt`, `claimTurn`, `submitPrompt`, `stopRun`, `resumeRun`, `answerRun`, `subscribe`, `migrate`, `recover`, `dispose`. Errors: `SessionNotFoundError`, `RunNotFoundError`, `InvalidPromptError`, `DuplicateRequestConflictError`, `InvalidRunTransitionError`, `TurnOwnershipError`, `RunOwnershipError`, `StaleAttemptError`, `RedactionError`. |
| C-03 | copilot-adapter | `src/copilot-adapter/` | `sessions`, `src/index.ts` | Boundary around `@github/copilot-sdk` with isolated per-user clients (`useLoggedInUser: false`, explicit token, no host fallback). Registers wired tools on create/resume and forwards `sessions`-supplied context and `AbortSignal`. Ops: `runPrompt(input, callbacks)`, `retireUserClient(userId)`, `dispose`. Redacts via `C-07`. Offline stand-in covers streaming, hostile Markdown, failures, cancellation, `waiting`, revocation, and tool/workspace/container fixtures. Typed errors (`CopilotAuthError`, etc.). |
| C-04 | identity | `src/identity/` | `web`, `sessions`, `src/index.ts` | Owns `identity_*` PG tables (startup migrations; in-memory fallback). GitHub OAuth/`standin`, roster (`githubId`, `login`, `avatarUrl`), race-safe cap (2..10), `isAdmitted`, `listMembers`, owner-only `admitMember`/`setAdmissionCap`/`revokeAdmission`, signed cookies + CSRF, revocable `copilotToken`/`githubToken` grants. Errors: `NotAdmittedError`, `AdmissionLimitError`, `UnauthorizedError`, `CsrfError`, `MissingCredentialError`. |
| C-05 | memory | `src/memory/` | `agent-tools`, `src/index.ts` | Owns `memory_*` (`memory_entries`) PG tables (startup migrations; in-memory fallback). Shared across admitted members (`INV-1`); no run control; `C-07` redacted. Ops: `search` (PG FTS + substring), `query` (filters before `limit`, no text required), `read` (with attribution), `write` (idempotent by `(sourceRunId, requestId)`), `migrate`, `dispose`. Errors: `MemoryNotFoundError`, `DuplicateMemoryRequestConflictError`, `InvalidMemoryInputError`, `RedactionError`. |
| C-06 | agent-tools | `src/agent-tools/` | `src/index.ts` | Implements 11 bounded tools (`sessions.{search,query,read,write}`, `memory.{search,query,read,write}`, `workspace.{readFile,writeFile,runCommand}`), wired acyclically by `src/index.ts`. Binds immutable `sessions` context (`sessionId`, `runId`, `attemptId`, `authorId`, `authorLogin`, `worktreePath`). Enforces worktree containment (no traversal, escaping symlinks, or stale writes), filters before limits, idempotent retries, and `C-07` redaction. Runs `workspace.runCommand` solely via injectable `DevContainerRunner` (Docker `c3-dev-<runId>-<seq>`, `ARCHON_DEVCONTAINER_IMAGE` default `node:24-alpine`, non-root, `--network=none`, `--memory=512m`, `--cpus=1`, `--pids-limit=128`, bounded timeout, `/workspace` mount only, `docker rm -f`, ignoring repo configs; or offline stand-in). Errors: `AgentToolInputError`, `AgentToolScopeError`, `DevContainerStartupError`, `RedactionError`. |
| C-07 | redaction | `src/redaction/` | `web`, `sessions`, `copilot-adapter`, `memory`, `agent-tools`, `src/index.ts` | Zero-dependency leaf redacting GitHub/Bearer/JWT/AWS/API/PEM secrets, credentialed DB URLs, and `token=`/`secret=`/`api_key=` values to `[REDACTED]`. `redactText`/`redactForStorage`/`redactForLog` throw `RedactionError`; `redactForDisplay` returns `[CONTENT WITHHELD: REDACTION FAILED]` (no override). |

### Why these boundaries

- **`web`**: HTTP, cookies, CSRF, HTML/SSE framing, `agent_note`/`blocked` UI, safe Markdown, display redaction, and theme sync — no DB, Docker, or SDK access.
- **`identity`**: OAuth, admission caps (`INV-7`), cookies, and per-user credentials behind `C-04` and `identity_*`.
- **`sessions`**: shared sessions, turns, authorship, lifecycle, `worktreePath`, FIFO queue, `attemptId` fencing, `agent_note` storage, `blocked` transitions, and `sessions_*`.
- **`memory`**: shared entries, attribution, search/query, and `memory_*` behind `C-05` with no run control.
- **`agent-tools`**: tool schemas, worktree containment, immutable context binding, and disposable `DevContainerRunner` execution (`C-06`), wired acyclically by `src/index.ts`.
- **`copilot-adapter`**: sole `@github/copilot-sdk` consumer (`useLoggedInUser: false`), per-user client isolation, tool registration, and offline fixtures.
- **`redaction`**: single fail-closed `INV-8` boundary (`C-07`) across storage, logs, command output, and display.

## End-to-end flows

### 1. Sign-in, admission enforcement, and CSRF sign-out

1. Unauthenticated requests redirect to `/login` (`401` on API/SSE). OAuth/`standin` verifies `githubId`/`login`/`avatarUrl`; outsiders see `"not admitted"`. Admissions enforce the race-safe cap (2..10).
2. Admitted members receive a signed HTTP-only `SameSite=Lax` cookie; pages, APIs, and active SSE streams recheck admission (`401`/`403` and close on revocation).
3. Sidebar **Sign out** posts `POST /logout` with CSRF, ending only that browser session.

### 2. Shared Home, turn ownership, and authored run isolation

1. Alice opens `GET /?creator=&participant=&sort=updated&dir=desc`, creates a session, and submits a prompt. `sessions` redacts via `C-07`, queues the run under `authorId = Alice`, and runs on her isolated client.
2. Bob streams `GET /sessions/:id/events` (`Last-Event-ID`/`session.snapshot`). Prompting before **Claim turn** returns `403`. After claiming, Bob's prompts queue FIFO under `authorId = Bob`, while Stop/Resume/Answer on Alice's run return `403`.
3. Revoking Alice's `copilotToken` retires her client and fails only her run with redacted `Copilot authorization failed`.

### 3. Bounded agent tools, shared memory, and attributed agent notes

1. On start/resume, `copilot-adapter` registers all 11 `agent-tools` handlers with immutable context (`sessionId`, `runId`, `attemptId`, `authorId`, `authorLogin`, `worktreePath`).
2. `sessions.{search,query,read}` inspect redacted history (filters before `limit`). `memory.write` redacts via `C-07`, commits attributed entries to `memory_entries`, deduplicating by `(sourceRunId, requestId)`; `memory.query` filters without text before `limit`.
3. `sessions.write` verifies active `attemptId`, scopes to current `sessionId`, redacts via `C-07`, appends `kind: 'agent_note'` attributed to `runId` and `@authorLogin`, and emits SSE; retries create no duplicates or runs. `web` renders notes distinctly live and on reload.

### 4. Per-run Git worktrees, disposable dev containers, and fail-closed blocking

1. On Bob's run start, `sessions` provisions and persists `worktreePath` (`<ARCHON_WORKTREES_DIR>/<runId>/`) from the configured local Git repo or isolated run repo directory.
2. `workspace.readFile`/`workspace.writeFile` enforce `worktreePath` containment (rejecting traversal, escaping symlinks, and stale-attempt writes); edits persist on disk.
3. `workspace.runCommand(command, args)` spawns a disposable non-root `c3-dev-<runId>-<seq>` container under the `A-08` security profile (`ARCHON_DEVCONTAINER_IMAGE`, `--network=none`, bounded memory/CPU/PIDs/timeout, only `worktreePath:/workspace` mounted, ignoring repo configs and model image args), redacts stdout/stderr via `C-07`, and always runs `docker rm -f` on exit, timeout, or Stop (`AbortSignal`).
4. After container removal + Stop/Resume or server restart, `worktreePath` preserves Bob's edits and the next `workspace.runCommand` spawns a fresh isolated container against it.
5. On container startup failure, `workspace.runCommand` throws `DevContainerStartupError` with zero host fallback; `sessions` marks the run `blocked` with a redacted explanation and next action in Edge UI.

### 5. Fail-closed redaction across persistence, logs, command output, and display

1. Prompts, deltas, turns, notes, memory, command stdout/stderr, blocked reasons, and logs pass through `C-07` before storage, logging, or rendering (`[REDACTED]` across streaming and reload).
2. Storage/logging failure aborts via `RedactionError`; display failure renders `[CONTENT WITHHELD: REDACTION FAILED]` with no override.

### 6. Waiting, Stop, Resume, PostgreSQL recovery, and theme sync

1. **Waiting/Stop/Resume:** Only `authorId` Answers `waiting`, Stops (`running`/`waiting`/`blocked`, invalidating `attemptId`, firing `AbortSignal` to kill/remove active `c3-dev-*` containers, dropping stale callbacks under `A-05`), or Resumes (`stopped` → `queued` FIFO, preserving `worktreePath`).
2. **Startup recovery (`DATABASE_URL`):** `identity`, `sessions`, and `memory` migrate on `c3-postgres` (`127.0.0.1:4332`). `sessions` restores turn holders, turns, notes, `worktreePath`, `waiting` questions, and `queued` runs, requeues `running` runs under original `authorId` with a fresh `attemptId`, and never restarts `stopped` runs.
3. **Theme and verification:** Inline `<head>` script syncs `localStorage` theme without FOUC. Offline tests use stand-ins; Ubuntu E2E verifies real rootless Docker `c3-dev-*` containers.

## Architecture invariants

- **A-01 — Component dependency direction.** Acyclic graph: `web` → `identity`/`sessions`/`redaction`, `sessions` → `identity`/`copilot-adapter`/`redaction`, `memory` → `redaction`, `agent-tools` → `sessions`/`memory`/`redaction`, `copilot-adapter` → `redaction`; `src/index.ts` wires `agent-tools` acyclically; under `A-01-DB-BOUNDARY`, only `identity`, `sessions`, and `memory` import `pg`. *Static import test.*
- **A-02 — No Archon or Azure dependencies.** No Archon or Azure imports, packages, or runtime dependencies (`INV-2`). *Static `package.json` and source check.*
- **A-03 — Safe Markdown rendering.** Escapes raw HTML (`<script>`, inline handlers, raw tags) and allows only `http`, `https`, and `mailto` links. *Unit and Playwright E2E tests.*
- **A-04 — Explicit SDK credential boundary.** Live SDK clients set `useLoggedInUser: false` with explicit per-user tokens; tests/CI use the offline stand-in without network calls. *Unit tests and static check.*
- **A-05 — Durable run recovery and stale-callback fence.** With `DATABASE_URL`, committed sessions, turn ownership, queues, pending questions, authorship, `worktreePath`, `agent_note` entries, memory entries, and run states survive restarts in PostgreSQL; stopped runs never restart; stale `attemptId` callbacks/tool writes never commit progress (`INV-4`). *Unit, PostgreSQL restart, and Playwright E2E tests.*
- **A-06 — Admission, authorship, and turn boundaries.** Outsiders are blocked on pages, APIs, and active SSE; admission respects the race-safe cap (2..10, `INV-7`); SDK clients bind to original `authorId` with no host fallback (`INV-3`); only turn holder prompts and only submitter Stops/Resumes/Answers (`INV-1`); `POST /logout` requires CSRF. *Unit, integration, and Playwright E2E tests.*
- **A-07 — Fail-closed redaction and bounded agent tools.** Secrets redact before PostgreSQL persistence, logging, command output emission, and display with fail-closed withholding and no user override (`INV-8`); tools bind `sessions`-supplied identity/scope, enforce worktree containment, filter before limits, deduplicate retries, and never expose raw SQL, credentials, or run-state mutation. *Unit, integration, PostgreSQL, and Playwright E2E tests.*
- **A-08 — Dev container isolation and fail-closed execution.** Local builds and tests execute exclusively inside disposable, non-root containers (`c3-dev-*`) from a fixed trusted image (`ARCHON_DEVCONTAINER_IMAGE`) with `--network=none`, bounded resources (`--memory=512m`, `--cpus=1`, `--pids-limit=128`, bounded timeout), and only the run's own `worktreePath` mounted at `/workspace` (no Docker sockets, host credentials, server env vars, or other worktrees); containers are always removed on exit/timeout/Stop; startup failure transitions the run to `blocked` with zero host fallback; repository-supplied container configs are rejected (`INV-6`). *Unit, stand-in integration, and Ubuntu rootless Docker E2E tests.*

## Open questions and risks

- **Live GitHub OAuth app verification (outstanding proof):** Automated and Ubuntu E2E checks use `ARCHON_AUTH_MODE=standin`; live operator GitHub OAuth sign-in remains to be proven.
- **Orphaned dev containers on abrupt crash (risk):** A `SIGKILL` mid-command before `docker rm -f` could leave a `c3-dev-*` container; mitigate via naming/labels, startup/teardown cleanup, and zero-leak E2E assertions.
- **Split-chunk secrets and SSE revocation latency (risks):** Secrets split across assistant deltas or command chunks must redact across boundaries before persistence/display, and active SSE streams must recheck admission on every event and periodic tick.




