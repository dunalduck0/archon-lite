# Archon-Lite design · v0.7

## Scope and assumptions

Alice asks her run to open a PR; Bob can see its linked state in their shared session. If GitHub creates a PR but the response is lost, retry reconciles instead of opening another. The production adapter may write only to two scratch repositories; unit fakes are allowed, but every requirement needs live proof. v0.6 already delivered real shared Edge/SQL artifacts, safe Markdown/JSON and 47 passing tests; v0.7 evolves the existing bounded PR delivery work without automatic repair or merge.

### Decisions

- User: v0.7 adds explicit agent tools to open and observe a PR, a durable per-run intent ledger and idempotent intent/PR association, exact head SHA, and minimal session UI for a linked PR and pending status. Preserve and evolve the uncommitted simulated PR ledger: T-16/T-17 complete; [active plan](../exec-plans/active/plan.md) records 62 passing offline tests for T-17, not live GitHub proof. Existing tests may retain fakes; add live proof for every requirement. No blanket stand-ins, dev containers or automatic repair/merge. Keep prior contracts; parent proxy approves proposals, with no separate interactive questions. No PR workflow edits, code, commits or PRs in this design assignment.
- User: retain GitHub sign-in, admission/roster, shared workspace, FIFO turns and original author controls; only the submitter may Stop/Resume. Initial roster 2, maximum 10. The [target design](../target/design-v1.0.md) and [UI target](../target/ui-v1.0.md) are read-only references; v1 counts only when an independent reviewer confirms the entire target design/UI, not a partial milestone. Conformance rows come later. The [saved decisions](../versions/decisions.md) record arena boundaries.
- User: preserve explicit standalone and real Windows/Ubuntu/PostgreSQL app. Alice scratch: `dunalduck0/archon-lite-arena` (public, PR to `main`, passing test, one review, up-to-date). Bob's personal live account: `dunalduck2/archon-lite-arena-bob`; never use managed `meiyang_microsoft/archon-lite-arena-bob`. Scratch branches: `c5/...`. Parent alone writes the main arena branch. Credentials come only through GitHub OAuth **DEVICE** shared app `Ov23lir7EqEd0valI9UY`; never Windows `COPILOT_GH_ACCOUNT` variables or copied tokens. Shared identity requires PostgreSQL; standalone preserves disk/operator controls. Shared SDK is real; explicit Fixture is tests only. [v0.4](../versions/design-v0.4.md), [v0.5](../versions/design-v0.5.md).
- v0.6 artifacts committed at `8507d3bd1888bf254c7a83b0303154a80a654019`; CI `50650326361` succeeded. The [v0.6 history](../versions/plan-v0.6.md) demonstrates 47 offline tests, real shared Edge/HTTP/SQL, safe Markdown/JSON, retries and restart; [v0.6 design](../versions/design-v0.6.md) retains its contract. Earlier [v0.3](../versions/plan-v0.3.md), [v0.4](../versions/plan-v0.4.md) and [v0.5](../versions/plan-v0.5.md) histories retain real PostgreSQL/identity/Memory evidence. v0.5 CI succeeded at `50637779790`; v0.4 at `50621888032`. The [Edge/SSH probe](edge-ssh-probe.md) demonstrates prerequisites only.
- Host constraints remain: Windows-only authoring Git worktree; disposable headless Edge; strict noninteractive SSH/scp to `homeserver-dev`, no sudo/forwarding; LAN `192.168.1.55:4501`, Windows loopback `127.0.0.1:4500`, ports `4500–4599`; private SQL `127.0.0.1:4502`; `c5-` resources under `~/arena/c5/`, `c5-postgres` names, container ≤1 GB, no unrelated resources. No credential transfer or host login. HTTPS and live OAuth proof remain outstanding.

### Assumptions and boundaries

- **Proposal:** admitted members read linked PR metadata, not repository access. No private sessions, per-reader checks or anonymous links. Repository content/comments cannot authorize actions; retained content may reach future roster members.
- **Proposal:** GitHubPR writes only PR creation in the two scratch repositories; no branch push, PR comments, merge, automatic repair, CI-triggered execution or dev containers. Scratch branches and exact head commits must already exist; verify rather than create them from the product. No artifact tree/HTML/images/downloads, Memory UI or disk migration. The existing [PR workflow](../pr-workflow.md) arena no-PR/no-live-write rule remains for agent publication, not for product scratch PR evidence; its file is unchanged.
- **Proposal:** v0.3 legacy shared runs remain unattributed with no invented controls; standalone retains them. Operator supplies roster; stand-ins use Alice/Bob. Expansion beyond two needs owner approval; removal is deferred. LAN HTTP is trusted/operator-only, not TLS/public.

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
| C-01 | BrowserUI | `web/` | None (browser entry) | Protected home/session, ordinary links, actor/roster/turn/author, queue/controls, Fixture label, search and artifacts. **Proposal:** session-only PR section with link and pending/unknown/blocked/CI state; no browser PR writes. |
| C-02 | Web | `src/web/` | BrowserUI, Deployment | Express: public `/health`; protected session/task/claim/control/artifact routes. **Proposal:** protected `GET /api/sessions/:id/pull-requests` returns safe bounded metadata; no PR write endpoint. 400 invalid, 401 anonymous, 403 unadmitted/forbidden, 404 missing, 409 conflict, 503 unavailable. |
| C-03 | Sessions | `src/sessions/` | Web | Durable create/list/load, FIFO, author, Stop/Resume and runtime tool scope. **Proposal:** supply original author/run/session to PR tools and admitted browser reads; reconcile a pending operation on recovery before another open, never auto-resume stopped runs. |
| C-04 | Store | `src/store/` | Sessions, Identity, Memory, Artifacts, PullRequests | `createStore`, init/recover, create/list/raw/change/close; identity/turn, Memory/note, artifacts and **proposal:** PR intent/association. Explicit disk/postgres selection; shared requires PostgreSQL, no fallback; atomic, no partial visible state. |
| C-05 | AgentAdapter | `src/agent/` | Sessions | Start/cancel with original author; safe failures. Shared: distinct client/cache per author; explicit Fixture, never SDK impersonation. Credential change retires that author's client before new work. |
| C-06 | CopilotSDK | `@github/copilot-sdk` (external) | AgentAdapter | Real SDK when usable; per-user credentials, `useLoggedInUser: false`. Ubuntu runtime starts without usable credentials; real completion outstanding. Stand-in tests client isolation/revocation. |
| C-07 | Fixture | `src/agent/fixture/` | AgentAdapter | Labeled deterministic progress/Stop/Resume and explicit tool handlers. **Proposal:** support PR tools in tests; it is not GitHub or SDK proof. |
| C-08 | Deployment | `scripts/`, `test/`, `package.json` | None (operator/test entry) | Windows/Ubuntu commands and owned PostgreSQL lifecycle; independent Edge/HTTP/SSH SQL nonce, readiness, restarts, rollback and cleanup. **Proposal:** retain unit fakes and exercise live scratch PRs plus shared PostgreSQL/Edge recovery; separate live evidence from offline tests. |
| C-09 | PostgresAdapter | `src/store/postgres/` | Store | Transactions, uniqueness, ordered events, admission/turn, idempotent schema and no disk mirror. **Proposal:** enforce per-run intent uniqueness and one link per intent; serialized competing operations. |
| C-10 | DiskAdapter | `src/store/` | Store | Atomic rename, per-session locks and standalone restart recovery. **Proposal:** same PR ledger/replay behavior in explicit standalone; not shared identity. |
| C-11 | PostgreSQL | Ubuntu Docker `postgres:17-alpine` (external) | PostgresAdapter, Deployment (SSH observation/management) | PostgreSQL 17, private `127.0.0.1:4502`, ≤1 GB; owned `c5-postgres` names/persistent volume; no public bind, sudo or unrelated access. |
| C-12 | Identity | `src/identity/` | Web, Sessions, GitHubPR | Sign-in, admission, browser session, roster and per-author GitHub grants; stable GitHub ID; 401/403; no fallback. Store grants per verified author, not globally or in browser/session history; resolve only that author's grant for PR writes, never the turn holder's. Operator-only admission/expansion; synthetic Alice/Bob are test-only. |
| C-13 | GitHubOAuth | GitHub OAuth (external; injectable unit fake) | Identity | Shared-app GitHub OAuth **DEVICE** flow: verify account and issue/store its per-author grant; no browser/history/log tokens and no copied tokens or Windows `COPILOT_GH_ACCOUNT` variables. Shared public client ID `Ov23lir7EqEd0valI9UY`; preserve existing test injection but it is not live proof. |
| C-14 | Memory | `src/memory/` | AgentTools | Shared ID/text/author/source-run entries; search, author/date query (no search required), read/create/update. PostgreSQL only; durable idempotent writes; no PR data. |
| C-15 | AgentTools | `src/agent/tools/` | Sessions | Runtime binds actor/run/current session; search/query/read/write and artifacts. No impersonation, cross-session notes or raw SQL. **Proposal:** `pr_open` and `pr_observe`; validate tool arguments and delegate to PullRequests. |
| C-16 | Artifacts | `src/artifacts/` | Sessions, AgentTools | `artifact_create {requestId,title,type,content}`, list/read; immutable server IDs, actor/run, title/type, bounded redacted Markdown/JSON, inert rendering and replay conflicts. PostgreSQL/disk; separate from Memory and PRs. |
| C-17 | PullRequests | `src/pull-requests/` | Sessions, AgentTools | **Proposal:** own scope, PR state and reconciliation. `pr_open {requestId,repository,base,head,headSha,title,body?}` → intent/PR; `pr_observe {intentId}` → linked PR/CI. List default 20/max 100; observation never mutates remote state. 400 invalid; 403 scope; 404 missing; 409 ambiguity/conflict; 503 unavailable. |
| C-18 | GitHubPR | `src/pull-requests/` (production adapter); tests-only fake in `test/` | PullRequests | `open`, `find` by exact intent fields, `observe` by linked PR and exact head SHA. Production adapter uses only the original author's Identity grant and scratch allowlist; tests inject explicit result, lost response, ambiguity and failure. Missing grant or unavailable GitHub is 503; unsafe target/branch 403. Live proof is separate from fakes. |

### Why these boundaries

- BrowserUI presents only; Web checks admission. Identity owns accounts/credentials; Sessions owns turns/authorship. Store hides persistence; only PostgresAdapter/Deployment access SQL. AgentAdapter hides SDK/Fixture; GitHubPR is independently injectable, not OAuth or SDK.
- **Proposal:** PullRequests alone owns reconciliation; AgentTools cannot override actor/run/session; GitHubPR cannot access Store. GitHubPR resolves only the author grant through Identity; it never falls back to global credentials or another author. Artifacts/Memory remain independent. Production wires the real adapter; tests alone inject fakes, never an environment-selected fake in production.
- **Proposal:** per-run key `(sessionId,runId,operation=pr_open,requestId)`; server-generated IDs. Replay compares actor, `owner/name`, base/head ref, 40-hex `headSha`, title and optional body (absent differs from empty); mismatch 409. Shared open requires admitted original author/active generation; 403/409 otherwise. Observation requires admitted session readers; tools stay current-session. Stop/Resume preserves intent.
- **Proposal:** commit `pending` intent before the adapter call. `open` returns a linked PR or pending/blocked; `find` reconciles before retry. One exact match (repository, base/head, SHA, title/body) links; definitive absence allows retry; ambiguous/multiple matches, disagreement or unavailable lookup blocks at 409/503. Commit association before success. Store PR number/URL, repository, base/head, SHA, actor, run and timestamps. One intent links at most one PR; an existing association owned by another run is 409.
- **Proposal:** observation is explicit/bounded; missing adapter or unavailable GitHub gives 503. CI is `pending`, `passing`, `failing` or `unknown`, only for the linked SHA. Changed head shows `head_changed`/unknown; never reuse green. Bob's scratch repo has no CI: report `unknown`, never fabricate green. No auto-repair, merge or background polling. Lost response remains pending until reconciliation; a fake is not real GitHub success.
- **Proposal:** redact metadata and errors; never expose remote payloads, credentials or raw errors. Links must be canonical `https://github.com/owner/repo/pull/<positive-number>`; no redirects or app-side URL fetching. No browser PR writes.
- Prior artifact contract: title 1–120, content 1–32,000; list default 20/max 100; server IDs; replay key session/run/operation/request compares actor/title/type/exact original content. Markdown/JSON redacted; raw HTML/scripts inert, links only `http`, `https`, `mailto`; JSON text. No automatic artifact/Memory writes. [v0.6 design](../versions/design-v0.6.md) retains details.

## End-to-end flows

### 1. Open and observe a linked PR

1. Alice's admitted active run calls `pr_open` with an exact SHA and request ID. Sessions supplies original actor/run/session; PullRequests validates the scratch allowlist, `main` base and `c5/...` head, then Store commits intent before the real GitHubPR adapter is called. GitHubPR obtains Alice's per-author DEVICE grant; never Bob's, a global token or a copied token.
2. GitHubPR returns a PR; PullRequests commits the link and exposes safe metadata. Bob sees linked PR, actor, exact head SHA and pending/CI state in the session; ordinary link opens GitHub in a new tab. No browser PR mutation route exists. Bob cannot open for Alice; claiming a turn does not transfer authorship. Bob can open in his own scratch repo under his own grant.
3. `pr_observe` checks the linked PR and exact head SHA. Changed head shows head changed/unknown; no previous green applies. Pending CI stays pending; explicit subsequent observations may update it. Alice's public scratch PR must show a passing test, one review and an up-to-date head; Bob's private scratch PR has no CI. No automatic repair/merge.

### 2. Retry, failure and restart

1. GitHubPR creates a PR but loses its response; Store retains pending intent. Repeating the same request first queries `find` for exact identity and fields. A single confirmed match links to the existing PR; no second open. A definitive absence can retry the original operation; ambiguous/multiple matches or unavailable lookup never opens again blindly. Prove loss and reconciliation with a real scratch PR as well as the existing unit fake.
2. Concurrency, Web/SQL restart and retries share the durable intent and link; same input returns the same association, changed input is 409, and a stopped run stays stopped. Do not silently retry active work: recovery reconciles outstanding PR intents, not run execution. Disk follows the same replay contract in explicit standalone; real SQL proves shared durability. Live evidence must cover the result after restart and exact SHA, not just a simulated call.
3. Admission revocation/foreign session access and stale tool generations cannot mutate or expose PR data; browser 401/403/404 remains. Storage failure is 503 without false acknowledgment or partial commit. The UI shows pending/unknown/blocked, never claims that a lost response means success.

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
- **A-12 — PR intent reconciliation (proposal).** Exactly one association per intent, exact head SHA, no blind retry or reused CI. Linked/unknown/blocked distinction survives restart. Behavior: lost response, concurrent retry, changed fields/SHA, ambiguous match, revocation and adapter outage; live scratch proof plus unit fakes. Structural: production real adapter, tests-only fake, scratch allowlist, per-author grant and no browser PR write route.
- **A-13 — Live proof (user decision).** Every requirement needs live proof; unit fakes may retain coverage but are not blanket substitutes. Independently demonstrate the real DEVICE grants, Alice/Bob scratch operations, exact SHA/CI, loss/recovery and shared Edge/HTTP/SQL state; record evidence without tokens. v1 requires independent reviewer confirmation of the entire target design/UI; conformance rows come later.

## Open questions and risks

- **Live OAuth/HTTPS:** shared GitHub DEVICE app ID `Ov23lir7EqEd0valI9UY`; live Alice/Bob DEVICE grants and matching `GET /user` are verified. HTTPS (no domain/sudo) remains outstanding. No token copying or Windows `COPILOT_GH_ACCOUNT` variables; local HTTP/stand-ins are not proof.
- **SDK:** Ubuntu per-author Bob returned `LIVE`; Alice opened real scratch PR #3 through SDK. No credential transfer/host login.
- **Operator roster:** Alice `51274745`, Bob `371530974`; expansion beyond initial two needs owner approval and removal is deferred.
- **CI publication:** v0.6 SHA `8507d3b` succeeded at `50650326361`. T-16/T-17 are now incorporated in v0.7; live Alice PR is open, but reviewer approval and final arena CI publication are separate gates.
- **Later:** full repair/merge automation, dev containers, artifact tree/HTML/images/downloads, avatar/menu/theme and disk migration are not v0.7. v1 full-target independent reviewer confirmation and conformance rows are later gates, not v0.7 completion claims.

### Questions and answers

No open product questions; parent proxy approves proposals.
