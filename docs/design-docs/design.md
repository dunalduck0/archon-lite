# Archon-Lite v2.1 design

## Approved conformance corrections (2026-12-21)

The read-only v1.0 targets govern the requested gap closure. This addendum
supersedes conflicting historical descriptions below, not the targets.
The bounded tool set may grow to support author-scoped PR replies without a
commit and explicit blocking of out-of-scope work. C-03 registers the same
tools on create/resume, C-06 fences them, and C-08 implements GitHub calls;
only Identity, Sessions and Memory may access PostgreSQL. All external writes
require durable Sessions intent/outcome records. Ambiguous recovery blocks with
the last confirmed progress rather than silently repeating the original task.
Waiting for an author's answer holds that session's FIFO, but releases host
execution capacity and the SDK request. A PR wait may yield to another task.
Memory Write can update an entry with retry/rollback guarantees. Artifacts keep
assigned collision names across listings/restarts and refresh during execution.
Merged is green; syntax colors support light/dark themes and AA contrast.
Production uses device auth, live GitHub/Copilot, PostgreSQL and Docker only.
OAuth expiry is provider supplied, with encrypted access/refresh credentials;
no universal eight-hour expiry is assumed.

## Scope and assumptions

Admitted engineers sign in via GitHub OAuth Device Flow (`ARCHON_AUTH_MODE=device`, sole production mode) and use **Sessions** in Microsoft Edge against one Node.js 24+ TypeScript server on Windows (`127.0.0.1:4301`) or Ubuntu (`homeserver-dev`, exclusively `https://192.168.1.55:4343`, never `0.0.0.0`; direct LAN). Members share sessions, memory, PR status, artifacts, and SSE. Runs bind to each author's live `@github/copilot-sdk` client, `COPILOT_HOME`, Git worktree, non-root Docker dev container (`c3-dev-*`), and live GitHub PR automation. PostgreSQL (`DATABASE_URL`, mandatory in production — zero in-memory DB fallback in `src/`) provides restart durability.

### Decisions

- **Retained production hardening:** No stand-ins or in-memory fallback in `src/`; inject test doubles from `test/helpers/`. Only Identity, Sessions and Memory import `pg`. Verify repository scope and Copilot entitlement independently; `/api/credentials` exposes their status and CSRF-protected revocation. Measure host CPU/RAM to set concurrency and queue excess work. Back up PostgreSQL, worktrees and deployment keys with SHA-256 checksums; restore must reconcile before writes. Startup/runtime isolation failures suspend admissions and writes with `503`, without host execution.
- **PostgreSQL (`A-01-DB-BOUNDARY`):** `DATABASE_URL` connects to Ubuntu rootless Docker `c3-postgres` (`--memory=1g`, `127.0.0.1:4332` only). Only `identity`, `sessions`, and `memory` import `pg` and migrate on startup.
- **Device Flow, admission & cookies (`C-04`, `C-01`, `INV-7`):** Default `ARCHON_AUTH_MODE=device` (`ARCHON_GITHUB_CLIENT_ID`, public OAuth app, `Ov23lir7EqEd0valI9UY` on `homeserver-dev`, no secret); `standin` is test-only. `POST /auth/device/start` calls `github.com/login/device/code` (`scope: "repo read:user"`), keeping `deviceCode` server-side; `/login` shows **Sign in with GitHub**, theme toggle, verification link (`target="_blank" rel="noopener noreferrer"`), user code, and polls `POST /auth/device/poll`. On grant, `identity` checks `GET /user` against `identity_members` (never auto-admitting), stores `githubToken`/`copilotToken` in `identity_credentials` (~8h expiry, no refresh), and sets a signed HTTP-only `SameSite=Lax` cookie (`Secure` under TLS). Unadmitted accounts see `"not admitted"` (no retained token) while logging their numeric ID for owner-only `POST /api/admin/members` (2..10 cap `INV-7`; seed via `ARCHON_ADMITTED_GITHUB_IDS`/`ARCHON_OWNER_GITHUB_ID`; no self-revoke; immediate HTTP/SSE block). `POST /logout` (CSRF) ends only that browser session.
- **Per-user `COPILOT_HOME`, live `CopilotClient` & authorship (`C-03`, `C-02`, `A-04`, `INV-1`, `INV-3`):**
  - Default `ARCHON_COPILOT_MODE` is `"live"` when `ARCHON_AUTH_MODE=device`; `"offline"` only when explicitly requested via `ARCHON_COPILOT_MODE=offline` in tests/CI.
  - Each admitted user gets an isolated Copilot home at `ARCHON_COPILOT_HOMES_DIR/<githubId>/` (default `<ARCHON_WORKTREES_DIR>/copilot-homes/<githubId>/`, `0700`).
  - `createLiveSdkClient` creates each user's `CopilotClient` with `useLoggedInUser: false`, explicit `gitHubToken`, and clean `env` setting `COPILOT_HOME` (and `HOME` or `configDirectory` on `SessionConfig`/`ResumeSessionConfig`) while stripping host `GH_TOKEN`/`GITHUB_TOKEN`/`COPILOT_GH_ACCOUNT_*` (`INV-3`).
  - Live SDK `401`/`403`/unauthorized/expired failures map to redacted `CopilotAuthError` naming Copilot and prompting re-sign-in, retiring only that user's client while other members' `CopilotClient`s keep working (`INV-3`).
  - Live `SessionConfig` wires `onUserInputRequest` → `onQuestion(question)` and awaits the author's answer (or transitions to `waiting`, releasing the slot and resuming the SDK session on answer, respecting Stop/`AbortSignal`).
  - Runs bind to `authorId` with independently revocable `copilotToken`/`githubToken`. Members read all sessions/SSE/artifacts; one turn holder per session (`POST /sessions/:id/turn/claim`); only turn holder prompts (`403`); only `authorId` Stops/Resumes/Answers (`403`).
- **UI v1.0, Home & lifecycle (`C-01`, `ui-v1.0.md` §2–6, `INV-4`, `A-05`):** Collapsible left sidebar with mobile toggle and bottom avatar menu (login, Theme System/Light/Dark, CSRF **Sign out**). Home `GET /` **New session** includes optional `repository`; rows show title, creator, participant avatars, run state, last activity, and PR marks, with URL-backed sort (`updated`/`created`/`title`, `asc`/`desc`) and **Creator**/**Participant** filters + **Me**. Retain 7 states (`queued`, `running`, `waiting`, `stopped`, `blocked`, `finished`, `failed`), FIFO queue, idempotent `requestId` (`409`), 500-event log (`Last-Event-ID`/`session.snapshot`), `attemptId` fence, `AbortSignal` Stop, FIFO Resume, slot release while `waiting`, and restart recovery (requeue `running`, reconcile intents, restore `waiting`/`queued`, never restart `stopped`).
- **Redaction & Shared Memory (`C-07`, `C-05`, `A-07`, `INV-8`):** `C-07` scrubs GitHub tokens (`ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_`/`github_pat_`), Bearer/JWT/AWS/API/PEM secrets, credentialed DB URLs, and `token=`/`secret=`/`api_key=` to `[REDACTED]` before storage, output, logs, or display (`RedactionError` for storage/logs; `[CONTENT WITHHELD: REDACTION FAILED]` for display, no override; artifacts unredacted). `C-05` owns shared `memory_entries` (`INV-1`, no run control): `search` (PG FTS + substring), `query` (filters before `limit`), `read`, `write` (idempotent `(sourceRunId, requestId)`).
- **Worktrees, Dev Containers & Live Tool Boundary (`C-02`, `C-03`, `C-06`, `A-08`, `INV-6`):**
  - Runs persist `worktreePath` (`<ARCHON_WORKTREES_DIR>/<runId>/`). For `repository`, `sessions/worktree.ts` clones/fetches `https://github.com/<owner>/<repo>.git` via ephemeral command-scoped author `githubToken` env vars (`http.extraheader`/`GIT_CONFIG_*`; never in `.git/config`, URLs, logs, or host `gh`).
  - Live `SessionConfig`/`ResumeSessionConfig` registers all 15 bounded `agent-tools` (`sessions.*`, `memory.*`, `workspace.{readFile,writeFile,writeArtifact,runCommand}`, `github.*`), sets `workingDirectory: run.worktreePath`, restricts `availableTools` to those 15 bounded custom tools plus `ask_user` as the sole allowed built-in tool (for `onUserInputRequest`), and wires `onPermissionRequest` approving only registered custom tools (and `ask_user`) while denying all built-in host shell/FS tools so builds/tests cannot bypass `c3-dev-*` (`INV-6`).
  - `workspace.{readFile,writeFile}` enforce worktree containment across container removal/Stop/Resume/restarts. `workspace.writeArtifact(relativePath, content)` writes strictly inside `<authorCopilotHome>/session-state/<sdkSessionId>/files/`, `attemptId`-fenced, rejecting traversal/symlinks so live runs create artifacts visible immediately in **Files**.
  - `workspace.runCommand` runs solely in disposable non-root containers (`c3-dev-<runId>-<seq>`, fixed digest-pinned Node 24 Bookworm `ARCHON_DEVCONTAINER_IMAGE` with Git/build utilities, ignoring repo configs/model args): non-root UID, `--network=none`, `--memory=512m`, `--cpus=1`, `--pids-limit=128`, bounded timeout, single rw mount `worktreePath:/workspace`, always `docker rm -f`. Trusted host preparation derives the actual mapped UID and grants scoped/default POSIX ACLs inside the selected worktree, behind its private mode-0700 parent; it never executes an agent command on the host. Missing ACL/mapping support blocks without a root/world-writable fallback. GitHub operations use author-bound tools, not network/credentials/gh in the container. Startup failure → `DevContainerStartupError` → `blocked` (zero host fallback); output `C-07` redacted. `sessions.write` appends attributed `agent_note` (`C-07` redacted, `attemptId`-fenced, idempotent).
- **Live GitHub PR lifecycle (`C-08`, `C-02`, `C-06`, `A-09`, `INV-4`, `INV-5`):** `C-08` defaults to `ARCHON_GITHUB_MODE=live` (test-only `standin`). Only `agent-tools` calls writes with author `githubToken` (`INV-3`); only `sessions` calls observations. `pushBranch` commits as author, rebases onto moved `origin/main`, pushes `HEAD:refs/heads/<branch>`, returns `headSha`. `openPullRequest` persists intent in `sessions_pull_requests` first and embeds `<!-- archon-intent:<intentId> -->`. `findPullRequestByIntent` matches `intentId` (blocking on ambiguity). `getPullRequestStatus` checks current `head.sha` check-runs/statuses + latest reviews across CI+review (`dunalduck0/archon-lite-arena`) and no-CI/no-review (`dunalduck2/archon-lite-arena-bob`) repos. `mergePullRequest` rechecks `headSha`/checks/reviews, squash-merges (`{ sha: expectedHeadSha, merge_method: "squash" }`), maps `409`/`405` → `GitHubConflictError`, checks remote `merged` on uncertain errors, and maps `401`/`403` → redacted `GitHubAuthError`. Post-PR runs enter `waiting` (releasing slot) while polling; CI failures/change requests auto-resume up to **3 shared repairs** (`repair_attempts` in PG); **4th** (`>= 3`) → **`blocked`**.
- **PR drop-down, Files tree & safe viewer (`C-01`, `C-02`, `A-09`, `ui-v1.0.md` §6–8):** Header **PRs (n)** (hidden at 0) shows worst-state dot, `owner/repo#number`, title, state, CI status, author, and **Open** link (`target="_blank" rel="noopener noreferrer"`), live via SSE `pr.updated`. Collapsible **Files** resolves each run's SDK artifacts inside its author's Copilot home (`<ARCHON_COPILOT_HOMES_DIR>/<authorGithubId>/session-state/<sdkSessionId>/files/`, falling back to `ARCHON_ARTIFACTS_DIR/<sdkSessionId>/files/` only when explicitly set in tests; `ui-v1.0.md` §6) with collision renaming (`report.md`, `report-2.md`) and hover metadata; binaries appear unlinked (`404`). `GET /sessions/<id>/files/<path>` opens in a new tab, checks admission, serves valid artifacts unredacted, rejects `..`/`%2e%2e`/NUL/escapes (`404`): `.md` Preview (`A-03`)/Code; `.html`/`.htm` Preview (`<iframe sandbox="allow-popups allow-popups-to-escape-sandbox">`, CSP `default-src 'none'; style-src 'unsafe-inline'; img-src data:;`, links `target="_blank" rel="noopener noreferrer"`)/Code; code escaped; images `<img src="...?raw=1">` (`Content-Security-Policy: default-src 'none'; sandbox`, `X-Content-Type-Options: nosniff`).
- **HTTPS & live verification (`homeserver-dev`, `design-v1.0.md` §5–6):** `node:https` enables via `ARCHON_TLS_CERT`/`ARCHON_TLS_KEY` (`Secure` cookies automatic; fail-fast). Live target on `homeserver-dev` (`https://192.168.1.55:4343`, `c3-postgres` on `127.0.0.1:4332`, `ARCHON_AUTH_MODE=device`, `ARCHON_GITHUB_CLIENT_ID=Ov23lir7EqEd0valI9UY`, `ARCHON_GITHUB_MODE=live`, `ARCHON_COPILOT_MODE=live`, `ARCHON_DEVCONTAINER_RUNNER=docker`) proves all 9 §6 scenarios and `ui-v1.0.md` live with real Alice (`@dunalduck0`) and Bob (`@dunalduck2`). Offline tests/CI/Windows E2E use `standin` auth/GitHub, `ARCHON_COPILOT_MODE=offline`, and `DevContainerRunner` stand-in. [edge-ssh-probe.md](edge-ssh-probe.md) **demonstrated** Windows headless Edge and noninteractive Ubuntu SSH; live Device Flow, live GitHub PRs, live Copilot SDK execution, Ubuntu LAN HTTPS/Docker E2E, and a CA cert + domain remain **assumed** until verified.

### Assumptions and boundaries

- **Trust boundary:** Admitted GitHub accounts on loopback or private LAN (`https://192.168.1.55:4343`); wildcard binds rejected; `c3-postgres` on `127.0.0.1:4332` only; per-user `COPILOT_HOME` (`0700`) and dev containers (non-root, `--network=none`, `/workspace` only) isolate execution. Markdown, model output, notes, memory, repo files/configs, PR comments, CI logs, HTML artifacts, and command output are untrusted.
- **Durability & offline tests:** PostgreSQL, `ARCHON_WORKTREES_DIR`, and `ARCHON_COPILOT_HOMES_DIR` provide single-host restart durability (not HA). Unit, CI, and Windows E2E tests run offline via stand-ins.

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
| C-01 | web | `src/web/` | `src/index.ts` | `createWebServer({ identity, sessions, host, port, tls? })`; rejects `0.0.0.0`/`::`; `node:https` + `Secure` cookies; admission checks (`401`/`403`; `"not admitted"`). Sidebar, mobile toggle, avatar menu. Routes: `/login`, `/auth/device/{start,poll}`, test-only `standin`, `POST /api/admin/members`, `POST /logout` (CSRF), `GET /` (New session + `repository`, sort/filter, PR marks), `POST /sessions`, `GET /sessions/:id` (**PRs (n)**, **Files**, `agent_note`, `blocked`), `GET /sessions/:id/files/*` (`A-09`), `/turn/claim`, `/prompts`, `/runs/:runId/{stop,resume,answer}`, `/events`, `/assets/*`. Maps errors to `400`/`401`/`403`/`404`/`409`/safe `500`. |
| C-02 | sessions | `src/sessions/` | `web`, `agent-tools`, `src/index.ts` | Owns `sessions_*` PG tables (in-memory fallback); `worktree.ts` clones/fetches `repository` via ephemeral author `githubToken`. Sessions, turns, 7-state runs, FIFO queue, `attemptId` fence (`A-05`), 500-event log, recovery, PR intents/polling/3-attempt cap, merged artifacts from `<ARCHON_COPILOT_HOMES_DIR>/<authorGithubId>/session-state/<sdkSessionId>/files/` (test-only `ARCHON_ARTIFACTS_DIR` fallback). Ops: `createSession`, `listSessions`, `getSession`, `searchSessions`, `querySessions`, `readSessionSlice`, `appendAgentNote`, `assertActiveAttempt`, `recordPrIntent`, `updatePrIntent`, `listSessionPullRequests`, `listSessionArtifacts`, `resolveSessionArtifact`, `claimTurn`, `submitPrompt`, `stopRun`, `resumeRun`, `answerRun`, `subscribe`, `migrate`, `recover`, `dispose`. |
| C-03 | copilot-adapter | `src/copilot-adapter/` | `sessions`, `src/index.ts` | `@github/copilot-sdk` boundary; default `"live"` under `device` (`"offline"` explicit for tests/CI). Per-user `CopilotClient` (`useLoggedInUser: false`, explicit `gitHubToken`, `0700` `COPILOT_HOME`, stripped host tokens), `workingDirectory: run.worktreePath`, 15 tools in `availableTools`, `onPermissionRequest` denying built-in host shell/FS tools (`INV-6`), `onUserInputRequest` → `onQuestion` + `AbortSignal`. `401`/`403`/unauthorized/expired → redacted `CopilotAuthError`, retiring only that user's client. Ops: `runPrompt`, `retireUserClient`, `dispose`. |
| C-04 | identity | `src/identity/` | `web`, `sessions`, `src/index.ts` | Owns `identity_*` PG tables (in-memory fallback). Default `device` (`startDeviceFlow`, `pollDeviceFlow`, server-side `deviceCode`, `GET /user`, ~8h expiry); test-only `standin`. Cap (2..10), `isAdmitted`, `listMembers`, owner-only `admitMember`/`setAdmissionCap`/`revokeAdmission`, signed cookies + CSRF, revocable `copilotToken`/`githubToken`. Logs numeric ID on unadmitted attempts without retaining tokens. Errors: `NotAdmittedError`, `AdmissionLimitError`, `UnauthorizedError`, `CsrfError`, `MissingCredentialError`. |
| C-05 | memory | `src/memory/` | `agent-tools`, `src/index.ts` | Owns `memory_entries` PG table (in-memory fallback). Shared (`INV-1`), no run control, `C-07` redacted. Ops: `search`, `query` (filters before `limit`), `read`, `write` (idempotent `(sourceRunId, requestId)`), `migrate`, `dispose`. Errors: `MemoryNotFoundError`, `DuplicateMemoryRequestConflictError`, `InvalidMemoryInputError`, `RedactionError`. |
| C-06 | agent-tools | `src/agent-tools/` | `src/index.ts` | 15 bounded tools (`sessions.*`, `memory.*`, `workspace.{readFile,writeFile,writeArtifact,runCommand}`, `github.*`) wired acyclically by `src/index.ts`. Immutable `sessions` context; worktree/artifact containment, filters-before-limits, idempotency, `C-07` redaction, PR intent before open, author writes (`INV-3`), SHA-pinned merge, `DevContainerRunner` (`A-08`). Errors: `AgentToolInputError`, `AgentToolScopeError`, `DevContainerStartupError`, `RedactionError`. |
| C-07 | redaction | `src/redaction/` | `web`, `sessions`, `copilot-adapter`, `memory`, `agent-tools`, `github`, `src/index.ts` | Zero-dependency leaf scrubbing secrets to `[REDACTED]`. `redactText`/`redactForStorage`/`redactForLog` throw `RedactionError`; `redactForDisplay` returns `[CONTENT WITHHELD: REDACTION FAILED]` (no override). |
| C-08 | github | `src/github/` | `agent-tools`, `sessions`, `src/index.ts` | Live (`ARCHON_GITHUB_MODE=live`) and test-only `standin` (`github_*`). Writes (`agent-tools`, author `githubToken`): `pushBranch`, `openPullRequest`, `mergePullRequest` (squash, `expectedHeadSha`, remote-state check). Observations (`sessions`): `getPullRequestStatus` (current `head.sha` checks + reviews), `findPullRequestByIntent` (blocks on ambiguity), `listSessionPullRequests`. Errors: `GitHubAuthError`, `GitHubConflictError`, `GitHubNotFoundError`, `GitHubAdapterError`. |

### Why these boundaries

Web owns presentation, Identity authentication, Sessions execution and recovery,
and Memory shared knowledge. Tools enforce execution scope; SDK and GitHub
adapters isolate external protocols. Redaction remains a dependency-free leaf.

## End-to-end flows

### 1. Device Flow sign-in, admission, HTTPS, and CSRF sign-out

Unauthenticated browsers use Device Flow; protected APIs/SSE/viewer deny access.
GitHub verifies identity before admission. Rejected accounts retain no tokens.
Admitted browsers receive signed, HTTP-only, Secure cookies. Requests and streams
recheck membership; CSRF-protected sign-out ends only that browser session.

### 2. Shared Home, turn ownership, and per-user client isolation

Alice creates and prompts a session; Bob can read, claim the turn and queue work.
He cannot control Alice's accepted run. SSE replays committed events or snapshots.
Service-specific authorization failure affects only the original author and
never substitutes another member's credentials or host login.

### 3. Live tools, questions, memory, worktrees, and dev containers

Create/resume registers the same bounded tools and question callback, denying
built-in host shell/filesystem access. Queries filter before limits; writes are
redacted, idempotent and attempt-fenced. Author-authenticated Git provisions the
worktree. Builds use only the isolated non-root container; failure blocks and
cleanup removes the container without discarding edits.
Select the requested executable explicitly as the Docker entrypoint and pass
each command argument literally; image entrypoints must not reinterpret flags.
At the agent tool boundary, omitted or empty `args` means a shell command line:
invoke the container's `sh` with `["-c", command]`. Nonempty `args` means a
direct executable with literal argv (including `node --test` flags). Shell
interpretation never occurs on the host; both modes retain identical isolation.

### 4. Live PR lifecycle, reconciliation, repair budget, and SHA-pinned merge

Record every GitHub write's intent and outcome under the active attempt.
Publish PR updates while releasing capacity during waits. CI and review repairs
share three durable attempts; a fourth blocks. Questions need no commit.
Recheck the current head, checks, reviews and unresolved threads before
SHA-pinned squash merge. Reconcile uncertain effects before retrying; ambiguity blocks.
Before a repair push, fetch the published run branch and verify it remains an
ancestor of local HEAD. Only unpublished commits may be normalized or rebased.
If main moves after publication, merge it into the run branch without replacing
published ancestors. Conflicts/divergence stop safely rather than force-pushing.

### 5. Artifacts tree and safe new-tab file viewer

Merge author-confined SDK artifacts with stable collision names and hover
metadata. Refresh Files during execution. Admission-protected new-tab viewers
serve valid artifacts unredacted, reject traversal/escapes/binaries, escape code
and sandbox HTML; image responses receive restrictive CSP and nosniff.

### 6. Redaction, Stop/Resume, PostgreSQL recovery, and theme sync

Redact conversations, memory, output, blockers and logs before commit or display.
Only the author answers, stops or resumes. Recovery retains progress, authorship,
queues, questions, worktrees and repair history; stopped runs stay stopped.
Old callbacks cannot commit. Theme synchronization avoids FOUC.

### 7. Quota-safe GitHub observation

Live polling shares one observation slot per author every 20 seconds, staggered
at startup; retained nonterminal PRs still refresh after runs end. Backlogs
increase individual refresh latency. When a session has an active SSE listener,
two of each four author slots rotate through all of its PRs, not just the PR
currently controlling a waiting run. One slot advances waiting work and one
refreshes the oldest background observation; empty groups yield their slots.
C-08 honors Retry-After, Remaining and
Reset, reserves low quota for writes, and keeps throttled runs waiting without
consuming repairs or asking for sign-in. Token/URL-scoped ETags refund 304s.
A conservative rolling 900-cost author budget includes reads/writes and
GraphQL-reported cost; token rotation cannot bypass it. This ledger resets with
the process, not durably. Redacted request telemetry records caller, endpoint,
status and quota headers. Shared-bucket Used deltas are not exclusive attribution.

### 8. Isolated, reproducible scenario repository

Future proofs use `dunalduck0/archon-lite-arena-c3`, owned by Alice with Bob's
write invitation accepted using his stored grant. Dependency-free Node 24
scenario folders avoid branch-name assumptions. Required `c3-node-tests`
(the existing deployed CI context), stale-review
dismissal, conversation resolution and one approval protect main. A trusted
default-branch reviewer observes successful current-head CI without executing
PR code, requests `reviews/<number>.md`, then approves that head when present.
Setup commands and fixture-to-§6 mapping remain reproducible. Operator setup
is not product authorship proof. Preserve historical URLs; configure future
producers explicitly; Bob defaults to the same isolated repository rather than
the retired shared Bob fixture. The dedicated client ID stays configurable;
batch fresh Alice/Bob sign-ins only when ready. Apply fixture upgrades through
protected operator PRs without replacing existing managed or scenario files.
Do not redeploy during an independent retest.

## Architecture invariants

- **A-01 — Component dependency direction.** Acyclic graph (`web` → `identity`/`sessions`/`redaction`, `sessions` → `identity`/`copilot-adapter`/`github`/`redaction`, `memory` → `redaction`, `agent-tools` → `sessions`/`memory`/`github`/`redaction`, `copilot-adapter` → `redaction`, `github` → `redaction`); `src/index.ts` wires `agent-tools` acyclically; under `A-01-DB-BOUNDARY`, only `identity`, `sessions`, `memory`, and `github` import `pg`. *Static import test.*
- **A-02 — No Archon or Azure dependencies.** No Archon or Azure imports, packages, or runtime dependencies (`INV-2`). *Static check.*
- **A-03 — Safe Markdown rendering.** Escapes raw HTML; allows only `http`, `https`, and `mailto` links. *Unit & E2E tests.*
- **A-04 — Explicit SDK credential & `COPILOT_HOME` isolation.** Default `ARCHON_COPILOT_MODE=live` under `device`; live clients set `useLoggedInUser: false`, explicit per-user `gitHubToken`, `0700` `ARCHON_COPILOT_HOMES_DIR/<githubId>/`, and clean `env` stripping `GH_TOKEN`/`GITHUB_TOKEN`/`COPILOT_GH_ACCOUNT_*`; `CopilotAuthError` retires only that user's client; tests/CI use explicit `ARCHON_COPILOT_MODE=offline`. *Unit, live & static check.*
- **A-05 — Durable recovery & stale-callback fence.** With `DATABASE_URL`, credentials, sessions, turns, queues, questions, authorship, `worktreePath`, `sessions_pull_requests`, notes, memory, and run states survive restarts; stopped runs stay stopped; stale `attemptId` writes never commit (`INV-4`). *Unit, PG & E2E tests.*
- **A-06 — Admission, authorship, & turn boundaries.** Outsiders blocked across pages, APIs, viewer, and SSE without retaining tokens; cap 2..10 (`INV-7`); `deviceCode` server-side; SDK clients and GitHub/Git ops bind to `authorId` with zero host/`gh` fallback (`INV-3`); turn holder prompts, submitter Stops/Resumes/Answers (`INV-1`); CSRF `POST /logout`; `Secure` cookie under TLS. *Unit, integration & E2E tests.*
- **A-07 — Fail-closed redaction & bounded tools.** Secrets redact before PG storage, logs, output, and display with fail-closed withholding (`INV-8`); tools bind `sessions` context, enforce containment, filter before limits, deduplicate retries, and never expose raw SQL, credentials, or run-state mutation. *Unit, PG & E2E tests.*
- **A-08 — Dev container isolation & fail-closed execution.** Live SDK `availableTools` + `onPermissionRequest` deny built-in host shell/FS tools; builds/tests run only in disposable non-root `c3-dev-*` containers (fixed `ARCHON_DEVCONTAINER_IMAGE`, `--network=none`, `--memory=512m`, `--cpus=1`, `--pids-limit=128`, bounded timeout, only `worktreePath:/workspace`, no Docker sockets/credentials/other worktrees); always removed; startup failure → `blocked`; repo configs rejected (`INV-6`). *Unit & Ubuntu Docker E2E tests.*
- **A-09 — PR safety & artifact viewer isolation.** PR writes persist intent first, embed `<!-- archon-intent:<intentId> -->`, reconcile on restart (`INV-4`, blocking on ambiguity), check CI strictly for current `head.sha`, cap shared auto-repairs at 3 (`4th` → `blocked`), and pin squash merges to `expectedHeadSha` with remote-state checks (`INV-5`); artifact writes/viewer confine to `<authorCopilotHome>/session-state/<sdkSessionId>/files/` (test-only `ARCHON_ARTIFACTS_DIR` fallback), reject traversal/symlinks/binaries (`404`), and sandbox HTML (`sandbox="allow-popups allow-popups-to-escape-sandbox"`, strict CSP). *Unit, PG & E2E tests.*

## Open questions and risks

- **Outstanding live proofs:** Unit/CI tests use `standin` auth/GitHub and `ARCHON_COPILOT_MODE=offline`; live `homeserver-dev` verification of all 9 §6 scenarios and `ui-v1.0.md` with real Alice (`@dunalduck0`) and Bob (`@dunalduck2`), plus a CA cert + domain, remain unproven until run.
- **Provider token expiry (risk):** Expiry follows provider metadata, not an invented eight-hour deadline. Where supplied, encrypted refresh credentials renew the same author's token; rejected or unavailable renewal requires that author to sign in again. Classic OAuth grants may have no expiry. A `401`/`403` never permits another author's or host credentials.
- **Containers, split-chunk secrets, and SSE revocation (risks):** `SIGKILL` before `docker rm -f` is mitigated by startup/teardown `c3-dev-*` cleanup; streaming redactors prevent split-delta leakage; SSE rechecks admission per event and tick.




