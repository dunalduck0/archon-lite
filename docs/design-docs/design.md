# Archon-Lite v1.0 design

## Scope and assumptions

Admitted engineers sign in with GitHub and open **Sessions** in Microsoft Edge against one Node.js 24+ TypeScript server on Windows (`127.0.0.1:4301`) or Ubuntu (`homeserver-dev`, exclusively `https://192.168.1.55:4343` in `4300–4399`, never `0.0.0.0`; direct LAN, no SSH tunnel). Members share sessions, memory, PR status, artifact trees, and live SSE, sort/filter Home, claim turns for idempotent prompts, answer questions, and stop/resume their own runs. Each run binds to its author's isolated Copilot SDK client with bounded **Sessions**, **Memory**, **Workspace**, and **GitHub** tools, a per-run Git worktree, disposable non-root Docker dev containers, and PR automation (CI/review waiting, 3-attempt repair cap, SHA-pinned merge). Conversations, memory, command output, and logs pass through fail-closed redaction; workspace artifacts render unredacted in a safe new-tab viewer. PostgreSQL (`DATABASE_URL`) provides restart durability; omitting it uses in-memory storage.

### Decisions

- **v1.0 completion:** Evolve v0.5 to match [v1.0 design](../target/design-v1.0.md) and [v1.0 UI](../target/ui-v1.0.md) in one process (`C-01`..`C-08`, acyclic `A-01`), retaining server-rendered HTML, lightweight CSS/JS, real `<a href="/sessions/:id">` links, collapsible sidebar, no-FOUC System/Light/Dark cross-tab theme, blank-title default, safe Markdown (`A-03`), and wildcard-bind rejection (`0.0.0.0`/`::`).
- **PostgreSQL (`A-01-DB-BOUNDARY`):** `DATABASE_URL` connects to Ubuntu rootless Docker `c3-postgres` (`--memory=1g`, `127.0.0.1:4332` only). Only `identity` (`identity_*`), `sessions` (`sessions_*`, incl. `sessions_runs.worktree_path`, `sessions_pull_requests`), `memory` (`memory_entries`), and `github` (`github_*`) import `pg` and migrate on startup; omitting `DATABASE_URL` uses in-memory fallback.
- **Auth, admission & cookies (`C-04`, `INV-7`):** Admit by verified GitHub ID (`githubId`, `login`, `avatarUrl`), never auto-admitting; seed via `ARCHON_ADMITTED_GITHUB_IDS`/`ARCHON_OWNER_GITHUB_ID` or owner-only `admitMember`. Only owner admits, sets the race-safe cap (2..10), or revokes others (no self-revoke; immediately blocks HTTP/SSE while accepted runs continue). `/login` offers **Sign in with GitHub** + theme switcher; outsiders see `"not admitted"` and `401`/`403`. Signed HTTP-only `SameSite=Lax` cookie (`Secure` automatic under TLS); `POST /logout` (CSRF) ends only that browser session. `ARCHON_AUTH_MODE=standin` supports offline auth.
- **Isolation, authorship & turns (`INV-1`, `INV-3`):** `identity` stores independently revocable `copilotToken`/`githubToken` grants. Runs bind to original `authorId`, using their `copilotToken` on a per-user `copilot-adapter` client (`useLoggedInUser: false`) and their `githubToken` for GitHub writes; revocation retires the client and fails only that user's runs (no host fallback). All members read all sessions/SSE/artifacts; one turn holder per session (creator initially; any member claims via `POST /sessions/:id/turn/claim`). Only turn holder prompts (`403` otherwise); only `authorId` Stops/Resumes/Answers (`403` otherwise).
- **Home & run lifecycle (`ui-v1.0.md` §5, `INV-4`, `A-05`):** `GET /` shows **New session** above rows (title, creator, participant avatars, run state, last activity, compact `#number` + status PR marks) with URL-backed sort (`updated`, `created`, `title`; `asc`/`desc`) and **Creator**/**Participant** filters + **Me** shortcuts. Retain 7 states (`queued`, `running`, `waiting`, `stopped`, `blocked`, `finished`, `failed`), per-session FIFO queue, idempotent `requestId` (`409` mismatch), 500-event log (`Last-Event-ID`/`session.snapshot`), `attemptId` fence, `AbortSignal` Stop, FIFO Resume, capacity release while `waiting`, and restart recovery (requeue `running`, reconcile unresolved PR intents, restore `waiting`/`queued`, never restart `stopped`).
- **Fail-closed redaction (`C-07`, `A-07`, `INV-8`):** Scrub GitHub tokens (`ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_`/`github_pat_`), Bearer/JWT/AWS/API/PEM secrets, credentialed DB URLs, and `token=`/`secret=`/`api_key=` values to `[REDACTED]` before storage, command output, logging, or display. Fail-closed: `RedactionError` for storage/logs; `[CONTENT WITHHELD: REDACTION FAILED]` for display (no override). Workspace artifacts are served unredacted (`ui-v1.0.md` §8).
- **Shared Memory (`C-05`):** Shared `memory_entries` (`INV-1`), no run control: `search` (PG FTS + substring), `query` (`authorId`, dates, `sourceSessionId`; filters before `limit`, no text required), `read`, `write` (`C-07` redacted, idempotent by `(sourceRunId, requestId)`).
- **Worktrees, Dev Containers & Tools (`C-02`, `C-06`, `A-08`, `INV-6`):** Runs persist `worktreePath` (`<ARCHON_WORKTREES_DIR>/<runId>/`); `workspace.{readFile,writeFile}` enforce containment and survive removal/Stop/Resume/restarts. `workspace.runCommand` runs solely in disposable non-root containers (`c3-dev-<runId>-<seq>`, fixed `ARCHON_DEVCONTAINER_IMAGE` default `node:24-alpine`, ignoring repo configs/model image args): non-root UID, `--network=none`, `--memory=512m`, `--cpus=1`, `--pids-limit=128`, bounded timeout, single rw mount `worktreePath:/workspace`, always `docker rm -f`; startup failure → `DevContainerStartupError` → `blocked` (zero host fallback); output `C-07` redacted. `agent-tools` exposes bounded `sessions.{search,query,read,write}`, `memory.{search,query,read,write}`, `workspace.{readFile,writeFile,runCommand}`, and `github.{pushBranch,openPullRequest,mergePullRequest}` wired acyclically by `src/index.ts` with immutable `sessions` context (`sessionId`, `runId`, `attemptId`, `authorId`, `authorLogin`, `worktreePath`); `sessions.write` appends attributed `agent_note` (`C-07` redacted, `attemptId`-fenced, idempotent).
- **PR lifecycle & GitHub stand-in (`C-08`, `C-02`, `C-06`, `A-09`, `INV-4`, `INV-5`):** Arena rules require stand-ins for live GitHub writes; `C-08` (`src/github/`, default `ARCHON_GITHUB_MODE=standin`) provides a deterministic in-process/PostgreSQL adapter. Only `agent-tools` calls writes (`openPullRequest`, `pushBranch`, `mergePullRequest`) using the initiating author's identity (`INV-3`); only `sessions` calls observations (`getPullRequestStatus`, `findPullRequestByIntent`, `listSessionPullRequests`). Before PR creation, `sessions` persists a durable intent in `sessions_pull_requests` (`intent_id`, `session_id`, `run_id`, `repo`, `branch`, `pr_number`, `url`, `title`, `head_sha`, `status`: `open`|`ci_failed`|`changes_requested`|`approved`|`merged`|`closed`, `repair_attempts`, `created_by_github_id`); restart recovery reconciles unresolved intents via `findPullRequestByIntent` instead of duplicating PRs. After PR open/update, the run enters `waiting` (releasing its slot) while polling `getPullRequestStatus`. On CI failure or change request, `sessions` auto-resumes up to **3 automatic repair attempts total** shared across CI and review feedback (`repair_attempts` monotonically incremented in PG); on a **4th** failure (`repair_attempts >= 3`), the run transitions to **`blocked`** with explanation and next action. `mergePullRequest` pins expected `headSha` (rejecting stale SHA with `409`/error).
- **PR drop-down, Files tree & safe new-tab viewer (`C-01`, `C-02`, `A-09`, `ui-v1.0.md` §6–8):**
  - Session header shows **PRs (n)** drop-down when PRs exist, with worst-state status dot (`open`/`approved`/`merged`/`ci_failed`/`changes_requested`), `#number`, title, status badge, and `target="_blank" rel="noopener noreferrer"` URL, updated live via SSE `pr.updated`.
  - Collapsible **Files** panel merges artifacts exclusively from each run's SDK artifact directory (`<ARCHON_ARTIFACTS_DIR>/<sdkSessionId>/files/`, defaulting to `<ARCHON_WORKTREES_DIR>/session-state/<sdkSessionId>/files/`, per `ui-v1.0.md` §7 — never exposing arbitrary `.git/` or worktree internals) into one virtual tree with deterministic collision renaming (`report.md`, `report-2.md`) and hover metadata (run, author, timestamp). Non-text/non-image files (`.bin`, `.pdf`, `.zip`, binary) appear **unlinked** and return **`404 Not Found`** if requested directly.
  - `GET /sessions/<id>/files/<path>` opens in a new tab (`target="_blank" rel="noopener noreferrer"`), checks admission, serves valid artifacts **unredacted**, and returns **`404 Not Found`** for `..`, `%2e%2e`, NUL bytes, or escapes outside the virtual map. `.md`: Preview (`A-03`)/Code; `.html`/`.htm`: Preview (`<iframe sandbox="allow-popups allow-popups-to-escape-sandbox">` — strictly no `allow-scripts`, no `allow-same-origin`, no `allow-forms`, no `allow-top-navigation`, CSP `default-src 'none'; style-src 'unsafe-inline'; img-src data:;`, links rewritten with `target="_blank" rel="noopener noreferrer"` so clicked links open in a new tab without weakening script/origin isolation)/Code; code/text: HTML-escaped syntax-highlighted spans; images (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`): inline `<img src="/sessions/<id>/files/<path>?raw=1">` with `Content-Security-Policy: default-src 'none'; sandbox` and `X-Content-Type-Options: nosniff`.
- **Self-signed HTTPS (`design-v1.0.md` §5):** `src/index.ts`/`src/web/` enables `node:https` when `ARCHON_TLS_CERT` and `ARCHON_TLS_KEY` are set (e.g., `https://192.168.1.55:4343`), automatically setting `Secure` cookies. Ubuntu E2E (`npm run test:e2e:ubuntu`) verifies real LAN HTTPS via a self-signed cert on `homeserver-dev` (Playwright `ignoreHTTPSErrors: true`).
- **Verification evidence:** Offline tests (`npm test`, Windows `npm run test:e2e`) use stand-ins (`ARCHON_AUTH_MODE=standin`, `ARCHON_GITHUB_MODE=standin`, offline adapter, `DevContainerRunner` stand-in). Ubuntu E2E verifies LAN HTTPS, `c3-postgres`, real rootless Docker `c3-dev-*` containers, PR lifecycle/repair cap/reconciliation, and safe artifact viewing. [edge-ssh-probe.md](edge-ssh-probe.md) **demonstrated** Windows headless Edge and noninteractive Ubuntu SSH; v1.0 Ubuntu HTTPS/PR/viewer E2E, live GitHub OAuth, live GitHub PR/push/merge writes, and a real CA certificate + domain remain **assumed** until verified.

### Assumptions and boundaries

- **Trust boundary:** Admitted GitHub accounts on loopback or private LAN (`https://192.168.1.55:4343`); wildcard binds rejected; `c3-postgres` on `127.0.0.1:4332` only; dev containers run non-root with `--network=none` and only `/workspace` mounted. Markdown, model output, notes, memory, repo files/configs, PR comments, CI logs, HTML artifacts, and command output are untrusted.
- **Durability & offline tests:** PostgreSQL and `ARCHON_WORKTREES_DIR` give single-host restart durability (not HA); in-memory mode is non-durable. Unit, CI, and Windows E2E tests run offline via stand-ins.

## Component dependency diagram

```mermaid
flowchart TD
  web --> identity
  web --> sessions
  web --> redaction
  sessions --> identity
  sessions --> copilot-adapter
  sessions --> github
  sessions --> redaction
  memory --> redaction
  agent-tools --> sessions
  agent-tools --> memory
  agent-tools --> github
  agent-tools --> redaction
  copilot-adapter --> redaction
  github --> redaction
```

## Components and contracts

| Contract ID | Component | Path | Callers | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | web | `src/web/` | `src/index.ts` | `createWebServer({ identity, sessions, host, port, tls? })`; rejects `0.0.0.0`/`::`; serves `node:https` + `Secure` cookies under TLS. Admission checks on pages, APIs, viewer, SSE (`401`/`403`; `"not admitted"` on `/login`). Routes: `/login`, OAuth/`standin`, `POST /logout` (CSRF), `GET /` (sort/filter + PR marks), `POST /sessions`, `GET /sessions/:id` (**PRs (n)**, **Files**, `agent_note`, `blocked`), `GET /sessions/:id/files/*` (safe viewer `A-09`), `/turn/claim`, `/prompts`, `/runs/:runId/stop`, `/resume`, `/answer`, `/events` (`Last-Event-ID`, `session.snapshot`, `pr.updated`), `/assets/*`. Maps errors to `400`/`401`/`403`/`404`/`409`/safe `500`. |
| C-02 | sessions | `src/sessions/` | `web`, `agent-tools`, `src/index.ts` | Owns `sessions_*` PG tables (incl. `sessions_runs.worktree_path`, `sessions_pull_requests`; in-memory fallback). Sessions, turn holder, turns (`user`/`assistant`/`agent_note`), 7-state runs (`authorId`, `worktreePath`), questions, idempotent `requestId`, 500-event log (`pr.updated`), FIFO queue, `attemptId` fence (`A-05`), recovery. Persists PR intents, reconciles via `github.findPullRequestByIntent`, polls `github.getPullRequestStatus` while `waiting`, auto-resumes up to 3 shared `repair_attempts` (`4th` → `blocked`), lists PRs and merged virtual artifact tree (collision renaming, unredacted lookup). `C-07` redacts conversation/logs. Ops: `createSession`, `listSessions`, `getSession`, `searchSessions`, `querySessions`, `readSessionSlice`, `appendAgentNote`, `assertActiveAttempt`, `recordPrIntent`, `updatePrIntent`, `listSessionPullRequests`, `listSessionArtifacts`, `resolveSessionArtifact`, `claimTurn`, `submitPrompt`, `stopRun`, `resumeRun`, `answerRun`, `subscribe`, `migrate`, `recover`, `dispose`. |
| C-03 | copilot-adapter | `src/copilot-adapter/` | `sessions`, `src/index.ts` | `@github/copilot-sdk` boundary with per-user clients (`useLoggedInUser: false`, explicit token, no host fallback). Registers tools on create/resume and forwards `sessions` context + `AbortSignal`. Ops: `runPrompt(input, callbacks)`, `retireUserClient(userId)`, `dispose`. Redacts via `C-07`. Offline stand-in covers streaming, hostile Markdown, failures, cancellation, `waiting`, revocation, tool/workspace/container, PR, and artifact fixtures. Typed errors (`CopilotAuthError`, etc.). |
| C-04 | identity | `src/identity/` | `web`, `sessions`, `src/index.ts` | Owns `identity_*` PG tables (in-memory fallback). GitHub OAuth/`standin`, roster, race-safe cap (2..10), `isAdmitted`, `listMembers`, owner-only `admitMember`/`setAdmissionCap`/`revokeAdmission`, signed cookies + CSRF, revocable `copilotToken`/`githubToken` grants. Errors: `NotAdmittedError`, `AdmissionLimitError`, `UnauthorizedError`, `CsrfError`, `MissingCredentialError`. |
| C-05 | memory | `src/memory/` | `agent-tools`, `src/index.ts` | Owns `memory_entries` PG table (in-memory fallback). Shared across members (`INV-1`); no run control; `C-07` redacted. Ops: `search`, `query` (filters before `limit`, no text required), `read`, `write` (idempotent by `(sourceRunId, requestId)`), `migrate`, `dispose`. Errors: `MemoryNotFoundError`, `DuplicateMemoryRequestConflictError`, `InvalidMemoryInputError`, `RedactionError`. |
| C-06 | agent-tools | `src/agent-tools/` | `src/index.ts` | Bounded `sessions.*`, `memory.*`, `workspace.{readFile,writeFile,runCommand}`, `github.{pushBranch,openPullRequest,mergePullRequest}`, wired acyclically by `src/index.ts`. Binds immutable `sessions` context; enforces worktree containment, filters-before-limits, idempotency, `C-07` redaction, PR intent before `openPullRequest`, author-attributed writes (`INV-3`), SHA-pinned `mergePullRequest`, injectable `DevContainerRunner` (`A-08`). Errors: `AgentToolInputError`, `AgentToolScopeError`, `DevContainerStartupError`, `RedactionError`. |
| C-07 | redaction | `src/redaction/` | `web`, `sessions`, `copilot-adapter`, `memory`, `agent-tools`, `github`, `src/index.ts` | Zero-dependency leaf scrubbing tokens, JWTs, AWS/API/PEM keys, credentialed DB URLs, and secret key-value pairs to `[REDACTED]`. `redactText`/`redactForStorage`/`redactForLog` throw `RedactionError`; `redactForDisplay` returns `[CONTENT WITHHELD: REDACTION FAILED]` (no override). |
| C-08 | github | `src/github/` | `agent-tools`, `sessions`, `src/index.ts` | GitHub adapter (`ARCHON_GITHUB_MODE=standin` default; `github_*` PG tables when `DATABASE_URL` set, in-memory fallback). Writes (only `agent-tools`, author identity `INV-3`): `pushBranch`, `openPullRequest`, `mergePullRequest` (pins `headSha`, rejects stale SHA with `409`/conflict). Observations (only `sessions`): `getPullRequestStatus`, `findPullRequestByIntent`, `listSessionPullRequests`. Redacts diagnostics via `C-07`. Errors: `GitHubAuthError`, `GitHubConflictError`, `GitHubNotFoundError`, `GitHubAdapterError`. |

### Why these boundaries

- **`web`**: HTTP/HTTPS, cookies, CSRF, HTML/SSE, PR/Files/viewer UI, Markdown, display redaction, theme — no DB, Docker, GitHub, or SDK access.
- **`identity`**: OAuth, admission cap (`INV-7`), cookies, per-user tokens (`C-04`, `identity_*`).
- **`sessions`**: sessions, turns, authorship, lifecycle, `worktreePath`, FIFO queue, `attemptId` fence, PR intent/polling/repair budget, virtual artifact tree, `sessions_*`.
- **`memory`**: shared entries, attribution, search/query, `memory_entries` (`C-05`), no run control.
- **`agent-tools`**: tool schemas, worktree containment, context binding, `DevContainerRunner` (`A-08`), author-attributed GitHub writes (`C-06`).
- **`copilot-adapter`**: sole `@github/copilot-sdk` consumer (`useLoggedInUser: false`), per-user clients, tool registration, offline fixtures.
- **`redaction`**: fail-closed `INV-8` leaf (`C-07`) for storage, logs, command output, and conversation display.
- **`github`**: sole GitHub PR/branch boundary (`C-08`), separating `agent-tools` writes from `sessions` observations.

## End-to-end flows

### 1. Sign-in, admission, HTTPS, and CSRF sign-out

1. Unauthenticated requests redirect to `/login` (`401` on API/SSE/viewer); outsiders see `"not admitted"`; admissions enforce the race-safe cap (2..10).
2. Admitted members get a signed HTTP-only `SameSite=Lax` cookie (`Secure` under `node:https`); pages, APIs, viewer, and active SSE recheck admission (`401`/`403` and close on revocation).
3. Sidebar **Sign out** posts `POST /logout` (CSRF), ending only that browser session.

### 2. Shared Home, turn ownership, and authored run isolation

1. Alice opens `GET /?creator=&participant=&sort=updated&dir=desc` (showing compact PR marks), creates a session, and prompts (`C-07` redacted, queued under `authorId = Alice` on her isolated client).
2. Bob streams `/events` (`Last-Event-ID`/`session.snapshot`). Prompting before **Claim turn** returns `403`; after claiming, Bob queues FIFO under `authorId = Bob`, while Stop/Resume/Answer on Alice's run return `403`.
3. Revoking Alice's `copilotToken` retires her client and fails only her run with redacted `Copilot authorization failed`.

### 3. Bounded tools, shared memory, worktrees, and dev containers

1. `copilot-adapter` registers all `agent-tools` handlers with immutable `sessions` context. `sessions.{search,query,read}` and `memory.{search,query,read,write}` enforce filters-before-limits, idempotency, and `C-07` redaction; `sessions.write` appends attributed `agent_note` (`attemptId`-fenced, no duplicates/runs).
2. `sessions` persists `worktreePath`; `workspace.{readFile,writeFile}` enforce containment across container removal/Stop/Resume/restarts. `workspace.runCommand` spawns disposable non-root `c3-dev-<runId>-<seq>` under `A-08`, redacts output via `C-07`, and always runs `docker rm -f`; startup failure throws `DevContainerStartupError` → `blocked` (zero host fallback).

### 4. PR lifecycle, crash reconciliation, 3-attempt repair budget, and SHA-pinned merge

1. Before PR creation, `agent-tools` verifies `attemptId`, records a durable intent in `sessions_pull_requests`, and calls `github.pushBranch` and `github.openPullRequest` as the original author (`INV-3`).
2. `sessions` persists PR metadata, emits SSE `pr.updated` (updating Home PR marks and header **PRs (n)** drop-down + dot), and transitions the run to `waiting` (releasing its slot) while polling `github.getPullRequestStatus`.
3. On CI failure or change request with `repair_attempts < 3`, `sessions` increments `repair_attempts` in PostgreSQL and auto-resumes to fix, retest, and push a new `head_sha`. On a **4th** failure (`repair_attempts >= 3`), the run transitions to `blocked` with exhausted-budget explanation and next action.
4. When approved and green, `github.mergePullRequest` pins expected `headSha` (`409`/conflict on mismatch). On restart with an unresolved intent, `sessions` reconciles via `github.findPullRequestByIntent` instead of creating a duplicate PR.

### 5. Artifacts tree and safe new-tab file viewer

1. `sessions` merges files exclusively from each run's SDK artifact directory (`session-state/<sdkSessionId>/files/`) into one virtual tree with deterministic collision renaming (`report.md`, `report-2.md`) and hover metadata (run, author, timestamp).
2. `web` renders collapsible **Files**: text/image files link to `/sessions/<id>/files/<path>` (`target="_blank" rel="noopener noreferrer"`); non-text/binary files appear unlinked.
3. `GET /sessions/<id>/files/<path>` checks admission, rejects traversal/non-text/binary/out-of-map paths with `404`, and serves valid artifacts unredacted: MD Preview/Code, sandboxed HTML `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox">` + strict CSP Preview/Code (no scripts/same-origin/remote loads, links open new tabs), escaped highlighted code, and sandboxed `?raw=1` inline images.

### 6. Redaction, Stop/Resume, PostgreSQL recovery, and theme sync

1. Conversation, memory, command output, blocked reasons, and logs pass through `C-07` (`RedactionError` on storage/log failure; `[CONTENT WITHHELD: REDACTION FAILED]` on display failure).
2. Only `authorId` Answers `waiting`, Stops (`running`/`waiting`/`blocked`, invalidating `attemptId`, firing `AbortSignal` to remove `c3-dev-*` containers), or Resumes (`stopped` → `queued` FIFO).
3. On startup with `DATABASE_URL`, `identity`, `sessions`, `memory`, and `github` migrate on `c3-postgres`; `sessions` restores turns, `worktreePath`, `sessions_pull_requests`, reconciles unresolved PR intents, requeues `running` under original `authorId`, restores `waiting`/`queued`, and never restarts `stopped`. Inline `<head>` script syncs theme without FOUC.

## Architecture invariants

- **A-01 — Component dependency direction.** Acyclic graph: `web` → `identity`/`sessions`/`redaction`, `sessions` → `identity`/`copilot-adapter`/`github`/`redaction`, `memory` → `redaction`, `agent-tools` → `sessions`/`memory`/`github`/`redaction`, `copilot-adapter` → `redaction`, `github` → `redaction`; `src/index.ts` wires `agent-tools` acyclically; under `A-01-DB-BOUNDARY`, only `identity`, `sessions`, `memory`, and `github` import `pg`. *Static import test.*
- **A-02 — No Archon or Azure dependencies.** No Archon or Azure imports, packages, or runtime dependencies (`INV-2`). *Static `package.json` and source check.*
- **A-03 — Safe Markdown rendering.** Escapes raw HTML (`<script>`, inline handlers, raw tags) and allows only `http`, `https`, and `mailto` links. *Unit and Playwright E2E tests.*
- **A-04 — Explicit SDK credential boundary.** Live SDK clients set `useLoggedInUser: false` with explicit per-user tokens; tests/CI use the offline stand-in without network calls. *Unit and static check.*
- **A-05 — Durable run recovery and stale-callback fence.** With `DATABASE_URL`, sessions, turns, turn ownership, queues, questions, authorship, `worktreePath`, `sessions_pull_requests`, `agent_note` entries, memory, and run states survive restarts; stopped runs never restart; stale `attemptId` callbacks/writes never commit (`INV-4`). *Unit, PG restart, and E2E tests.*
- **A-06 — Admission, authorship, and turn boundaries.** Outsiders blocked on pages, APIs, viewer, and active SSE; race-safe admission cap (2..10, `INV-7`); SDK clients and GitHub writes bind to original `authorId` with no host fallback (`INV-3`); only turn holder prompts and only submitter Stops/Resumes/Answers (`INV-1`); `POST /logout` requires CSRF; `Secure` cookie under TLS. *Unit, integration, and E2E tests.*
- **A-07 — Fail-closed redaction and bounded agent tools.** Secrets redact before PG storage, logging, command output, and conversation display with fail-closed withholding and no override (`INV-8`); tools bind `sessions` identity/scope, enforce worktree containment, filter before limits, deduplicate retries, and never expose raw SQL, credentials, or run-state mutation. *Unit, PG, and E2E tests.*
- **A-08 — Dev container isolation and fail-closed execution.** Builds/tests run exclusively in disposable non-root containers (`c3-dev-*`, fixed `ARCHON_DEVCONTAINER_IMAGE`, `--network=none`, `--memory=512m`, `--cpus=1`, `--pids-limit=128`, bounded timeout, only `worktreePath:/workspace`, no Docker sockets/credentials/env/other worktrees); always removed on exit/timeout/Stop; startup failure → `blocked` (zero host fallback); repo container configs rejected (`INV-6`). *Unit, stand-in, and Ubuntu Docker E2E tests.*
- **A-09 — PR lifecycle safety and artifact viewer isolation.** PR writes record durable intent before creation, reconcile unresolved intents on restart (`INV-4`), enforce a persisted 3-attempt shared automatic repair cap (`4th` failure → `blocked`), and pin merges to expected `headSha` (`INV-5`); the artifact viewer serves only `session-state/<sdkSessionId>/files/` artifacts, rejects path traversal and non-text/non-image files with `404`, and sandboxes HTML previews (`sandbox="allow-popups allow-popups-to-escape-sandbox"`, strict CSP) with no scripts or remote network loads. *Unit, PG restart, and E2E tests.*

## Open questions and risks

- **Outstanding live proofs:** Tests use `ARCHON_AUTH_MODE=standin`, `ARCHON_GITHUB_MODE=standin`, and a self-signed TLS cert on `homeserver-dev`; live GitHub OAuth, live GitHub PR/push/merge writes, and a real CA certificate + domain remain unproven.
- **Orphaned dev containers on abrupt crash (risk):** `SIGKILL` before `docker rm -f` could leave a `c3-dev-*` container; mitigated via naming, startup/teardown cleanup, and zero-leak E2E assertions.
- **Split-chunk secrets and SSE revocation latency (risks):** Split assistant deltas or command chunks must redact across boundaries, and active SSE streams must recheck admission on every event and periodic tick.




