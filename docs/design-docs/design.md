# Archon-Lite v0.4 design

## Scope and assumptions

Admitted engineers sign in with GitHub and open **Sessions** in Microsoft Edge against one Node.js 24+ TypeScript server on Windows (`127.0.0.1:4301`) or Ubuntu (`homeserver-dev`, exclusively `192.168.1.55:4302` within `4300–4399`, never `0.0.0.0`; reached directly over LAN since SSH port forwarding is disabled). Admitted members share all sessions, shared memory, and live Server-Sent Events (SSE) streams, sort/filter Home, claim the turn for idempotent prompts, answer waiting questions, and stop/resume their own runs. Each run stays bound to its original author's isolated Copilot SDK client with bounded **Sessions** and **Memory** agent tools. All persisted content, logs, and conversation displays pass through fail-closed secret redaction. PostgreSQL (`DATABASE_URL`) provides restart persistence; omitting `DATABASE_URL` uses in-memory storage for offline tests.

### Decisions

- **Incremental v0.4 slice:** Evolve v0.3 toward [v1.0 design](../target/design-v1.0.md) and [v1.0 UI](../target/ui-v1.0.md) by adding fail-closed secret redaction (`C-07`, `INV-8`), shared memory (`C-05`), bounded agent tools (`C-06`), distinct attributed `agent_note` rendering (`C-01`), and `A-07`. **Deferred:** dev container isolation (`INV-6`) and Git worktrees (v0.5); PR lifecycle, 3-attempt repair budget, artifacts file tree/viewer, and HTTPS (v0.6/v1.0).
- **Single server and UI foundations:** Keep `web`, `identity`, `sessions`, `copilot-adapter`, `memory`, `agent-tools`, and `redaction` in one process (`C-01`..`C-07`, acyclic imports `A-01`). Retain server-rendered HTML, lightweight CSS/JS, real `<a href="/sessions/:id">` links, collapsible sidebar, no-FOUC System/Light/Dark theme synced across tabs, blank-title default, safe Markdown (`A-03`), and wildcard-bind rejection (`0.0.0.0`/`::`).
- **PostgreSQL ownership (`A-01-DB-BOUNDARY`):** Configure via `DATABASE_URL` (Ubuntu rootless Docker `c3-postgres`, `--memory=1g`, bound only to `127.0.0.1:4332`). Only `identity` (`identity_*`), `sessions` (`sessions_*`), and `memory` (`memory_*`, including `memory_entries`) import `pg` and run startup migrations. Omitting `DATABASE_URL` uses in-memory fallback.
- **GitHub OAuth, admission cap, and browser sessions (`C-04`, `INV-7`):** `identity` admits members explicitly by verified GitHub ID (`githubId`, `login`, `avatarUrl`), never auto-admitting on sign-in. Roster seeds via `ARCHON_ADMITTED_GITHUB_IDS` (owner via `ARCHON_OWNER_GITHUB_ID` or first seeded owner) or owner-only `admitMember`. Only the owner may admit, expand the race-safe cap (`setAdmissionCap`, initial 2 up to hard max 10), or revoke another member (`revokeAdmission`, no self-revoke; immediately blocks HTTP/SSE while accepted runs continue). `/login` shows **Sign in with GitHub** and theme switcher; outsiders see only `"not admitted"` and `401`/`403` everywhere. Signed HTTP-only `SameSite=Lax` cookie; sidebar avatar menu has CSRF-protected **Sign out** (`POST /logout`), ending only that browser session. `ARCHON_AUTH_MODE=standin` provides an offline OAuth stand-in.
- **Per-user SDK isolation, authorship, and turn ownership (`INV-1`, `INV-3`):** `identity` stores distinct, independently revocable `copilotToken` and `githubToken` grants. Runs bind to original `authorId`, resolve that author's `copilotToken` (never turn holder's), and execute on a per-user `copilot-adapter` client (`useLoggedInUser: false`). Credential change/revocation retires the old client; missing/revoked credentials fail only that user's runs with redacted `Copilot authorization failed` (no host fallback). All admitted members read all sessions and SSE streams. Each session has at most one turn holder (initially creator); any admitted member may **Claim turn** (`POST /sessions/:id/turn/claim`). Only the turn holder submits prompts (`403` otherwise); only a run's original `authorId` can Stop, Resume, or Answer it (`403` otherwise).
- **Home rows, sorting, and filtering (`ui-v1.0.md` §5):** `GET /` shows **New session** above rows (title, creator, participant avatars/badges, run state, last activity), URL-backed sort (`updated` default, `created`, `title`; `asc`/`desc`) and combinable **Creator** / **Participant** filters with **Me** shortcuts (`creator`, `participant`, `sort`, `dir`).
- **Durable run lifecycle and recovery (`INV-4`, `A-05`):** Retain 7 run states (`queued`, `running`, `waiting`, `stopped`, `blocked`, `finished`, `failed`), per-session FIFO queue, idempotent `requestId` (`409 DuplicateRequestConflictError` on mismatch), 500-event log (`id: <seq>`), `Last-Event-ID` replay with `session.snapshot` fallback, `attemptId` stale-callback fencing, `AbortSignal` Stop cancellation, FIFO-preserving Resume, Waiting/Answer capacity release, and startup recovery (requeue previously `running` runs under original `authorId`; restore `waiting`/`queued`; never restart `stopped`).
- **Fail-closed secret redaction (`C-07`, `src/redaction/`, `A-07`, `INV-8`):** Redact GitHub tokens (`ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_`/`github_pat_`), Bearer tokens, JWTs, AWS/API keys, PEM private keys, credentialed DB URLs, and `token=`/`secret=`/`api_key=` values to `[REDACTED]` **before** PostgreSQL persistence (turns, agent notes, memory entries), logging, or conversation display. **Fail-closed:** on any redaction error, withhold content (`RedactionError` for storage/logs; `[CONTENT WITHHELD: REDACTION FAILED]` for display); never persist or render raw unredacted content, with no user override.
- **Shared Memory (`C-05`, `src/memory/`):** Owns `memory_*` (`memory_entries`) tables, shared across all admitted members (`INV-1`), with no run control. Operations: `search(query, { limit })` (PostgreSQL full-text search + substring fallback), `query(filters, { limit })` (`authorId`, `createdAfter`/`createdBefore`, `sourceSessionId`, no text search required, filters applied **before** `limit`), `read(id)` (entry + attribution `authorId`, `authorLogin`, `sourceRunId`, `sourceSessionId`, timestamps; `MemoryNotFoundError`), and `write(input)` (redacted via `C-07` before commit, idempotent by `(sourceRunId, requestId)`, `DuplicateMemoryRequestConflictError` on mismatched reuse).
- **Agent Tools (`C-06`, `src/agent-tools/`):** Implements the 8 tool operations from [v1.0 design](../target/design-v1.0.md) §3: `sessions.search`, `sessions.query`, `sessions.read`, `sessions.write`, `memory.search`, `memory.query`, `memory.read`, `memory.write`. Handlers receive immutable run context (`sessionId`, `runId`, `attemptId`, `authorId`, `authorLogin`) from `sessions` (wired via `src/index.ts` and `copilot-adapter` on session creation/resume) — **never** from model arguments. The model cannot change `authorId`, impersonate a human, rewrite history, claim a turn, start work, or change run state. `sessions.write` appends an attributed `kind: 'agent_note'` entry to the current session only, redacted via `C-07`, fenced by active `attemptId` (`A-05`), and idempotent by `(runId, requestId)`. `sessions.search` searches sessions/passages by text; `sessions.query` filters by `status`, `creatorId`, `participantId`, `createdAfter`/`createdBefore`, and nullable `repository` metadata before `limit`; `sessions.read` retrieves a session or bounded turn slice by ID. Tools return shared redacted content only — never raw SQL, credentials, or private execution records. Offline `copilot-adapter` supports invoking registered tools (e.g., `[fixture:tool-workflow]`).
- **Web UI agent notes and redaction (`C-01`):** Session page renders `agent_note` entries distinctly from human turns (clearly labeled as an attributed agent note on behalf of `@authorLogin`, never impersonating a person), updated live over SSE. Conversations render `[REDACTED]` (or `[CONTENT WITHHELD: REDACTION FAILED]`) consistently across live streaming and reload.
- **Verification evidence:** Playwright headless Edge (`msedge.exe`, disposable profile) verifies Windows (`127.0.0.1:4301`) and Ubuntu LAN (`http://192.168.1.55:4302`). [edge-ssh-probe.md](edge-ssh-probe.md) **demonstrated** Windows headless Edge and noninteractive Ubuntu SSH; v0.4 `memory_*` PostgreSQL migrations/queries, fail-closed redaction, agent-tool workflows on Ubuntu, and live GitHub OAuth sign-in remain **assumed** until verified.

### Assumptions and boundaries

- **Trust boundary:** Admitted GitHub accounts on loopback or private LAN (`192.168.1.55:4302`); wildcard binds rejected; `c3-postgres` on `127.0.0.1:4332` only. Markdown, assistant output, agent notes, and memory entries are untrusted (no raw HTML/script; never authorize tools or alter actors). HTTPS deferred to v0.6/v1.0.
- **Durability and offline tests:** PostgreSQL provides single-host restart durability (not HA); in-memory mode is non-durable. Unit, integration, CI, and Playwright E2E tests run offline using `ARCHON_AUTH_MODE=standin` and the offline `copilot-adapter`.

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
| C-01 | web | `src/web/` | `src/index.ts` | `createWebServer({ identity, sessions, host, port })`; rejects `0.0.0.0`/`::`. Enforces signed HTTP-only `SameSite=Lax` cookie and admission on pages, APIs, and active SSE (`401`/`403`; `"not admitted"` on `/login`). Routes: `/login`, OAuth/stand-in callback, `POST /logout` (CSRF), `GET /` (sort/filter), `POST /sessions`, `GET /sessions/:id`, `POST /sessions/:id/turn/claim`, `POST /sessions/:id/prompts`, `/runs/:runId/stop`, `/resume`, `/answer`, `GET /sessions/:id/events` (`Last-Event-ID`, `session.snapshot`), `/assets/*`. Renders distinct live/reloaded `agent_note` entries, `C-07` display redaction, safe Markdown (`A-03`), avatar menu, no-FOUC theme. Maps errors to `400`/`401`/`403`/`404`/`409`/safe `500`. |
| C-02 | sessions | `src/sessions/` | `web`, `agent-tools`, `src/index.ts` | Owns `sessions_*` PostgreSQL tables (migrated on startup; in-memory fallback). Manages sessions (with optional nullable `repository`), turn holder, turns (`user`, `assistant`, attributed `kind: 'agent_note'`), 7-state runs bound to `authorId`, pending questions, idempotent `requestId`, 500-event log, FIFO queue, `attemptId` fence (`A-05`), recovery. Redacts turns/notes/logs via `C-07` before persistence. Passes immutable run context to `copilot-adapter` tools; enforces turn-holder `submitPrompt` and submitter-only Stop/Resume/Answer. Ops: `createSession`, `listSessions`, `getSession`, `searchSessions`, `querySessions`, `readSessionSlice`, `appendAgentNote` (fenced by `attemptId`, idempotent by `(runId, requestId)`), `claimTurn`, `submitPrompt`, `stopRun`, `resumeRun`, `answerRun`, `subscribe`, `migrate`, `recover`, `dispose`. Errors: `SessionNotFoundError`, `RunNotFoundError`, `InvalidPromptError`, `DuplicateRequestConflictError`, `InvalidRunTransitionError`, `TurnOwnershipError`, `RunOwnershipError`, `StaleAttemptError`, `RedactionError`. |
| C-03 | copilot-adapter | `src/copilot-adapter/` | `sessions`, `src/index.ts` | Boundary around `@github/copilot-sdk` with one isolated client per user (`useLoggedInUser: false`, explicit token, no host fallback). Accepts wired agent tool bindings on session creation/resume and forwards `sessions`-supplied run context. Ops: `runPrompt(input, callbacks)`, `retireUserClient(userId)`, `dispose`. Redacts errors/logs via `C-07`. Offline stand-in covers streaming, hostile Markdown, mid-run failure, slow/cancellable runs, `waiting`, per-user revocation, and tool fixtures (`[fixture:tool-workflow]`). Typed errors (`CopilotAuthError`, etc.). |
| C-04 | identity | `src/identity/` | `web`, `sessions`, `src/index.ts` | Owns `identity_*` tables (migrated on startup; in-memory fallback). GitHub OAuth / `standin`, roster (`githubId`, `login`, `avatarUrl`), race-safe cap (2..10), `isAdmitted`, `listMembers`, owner-only `admitMember`/`setAdmissionCap`/`revokeAdmission`, signed cookies + CSRF, distinct revocable `copilotToken`/`githubToken` grants with change notifications. Errors: `NotAdmittedError`, `AdmissionLimitError`, `UnauthorizedError`, `CsrfError`, `MissingCredentialError`. |
| C-05 | memory | `src/memory/` | `agent-tools`, `src/index.ts` | Owns `memory_*` (`memory_entries`) tables (migrated on startup; in-memory fallback). Shared across all admitted members (`INV-1`); no run control. Redacts via `C-07` before commit. Ops: `search(query, { limit })` (PG FTS + substring fallback), `query(filters, { limit })` (`authorId`, `createdAfter`/`createdBefore`, `sourceSessionId`; filters before `limit`, no text term required), `read(id)` (entry + attribution), `write(input)` (idempotent by `(sourceRunId, requestId)`), `migrate`, `dispose`. Errors: `MemoryNotFoundError`, `DuplicateMemoryRequestConflictError`, `InvalidMemoryInputError`, `RedactionError`. |
| C-06 | agent-tools | `src/agent-tools/` | `src/index.ts` | Implements the 8 bounded tools (`sessions.{search,query,read,write}`, `memory.{search,query,read,write}`), wired by `src/index.ts` into `copilot-adapter`/`sessions` with zero cycles. Binds immutable `sessions`-supplied context (`sessionId`, `runId`, `attemptId`, `authorId`, `authorLogin`) so model arguments cannot alter authorship, scope, turns, history, or run state. Enforces filters before limits, idempotent retries, and redacted-only outputs via `C-07` (never raw SQL, credentials, or private execution records). Errors: `AgentToolInputError`, `AgentToolScopeError`, `RedactionError`. |
| C-07 | redaction | `src/redaction/` | `web`, `sessions`, `copilot-adapter`, `memory`, `agent-tools`, `src/index.ts` | Zero-dependency leaf module redacting GitHub tokens, Bearer tokens, JWTs, AWS/API keys, PEM keys, credentialed DB URLs, and `token=`/`secret=`/`api_key=` values to `[REDACTED]`. `redactText`/`redactForStorage`/`redactForLog` fail closed by throwing `RedactionError`; `redactForDisplay` fails closed by returning `[CONTENT WITHHELD: REDACTION FAILED]` (no user override). |

### Why these boundaries

- **`web`** handles HTTP, cookies, CSRF, HTML/SSE framing, distinct `agent_note` rendering, safe Markdown, display redaction, and theme sync without PostgreSQL or SDK access.
- **`identity`** isolates OAuth, admission caps (`INV-7`), browser sessions, and per-user credentials behind `C-04` and `identity_*`.
- **`sessions`** owns shared sessions, turn ownership, run authorship, durable lifecycle, FIFO scheduling, `attemptId` fencing, `agent_note` storage, and `sessions_*`.
- **`memory`** isolates shared entries, attribution, full-text/structured queries, and `memory_*` behind `C-05` with no run control.
- **`agent-tools`** centralizes tool schemas, scope checks, and immutable context binding (`C-06`); `src/index.ts` wires it into `copilot-adapter`/`sessions` to keep the graph acyclic.
- **`copilot-adapter`** alone imports `@github/copilot-sdk`, enforces `useLoggedInUser: false`, isolates user clients, registers wired tools, and supplies offline fixtures.
- **`redaction`** provides one fail-closed `INV-8` boundary (`C-07`) across persistence, logs, tool outputs, and UI display.

## End-to-end flows

### 1. Sign-in, admission enforcement, and CSRF sign-out

1. Unauthenticated requests redirect to `/login` (`401` on API/SSE). OAuth (or `standin`) verifies `githubId`/`login`/`avatarUrl` in `identity`; outsiders see only `"not admitted"`. Admissions enforce the race-safe cap (2..10).
2. Admitted members receive a signed HTTP-only `SameSite=Lax` cookie. Every page, API route, and active SSE stream rechecks admission, returning `401`/`403` and closing revoked streams.
3. Sidebar **Sign out** posts `POST /logout` with a valid CSRF token, ending only that browser session while runs continue.

### 2. Shared Home, turn ownership, and authored run isolation

1. Alice opens `GET /?creator=&participant=&sort=updated&dir=desc` and creates a session (`POST /sessions`).
2. Alice submits a prompt (`POST /sessions/:id/prompts`, optional `requestId`). `sessions` redacts via `C-07`, commits the `queued` run bound to `authorId = Alice`, resolves Alice's `copilotToken`, and runs on her isolated client.
3. Bob subscribes to `GET /sessions/:id/events` (`Last-Event-ID` or `session.snapshot`). Submitting before **Claim turn** returns `403`. After claiming, Bob's prompts queue FIFO with `authorId = Bob`, while Stop/Resume/Answer on Alice's run return `403`.
4. Revoking Alice's `copilotToken` retires her client and fails only her run with redacted `Copilot authorization failed`, while Bob's client keeps working.

### 3. Bounded agent tools, shared memory, and attributed agent notes

1. On starting/resuming Alice's run, `copilot-adapter` registers the 8 `agent-tools` handlers wired by `src/index.ts`, binding immutable context (`sessionId`, `runId`, `attemptId`, `authorId = Alice`, `authorLogin`).
2. During execution (or offline via `[fixture:tool-workflow]`), the model calls `sessions.search` / `sessions.query` (filters applied before `limit`) and `sessions.read` to inspect prior redacted history.
3. `memory.write` redacts via `C-07`, commits to `memory_entries` attributed to Alice and `sourceRunId`/`sourceSessionId`, and deduplicates retries by `(sourceRunId, requestId)` (`DuplicateMemoryRequestConflictError` on mismatch).
4. `memory.query({ authorId: Alice }, { limit })` filters by author without a text search term before applying `limit` and returns redacted entries.
5. `sessions.write` checks active `attemptId` (`A-05`), scopes to current `sessionId`, redacts via `C-07`, appends `kind: 'agent_note'` attributed to `runId` and `@Alice`, and emits SSE; retrying `(runId, requestId)` creates no duplicate or new run. `web` renders the note distinctly as an attributed agent note on behalf of `@Alice` live and on reload.

### 4. Fail-closed redaction across persistence, logs, and display

1. Prompts, deltas, turns, agent notes, memory entries, and log/error lines pass through `C-07` before PostgreSQL writes, logging, or SSE/HTML rendering, replacing secrets with `[REDACTED]` consistently across streaming and reload.
2. If redaction fails on storage or logging, `RedactionError` aborts the write/log so raw content is never persisted or emitted. If display redaction fails, `web` renders `[CONTENT WITHHELD: REDACTION FAILED]` with no user override.

### 5. Waiting, Stop, Resume, PostgreSQL recovery, and theme sync

1. **Waiting/Stop/Resume:** Only `authorId` may Answer `waiting`, Stop (`running`/`waiting`/`blocked`, invalidating `attemptId` and aborting via `AbortSignal` so late callbacks/tool writes drop under `A-05`), or Resume (`stopped` → `queued` in FIFO order).
2. **Startup recovery (`DATABASE_URL`):** `identity`, `sessions`, and `memory` migrate `identity_*`, `sessions_*`, and `memory_*` on `c3-postgres` (`127.0.0.1:4332`). `sessions` restores turn holders, turns, `agent_note` entries, `waiting` questions, and `queued` runs; requeues `running` runs under original `authorId` with a fresh `attemptId`; never restarts `stopped` runs. `memory` preserves committed redacted entries.
3. **Theme and offline tests:** Inline `<head>` script applies `localStorage` theme before paint and syncs across tabs. Unit, integration, CI, and Playwright Edge E2E tests run offline via `standin` auth and offline `copilot-adapter` fixtures.

## Architecture invariants

- **A-01 — Component dependency direction.** Imports follow the acyclic graph `web` → `identity`/`sessions`/`redaction`, `sessions` → `identity`/`copilot-adapter`/`redaction`, `memory` → `redaction`, `agent-tools` → `sessions`/`memory`/`redaction`, `copilot-adapter` → `redaction`, with `src/index.ts` wiring `agent-tools` into `copilot-adapter`/`sessions` (zero cycles); under `A-01-DB-BOUNDARY`, only `identity`, `sessions`, and `memory` may import `pg`. *Static import test.*
- **A-02 — No Archon or Azure dependencies.** No Archon or Azure imports, packages, or runtime dependencies (`INV-2`). *Static `package.json` and source check.*
- **A-03 — Safe Markdown rendering.** Escapes raw HTML (`<script>`, inline handlers, raw tags) and allows only `http`, `https`, and `mailto` links. *Unit and Playwright E2E tests.*
- **A-04 — Explicit SDK credential boundary.** Live SDK clients always set `useLoggedInUser: false` with explicit per-user tokens; tests/CI use the offline stand-in without network calls. *Unit tests and static check on `src/copilot-adapter/`.*
- **A-05 — Durable run recovery and stale-callback fence.** With `DATABASE_URL`, committed sessions, turn ownership, queues, pending questions, authorship, `agent_note` entries, memory entries, and run states survive restarts in PostgreSQL; stopped runs never restart; stale `attemptId` callbacks and tool writes never commit progress or trigger actions (`INV-4`). *Unit, PostgreSQL restart, and Playwright E2E tests.*
- **A-06 — Admission, authorship, and turn boundaries.** Outsiders are blocked on all pages, APIs, and active SSE; admission never exceeds the race-safe cap (2..10, `INV-7`); per-user SDK clients bind to original `authorId` with no host fallback (`INV-3`); only turn holder submits prompts and only submitter Stops/Resumes/Answers (`INV-1`); `POST /logout` requires valid CSRF. *Unit, integration, and Playwright E2E tests.*
- **A-07 — Fail-closed redaction and bounded agent tools.** Secrets are redacted before PostgreSQL persistence, logging, and conversation display with fail-closed withholding on failure and no user override (`INV-8`); agent tools use `sessions`-supplied run identity/scope, apply filters before limits, prevent duplicate writes on retry, and never expose raw SQL, credentials, or run-state mutation. *Unit, integration, PostgreSQL, and Playwright E2E tests.*

## Open questions and risks

- **Live GitHub OAuth app verification (outstanding proof):** Automated and Ubuntu E2E checks use `ARCHON_AUTH_MODE=standin`; sign-in against a real operator GitHub OAuth app remains to be proven with live credentials.
- **Streaming chunk-boundary secret splitting (risk):** Secrets split across consecutive assistant deltas must be evaluated against accumulated turn content before persistence and display so split secrets cannot leak on SSE or reload.
- **SSE revocation latency (risk):** Active SSE streams must check admission on every published event and periodic ticks so revoked members stop receiving updates promptly.




