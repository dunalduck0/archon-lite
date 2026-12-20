# Archon-Lite v0.3 design

## Scope and assumptions

Admitted engineers sign in with GitHub and open **Sessions** in Microsoft Edge against the single Node.js 24+ TypeScript server on Windows (`127.0.0.1:4301`) or Ubuntu (`homeserver-dev`, exclusively on `192.168.1.55:4302` within `4300–4399`, never `0.0.0.0`; reached directly over LAN because SSH port forwarding is disabled). Admitted members share all sessions and live Server-Sent Events (SSE) streams, sort and filter the Home page, claim the turn to submit idempotent prompts, answer waiting questions, and stop or resume their own runs. Each run stays bound to its original author's isolated Copilot SDK client. PostgreSQL (`DATABASE_URL`) replaces disk persistence across restarts; omitting `DATABASE_URL` uses in-memory storage for offline tests.

### Decisions

- **Incremental v0.3 slice toward v1.0 targets:** Evolve v0.2 in place toward the read-only targets ([v1.0 design](../target/design-v1.0.md), [v1.0 UI](../target/ui-v1.0.md)) by adding PostgreSQL, `identity` (`C-04`), multi-user admission (`INV-7`), per-user Copilot SDK isolation and authorship (`INV-3`), shared-workspace turn ownership (`INV-1`), and Home page sorting/filtering (`ui-v1.0.md` §5). **Deferred:** shared memory, redaction pipeline (`INV-8`), and agent tools (v0.4); dev container isolation (v0.5); PR lifecycle, repair budget, artifacts file tree, and HTTPS (v0.6/v1.0).
- **Single Node.js 24+ TypeScript server:** Keep `web`, `identity`, `sessions`, and `copilot-adapter` in one process (`C-01`..`C-04`, strict one-way imports `A-01`). Retain server-rendered HTML, lightweight CSS/JS, real `<a href="/sessions/:id">` links, collapsible sidebar, no-FOUC System/Light/Dark theme switcher synced across tabs, optional blank-title default, safe Markdown (`A-03`), and wildcard-bind rejection (`0.0.0.0`/`::`).
- **PostgreSQL replaces disk persistence:** Configure via `DATABASE_URL`. On Ubuntu (`homeserver-dev`), open-source PostgreSQL runs in rootless Docker (container `c3-postgres`, `--memory=1g`, bound privately to `127.0.0.1:4332`, never exposed to LAN). `identity` and `sessions` each own their own tables (`identity_*`, `sessions_*`) and run startup migrations; no other component queries PostgreSQL. Omitting `DATABASE_URL` uses in-memory storage for offline unit/CI tests. Disk persistence (`ARCHON_DATA_DIR`) is retired.
- **GitHub OAuth, admission cap, and browser sessions (`C-04`, `INV-7`):** `identity` (`src/identity/`) admits members explicitly by verified GitHub account ID (`githubId`, `login`, `avatarUrl`) — accounts are never auto-admitted on sign-in. The roster is seeded by operator configuration (`ARCHON_ADMITTED_GITHUB_IDS`, with the workspace owner designated by `ARCHON_OWNER_GITHUB_ID` or the first seeded owner) or managed via `admitMember`. Only the workspace owner may admit members, expand the workspace cap (`setAdmissionCap`, from initial 2 up to the hard max of 10), or revoke another member's admission (`revokeAdmission`, cannot revoke self; revoking immediately blocks all HTTP/SSE access while leaving already-accepted runs untouched per v1.0 §8). Admissions enforce the cap race-safely (PostgreSQL transaction/lock and in-memory atomic check). `/login` shows a single **Sign in with GitHub** button and theme switcher. Unadmitted accounts see only `"not admitted"` and receive `401`/`403` on all pages, APIs, and SSE streams (including admission checks while streaming updates). Browser sessions use a signed HTTP-only cookie (`SameSite=Lax`). The sidebar footer avatar menu shows GitHub login, Theme, and a **CSRF-protected Sign out** form (`POST /logout` with CSRF token); signing out ends only that browser session while running/queued tasks continue.
- **OAuth stand-in for offline/Ubuntu verification:** `ARCHON_AUTH_MODE=standin` enables a deterministic GitHub OAuth stand-in for offline tests and Ubuntu verification without external calls. Live sign-in against an operator GitHub OAuth app is recorded as an outstanding live proof.
- **Per-user credentials and SDK isolation (`INV-3`):** `identity` stores distinct, independently revocable `copilotToken` and `githubToken` grants per user. Every task/run is bound to its original `authorId`. `sessions` resolves the original author's credentials via `identity` (never the turn holder's) and executes through a separate `copilot-adapter` client per user (`useLoggedInUser: false`). When credentials change or are revoked, the user's old client is retired before new work. Missing/revoked Copilot credentials fail only that user's runs with redacted `Copilot authorization failed` (no host fallback), while other users' clients keep working.
- **Shared workspace and turn ownership (`INV-1`):** Every admitted member reads every session and subscribes to SSE updates. Each session has at most one **turn holder** (initially the creator). Any admitted member can click **Claim turn** (`POST /sessions/:id/turn/claim`). Only the turn holder may submit prompts (`403` otherwise). Claiming the turn does not transfer run control: only a run's original submitter (`authorId`) can Stop, Resume, or Answer it (`403` otherwise).
- **Home page rows, sorting, and filtering (`ui-v1.0.md` §5):** `GET /` shows **New session** above rows displaying title, creator, participants' avatars/badges, run state, and last activity. Sort by `updated` (default), `created`, or `title` (`asc`/`desc`). Filter by **Creator** and **Participant** (one member each, with a **Me** shortcut; filters combine; participant = any member who created or submitted at least one task in the session). Sort and filters live in URL query params (`creator`, `participant`, `sort`, `dir`).
- **Durable run lifecycle, replay, and recovery (`INV-4`, `A-05`):** Retain the 7 run states (`queued`, `running`, `waiting`, `stopped`, `blocked`, `finished`, `failed`), per-session FIFO queue, idempotent `requestId` (`200`/`201` on identical retry, `409 DuplicateRequestConflictError` on mismatch), 500-event monotonic log (`id: <seq>`), `Last-Event-ID` replay with `session.snapshot` fallback, `attemptId` stale-callback fencing, `AbortSignal` cancellation on Stop (`running`/`waiting`/`blocked`), Resume (`stopped` → `queued` without jumping FIFO), Waiting/Answer capacity release, typed transition/input errors (`409 InvalidRunTransitionError`, `400` blank answer, `404 RunNotFoundError`), and startup recovery (migrating PostgreSQL, restoring `waiting` questions and `queued` order, requeuing previously `running` runs under original `authorId`, never restarting `stopped` runs).
- **Browser verification evidence:** Playwright headless Microsoft Edge (`msedge.exe` with disposable profile) verifies Windows loopback (`127.0.0.1:4301`) and Ubuntu LAN (`http://192.168.1.55:4302`). Evidence: [edge-ssh-probe.md](edge-ssh-probe.md) **demonstrated** headless Edge with a disposable profile on Windows and noninteractive Ubuntu SSH checks; rootless Docker `c3-postgres`, PostgreSQL restart recovery, multi-user admission/turn flows, and live GitHub OAuth app sign-in are **still assumed** until verified in v0.3.

### Assumptions and boundaries

- **Trust boundary:** Admitted GitHub accounts on loopback (`127.0.0.1:4301`) or private LAN (`192.168.1.55:4302`); wildcard binds (`0.0.0.0`/`::`) are rejected. Unadmitted requests are denied everywhere (`401`/`403`). `c3-postgres` listens only on `127.0.0.1:4332`. Markdown/assistant output is untrusted (no raw HTML or script). HTTPS is deferred to v0.6/v1.0.
- **Durability and offline tests:** With `DATABASE_URL`, committed identity and session state survive single-host restarts in PostgreSQL (not high availability); in-memory mode is non-durable by design. Unit, integration, CI, and Playwright E2E tests run offline using `ARCHON_AUTH_MODE=standin` and the offline `copilot-adapter`.

## Component dependency diagram

```mermaid
flowchart TD
  web --> identity
  web --> sessions
  sessions --> identity
  sessions --> copilot-adapter
```

## Components and contracts

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | web | `src/web/` | Entrypoint (`src/index.ts`) | `createWebServer({ identity, sessions, host, port })`; rejects `0.0.0.0`/`::`. Verifies signed HTTP-only `SameSite=Lax` cookie and admission on all protected pages, APIs, and active SSE streams (`401`/`403`; `/login` shows only `"not admitted"` for unadmitted accounts). Routes: `GET /login`, OAuth callback / stand-in sign-in, `POST /logout` (CSRF-protected), `GET /` (`creator`, `participant`, `sort`, `dir`), `POST /sessions`, `GET /sessions/:id`, `POST /sessions/:id/turn/claim`, `POST /sessions/:id/prompts` (`requestId`), `POST /sessions/:id/runs/:runId/stop`, `/resume`, `/answer`, `GET /sessions/:id/events` (SSE `id: <seq>`, `Last-Event-ID`, `session.snapshot`, live admission checks), `/assets/*`. Renders sidebar avatar menu, safe Markdown (`A-03`), no-FOUC theme switcher. Maps errors to `400`, `401`, `403`, `404`, `409`, safe `500`. |
| C-02 | sessions | `src/sessions/` | `web`, entrypoint (`src/index.ts`) | Owns `sessions_*` PostgreSQL tables (migrated on startup when `DATABASE_URL` is set; in-memory fallback otherwise). Manages sessions, creator/participants, single turn holder (`claimTurn`), turns, 7-state runs bound to `authorId`, pending questions, idempotent `requestId`, 500-event log, FIFO queue, `attemptId` fence (`A-05`), and recovery. Resolves original `authorId` credentials from `identity` (never turn holder's) and runs via that user's `copilot-adapter` client. Enforces turn-holder-only `submitPrompt` and submitter-only `stopRun`/`resumeRun`/`answerRun`. Operations: `createSession`, `listSessions`, `getSession`, `claimTurn`, `submitPrompt`, `stopRun`, `resumeRun`, `answerRun`, `subscribe`, `recover`, `dispose`. Typed errors: `SessionNotFoundError`, `RunNotFoundError`, `InvalidPromptError`, `DuplicateRequestConflictError`, `InvalidRunTransitionError`, `TurnOwnershipError`, `RunOwnershipError`. Missing/revoked Copilot credentials yield `failed` run with redacted `Copilot authorization failed`. |
| C-03 | copilot-adapter | `src/copilot-adapter/` | `sessions`, entrypoint (`src/index.ts`) | Boundary around `@github/copilot-sdk` maintaining one isolated SDK client per user (`useLoggedInUser: false`, explicit per-user token, no host fallback). Exposes `runPrompt(input, callbacks)` (scoped by `userId` + credential, deltas, `AbortSignal`, stand-in `onQuestion`) and retirement (`retireUserClient(userId)`, `dispose`). Retires old client on credential change/revocation before new work. Offline stand-in supports streaming, hostile Markdown, mid-run failure, slow/cancellable runs, `waiting` trigger, and per-user revocation. Reports redacted typed errors (`CopilotAuthError`, etc.). |
| C-04 | identity | `src/identity/` | `web`, `sessions`, entrypoint (`src/index.ts`) | Owns `identity_*` PostgreSQL tables (migrated on startup when `DATABASE_URL` is set; in-memory fallback otherwise). Handles GitHub OAuth (live or `ARCHON_AUTH_MODE=standin`), roster (`githubId`, `login`, `avatarUrl`), race-safe admission cap (initial 2, owner-expandable hard max 10), admission checks (`isAdmitted`, `listMembers`), signed browser session cookies + CSRF tokens, and per-user credentials (`copilotToken`, `githubToken` — distinct, independently revocable, notifying on change/revocation). Typed errors: `NotAdmittedError`, `AdmissionLimitError`, `UnauthorizedError`, `CsrfError`, `MissingCredentialError`. |

### Why these boundaries

- **`web`** handles HTTP, cookies, CSRF, HTML/SSE framing, safe Markdown, and theme sync without accessing PostgreSQL or SDK clients.
- **`identity`** isolates OAuth, admission caps (`INV-7`), browser sessions, and per-user credentials behind `C-04` and `identity_*` tables.
- **`sessions`** owns shared sessions, turn ownership, run authorship, durable lifecycle, FIFO scheduling, `attemptId` fencing, and `sessions_*` tables.
- **`copilot-adapter`** alone imports `@github/copilot-sdk`, enforces `useLoggedInUser: false`, isolates clients per user, and supplies deterministic offline fixtures.

## End-to-end flows

### 1. Sign-in, admission enforcement, and CSRF-protected sign-out

1. Unauthenticated requests to protected pages redirect to `/login` (`401` on API/SSE). `/login` shows **Sign in with GitHub** and the theme switcher.
2. Completing GitHub OAuth (or `ARCHON_AUTH_MODE=standin`) verifies `githubId`, `login`, and `avatarUrl` in `identity`. Unadmitted accounts see only `"not admitted"`. New admissions enforce the workspace cap (initial 2, owner-expandable to 10) atomically via PostgreSQL transaction/lock or in-memory guard.
3. Admitted members receive a signed HTTP-only `SameSite=Lax` cookie and redirect to `/`. Every page, API route, and active SSE stream rechecks admission via `identity`, returning `401`/`403` and closing streams if revoked.
4. Clicking **Sign out** in the sidebar footer avatar menu submits `POST /logout` with a valid CSRF token, ending only that browser session while running and queued tasks continue.

### 2. Shared Home page, turn ownership, and authored run isolation

1. Alice opens `GET /?creator=<id>&participant=<id>&sort=updated&dir=desc`. `web` renders matching rows (title, creator, participant avatars/badges, run state, last activity) with **Me** shortcuts and URL-backed filters/sorting.
2. Alice creates a session (`POST /sessions`); `sessions` persists it in `sessions_*` with Alice as creator and initial turn holder (`303` to `/sessions/:id`).
3. Alice submits a prompt (`POST /sessions/:id/prompts`, optional `requestId`). `sessions` checks turn ownership and idempotency, commits the `queued` run bound to `authorId = Alice`, resolves Alice's `copilotToken` via `identity`, and executes on Alice's isolated `copilot-adapter` client.
4. Bob opens `/sessions/:id` and subscribes to `GET /sessions/:id/events` (`Last-Event-ID` replay or `session.snapshot`). Bob receives `403` if he submits before clicking **Claim turn** (`POST /sessions/:id/turn/claim`).
5. Once Bob claims the turn, his prompt queues in FIFO order with `authorId = Bob`. Bob still receives `403` if he tries to Stop, Resume, or Answer Alice's run.
6. If Alice's `copilotToken` is revoked or missing, `copilot-adapter` retires her client and fails only her run with redacted `Copilot authorization failed` (no host fallback), while Bob's client continues working.

### 3. Waiting, Stop, Resume, and PostgreSQL restart recovery

1. **Waiting/Answer:** A waiting run persists its question, releases capacity, and resumes when its `authorId` posts `POST /sessions/:id/runs/:runId/answer`.
2. **Stop/Resume:** Only `authorId` may Stop (`running`/`waiting`/`blocked`) or Resume (`stopped`). Stop invalidates `attemptId`, aborts via `AbortSignal`, drops late callbacks (`A-05`), persists `stopped`, and starts the next FIFO run. Resume re-queues without jumping ahead.
3. **Startup recovery (`DATABASE_URL`):** `identity` and `sessions` migrate `identity_*` and `sessions_*` in PostgreSQL (`c3-postgres` on `127.0.0.1:4332`). `sessions` restores turn holders, `waiting` questions, and `queued` runs; transitions previously `running` runs back to `queued` under original `authorId` with a fresh `attemptId`; and never restarts `stopped` runs.

### 4. Theme switching and offline verification

1. An inline `<head>` script applies `localStorage` theme (`system`/`light`/`dark`) before paint on `/login` and authenticated pages, syncing across tabs via `storage` and `matchMedia`.
2. Unit, integration, CI, and Playwright Edge E2E tests use `ARCHON_AUTH_MODE=standin` and the offline `copilot-adapter` (in-memory for unit/CI; `c3-postgres` on Ubuntu) with zero external network calls.

## Architecture invariants

- **A-01 — Component dependency direction.** Imports flow strictly `web` → `identity`, `web` → `sessions`, `sessions` → `identity`, `sessions` → `copilot-adapter` (wired by `src/index.ts`), with no reverse imports or cycles; only `identity` and `sessions` query PostgreSQL. *Checkable by static import test.*
- **A-02 — No Archon or Azure dependencies.** No Archon or Azure imports, packages, or runtime dependencies (`INV-2`). *Checkable by static `package.json` and source check.*
- **A-03 — Safe Markdown rendering.** Rendered Markdown escapes raw HTML (`<script>`, inline handlers, raw tags) and allows only `http`, `https`, and `mailto` links. *Checkable by unit and Playwright E2E tests.*
- **A-04 — Explicit SDK credential boundary.** Live SDK clients always set `useLoggedInUser: false` with explicit per-user tokens; tests and CI use the offline stand-in without external network calls. *Checkable by unit tests and static check on `src/copilot-adapter/`.*
- **A-05 — Durable run recovery and stale-callback fence.** With `DATABASE_URL`, committed sessions, turn ownership, queues, pending questions, authorship, and run states survive restarts in PostgreSQL; stopped runs never restart; stale `attemptId` callbacks never commit progress or trigger actions (`INV-4`). *Checkable by unit, PostgreSQL restart, and Playwright E2E tests.*
- **A-06 — Admission, authorship, and turn boundaries.** Unadmitted accounts are blocked on all pages, APIs, and active SSE streams; admission never exceeds the race-safe workspace cap (initial 2, owner-expandable max 10, `INV-7`); each user uses an isolated SDK client bound to original `authorId` with no host fallback (`INV-3`); only the turn holder submits prompts and only original submitter Stops, Resumes, or Answers a run (`INV-1`); `POST /logout` requires a valid CSRF token. *Checkable by unit, integration, and Playwright E2E tests.*

## Open questions and risks

- **Live GitHub OAuth app verification (outstanding proof):** Automated and Ubuntu E2E verification uses `ARCHON_AUTH_MODE=standin`; end-to-end sign-in against a real operator GitHub OAuth app remains to be proven when live credentials are configured.
- **Rootless Docker `c3-postgres` readiness on `homeserver-dev` (risk):** PostgreSQL must stay bound to `127.0.0.1:4332` (`--memory=1g`) and pass readiness checks before migrations run; port conflicts or an unready container will block Ubuntu deployment.
- **SSE revocation latency (risk):** Active SSE streams must check admission on every published event and periodic/request ticks so revoked members stop receiving updates promptly.


