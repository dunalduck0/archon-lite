# Archon-Lite design · v0.8

## Scope and assumptions

Alice follows her run's scratch PR through reviews, checks and merge; Bob sees the same status in their shared session. If GitHub creates or merges a PR but its response is lost, recovery reconciles instead of repeating it. v0.8 evolves v0.7's durable PR delivery; it adds explicit lifecycle tools/UI and bounded repair, not dev containers. Production GitHub operations stay in two scratch repositories; unit fakes are allowed only in tests, with real scratch proof for every requirement.

### Decisions

- User: v0.8 adds PR menu/status (reviews/checks/review requests), merge when configured gates pass, explicit run-bound tools/UI and safe recovery/repair (at most three). Preserve v0.7 contracts; no dev containers yet. Parent proxy approves; no interactive questions. No PR workflow edits, code, commits or publication PRs here. The [active plan](../exec-plans/active/plan.md) owns v0.8; the [saved v0.7 plan](../versions/plan-v0.7.md) preserves prior history.
- User: retain GitHub sign-in, admission/roster, shared workspace, FIFO turns and original author controls; only the submitter may Stop/Resume. Initial roster 2, maximum 10. The [target design](../target/design-v1.0.md) and [UI target](../target/ui-v1.0.md) are read-only references; v1 counts only when an independent reviewer confirms the entire target design/UI, not a partial milestone. Conformance rows come later. The [saved decisions](../versions/decisions.md) record arena boundaries.
- User: preserve standalone and real Windows/Ubuntu/PostgreSQL. Alice: `dunalduck0/archon-lite-arena` (public, PR to `main`, passing test, one review, up-to-date). Bob: `dunalduck2/archon-lite-arena-bob` (personal account, PR to `main`, no CI); never managed `meiyang_microsoft/archon-lite-arena-bob`. Scratch branches: `c5/...`. Parent alone writes the main arena branch; no agent publication PRs or commits. Alice reviewer command, operator only: `gh workflow run review -R dunalduck0/archon-lite-arena -f pr=<n> -f event=APPROVE|REQUEST_CHANGES|COMMENT -f body=...`. The agent must not invoke it or impersonate a reviewer. Credentials come only through GitHub OAuth **DEVICE**, shared app `Ov23lir7EqEd0valI9UY`; never Windows `COPILOT_GH_ACCOUNT` variables or copied tokens. Shared identity requires PostgreSQL; standalone preserves disk/operator controls. Shared SDK is real; explicit Fixture is tests only. [v0.4](../versions/design-v0.4.md), [v0.5](../versions/design-v0.5.md).
- User: v0.7 committed/pushed `1b589abe9cefc066102c654d9a59980347fedc84` on `arena/c5-mai`. The [v0.7 design](../versions/design-v0.7.md) and [history](../versions/plan-v0.7.md) preserve: Alice `dunalduck0`/Bob `dunalduck2` DEVICE grants; Bob SDK `LIVE`; Alice SDK opened scratch [PR #3](https://github.com/dunalduck0/archon-lite-arena/pull/3), SHA `d95a8b0abfcdd45d1154de1ee00b5a71e7d7b375`; protected HTTP for both, PostgreSQL reconciliation, offline Edge pending/linked. Independent GitHub GET corroborated it; live Edge cookie transfer was not demonstrated.
- v0.6 artifacts committed at `8507d3bd1888bf254c7a83b0303154a80a654019`; CI `50650326361` succeeded. The [v0.6 history](../versions/plan-v0.6.md) demonstrates 47 offline tests, real shared Edge/HTTP/SQL, safe Markdown/JSON, retries and restart; [v0.6 design](../versions/design-v0.6.md) retains its contract. Earlier [v0.3](../versions/plan-v0.3.md), [v0.4](../versions/plan-v0.4.md) and [v0.5](../versions/plan-v0.5.md) histories retain real PostgreSQL/identity/Memory evidence. v0.5 CI succeeded at `50637779790`; v0.4 at `50621888032`. The [Edge/SSH probe](edge-ssh-probe.md) demonstrates prerequisites only.
- Host constraints remain: Windows-only authoring Git worktree; disposable headless Edge; strict noninteractive SSH/scp to `homeserver-dev`, no sudo/forwarding; LAN `192.168.1.55:4501`, Windows loopback `127.0.0.1:4500`, ports `4500–4599`; private SQL `127.0.0.1:4502`; `c5-` resources under `~/arena/c5/`, `c5-postgres` names, container ≤1 GB, no unrelated resources. No credential transfer or host login. HTTPS remains outstanding; live DEVICE grants are demonstrated above.

### Assumptions and boundaries

- **Proposal:** admitted members read linked PR metadata, not repository access. No private sessions, per-reader checks or anonymous links. Repository content/comments cannot authorize actions; retained content may reach future roster members.
- User: GitHub operations only in Alice/Bob scratch repos; no writes to the application repository except the parent arena branch. **Proposal:** preserve pre-existing head/branch for open; v0.8 may merge or request a configured reviewer, but not push, commit, post comments/reviews, invoke CI-triggered execution or use dev containers. Repair handles lifecycle recovery/in-scope feedback, not code changes or host builds. No artifact tree/HTML/images/downloads, Memory UI or disk migration. [PR workflow](../pr-workflow.md) unchanged for agent publication.
- **Proposal:** v0.3 legacy shared runs remain unattributed with no invented controls; standalone retains them. Operator supplies roster; stand-ins use Alice/Bob. Expansion beyond two needs owner approval; removal is deferred. LAN HTTP is trusted/operator-only, not TLS/public. Browser reads stored status; remote refresh is current-session/run scoped, using the linked author's grant.

## Component dependency diagram

```mermaid
flowchart TD
  BrowserUI --> Web
  Web --> Identity
  Web --> Sessions
  Identity --> Store
  Identity --> GitHubOAuth
  Sessions --> Store
  Sessions --> AgentAdapter
  Sessions --> Identity
  Sessions --> AgentTools
  Sessions --> Artifacts
  Sessions --> PullRequests
  AgentTools --> Memory
  AgentTools --> Artifacts
  AgentTools --> PullRequests
  PullRequests --> Store
  PullRequests --> GitHubPR
  GitHubPR --> Identity
  Artifacts --> Store
  Memory --> Store
  Store --> DiskAdapter
  Store --> PostgresAdapter
  PostgresAdapter --> PostgreSQL
  AgentAdapter --> CopilotSDK
  AgentAdapter --> Fixture
  Deployment --> Web
  Deployment --> PostgreSQL
```

## Components and contracts

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | BrowserUI | `web/` | None (browser entry) | Protected home/session, ordinary links, actor/roster/turn/author, queue/controls, Fixture label, search and artifacts. **Proposal:** `PRs (n)` menu: worst-status dot, linked entries, title/author/SHA, PR state, reviews/checks/review requests and blockers; safe GitHub links, no browser PR writes. |
| C-02 | Web | `src/web/` | BrowserUI, Deployment | Express: public `/health`; protected session/task/claim/control/artifact routes. Protected `GET /api/sessions/:id/pull-requests` returns safe bounded metadata; no PR write endpoint. 400 invalid, 401 anonymous, 403 unadmitted/forbidden, 404 missing, 409 conflict, 503 unavailable. |
| C-03 | Sessions | `src/sessions/` | Web | Durable create/list/load, FIFO, author, Stop/Resume and runtime tool scope. Supplies original author/run/session to PR tools and admitted reads; reconciles outstanding operations without resuming stopped runs. **Proposal:** release waiting capacity without surrendering ownership. |
| C-04 | Store | `src/store/` | Sessions, Identity, Memory, Artifacts, PullRequests | `createStore`, init/recover, create/list/raw/change/close; identity/turn, Memory/note, artifacts and PR intent/association. **Proposal:** durable lifecycle/repair operations/attempts. Explicit disk/postgres; shared requires PostgreSQL, no fallback; atomic. |
| C-05 | AgentAdapter | `src/agent/` | Sessions | Start/cancel with original author; safe failures. Shared: distinct client/cache per author; explicit Fixture, never SDK impersonation. Credential change retires that author's client before new work. |
| C-06 | CopilotSDK | `@github/copilot-sdk` (external) | AgentAdapter | Real SDK when usable; per-user credentials, `useLoggedInUser: false`. Alice/Bob real SDK demonstrated in v0.7; standalone runtime without credentials remains separate. Stand-in tests client isolation/revocation. |
| C-07 | Fixture | `src/agent/fixture/` | AgentAdapter | Labeled deterministic progress/Stop/Resume and explicit tool handlers. **Proposal:** support PR tools in tests; it is not GitHub or SDK proof. |
| C-08 | Deployment | `scripts/`, `test/`, `package.json` | None (operator/test entry) | Windows/Ubuntu commands and owned PostgreSQL lifecycle; independent Edge/HTTP/SSH SQL nonce, readiness, restarts, rollback and cleanup. **Proposal:** unit fakes and live scratch PRs/shared PostgreSQL/Edge recovery; separate live and offline evidence. |
| C-09 | PostgresAdapter | `src/store/postgres/` | Store | Transactions, uniqueness, ordered events, admission/turn, idempotent schema and no disk mirror. Enforce per-run intent uniqueness/one link; serialize competing operations and lifecycle attempts. |
| C-10 | DiskAdapter | `src/store/` | Store | Atomic rename, per-session locks and standalone restart recovery. Same PR ledger/replay and v0.8 lifecycle boundaries; not shared identity. |
| C-11 | PostgreSQL | Ubuntu Docker `postgres:17-alpine` (external) | PostgresAdapter, Deployment (SSH observation/management) | PostgreSQL 17, private `127.0.0.1:4502`, ≤1 GB; owned `c5-postgres` names/persistent volume; no public bind, sudo or unrelated access. |
| C-12 | Identity | `src/identity/` | Web, Sessions, GitHubPR | Sign-in, admission, browser session, roster and per-author GitHub grants; stable GitHub ID; 401/403; no fallback. Store grants per verified author, not globally or in browser/session history; resolve only that author's grant for PR writes, never the turn holder's. Operator-only admission/expansion; synthetic Alice/Bob are test-only. |
| C-13 | GitHubOAuth | GitHub OAuth (external; injectable unit fake) | Identity | Shared-app GitHub OAuth **DEVICE** flow: verify account and issue/store its per-author grant; no browser/history/log tokens and no copied tokens or Windows `COPILOT_GH_ACCOUNT` variables. Shared public client ID `Ov23lir7EqEd0valI9UY`; preserve existing test injection but it is not live proof. |
| C-14 | Memory | `src/memory/` | AgentTools | Shared ID/text/author/source-run entries; search, author/date query (no search required), read/create/update. PostgreSQL only; durable idempotent writes; no PR data. |
| C-15 | AgentTools | `src/agent/tools/` | Sessions | Runtime binds actor/run/current session; search/query/read/write and artifacts. No impersonation, cross-session notes or raw SQL. Preserve `pr_open`/`pr_observe`; **proposal:** `pr_status`, `pr_review_request`, `pr_repair`, `pr_merge`; delegate to PullRequests. |
| C-16 | Artifacts | `src/artifacts/` | Sessions, AgentTools | `artifact_create {requestId,title,type,content}`, list/read; immutable server IDs, actor/run, title/type, bounded redacted Markdown/JSON, inert rendering and replay conflicts. PostgreSQL/disk; separate from Memory and PRs. |
| C-17 | PullRequests | `src/pull-requests/` | Sessions, AgentTools | Owns scope, PR state/reconciliation. Preserve `pr_open {requestId,repository,base,head,headSha,title,body?}` and `pr_observe {intentId}`; **proposal:** `pr_status {intentId}`, `pr_review_request {intentId,requestId}`, `pr_repair {intentId,requestId}`, `pr_merge {intentId,requestId,headSha}`. List default 20/max 100; status/observe never mutate GitHub. 400 invalid; 403 scope; 404 missing; 409 conflict; 503 unavailable. |
| C-18 | GitHubPR | `src/pull-requests/` (production adapter); tests-only fake in `test/` | PullRequests | Preserve `open`, `find`, `observe`; **proposal:** exact-SHA status (PR/reviews/checks/review requests/gates), configured reviewer request and merge. Original author's Identity grant and scratch allowlist only; test doubles only in tests. Missing grant/unavailable GitHub 503; unsafe target/branch 403. |

### Why these boundaries

- BrowserUI presents only; Web checks admission. Identity owns accounts/credentials; Sessions owns turns/authorship. Store hides persistence; only PostgresAdapter/Deployment access SQL. AgentAdapter hides SDK/Fixture; GitHubPR is independently injectable, not OAuth or SDK.
- **Proposal:** PullRequests alone owns reconciliation; AgentTools cannot override actor/run/session; GitHubPR cannot access Store. GitHubPR resolves only the author grant through Identity, never global credentials or another author. Artifacts/Memory remain independent. Production wires the real adapter; tests alone inject fakes.
- Per-run key `(sessionId,runId,operation=pr_open,requestId)`; server-generated IDs. Replay compares actor, `owner/name`, base/head ref, 40-hex `headSha`, title and optional body (absent differs from empty); mismatch 409. Shared open requires admitted original author/active generation; 403/409 otherwise. Observation requires admitted session readers; tools stay current-session. Stop/Resume preserves intent. **Proposal:** v0.8 adds operation keys `pr_review_request`, `pr_repair`, `pr_merge`; identical replays, changed fields 409; mutations require original run/author/active generation.
- Commit `pending` intent before the adapter call. `open` returns a linked PR or pending/blocked; `find` reconciles before retry. One exact match (repository, base/head, SHA, title/body) links; definitive absence allows retry; ambiguous/multiple matches, disagreement or unavailable lookup blocks at 409/503. Commit association before success. Store PR number/URL, repository, base/head, SHA, actor, run and timestamps. One intent links at most one PR; an existing association owned by another run is 409.
- Preserve explicit/bounded CI: `pending`, `passing`, `failing`, `unknown`; missing adapter/unavailable GitHub 503. Changed head shows `head_changed`/unknown; never reuse green. Bob has no CI: `unknown`, never green. **Proposal:** status reads PR state (`draft/open/merged/closed`), head, checks, review decisions, pending requests and merge gates. Required checks/reviews must be confirmed for the current SHA; unknown is not green. Bob's no-CI config is not Alice's. No background polling or automatic merge.
- **Proposal:** merge rechecks open PR, exact head, required checks/reviews, unresolved blocking threads and branch rules (Alice up-to-date); sends tested SHA. Unknown gates, changed head, failed checks or outstanding review block merge. Reconcile uncertain responses remotely; success requires GitHub confirmation of merged SHA.
- **Proposal:** redact metadata and errors; never expose remote payloads, credentials or raw errors. Links must be canonical `https://github.com/owner/repo/pull/<positive-number>`; no redirects or app-side URL fetching. No browser PR writes.
- Prior artifact contract: title 1–120, content 1–32,000; list default 20/max 100; server IDs; replay key session/run/operation/request compares actor/title/type/exact original content. Markdown/JSON redacted; raw HTML/scripts inert, links only `http`, `https`, `mailto`; JSON text. No automatic artifact/Memory writes. [v0.6 design](../versions/design-v0.6.md) retains details.

## End-to-end flows

### 1. Open and observe a linked PR

1. Alice's admitted active run calls `pr_open` with an exact SHA and request ID. Sessions supplies original actor/run/session; PullRequests validates the scratch allowlist, `main` base and `c5/...` head, then Store commits intent before the real GitHubPR adapter is called. GitHubPR obtains Alice's per-author DEVICE grant; never Bob's, a global token or a copied token.
2. GitHubPR returns a PR; PullRequests commits the link and exposes safe metadata. Bob sees linked PR, actor, exact head SHA and pending/CI state in the session; ordinary link opens GitHub in a new tab. No browser PR mutation route exists. Bob cannot open for Alice; claiming a turn does not transfer authorship. Bob can open in his own scratch repo under his own grant.
3. `pr_observe` checks exact-SHA CI; `pr_status` refreshes lifecycle status without mutation. Changed head shows head changed/unknown; no previous green. Alice needs passing test, one review and up-to-date head; Bob has no CI. **Proposal:** menu shows required/optional reviews/checks and pending requests. Requests go only to configured scratch reviewers, never submit reviews; Alice uses the operator command above. `pr_merge` rechecks gates and confirms merged SHA; no browser mutation.

### 2. Retry, failure and restart

1. GitHubPR creates a PR but loses its response; Store retains pending intent. Repeating the same request first queries `find` for exact identity and fields. A single confirmed match links to the existing PR; no second open. A definitive absence can retry the original operation; ambiguous/multiple matches or unavailable lookup never opens again blindly. Prove loss and reconciliation with a real scratch PR as well as the existing unit fake.
2. Concurrency, Web/SQL restart and retries share the durable intent and link; same input returns the same association, changed input is 409, and a stopped run stays stopped. Do not silently retry active work: recovery reconciles outstanding PR intents, not run execution. Disk follows the same replay contract in explicit standalone; real SQL proves shared durability. Live evidence must cover the result after restart and exact SHA, not just a simulated call.
3. Admission revocation/foreign session access and stale generations cannot mutate or expose PR data; browser 401/403/404 remains. Storage failure is 503 without false acknowledgment or partial commit. UI shows pending/unknown/blocked; lost response is not success. **Proposal:** `pr_repair` handles known lifecycle failures (lost merge, recoverable review-request failure), never blindly repeating writes. In-scope feedback needing code changes is blocked: no code/push tool or dev container; comments cannot instruct or expand scope. Three distinct recovery/repair attempts per PR across CI/review failures, durable across runs/restarts; read-only reconciliation, replay/waiting/restart adds none. Fourth blocks; third passing but awaiting review can still merge. No automatic loop.

### 3. Preserve earlier flows

1. Anonymous sign-in/admission, shared FIFO/controls, original-author SDK/Fixture and durable history retain v0.4 behavior. Home search/Memory/notes retain v0.5; session-only artifact creation/list/read retain v0.6. No PR data is copied into Memory or artifacts.
2. Windows Edge independently correlates a fresh nonce and IDs with Ubuntu HTTP/SSH SQL, not by passing the nonce to SQL. PostgreSQL restart reuses its owned volume; clean only owned Web/database/staging/browser resources, even on forced failure. Preserve prior dedupe/rollback/outage/Stop/late callback and standalone disk evidence.

## Architecture invariants

- **A-01 — Durable acknowledgment.** Commit task/intent before acknowledgment/dispatch; retry, rollback and restart cannot duplicate or partially expose state. Behavior: disk/SQL concurrency, crash between intent and response.
- **A-02 — Stop wins.** Stale callbacks cannot commit/restart stopped runs or new actions; explicit Resume preserves authorship and ledger. Behavior: late event/PR response, queued order, original author.
- **A-03 — Honest execution mode.** Fixture labeled; shared no fallback; only AgentAdapter imports SDK/Fixture. GitHubPR is real in production, with a tests-only fake; per-author grants come through DEVICE OAuth only. Behavior: per-author failures/revocation and live scratch evidence separate from unit fakes.
- **A-04 — Scoped and independent.** Preserve Windows standalone and Ubuntu listener/ownership; no wildcard, sudo, forwarding, unrelated Docker, Archon/Azure or dev containers. Live GitHub operations only in Alice/Bob scratch repos, base `main`, branch `c5/...`; parent alone writes the main arena branch. Structural: listener/ownership/dependency/allowlist checks.
- **A-05 — Real navigation.** Ordinary session/artifact links; reconnect replays without resubmission; linked PR opens safely in a new tab. Browser: new tab, refresh, sign-out and admission changes.
- **A-06 — Independent LAN correlation.** Edge nonce independently matches SQL/HTTP, session/run/actor/intent/PR IDs and exact SHA; disk is not SQL proof. Behavior: readiness and owned cleanup including forced failure.
- **A-07 — Store boundary.** Sessions imports only Store for persistence; Identity may call Store, not SQL. Disk/PostgreSQL implement common operations; PostgreSQL never falls back. Behavior: standalone plus shared SQL and 503 outage.
- **A-08 — Admission.** Verified admitted IDs only; protected pages/APIs/polls; transactional maximum 10, initially 2. Behavior: anonymous/unadmitted denial, racing admissions and polling revocation.
- **A-09 — Authorship and turns.** Only turn holder submits; only immutable run author controls in shared mode; distinct SDK clients/credentials. PR tools cannot impersonate or change the originating run. Behavior: handoff, forbidden control and restart.
- **A-10 — Tools and redaction.** Runtime scope authoritative; task/events/notes/Memory/artifacts/PR metadata redacted before storage/logs/display, including legacy reads; failure 503, never echo secrets. No raw SQL or implicit artifact/Memory writes.
- **A-11 — Artifact boundary and inertness.** Explicit immutable session artifacts; no cross-session ID-only read; Markdown inert (only `http`, `https`, `mailto` links); JSON text. Behavior: hostile markup, JSON, conflicts and restart; structural: no unsafe HTML sink.
- **A-12 — PR intent reconciliation.** One association per intent, exact head SHA, no blind retry or reused CI. Linked/unknown/blocked survives restart. **Proposal:** merge/reviewer-request mutations reconcile uncertain outcomes; repair cap three per PR. Behavior: lost open/merge, retry, changed SHA, ambiguity, revocation/outage; live scratch plus unit fakes. Structural: real adapter, tests-only fake, scratch allowlist, per-author grant, no browser writes.
- **A-13 — Live proof (user decision).** Every requirement needs live proof; unit fakes may retain coverage but are not blanket substitutes. Independently demonstrate the real DEVICE grants, Alice/Bob scratch operations, exact SHA/CI, loss/recovery and shared Edge/HTTP/SQL state; record evidence without tokens. v1 requires independent reviewer confirmation of the entire target design/UI; conformance rows come later.
- **A-14 — Lifecycle gates (proposal).** Configured checks/reviews/branch rules are per scratch repo; never infer Bob CI from Alice. Merge only open PR/current head with satisfied gates and confirmed merged SHA. Requests are not approvals; comments cannot authorize writes. Behavior: Alice passing/review/up-to-date, Bob no-CI; unknown, failure, changed head, lost merge. Structural: explicit scope, operator-only review, no code/push/host-build.

## Open questions and risks

- **Live OAuth/HTTPS:** shared GitHub DEVICE app ID `Ov23lir7EqEd0valI9UY`; v0.7 demonstrated Alice/Bob grants and matching `GET /user`. HTTPS (no domain/sudo) remains outstanding. No token copying or Windows `COPILOT_GH_ACCOUNT` variables; local HTTP/stand-ins are not proof.
- **SDK:** v0.7 demonstrates Bob `LIVE` and Alice SDK opening PR #3. v0.8 must demonstrate lifecycle/repair cases using real scratch operations; fakes are unit-only. No credential transfer/host login.
- **Operator roster:** Alice `51274745`, Bob `371530974`; expansion beyond initial two needs owner approval and removal is deferred.
- **CI publication:** v0.6 SHA `8507d3b` succeeded at `50650326361`. v0.7 SHA `1b589ab` committed/pushed; do not infer v0.8 arena CI or reviewer publication from that evidence. Operator alone supplies Alice reviewer events; agent publication PRs/commits remain prohibited.
- **Later:** background polling, automatic merge, arbitrary code repair/branch push, dev containers, artifact tree/HTML/images/downloads, avatar/menu/theme and disk migration are not v0.8. v1 full-target independent reviewer confirmation and conformance rows are later gates, not v0.8 completion claims.

### Questions and answers

No open product questions; parent proxy approves proposals.
