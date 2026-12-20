# Archon-Lite v1.1 design

## Scope and assumptions

Admitted engineers sign in via GitHub OAuth Device Flow (`ARCHON_AUTH_MODE=device`) and open **Sessions** in Microsoft Edge against one Node.js 24+ TypeScript server on Windows (`127.0.0.1:4301`) or Ubuntu (`homeserver-dev`, exclusively `https://192.168.1.55:4343`, never `0.0.0.0`; direct LAN, no SSH tunnel). Members share sessions, memory, PR status, artifact trees, and live SSE. Each run binds to its author's Copilot SDK client, remote Git worktree, non-root Docker dev container, and live GitHub PR automation (`ARCHON_GITHUB_MODE=live`). PostgreSQL (`DATABASE_URL`) provides restart durability; omitting it uses in-memory fallback.

### Decisions

- **v1.1 scope & v1.2 roadmap:** Evolve v1.0 toward [v1.0 design](../target/design-v1.0.md) and [v1.0 UI](../target/ui-v1.0.md) in one process (`C-01`..`C-08`, acyclic `A-01`), replacing stand-in Auth and stand-in GitHub with live implementations while keeping `standin` test-only. Retain server-rendered HTML, real `<a href="/sessions/:id">` links, no-FOUC System/Light/Dark cross-tab theme, blank-title default, safe Markdown (`A-03`), and wildcard-bind rejection (`0.0.0.0`/`::`). **Next version (v1.2):** live `@github/copilot-sdk` per-user clients (`COPILOT_HOME` per user, custom tool enforcement, live questions, live Ubuntu verification of all 9 §6 scenarios).
- **PostgreSQL (`A-01-DB-BOUNDARY`):** `DATABASE_URL` connects to Ubuntu rootless Docker `c3-postgres` (`--memory=1g`, `127.0.0.1:4332` only). Only `identity` (`identity_*`), `sessions` (`sessions_*`, incl. `sessions_runs.worktree_path`, `sessions_pull_requests`), `memory` (`memory_entries`), and `github` (`github_*`) import `pg` and migrate on startup.
- **GitHub OAuth Device Flow, admission & cookies (`C-04`, `C-01`, `INV-7`):** Production default is `ARCHON_AUTH_MODE=device` (`ARCHON_GITHUB_CLIENT_ID`, public OAuth app, no client secret); `standin` is test-only. `POST /auth/device/start` calls `POST https://github.com/login/device/code` (`client_id`, `scope: "repo read:user"`) and returns `verificationUri`, `userCode`, `expiresIn`, and `interval`, keeping `deviceCode` server-side in short-lived pending state keyed by an opaque flow ID. `/login` has one **Sign in with GitHub** button (plus theme toggle); clicking starts Device Flow, shows the verification URL (`target="_blank" rel="noopener noreferrer"`) and user code, and polls `POST /auth/device/poll` (`POST https://github.com/login/oauth/access_token`, handling `authorization_pending`, `slow_down`, `expired_token`, `access_denied`). On grant, `identity` calls `GET https://api.github.com/user` for verified `{ id, login, avatar_url }`, checks `identity_members` by verified GitHub account ID (never auto-admitting), persists per-user `githubToken` and `copilotToken` in PostgreSQL `identity_credentials` (surviving restarts so each user enters a code once; ~8h expiry with no refresh flow, treating expiry as an authorization failure requiring new sign-in), and issues a signed HTTP-only `SameSite=Lax` cookie (`Secure` under TLS). Unadmitted accounts see only `"not admitted"` (no workspace data, no retained token) while the server logs the non-secret numeric GitHub ID for owner-only `POST /api/admin/members` admission (2..10 race-safe cap `INV-7`; seed via `ARCHON_ADMITTED_GITHUB_IDS`/`ARCHON_OWNER_GITHUB_ID`; owner-only cap/revocation, no self-revoke, immediate HTTP/SSE block while accepted runs continue). `POST /logout` (CSRF) ends only that browser session.
- **Isolation, authorship & turns (`INV-1`, `INV-3`):** Runs bind to original `authorId` using independently revocable `copilotToken` (per-user `copilot-adapter` client, `useLoggedInUser: false`) and `githubToken` (GitHub/Git writes); revocation fails only that user's runs (zero host fallback). All members read all sessions/SSE/artifacts; one turn holder per session (creator initially; claim via `POST /sessions/:id/turn/claim`). Only turn holder prompts (`403` otherwise); only `authorId` Stops/Resumes/Answers (`403` otherwise).
- **UI v1.0 polish, Home & run lifecycle (`C-01`, `ui-v1.0.md` §2–6, `INV-4`, `A-05`):** Collapsible left sidebar on every page with compact mobile header toggle and member GitHub avatar at the rail bottom opening a menu with login, Theme (System/Light/Dark), and CSRF-protected **Sign out**. Home `GET /` **New session** box includes optional target `repository` (`owner/repo`) input; each row shows title, creator, participants' avatars, run state, last activity, and state-colored PR marks, with URL-backed sort (`updated`, `created`, `title`; `asc`/`desc`) and **Creator**/**Participant** filters + **Me** shortcuts. Retain 7 states (`queued`, `running`, `waiting`, `stopped`, `blocked`, `finished`, `failed`), per-session FIFO queue, idempotent `requestId` (`409` mismatch), 500-event log (`Last-Event-ID`/`session.snapshot`), `attemptId` fence, `AbortSignal` Stop, FIFO Resume, slot release while `waiting`, and restart recovery (requeue `running`, reconcile unresolved PR intents, restore `waiting`/`queued`, never restart `stopped`).
- **Fail-closed redaction & Shared Memory (`C-07`, `C-05`, `A-07`, `INV-8`):** `C-07` scrubs GitHub tokens (`ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_`/`github_pat_`), Bearer/JWT/AWS/API/PEM secrets, credentialed DB URLs, and `token=`/`secret=`/`api_key=` values to `[REDACTED]` before storage, command output, logging, or display (`RedactionError` for storage/logs; `[CONTENT WITHHELD: REDACTION FAILED]` for display, no override; artifacts unredacted). `C-05` owns shared `memory_entries` (`INV-1`, no run control): `search` (PG FTS + substring), `query` (filters before `limit`, no text required), `read`, `write` (`C-07` redacted, idempotent by `(sourceRunId, requestId)`).
- **Remote Git worktrees, Dev Containers & Tools (`C-02`, `C-06`, `A-08`, `INV-6`):** Runs persist `worktreePath` (`<ARCHON_WORKTREES_DIR>/<runId>/`). When a session specifies `repository` (`owner/repo`), `sessions/worktree.ts` clones/fetches `https://github.com/<owner>/<repo>.git` using the author's `githubToken` passed ephemerally via command-scoped `http.extraheader` / `GIT_CONFIG_*` env vars (never written to `.git/config`, remote URLs, or logs; never using host `gh`). `workspace.{readFile,writeFile}` enforce containment across container removal/Stop/Resume/restarts. `workspace.runCommand` runs solely in disposable non-root containers (`c3-dev-<runId>-<seq>`, fixed `ARCHON_DEVCONTAINER_IMAGE` default `node:24-alpine`, ignoring repo configs/model image args): non-root UID, `--network=none`, `--memory=512m`, `--cpus=1`, `--pids-limit=128`, bounded timeout, single rw mount `worktreePath:/workspace`, always `docker rm -f`; startup failure → `DevContainerStartupError` → `blocked` (zero host fallback); output `C-07` redacted. `agent-tools` exposes bounded `sessions.*`, `memory.*`, `workspace.*`, `github.*` wired acyclically by `src/index.ts` with immutable `sessions` context; `sessions.write` appends attributed `agent_note` (`C-07` redacted, `attemptId`-fenced, idempotent).
- **Live GitHub REST & Git adapter + PR lifecycle (`C-08`, `C-02`, `C-06`, `A-09`, `INV-4`, `INV-5`):** `C-08` adds `ARCHON_GITHUB_MODE=live` alongside test-only `standin`. Only `agent-tools` calls writes using author `githubToken` (`INV-3`); only `sessions` calls observations.
  - `pushBranch`: stages/commits edits as author (`user.name`/`user.email`), rebases cleanly onto `origin/main` if `main` moved, pushes `HEAD:refs/heads/<branch>` via author's `githubToken`, returns `headSha`.
  - `openPullRequest`: persists durable intent in `sessions_pull_requests` beforehand, calls `POST https://api.github.com/repos/<owner>/<repo>/pulls` with `Authorization: Bearer <authorGithubToken>`, embeds `<!-- archon-intent:<intentId> -->`.
  - `findPullRequestByIntent`: queries `GET /repos/<owner>/<repo>/pulls?state=all&head=<owner>:<branch>` and matches `intentId` marker (or unambiguous open PR); blocks on ambiguity rather than duplicating.
  - `getPullRequestStatus`: queries live PR (`state`, `merged`, `draft`, `head.sha`, `mergeable_state`, `title`, `html_url`), check-runs + commit status strictly for current `head.sha` (never reusing older green CI), and latest reviews per reviewer (`APPROVED`, `CHANGES_REQUESTED`, bodies); supports repos with CI + required reviews (e.g. `dunalduck0/archon-lite-arena`) and repos with neither (e.g. `dunalduck2/archon-lite-arena-bob`).
  - `mergePullRequest`: rechecks `headSha` and required checks/reviews, calls `PUT /repos/<owner>/<repo>/pulls/<number>/merge` with `{ sha: expectedHeadSha, merge_method: "squash" }`, maps `409`/`405` to `GitHubConflictError`, and checks remote `merged` state on uncertain network/timeout errors before retrying.
  - Maps `401`/`403` to redacted, service-specific `GitHubAuthError` telling the author to sign in again (zero fallback).
  - After PR open/update, run enters `waiting` while polling `getPullRequestStatus`; on CI failure or change request, auto-resumes up to **3 automatic repair attempts total** shared across CI and reviews (`repair_attempts` persisted in PG); **4th** failure (`repair_attempts >= 3`) → **`blocked`**.
- **PR drop-down, Files tree & safe new-tab viewer (`C-01`, `C-02`, `A-09`, `ui-v1.0.md` §6–8):**
  - Header **PRs (n)** drop-down (hidden at 0) shows worst-state dot, `owner/repo#number`, title, state (`draft`/`open`/`merged`/`closed`), CI status, run author, and **Open** link (`target="_blank" rel="noopener noreferrer"`), live via SSE `pr.updated`.
  - Collapsible **Files** panel merges artifacts solely from each run's SDK directory (`<ARCHON_ARTIFACTS_DIR>/<sdkSessionId>/files/`, default `<ARCHON_WORKTREES_DIR>/session-state/<sdkSessionId>/files/`) with collision renaming (`report.md`, `report-2.md`) and hover metadata (run, author, timestamp); non-text/non-image files appear unlinked and return `404`.
  - `GET /sessions/<id>/files/<path>` opens in a new tab, checks admission, serves valid artifacts unredacted, rejects `..`/`%2e%2e`/NUL/escapes with `404`: `.md` Preview (`A-03`)/Code; `.html`/`.htm` Preview (`<iframe sandbox="allow-popups allow-popups-to-escape-sandbox">`, CSP `default-src 'none'; style-src 'unsafe-inline'; img-src data:;`, links `target="_blank" rel="noopener noreferrer"`)/Code; code/text escaped highlighted spans; images inline `<img src="...?raw=1">` with `Content-Security-Policy: default-src 'none'; sandbox` and `X-Content-Type-Options: nosniff`.
- **HTTPS & verification evidence (`design-v1.0.md` §5):** `node:https` enables when `ARCHON_TLS_CERT`/`ARCHON_TLS_KEY` are set (`Secure` cookies automatic; fail-fast on invalid TLS). Offline unit/CI/Windows E2E tests use test-only `standin` auth/GitHub, offline adapter, and `DevContainerRunner` stand-in. [edge-ssh-probe.md](edge-ssh-probe.md) **demonstrated** Windows headless Edge and noninteractive Ubuntu SSH; v1.1 live Device Flow, live GitHub REST/Git PR lifecycle, Ubuntu LAN HTTPS/Docker E2E, live Copilot SDK (v1.2), and a CA cert + domain remain **assumed** until verified.

### Assumptions and boundaries

- **Trust boundary:** Admitted GitHub accounts on loopback or private LAN (`https://192.168.1.55:4343`); wildcard binds rejected; `c3-postgres` on `127.0.0.1:4332` only; dev containers run non-root with `--network=none` and only `/workspace` mounted. Markdown, model output, notes, memory, repo files/configs, PR comments, CI logs, HTML artifacts, and command output are untrusted.
- **Durability & offline tests:** PostgreSQL (`identity_credentials`, `sessions_*`, `memory_entries`) and `ARCHON_WORKTREES_DIR` provide single-host restart durability (not HA). Unit, CI, and Windows E2E tests run offline via test-only stand-ins.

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
| C-01 | web | `src/web/` | `src/index.ts` | `createWebServer({ identity, sessions, host, port, tls? })`; rejects `0.0.0.0`/`::`; serves `node:https` + `Secure` cookies. Admission checks on pages, APIs, viewer, SSE (`401`/`403`; `"not admitted"` on `/login`). Sidebar + mobile toggle + avatar menu. Routes: `/login`, `POST /auth/device/start`, `POST /auth/device/poll`, test-only `standin`, `POST /api/admin/members`, `POST /logout` (CSRF), `GET /` (New session + `repository`, sort/filter, PR marks), `POST /sessions`, `GET /sessions/:id` (**PRs (n)**, **Files**, `agent_note`, `blocked`), `GET /sessions/:id/files/*` (`A-09`), `/turn/claim`, `/prompts`, `/runs/:runId/stop`, `/resume`, `/answer`, `/events`, `/assets/*`. Maps errors to `400`/`401`/`403`/`404`/`409`/safe `500`. |
| C-02 | sessions | `src/sessions/` | `web`, `agent-tools`, `src/index.ts` | Owns `sessions_*` PG tables (in-memory fallback). `worktree.ts` clones/fetches remote `repository` via ephemeral author `githubToken` env vars. Manages sessions, turns, 7-state runs, FIFO queue, `attemptId` fence (`A-05`), 500-event log, recovery, PR intents/reconciliation/polling/3-attempt cap, and merged SDK artifact tree. Ops: `createSession`, `listSessions`, `getSession`, `searchSessions`, `querySessions`, `readSessionSlice`, `appendAgentNote`, `assertActiveAttempt`, `recordPrIntent`, `updatePrIntent`, `listSessionPullRequests`, `listSessionArtifacts`, `resolveSessionArtifact`, `claimTurn`, `submitPrompt`, `stopRun`, `resumeRun`, `answerRun`, `subscribe`, `migrate`, `recover`, `dispose`. |
| C-03 | copilot-adapter | `src/copilot-adapter/` | `sessions`, `src/index.ts` | `@github/copilot-sdk` boundary (`useLoggedInUser: false`, per-user clients, explicit token, no host fallback). Registers tools on create/resume with `sessions` context + `AbortSignal`. Ops: `runPrompt`, `retireUserClient`, `dispose`. `C-07` redacted; offline stand-in fixtures. Typed errors (`CopilotAuthError`, etc.). |
| C-04 | identity | `src/identity/` | `web`, `sessions`, `src/index.ts` | Owns `identity_*` PG tables (`identity_members`, `identity_credentials`, browser sessions; in-memory fallback). Default `ARCHON_AUTH_MODE=device` (`startDeviceFlow`, `pollDeviceFlow`, server-side `deviceCode`, `GET /user` check, ~8h expiry); test-only `standin`. Cap (2..10), `isAdmitted`, `listMembers`, owner-only `admitMember`/`setAdmissionCap`/`revokeAdmission`, signed cookies + CSRF, revocable `copilotToken`/`githubToken`. Logs numeric GitHub ID for unadmitted attempts without retaining tokens. Errors: `NotAdmittedError`, `AdmissionLimitError`, `UnauthorizedError`, `CsrfError`, `MissingCredentialError`. |
| C-05 | memory | `src/memory/` | `agent-tools`, `src/index.ts` | Owns `memory_entries` PG table (in-memory fallback). Shared (`INV-1`), no run control, `C-07` redacted. Ops: `search`, `query` (filters before `limit`), `read`, `write` (idempotent `(sourceRunId, requestId)`), `migrate`, `dispose`. Errors: `MemoryNotFoundError`, `DuplicateMemoryRequestConflictError`, `InvalidMemoryInputError`, `RedactionError`. |
| C-06 | agent-tools | `src/agent-tools/` | `src/index.ts` | Bounded `sessions.*`, `memory.*`, `workspace.*`, `github.*` wired acyclically by `src/index.ts`. Immutable `sessions` context; worktree containment, filters-before-limits, idempotency, `C-07` redaction, PR intent before open, author writes (`INV-3`), SHA-pinned merge, `DevContainerRunner` (`A-08`). Errors: `AgentToolInputError`, `AgentToolScopeError`, `DevContainerStartupError`, `RedactionError`. |
| C-07 | redaction | `src/redaction/` | `web`, `sessions`, `copilot-adapter`, `memory`, `agent-tools`, `github`, `src/index.ts` | Zero-dependency leaf scrubbing secrets to `[REDACTED]`. `redactText`/`redactForStorage`/`redactForLog` throw `RedactionError`; `redactForDisplay` returns `[CONTENT WITHHELD: REDACTION FAILED]` (no override). |
| C-08 | github | `src/github/` | `agent-tools`, `sessions`, `src/index.ts` | Live (`ARCHON_GITHUB_MODE=live`) and test-only `standin` (`github_*` PG/in-memory) adapter. Writes (only `agent-tools`, author `githubToken`): `pushBranch`, `openPullRequest`, `mergePullRequest` (squash, `expectedHeadSha`, remote-state check on uncertain errors). Observations (only `sessions`): `getPullRequestStatus` (current `head.sha` checks/statuses + latest reviews), `findPullRequestByIntent` (blocks on ambiguity), `listSessionPullRequests`. `401`/`403` → `GitHubAuthError`, `409`/`405` → `GitHubConflictError`; `C-07` diagnostics. Errors: `GitHubAuthError`, `GitHubConflictError`, `GitHubNotFoundError`, `GitHubAdapterError`. |

### Why these boundaries

- **`web`**: HTTP/HTTPS, cookies, CSRF, Device Flow UI, sidebar/avatar menu, PR/Files/viewer UI, Markdown, display redaction, theme — no DB, Docker, GitHub, or SDK access.
- **`identity`**: Device Flow OAuth, cap (`INV-7`), cookies, durable tokens (`C-04`).
- **`sessions`**: sessions, turns, authorship, lifecycle, remote worktrees, FIFO queue, `attemptId` fence, PR polling/repair cap, artifact tree (`C-02`).
- **`memory`**: shared entries, search/query (`C-05`), no run control.
- **`agent-tools`**: tool schemas, containment, `DevContainerRunner` (`A-08`), author GitHub writes (`C-06`).
- **`copilot-adapter`**: sole `@github/copilot-sdk` consumer (`useLoggedInUser: false`), per-user clients (`C-03`).
- **`redaction`**: fail-closed `INV-8` leaf (`C-07`).
- **`github`**: sole live/stand-in GitHub REST/Git boundary (`C-08`).

## End-to-end flows

### 1. Device Flow sign-in, admission, HTTPS, and CSRF sign-out

1. Unauthenticated requests redirect to `/login` (`401` on API/SSE/viewer). **Sign in with GitHub** calls `POST /auth/device/start`, shows verification link + user code, and polls `POST /auth/device/poll`.
2. On grant, `identity` verifies `GET /user` against `identity_members`. Unadmitted accounts see `"not admitted"` (no retained token) while their numeric GitHub ID is logged for owner-only `POST /api/admin/members`.
3. Admitted members persist tokens in `identity_credentials` (~8h expiry) and get a signed HTTP-only cookie (`Secure` under TLS). Routes and SSE recheck admission (`401`/`403`/close on revocation). Avatar menu **Sign out** posts `POST /logout` (CSRF).

### 2. Shared Home, turn ownership, and authored run isolation

1. Alice filters/sorts `GET /`, creates a session with optional `repository`, and prompts (`C-07` redacted, `authorId = Alice`).
2. Bob streams `/events` (`Last-Event-ID`/`session.snapshot`). Prompting before **Claim turn** returns `403`; after claiming, Bob queues FIFO (`authorId = Bob`), while Stop/Resume/Answer on Alice's run return `403`.
3. Revoked/expired `copilotToken` or `githubToken` fails only that author's runs with a redacted, service-specific error (zero fallback).

### 3. Bounded tools, shared memory, remote worktrees, and dev containers

1. `copilot-adapter` binds `agent-tools` to immutable `sessions` context (`sessions.*` and `memory.*` enforce filters-before-limits, idempotency, `attemptId`-fenced `agent_note`, `C-07` redaction).
2. `worktree.ts` clones/fetches `repository` via ephemeral author `githubToken` env vars and persists `worktreePath`. `workspace.{readFile,writeFile}` enforce containment across Stop/Resume/restarts; `workspace.runCommand` runs disposable non-root `c3-dev-<runId>-<seq>` (`A-08`), redacts output, and always runs `docker rm -f` (startup failure → `blocked`).

### 4. Live PR lifecycle, crash reconciliation, repair budget, and SHA-pinned merge

1. `agent-tools` checks `attemptId`, records durable intent in `sessions_pull_requests`, calls `github.pushBranch` (commit, rebase onto `origin/main`, push) and `github.openPullRequest` (`<!-- archon-intent:<intentId> -->`).
2. `sessions` persists metadata, emits `pr.updated` (updating Home marks and **PRs (n)**), and sets `waiting` (releasing slot) while polling `getPullRequestStatus` for current `head.sha`.
3. CI failure or change request increments `repair_attempts` in PG and auto-resumes up to 3 total; **4th** → `blocked`.
4. When checks/reviews pass (or repo has none), `mergePullRequest` rechecks `headSha` and squash-merges (`409`/`405` → `GitHubConflictError`; remote-state check on uncertain errors). Restarts reconcile unresolved intents via `findPullRequestByIntent` (blocking on ambiguity).

### 5. Artifacts tree and safe new-tab file viewer

1. `sessions` merges `<ARCHON_ARTIFACTS_DIR>/<sdkSessionId>/files/` with collision renaming and hover metadata.
2. **Files** links text/image files in new tabs and leaves binary files unlinked.
3. `GET /sessions/<id>/files/<path>` checks admission, rejects traversal/binary/escapes with `404`, and serves valid artifacts unredacted (`A-09` MD/HTML sandboxed iframe + strict CSP, escaped code, sandboxed `?raw=1` images).

### 6. Redaction, Stop/Resume, PostgreSQL recovery, and theme sync

1. Conversation, memory, command output, blocked reasons, and logs pass through `C-07` (`RedactionError` / `[CONTENT WITHHELD: REDACTION FAILED]`).
2. Only `authorId` Answers `waiting`, Stops (invalidating `attemptId`, removing `c3-dev-*`), or Resumes (`stopped` → `queued`).
3. With `DATABASE_URL`, startup migrates on `c3-postgres`, retains `identity_credentials`, restores turns/`worktreePath`/`sessions_pull_requests`, reconciles intents, requeues `running` under original `authorId`, restores `waiting`/`queued`, and never restarts `stopped`. Inline `<head>` script syncs theme without FOUC.

## Architecture invariants

- **A-01 — Component dependency direction.** Acyclic graph: `web` → `identity`/`sessions`/`redaction`, `sessions` → `identity`/`copilot-adapter`/`github`/`redaction`, `memory` → `redaction`, `agent-tools` → `sessions`/`memory`/`github`/`redaction`, `copilot-adapter` → `redaction`, `github` → `redaction`; `src/index.ts` wires `agent-tools` acyclically; under `A-01-DB-BOUNDARY`, only `identity`, `sessions`, `memory`, and `github` import `pg`. *Static import test.*
- **A-02 — No Archon or Azure dependencies.** No Archon or Azure imports, packages, or runtime dependencies (`INV-2`). *Static check.*
- **A-03 — Safe Markdown rendering.** Escapes raw HTML and allows only `http`, `https`, and `mailto` links. *Unit & E2E tests.*
- **A-04 — Explicit SDK credential boundary.** Live SDK clients set `useLoggedInUser: false` with explicit per-user tokens; tests/CI use offline stand-in. *Unit & static check.*
- **A-05 — Durable recovery and stale-callback fence.** With `DATABASE_URL`, credentials, sessions, turns, queues, questions, authorship, `worktreePath`, `sessions_pull_requests`, notes, memory, and run states survive restarts; stopped runs stay stopped; stale `attemptId` writes never commit (`INV-4`). *Unit, PG & E2E tests.*
- **A-06 — Admission, authorship, and turn boundaries.** Outsiders blocked across pages, APIs, viewer, and SSE without retaining tokens; cap 2..10 (`INV-7`); `deviceCode` server-side; SDK clients and GitHub/Git ops bind to `authorId` via ephemeral credentials with zero host/`gh` fallback (`INV-3`); turn holder prompts, submitter Stops/Resumes/Answers (`INV-1`); CSRF `POST /logout`; `Secure` cookie under TLS. *Unit, integration & E2E tests.*
- **A-07 — Fail-closed redaction and bounded tools.** Secrets redact before PG storage, logs, command output, and display with fail-closed withholding (`INV-8`); tools bind `sessions` context, enforce containment, filter before limits, deduplicate retries, and never expose raw SQL, credentials, or run-state mutation. *Unit, PG & E2E tests.*
- **A-08 — Dev container isolation and fail-closed execution.** Builds/tests run only in disposable non-root `c3-dev-*` containers (fixed `ARCHON_DEVCONTAINER_IMAGE`, `--network=none`, `--memory=512m`, `--cpus=1`, `--pids-limit=128`, bounded timeout, only `worktreePath:/workspace`, no Docker sockets/credentials/other worktrees); always removed; startup failure → `blocked`; repo configs rejected (`INV-6`). *Unit & Ubuntu Docker E2E tests.*
- **A-09 — PR safety and artifact viewer isolation.** PR writes persist intent before creation, embed `<!-- archon-intent:<intentId> -->`, reconcile on restart (`INV-4`, blocking on ambiguity), check CI strictly for current `head.sha`, cap shared auto-repairs at 3 (`4th` → `blocked`), and pin squash merges to `expectedHeadSha` with remote-state checks on uncertain errors (`INV-5`); artifact viewer serves only `session-state/<sdkSessionId>/files/`, rejects traversal/non-text/non-image with `404`, and sandboxes HTML (`sandbox="allow-popups allow-popups-to-escape-sandbox"`, strict CSP). *Unit, PG & E2E tests.*

## Open questions and risks

- **Outstanding live proofs:** Unit/CI tests use test-only `standin` auth/GitHub and offline adapter; live Ubuntu verification of Device Flow, live GitHub PRs, real Copilot SDK (v1.2), and a CA cert + domain remain unproven.
- **GitHub token ~8h expiry (risk):** Device Flow tokens expire after ~8h with no refresh; long-waiting PRs may hit `401`/`403` (`GitHubAuthError`), requiring the author to sign in again.
- **Containers, split-chunk secrets, and SSE revocation (risks):** `SIGKILL` before `docker rm -f` is mitigated by startup/teardown `c3-dev-*` cleanup; streaming redactors prevent split-delta leakage; SSE rechecks admission per event and tick.




