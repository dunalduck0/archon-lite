# Archon-Lite design · v0.9

## Scope and assumptions

Alice follows her run's scratch PR through reviews, checks and merge; Bob sees the same status in their shared session. If GitHub creates or merges a PR but its response is lost, recovery reconciles instead of repeating it. v0.8 adds explicit lifecycle tools/UI and bounded repair; v0.9 adds opt-in background tracking and gated automatic merge for Alice, without a browser mutation. Production GitHub operations stay in two scratch repositories; tests alone use fakes.

### Decisions

- User: v0.8 adds PR menu/status, configured-gate merge, explicit tools/UI and recovery/repair (at most three); preserve v0.7, no dev containers. Parent proxy approves; no interactive questions. No target/PR workflow edits, code, commits, pushes or publication PRs here. [Active plan](../exec-plans/active/plan.md) untouched; [v0.7 history](../versions/plan-v0.7.md), [v0.8 design](../versions/design-v0.8.md)/[history](../versions/plan-v0.8.md) retained.
- User: retain GitHub sign-in, admission/roster, shared workspace, FIFO turns and original author controls; only the submitter may Stop/Resume. Initial roster 2, maximum 10. The [target design](../target/design-v1.0.md) and [UI target](../target/ui-v1.0.md) are read-only references; v1 counts only when an independent reviewer confirms the entire target design/UI, not a partial milestone. Conformance rows come later. The [saved decisions](../versions/decisions.md) record arena boundaries.
- User: preserve standalone and real Windows/Ubuntu/PostgreSQL. Alice: `dunalduck0/archon-lite-arena` (public, PR to `main`, passing test, one review, up-to-date). Bob: `dunalduck2/archon-lite-arena-bob` (personal, `main`, no CI); never managed `meiyang_microsoft/archon-lite-arena-bob`. Scratch: `c5/...`. Parent alone writes main arena branch; no agent publication PRs/commits. Alice reviewer, operator only: `gh workflow run review -R dunalduck0/archon-lite-arena -f pr=<n> -f event=APPROVE|REQUEST_CHANGES|COMMENT -f body=...`. Agent cannot invoke/impersonate. Credentials only through GitHub OAuth **DEVICE**, shared `Ov23lir7EqEd0valI9UY`; never Windows `COPILOT_GH_ACCOUNT` or copied tokens. Shared identity needs PostgreSQL; standalone disk/operator; shared SDK real, Fixture tests only. [v0.4](../versions/design-v0.4.md), [v0.5](../versions/design-v0.5.md).
- User: v0.7 committed/pushed `1b589abe9cefc066102c654d9a59980347fedc84` on `arena/c5-mai`. [Design](../versions/design-v0.7.md)/[history](../versions/plan-v0.7.md): Alice `dunalduck0`/Bob `dunalduck2` DEVICE grants; Bob SDK `LIVE`; Alice SDK opened [PR #3](https://github.com/dunalduck0/archon-lite-arena/pull/3), SHA `d95a8b0abfcdd45d1154de1ee00b5a71e7d7b375`; protected HTTP for both, PostgreSQL reconciliation, offline Edge pending/linked. Independent GitHub GET corroborated; live Edge cookie transfer unproven.
- User: v0.8 committed/pushed `98fb2e2724552d59b0daa201bc1413c64c1021c4`; CI [50670524962](https://github.com/dunalduck0/archon-lite/actions/runs/50670524962) green, offline 91/91, disposable Edge, real Ubuntu PostgreSQL, real Alice/Bob SDK and independent Edge/HTTP/SQL/GitHub reader correlation for PR #3. **Live evidence, v0.8:** Alice adapter merged separate scratch [PR #5](https://github.com/dunalduck0/archon-lite-arena/pull/5) after exact-SHA gates: test green, `github-actions` `APPROVED`, no blockers; merged SHA `74027ddcca88f44d0f3179334e17dbb91ff10bdd`, independently confirmed. This was adapter-level external operation plus separate real SQL durable merge proof, **not** one end-to-end SDK durable merge. Configured Bob reviewer request on Alice public repo returned GitHub 422 (Bob not eligible); configured `github-actions[bot]` POST returned pending with no requested reviewer in independent GET; operator bot remains separate. These are reported live observations, not unit fakes; [v0.8 history](../versions/plan-v0.8.md) retains earlier evidence.
- v0.6 artifacts committed `8507d3bd1888bf254c7a83b0303154a80a654019`; CI `50650326361` green. [History](../versions/plan-v0.6.md): 47 offline tests, real shared Edge/HTTP/SQL, safe Markdown/JSON, retries/restart; [design](../versions/design-v0.6.md) retains contract. [v0.3](../versions/plan-v0.3.md), [v0.4](../versions/plan-v0.4.md), [v0.5](../versions/plan-v0.5.md) retain real PostgreSQL/identity/Memory. v0.5 CI `50637779790`; v0.4 `50621888032`. [Edge/SSH probe](edge-ssh-probe.md): prerequisites only.
- Host: Windows-only authoring Git worktree; disposable headless Edge; strict noninteractive SSH/scp to `homeserver-dev`, no sudo/forwarding; LAN `192.168.1.55:4501`, Windows `127.0.0.1:4500`, ports `4500–4599`; SQL `127.0.0.1:4502`; `c5-` resources under `~/arena/c5/`, `c5-postgres` names, container ≤1 GB, no unrelated resources. No credential transfer/host login; HTTPS outstanding; live DEVICE grants demonstrated above.

### Assumptions and boundaries

- **Proposal:** admitted members read PR metadata, not repository access; no private sessions, per-reader checks or anonymous links. Content/comments cannot authorize actions; retained content may reach future roster members.
- User: GitHub operations only in Alice/Bob scratch repos; no application writes except parent arena branch. **Proposal:** preserve heads/branches; no push, commit, comments/reviews or CI-triggered execution. Repair handles lifecycle/in-scope feedback, not code/host builds. No downloads, Memory UI or disk migration. v0.9 excludes SDK files, HTML and dev containers; v1 proposals add them. [PR workflow](../pr-workflow.md) unchanged.
- **Proposal:** v0.3 shared runs stay unattributed; standalone retains them and explicit v0.8 disk replay, not background writes. Operator supplies roster; stand-ins use Alice/Bob; expansion needs owner approval; removal deferred. LAN HTTP is trusted/operator-only. Browser reads stored status; background reads use linked author's grant. Historical PRs/v0.8 tools stay unchanged unless opted in; Bob observes but is not auto-merged without a configured policy.
- Parent proxy approval: independent v1 file, UI and container proposals are accepted. Each run's target is immutable: an optional explicit task `repository` must match the author's configured scratch allowlist; omitted values default to Alice's or Bob's own scratch repository. Only worktree tools use that binding; other existing chat/task behavior stays compatible. Source is an operator-prepared owned checkout/mirror for that exact repository, never an arbitrary model URL. The model receives fixed, allowlisted status/diff/build/test operations only (for example `npm test`, `npm run typecheck` and `npm run build` if present), no arbitrary shell, network or paths. No GitHub write or branch creation is implied.
- Parent proxy direction (post M-23–M-29 checkpoint): with M-21/M-22 live gates still human-blocked, continue independent target-derived slices that need no new GitHub grant. **Proposal:** next slices focus on (a) explicit author question wait/answer and reconnect replay cursor fallback, (b) HTTPS listener configuration plus local non-domain proof, and (c) fixed worktree edit policy without branch mutation or arbitrary execution.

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
  PullRequests --> Identity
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
  AgentTools --> DevContainer
  Deployment --> Web
  Deployment --> PostgreSQL
```

## Components and contracts

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | BrowserUI | `web/` | None (browser entry) | Protected home/session, links, actor/roster/turn/author, queue/controls, Fixture label, search/artifacts. `PRs (n)`: worst dot, linked title/author/SHA, PR state, reviews/checks/requests/blockers; safe GitHub links, no browser writes. **Proposal:** stored follow/wait/blocked/merged status and next action. |
| C-02 | Web | `src/web/` | BrowserUI, Deployment | Express: public `/health`; protected session/task/claim/control/artifact routes. Protected `GET /api/sessions/:id/pull-requests` returns safe bounded metadata; no PR write endpoint. **Proposal:** add author-only answer route for explicit run questions, bounded replay-cursor read route with reload fallback when cursor is unavailable, and optional HTTPS listener configuration (cert/key required together). 400 invalid, 401 anonymous, 403 unadmitted/forbidden, 404 missing, 409 conflict, 503 unavailable. |
| C-03 | Sessions | `src/sessions/` | Web | Durable create/list/load, FIFO, author, Stop/Resume, runtime scope; PR reconciliation never resumes stopped runs. **Proposal:** follow waiting releases capacity/model; Stop cancels; Resume re-enrolls without replacing queued work; explicit author question state persists across restart and resumes only from an author answer; replay-cursor reads return committed deltas or signal full reload. |
| C-04 | Store | `src/store/` | Sessions, Identity, Memory, Artifacts, PullRequests | `createStore`, init/recover, create/list/raw/change/close; identity/turn, Memory/note, artifacts, PR intent/association and lifecycle/repair operations/attempts. **Proposal:** due follow list/conditional claim; atomic disk/postgres, shared PostgreSQL only. |
| C-05 | AgentAdapter | `src/agent/` | Sessions | Start/cancel with original author; safe failures; shared distinct client/cache; explicit Fixture, never impersonation; credential change retires that author's client before new work. |
| C-06 | CopilotSDK | `@github/copilot-sdk` (external) | AgentAdapter | Real SDK when usable; per-user credentials, `useLoggedInUser: false`. Alice/Bob real SDK v0.7; standalone without credentials separate; stand-in tests isolation/revocation. |
| C-07 | Fixture | `src/agent/fixture/` | AgentAdapter | Labeled deterministic progress/Stop/Resume and explicit tool handlers; not GitHub/SDK proof. |
| C-08 | Deployment | `scripts/`, `test/`, `package.json` | None (operator/test entry) | Windows/Ubuntu commands, owned PostgreSQL lifecycle; independent Edge/HTTP/SSH SQL nonce, readiness, restart, rollback/cleanup. **Proposal:** separate unit fakes and live scratch/SQL/Edge recovery. |
| C-09 | PostgresAdapter | `src/store/postgres/` | Store | Transactions, uniqueness, ordered events, admission/turn, idempotent schema, no disk mirror. Serialize operations/attempts; **proposal:** atomic follow claims across instances, no duplicate merge. |
| C-10 | DiskAdapter | `src/store/` | Store | Atomic rename, per-session locks and standalone restart recovery. Same PR ledger/replay and v0.8 lifecycle boundaries; not shared identity. |
| C-11 | PostgreSQL | Ubuntu Docker `postgres:17-alpine` (external) | PostgresAdapter, Deployment (SSH observation/management) | PostgreSQL 17, private `127.0.0.1:4502`, ≤1 GB; owned `c5-postgres` names/persistent volume; no public bind/sudo/unrelated access. |
| C-12 | Identity | `src/identity/` | Web, Sessions, PullRequests, GitHubPR | Sign-in, admission, browser session, roster and per-author grants; stable GitHub ID; 401/403; no fallback. Store grants per verified author, never globally/history/browser; PR writes use that author, never turn holder. Operator-only admission/expansion; synthetic Alice/Bob tests only. |
| C-13 | GitHubOAuth | GitHub OAuth (external; injectable unit fake) | Identity | Shared-app **DEVICE**: verify account and issue/store per-author grant; no browser/history/log tokens, copied tokens or Windows `COPILOT_GH_ACCOUNT` variables. Client `Ov23lir7EqEd0valI9UY`; test injection is not live proof. |
| C-14 | Memory | `src/memory/` | AgentTools | Shared ID/text/author/source-run; search, author/date query (no search required), read/create/update; PostgreSQL only, durable/idempotent, no PR data. |
| C-15 | AgentTools | `src/agent/tools/` | Sessions | Runtime binds actor/run/current session; search/query/read/write and artifacts; no impersonation, cross-session notes or raw SQL. Existing `pr_open`/`pr_observe`/`pr_status`/`pr_review_request`/`pr_repair`/`pr_merge` delegate to PullRequests. **Proposal:** add `pr_follow {intentId,requestId}` and an explicit `session_question {requestId,text}` tool that records one pending author question without changing actor/run scope. |
| C-16 | Artifacts | `src/artifacts/` | Sessions, AgentTools | Legacy `artifact_create {requestId,title,type,content}`, list/read; immutable IDs, actor/run, bounded redacted Markdown/JSON, inert rendering and replay conflicts. PostgreSQL/disk; separate from Memory/PRs. **Proposal:** v1 SDK-file registry; retain legacy routes. |
| C-17 | PullRequests | `src/pull-requests/` | Sessions, AgentTools | Owns scope/state/reconciliation; `pr_open {requestId,repository,base,head,headSha,title,body?}`, `pr_observe`/`pr_status {intentId}`, `pr_review_request`/`pr_repair {intentId,requestId}`, `pr_merge {intentId,requestId,headSha}`. List 20/max 100; status/observe never mutate. **Proposal:** follow/worker owns polling/merge policy. 400 invalid; 403 scope; 404 missing; 409 conflict; 503 unavailable. |
| C-18 | GitHubPR | `src/pull-requests/` (production adapter); tests-only fake in `test/` | PullRequests | `open`, `find`, `observe`, exact-SHA status (PR/reviews/checks/requests/gates), configured reviewer request/merge. Original author's Identity grant/scratch allowlist only; tests-only doubles. Missing grant/GitHub unavailable 503; unsafe target/branch 403. |
| C-19 | DevContainer | `src/agent/` (proposed) | AgentTools | **Proposal:** disposable non-root fixed image; bounded resources/networking; one worktree; no credentials/sockets/peers; fail closed. |

### Why these boundaries

- BrowserUI presents; Web checks admission; Identity owns credentials; Sessions owns turns/authorship; Store hides persistence; only PostgresAdapter/Deployment access SQL. AgentAdapter hides SDK/Fixture; GitHubPR is injectable, not OAuth/SDK.
- **Proposal:** PullRequests owns reconciliation/policy; AgentTools cannot override scope; GitHubPR cannot access Store. Background Identity admission/grant is separate from stored readers; never global/another author's credentials. Artifacts/Memory independent; production wires real adapter.
- Per-run key `(sessionId,runId,operation=pr_open,requestId)`; server IDs. Replay compares actor, `owner/name`, base/head, 40-hex SHA, title/body (absent differs from empty); mismatch 409. Shared open requires admitted original author/active generation; 403/409 otherwise. Observation requires admitted readers; tools stay current-session; Stop/Resume preserves intent. v0.8 keys `pr_review_request`, `pr_repair`, `pr_merge`: identical replay, changed fields 409; mutations require original run/author/active generation.
- Commit `pending` before adapter. `open` returns linked/pending/blocked; `find` reconciles first. One exact match (repository, base/head, SHA, title/body) links; definitive absence permits retry; ambiguous/multiple, disagreement/unavailable lookup blocks (409/503). Commit association before success: PR number/URL, repository, base/head, SHA, actor/run/timestamps. At most one PR per intent; another run's association is 409.
- CI: `pending`, `passing`, `failing`, `unknown`; missing adapter/unavailable GitHub 503. Changed head is `head_changed`/unknown; never reuse green. Bob has no CI: `unknown`, never green. Status: `draft/open/merged/closed`, head, checks, reviews, requests/gates; required evidence matches SHA. v0.8 had no polling/automatic merge.
- Merge rechecks open PR, exact head, required checks/reviews, unresolved blocking threads, branch rules (Alice up-to-date); sends tested SHA. Unknown gates/changed head/failed checks/outstanding review block. Reconcile uncertain responses remotely; success requires GitHub-confirmed merged SHA.
- **Proposal:** redact metadata/errors; never expose payloads, credentials or raw errors. Canonical GitHub links only; no redirects/app-side fetching or browser writes.
- Legacy artifacts: title 1–120, content 1–32,000; list 20/max 100; server IDs; replay session/run/operation/request compares actor/title/type/exact original content. Markdown/JSON redacted; raw HTML/scripts inert, links `http`, `https`, `mailto`; JSON text. No automatic artifact/Memory writes. [v0.6 design](../versions/design-v0.6.md) retains details.

## End-to-end flows

### 1. Open and observe a linked PR

1. Alice's admitted active run calls `pr_open` with exact SHA/request ID. Sessions supplies actor/run/session; PullRequests validates scratch allowlist, `main` base and `c5/...` head; Store commits intent before real GitHubPR. It obtains Alice's DEVICE grant, never Bob's/global/copied token.
2. GitHubPR returns a PR; PullRequests commits/exposes safe metadata. Bob sees linked PR, actor, SHA/CI; ordinary link opens GitHub in a new tab. No browser mutations; Bob cannot open for Alice; claiming a turn transfers no authorship. Bob opens his own scratch repo under his grant.
3. `pr_observe` checks exact-SHA CI; `pr_status` refreshes without mutation. Changed head invalidates green. Alice needs passing test, one review and up-to-date head; Bob has no CI. Menu shows required/optional reviews/checks and pending requests. Requests go only to configured reviewers; Alice uses the operator command above. `pr_merge` rechecks gates and confirms merged SHA; no browser mutation.

### 2. Retry, failure and restart

1. GitHubPR loses a create response; Store retains pending intent. Replay first queries `find` for exact identity/fields; one match links without a second open. Definitive absence permits retry; ambiguous/multiple/unavailable lookup never blindly opens. Prove loss/reconciliation with real scratch PR and unit fake.
2. Concurrency, Web/SQL restart/retries share intent/link; same input returns same association, changed 409; stopped stays stopped. Recovery reconciles PR intents, not run execution. Disk follows replay in standalone; real SQL proves shared durability and exact SHA after restart, not simulated calls.
3. Revocation/foreign sessions/stale generations cannot mutate/expose PR data; browser 401/403/404. Storage failure 503 without false acknowledgment/partial commit; UI pending/unknown/blocked; lost response not success. `pr_repair` handles known failures (lost merge, recoverable reviewer request), never blindly repeats. Code-changing feedback blocks: no code/push/dev container in v0.9; comments cannot expand scope. Three attempts per PR across CI/review failures/runs/restarts; reads/replay/wait/restart add none. Fourth blocks; third passing but awaiting review can merge. No automatic repair loop.

### 3. Preserve earlier flows

1. Anonymous sign-in/admission, shared FIFO/controls, original-author SDK/Fixture/history retain v0.4. Home search/Memory/notes retain v0.5; session artifacts retain v0.6. No PR data in Memory/artifacts.
2. Windows Edge independently correlates nonce/IDs with Ubuntu HTTP/SSH SQL, not by passing nonce to SQL. PostgreSQL restart reuses owned volume; clean only owned Web/database/staging/browser resources, including forced failure. Preserve dedupe/rollback/outage/Stop/late callback and standalone disk evidence.

### 4. Follow and merge without browser or model polling (v0.9)

1. Alice's admitted active original run calls `pr_follow {intentId,requestId}` on its linked PR. One durable opt-in per PR; identical replay returns it, changed input conflicts, foreign/stale scope is denied. Legacy PRs (including #3) are not enrolled. Bob may follow his own PR for read-only status, never auto-merge; explicit v0.8 tools remain.
2. Store commits due time, observed SHA, state/blocker. Server polls linked PRs after 30 seconds (failure backoff capped at 5 minutes), without browser/SDK calls; serializes instances. Waiting releases model/slot, not authorship; Bob's queue proceeds. Stop cancels; author Resume re-enrolls. Restart reconciles uncertain writes, resumes eligible follows only, never stopped runs.
3. Alice auto `pr_merge` needs fresh SHA gates: passing test, one approval, up-to-date branch, no blocking threads/outstanding review. Unknown, failure, changed head/unavailable GitHub never dispatch; Bob's no-CI never implies green. Confirm remote merge once and record tested head plus GitHub's merge SHA (may differ); explicit/auto merge share ledger. Closed/draft/failing PRs or ineligible reviewer visibly block; no automatic repair/reviewer request/code changes. Operator-only Alice bot can approve; configured Bob/bot request is not eligibility proof.
4. Real proof (not yet demonstrated): disposable Alice scratch PR, real SDK opt-in, independent Edge/HTTP/SQL/GitHub, durable waiting/Stop/Resume/restart with browser closed, then operator review and auto merge confirmed end-to-end at one SHA. Independently verify one merge and Bob's reader/no-CI; unit fakes/prior adapter/SQL evidence separate.

### 5. Independent v1 gaps (proposals)

1. Bob opens Alice's SDK report in a new tab. Sessions merges author-home `session-state/<id>/files/` across run SDK IDs/authors, preserving collision names and author/modified time. Web rejects traversal/symlinks (404); Markdown sanitized; HTML scriptless, same-origin-disabled iframe, no remote resources; links open separately. Images/text open; others list only. Artifacts unredacted.
2. System/Light/Dark syncs tabs/OS without flash; sign-in offers it. Rail: collapse, avatar/login/Theme/CSRF-protected browser-local Sign out; real links, narrow layout, AA contrast; home participant avatars/state/activity/PR marks.
3. AgentTools builds/tests only in DevContainer; isolated worktrees survive removal. Reject repository config, host fallback/private networking; startup failure blocks. The run's immutable author/repository binding and operator-provided source/command allowlist are described above.
4. **Next slice proposal (independent of live GitHub gates):** explicit author question wait/answer plus reconnect replay cursor. AgentTools can persist one pending question per active run; Sessions marks the run waiting with blocker `author_answer`, releases execution capacity, and exposes the pending text in run metadata. Only the original author may answer; answer replay is request-id idempotent and resumes the same run generation unless stopped. Reconnect uses a bounded cursor read of committed run events/notes; if the cursor is unknown or compacted, Web falls back to full session reload.
5. **Next slice proposal (independent of live GitHub gates):** HTTPS listener configuration and local proof. Web supports explicit HTTPS mode with operator-provided cert/key files and rejects partial config. Local proof confirms TLS handshake, secure cookies, sign-in/sign-out, CSRF mutation checks and existing protected routes over HTTPS on owned loopback/LAN endpoints; no domain/sudo claims.
6. **Next slice proposal (independent of live GitHub gates):** fixed worktree edit policy before any GitHub write automation. Worktree tools may add a constrained repository edit primitive (tracked-file create/update/delete with path containment and size bounds) but never branch/commit/push/merge operations. Execution remains allowlisted (`status`, `diff`, `test`, `typecheck`, optional `build`) in non-root networkless containers; arbitrary shell/path/network input stays denied.

## Architecture invariants

- **A-01 — Durable acknowledgment.** Commit task/intent before acknowledgment/dispatch; retry/rollback/restart cannot duplicate or partially expose state. Behavior: disk/SQL concurrency, crash between intent/response.
- **A-02 — Stop wins.** Stale callbacks cannot commit/restart stopped runs or new actions; explicit Resume preserves authorship/ledger. **Proposal:** Stop cancels follow; only author Resume re-enrolls. Behavior: late event/PR response, queue, author.
- **A-03 — Honest execution mode.** Fixture labeled; shared no fallback; only AgentAdapter imports SDK/Fixture. GitHubPR real in production, tests-only fake; per-author DEVICE grants only. Behavior: per-author failures/revocation; live scratch separate from fakes.
- **A-04 — Scoped and independent.** Preserve Windows standalone/Ubuntu listener/ownership; no wildcard, sudo, forwarding, unrelated Docker, Archon/Azure; dev containers v1-only. GitHub only Alice/Bob scratch, base `main`, branch `c5/...`; parent alone writes main arena branch. Structural: listener/ownership/dependency/allowlist.
- **A-05 — Real navigation.** Ordinary session/artifact links; reconnect replays without resubmission; linked PR opens safely in a new tab. Browser: new tab, refresh, sign-out and admission changes.
- **A-06 — Independent LAN correlation.** Edge nonce matches SQL/HTTP, session/run/actor/intent/PR IDs and exact SHA; disk is not SQL proof. Behavior: readiness/owned cleanup including forced failure.
- **A-07 — Store boundary.** Sessions imports only Store for persistence; Identity may call Store, not SQL. Disk/PostgreSQL implement common operations; PostgreSQL never falls back. Behavior: standalone plus shared SQL and 503 outage.
- **A-08 — Admission.** Verified admitted IDs; protected pages/APIs/polls; transactional max 10, initially 2. Behavior: anonymous/unadmitted denial, admission races and polling revocation.
- **A-09 — Authorship and turns.** Only turn holder submits; only immutable run author controls shared; distinct SDK clients/credentials. PR tools cannot impersonate/change originating run. Behavior: handoff, forbidden control/restart.
- **A-10 — Tools and redaction.** Runtime scope authoritative; task/events/notes/Memory/legacy artifacts/PR metadata redacted before storage/logs/display, including legacy reads; failure 503, never echo secrets. No raw SQL/implicit artifact/Memory writes.
- **A-11 — Artifact boundary and inertness.** Explicit immutable legacy session artifacts; no cross-session ID-only read; Markdown inert (only `http`, `https`, `mailto` links); JSON text. Behavior: hostile markup, JSON, conflicts and restart; structural: no unsafe HTML sink.
- **A-12 — PR intent reconciliation.** One association/intent, exact SHA, no blind retry/reused CI. Linked/unknown/blocked survives restart. Merge/reviewer requests reconcile uncertain outcomes; repair cap three/PR. **Proposal:** explicit/auto merge share ledger; follow rechecks grant/generation. Behavior: lost open/merge, changed SHA, ambiguity, revocation/outage; live scratch plus fakes. Structural: real adapter, tests-only fake, scratch allowlist, per-author grant, no browser writes.
- **A-13 — Live proof (user decision).** Every requirement needs live proof; fakes are not blanket substitutes. Independently demonstrate DEVICE grants, Alice/Bob scratch, exact SHA/CI, loss/recovery, shared Edge/HTTP/SQL; no tokens. v1 requires independent reviewer confirmation of entire target design/UI; conformance rows later.
- **A-14 — Lifecycle gates.** Configured checks/reviews/branch rules per scratch repo; never infer Bob CI from Alice. Merge only open PR/current head with satisfied gates/confirmed merged SHA. Requests are not approvals; comments cannot authorize writes. **Proposal:** auto merge Alice only; Bob observes. Behavior: Alice passing/review/up-to-date, Bob no-CI; unknown/failure/changed head/lost merge. Structural: scope, operator-only review, no code/push/host-build.
- **A-15 — Explicit wait and replay honesty (proposal).** Waiting for an author answer is durable and author-scoped; only the original author can answer or stop/resume that run. Reconnect replays only committed deltas after the provided cursor; when unavailable, the server signals full reload instead of inventing progress.
- **A-16 — HTTPS and bounded execution (proposal).** Listener configuration is explicit HTTP or HTTPS; HTTPS requires cert/key and never implies public-domain trust. Worktree execution stays fixed-operation and container-bound; edit support cannot introduce branch mutation or arbitrary command/path/network execution.

## Open questions and risks

- **Live OAuth/HTTPS:** shared DEVICE app `Ov23lir7EqEd0valI9UY`; v0.7 demonstrated Alice/Bob grants/matching `GET /user`. HTTPS (no domain/sudo) outstanding. No token copying/Windows `COPILOT_GH_ACCOUNT`; local HTTP/stand-ins not proof.
- **SDK:** v0.7 Bob `LIVE`/Alice SDK PR #3; v0.8 real Alice/Bob SDK reader correlation. v0.9 SDK-to-durable-merge proof open; fakes unit-only. No credential transfer/host login.
- **Operator roster:** Alice `51274745`, Bob `371530974`; expansion beyond initial two needs owner approval and removal is deferred.
- **CI publication:** v0.6 `8507d3b` succeeded at `50650326361`; v0.7 `1b589ab` at `50661013288`; v0.8 `98fb2e2` at `50670524962`. Operator alone supplies Alice reviewer events; agent publication PRs/commits remain prohibited.
- **Remaining v1:** [target design](../target/design-v1.0.md) and [UI](../target/ui-v1.0.md) are read-only references; proposals approved but unproven. M-21 Bob sign-in queued; M-22 Alice blocked at GitHub's 10-token limit; no requests/managed Bob. Full-target review/conformance later.
- **Next independent slices before live gates lift (proposal):** (1) author question wait/answer with replay cursor fallback, (2) HTTPS configuration/local proof, (3) bounded worktree edit policy with no branch mutation/arbitrary execution. These are local/SQL/Edge/container verifiable and do not require new GitHub grants.

### Questions and answers

No open product questions; parent proxy approves v0.9 and independent v1 proposals, including immutable task repository binding and scoped worktree source/commands. Live proof remains open; Bob follows read-only. Pending M-21 Bob sign-in and M-22 Alice token-limit gates stay human-owned.
