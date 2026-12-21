# Archon-Lite design · v0.9

## Scope and assumptions

Alice follows her run's scratch PR through reviews, checks and merge; Bob sees the same status in their shared session. If GitHub creates or merges a PR but its response is lost, recovery reconciles instead of repeating it. v0.8 adds explicit lifecycle tools/UI and bounded repair; v0.9 adds opt-in background tracking and gated automatic merge for Alice, without a browser mutation. Production GitHub operations stay in two scratch repositories; tests alone use fakes.

### Decisions

- User: v0.8 adds PR menu/status, configured merge, explicit tools/UI, bounded repair (three); preserve v0.7, no dev containers. Parent proxy approves; no interactive questions, target/PR workflow edits or publication PRs. [Plan](../exec-plans/active/plan.md), [v0.7 history](../versions/plan-v0.7.md), [v0.8 design](../versions/design-v0.8.md)/[history](../versions/plan-v0.8.md).
- User: retain GitHub sign-in, admission/roster, shared workspace, FIFO and original-author Stop/Resume; initial 2, maximum 10. [Target](../target/design-v1.0.md)/[UI](../target/ui-v1.0.md) read-only; independent reviewer must confirm entire v1, not a partial milestone; conformance later. [Decisions](../versions/decisions.md).
- User: SDK resume: explicit Resume after Stop, durable author-answer continuation and registered ordinary active crash recovery reuse the original product run's latest registered durable SDK ID via `client.resumeSession`, with original author/tools/generation. Never borrow another author's ID or silently create when known ID unavailable; preserve prior IDs for shared browsing. Unregistered ordinary crash stays interrupted. Recovery tells the model to reconcile outstanding GitHub actions before a write. No new GitHub sign-ins/operator action/PRs. [Conformance](../versions/conformance.md): live authenticated continuation remains unproven; [SDK tests](../../test/sdk-resume.test.js).
- Host: global execution capacity is measured from available CPU parallelism and free memory (256 MiB per run); excess work stays queued and resumes when capacity releases. Individual commands remain bounded without a global elapsed run cutoff.
- GitHub grants: preserve explicit expiry/refresh only when supplied; classic non-expiring DEVICE grants use actual GitHub 401 for rejection and never a self-imposed expiry. Stored Alice/Bob grants and real per-author SDK probes succeeded without fresh sign-in; [verbatim outputs](../versions/evidence/live-grants-sdk.log).
- Repository policy: operator configuration binds any admitted member to exact repositories; automatic merge is opt-in per member/repository, not tied to a hard-coded identity. Shared production HTTPS is enforced; preserved Ubuntu service uses an owned self-signed LAN cert for `192.168.1.55:4501`.
- Finish: failed or unverified worktree tests and unconfirmed/blocked explicit merge cannot be overridden by a model's final success text. Fixed verification events persist for replay; only passing tests and confirmed merge permit completion.
- User: preserve Windows/Ubuntu/PostgreSQL standalone. Alice `dunalduck0/archon-lite-arena` (public, `main`, passing test, review, up-to-date); Bob `dunalduck2/archon-lite-arena-bob` (personal, `main`, no CI); never managed `meiyang_microsoft/archon-lite-arena-bob`. Scratch `c5/...`; parent alone writes arena branch, no agent publication PRs/commits. Alice reviewer operator only: `gh workflow run review -R dunalduck0/archon-lite-arena -f pr=<n> -f event=APPROVE|REQUEST_CHANGES|COMMENT -f body=...`. DEVICE `Ov23lir7EqEd0valI9UY`; never Windows `COPILOT_GH_ACCOUNT` or copied tokens. Shared identity PostgreSQL; standalone disk/operator; real shared SDK, Fixture tests only. [v0.4](../versions/design-v0.4.md), [v0.5](../versions/design-v0.5.md).
- v0.7 `1b589abe9cefc066102c654d9a59980347fedc84`, `arena/c5-mai`: [design](../versions/design-v0.7.md)/[history](../versions/plan-v0.7.md); Alice/Bob DEVICE; Bob SDK `LIVE`; Alice opened [PR #3](https://github.com/dunalduck0/archon-lite-arena/pull/3), SHA `d95a8b0abfcdd45d1154de1ee00b5a71e7d7b375`, protected HTTP, PostgreSQL, offline Edge pending/linked; independent GitHub GET; live Edge cookie transfer unproven.
- v0.8 `98fb2e2724552d59b0daa201bc1413c64c1021c4`, [CI 50670524962](https://github.com/dunalduck0/archon-lite/actions/runs/50670524962): 91/91, Edge, Ubuntu PostgreSQL, Alice/Bob SDK and independent Edge/HTTP/SQL/GitHub reader. Alice adapter merged [PR #5](https://github.com/dunalduck0/archon-lite-arena/pull/5) after exact gates (test green, `github-actions` `APPROVED`, no blockers), SHA `74027ddcca88f44d0f3179334e17dbb91ff10bdd`; separate SQL merge proof, **not** SDK-to-durable merge. Bob reviewer request GitHub 422 (ineligible); `github-actions[bot]` POST pending without requested reviewer in GET; operator bot separate. [v0.8 history](../versions/plan-v0.8.md).
- v0.6 `8507d3bd1888bf254c7a83b0303154a80a654019`, CI `50650326361`: [history](../versions/plan-v0.6.md), 47 tests, shared Edge/HTTP/SQL, safe Markdown/JSON/retry/restart; [design](../versions/design-v0.6.md). [v0.3](../versions/plan-v0.3.md), [v0.4](../versions/plan-v0.4.md), [v0.5](../versions/plan-v0.5.md): PostgreSQL/identity/Memory; CI v0.5 `50637779790`, v0.4 `50621888032`. [Edge/SSH probe](edge-ssh-probe.md).
- Host: Windows-only Git authoring; disposable Edge; strict SSH/scp `homeserver-dev`, no sudo/forwarding. LAN `192.168.1.55:4501`, Windows `127.0.0.1:4500`, ports `4500–4599`; SQL `127.0.0.1:4502`; `c5-` resources under `~/arena/c5/`, `c5-postgres`, ≤1 GB. No unrelated resources/credentials/host login; HTTPS locally proven.

### Assumptions and boundaries

- Admitted members read PR metadata, not repository access; no private sessions/per-reader checks/anonymous links. Content/comments cannot authorize actions; future roster members may see retained content.
- GitHub only Alice/Bob scratch; application writes parent arena branch only. Preserve heads/branches; no push/commit/comments/reviews/CI execution. Repair handles lifecycle/in-scope feedback, not code/host builds. No downloads, Memory UI or disk migration. v0.9 excludes SDK files/HTML/dev containers; v1 proposals add them. [PR workflow](../pr-workflow.md) unchanged.
- v0.3 shared runs unattributed; standalone retains them plus v0.8 disk replay, not background writes. Operator roster; Alice/Bob stand-ins; expansion needs approval; removal deferred. LAN HTTP trusted/operator-only. Browser reads stored status; background uses linked author's grant. Legacy PRs/tools unchanged unless opted in; Bob observes, no auto-merge absent configured policy.
- Parent approves v1 file/UI/container proposals. Immutable task `repository`: explicit must match author's scratch allowlist; omitted defaults to Alice/Bob's own. Only worktree tools use binding; chat stays compatible. Source: operator-owned checkout/mirror for exact repo, never arbitrary model URL. Fixed status/diff/build/test (`npm test`, `npm run typecheck`, optional `npm run build`); no arbitrary shell/network/paths/GitHub write/branch creation.
- Retained worktree source reads and a bounded list are scoped to the original run and exclude secrets/links. The disposable networkless shell supports bounded diagnostic commands, pipes and semicolons (including sleep up to 120 seconds total, UID, Node version, text transforms and hashes), plus the fixed UID/credential/socket/private-network probe; arbitrary executables, redirects, expansion and host fallback are denied. The live PR menu observes linked CI read-only while an admitted browser is viewing that session; explicit `pr_follow` alone enables repair/merge, and reader observations are bounded per session/head.
- The task repository is immutable for that author in the session; explicit mismatches are refused with the selected and requested names. PR writes are fenced to that same repository. Worktree push preflight must see a passing test on the exact clean commit; local preflight failures are not ambiguous remote pushes, and tool errors are shown verbatim to the SDK and in run history. Docker test execution defaults to five minutes, bounded by the existing ten-minute maximum.
- Follow feedback distinguishes review ID and commit. Failing checks on a repaired head take precedence over an older changes-requested review; when checks pass, unresolved review threads are actionable before waiting for a fresh review. Bounded repair can add missing files as well as update existing ones, and merges the configured `main` base when branch protection reports it behind. A fourth distinct repair stops and reports the three-attempt limit; an exact linked PR confirms a pending push without claiming another head.
- Shared browser session visibility remains unchanged. Agent `session_search`/`session_query` only discover sessions created by the signed-in author and only return that author's runs/notes; `session_read` allows the current session but filters to the author, and rejects another author's separate session. Agent Memory search/query/read likewise only returns the current author's entries. PR tools remain bound to a linked intent in the current session.
- Parent direction: M-21/M-22 live follow still needs explicit heads and operator actions, not a fresh sign-in: stored Alice/Bob grants are valid. M-30–M-32: wait/replay, HTTPS, edits; M-33: discovery.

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
| C-02 | Web | `src/web/` | BrowserUI, Deployment | Express: public `/health`; protected session/task/claim/control/artifact routes. Protected `GET /api/sessions/:id/pull-requests` returns safe bounded metadata; no PR write endpoint. **Proposal:** add author-only answer route for explicit run questions, bounded replay-cursor read route with reload fallback when cursor is unavailable, and HTTPS listener configuration (cert/key required together; shared production rejects HTTP). 400 invalid, 401 anonymous, 403 unadmitted/forbidden, 404 missing, 409 conflict, 503 unavailable. |
| C-03 | Sessions | `src/sessions/` | Web | Durable create/list/load, FIFO, author, Stop/Resume, runtime scope; PR reconciliation never resumes stopped runs. Resume/answer passes latest run/author ID. **Proposal:** follow waiting releases capacity/model; Stop cancels; Resume re-enrolls without replacing queued work; a stopped author question queues behind active or already queued runs before exposing Answer again; author questions persist across restart and resume only on answer; replay-cursor reads return committed deltas or signal full reload. |
| C-04 | Store | `src/store/` | Sessions, Identity, Memory, Artifacts, PullRequests | `createStore`, init/recover, create/list/raw/change/close; identity/turn, Memory/note, artifacts, PR intent/association and lifecycle/repair operations/attempts. **Proposal:** due follow list/conditional claim; atomic disk/postgres, shared PostgreSQL only. |
| C-05 | AgentAdapter | `src/agent/` | Sessions | Start/cancel with original author; safe failures; distinct shared client/cache; explicit Fixture, never impersonation; credential change retires that author's client before new work. Fresh creates; known ID resumes only; tools rebind to current generation. |
| C-06 | CopilotSDK | `@github/copilot-sdk` (external) | AgentAdapter | Real SDK when usable; per-user credentials, `useLoggedInUser: false`. Alice/Bob real SDK v0.7; standalone without credentials separate; stand-in tests isolation/revocation. Resume must return requested ID. |
| C-07 | Fixture | `test/fixture.js` | AgentAdapter (injected) | Labeled deterministic progress/Stop/Resume and explicit tool handlers; test-only, not GitHub/SDK proof. |
| C-08 | Deployment | `scripts/`, `test/`, `package.json` | None (operator/test entry) | Windows/Ubuntu commands, owned PostgreSQL lifecycle; independent Edge/HTTP/SSH SQL nonce, readiness, restart, rollback/cleanup. **Proposal:** separate unit fakes and live scratch/SQL/Edge recovery. |
| C-09 | PostgresAdapter | `src/store/postgres/` | Store | Transactions, uniqueness, ordered events, admission/turn, idempotent schema, no disk mirror. Serialize operations/attempts; **proposal:** atomic follow claims across instances, no duplicate merge. |
| C-10 | DiskAdapter | `src/store/` | Store | Atomic rename, per-session locks and standalone restart recovery. Same PR ledger/replay and v0.8 lifecycle boundaries; not shared identity. |
| C-11 | PostgreSQL | Ubuntu Docker `postgres:17-alpine` (external) | PostgresAdapter, Deployment (SSH observation/management) | PostgreSQL 17, private `127.0.0.1:4502`, ≤1 GB; owned `c5-postgres` names/persistent volume; no public bind/sudo/unrelated access. |
| C-12 | Identity | `src/identity/` | Web, Sessions, PullRequests, GitHubPR | Sign-in, admission, browser session, roster and per-author grants; stable GitHub ID; 401/403; no fallback. Store grants per verified author, never globally/history/browser; PR writes use that author, never turn holder. Operator-only admission/expansion; synthetic Alice/Bob tests only. |
| C-13 | GitHubOAuth | GitHub OAuth (external; injectable unit fake) | Identity | Shared-app **DEVICE**: verify account and issue/store per-author grant; no browser/history/log tokens, copied tokens or Windows `COPILOT_GH_ACCOUNT` variables. Client `Ov23lir7EqEd0valI9UY`; test injection is not live proof. |
| C-14 | Memory | `src/memory/` | AgentTools | Shared ID/text/author/source-run; search, author/date query (no search required), read/create/update; PostgreSQL only, durable/idempotent, no PR data. |
| C-15 | AgentTools | `src/agent/tools/` | Sessions | Runtime binds actor/run/current session; search/query/read/write and artifacts; no impersonation, cross-session notes or raw SQL. Existing `pr_open`/`pr_observe`/`pr_status`/`pr_review_request`/`pr_repair`/`pr_merge` delegate to PullRequests. **Proposal:** add `pr_follow {intentId,requestId}` and an explicit `session_question {requestId,text}` tool that records one pending author question without changing actor/run scope. |
| C-16 | Artifacts | `src/artifacts/` | Sessions, AgentTools | Legacy `artifact_create {requestId,title,type,content}`, list/read; immutable IDs, actor/run, bounded redacted Markdown/JSON, inert rendering and replay conflicts. PostgreSQL/disk; separate from Memory/PRs. **Proposal:** v1 SDK-file registry; retain legacy routes. SDK IDs stay ordered/immutable. |
| C-17 | PullRequests | `src/pull-requests/` | Sessions, AgentTools | Owns scope/state/reconciliation; `pr_open {requestId,repository,base,head,headSha,title,body?}`, `pr_observe`/`pr_status {intentId}`, `pr_review_request`/`pr_repair {intentId,requestId}`, `pr_merge {intentId,requestId,headSha}`. List 20/max 100; status/observe never mutate. **Proposal:** follow/worker owns polling/merge policy. 400 invalid; 403 scope; 404 missing; 409 conflict; 503 unavailable. |
| C-18 | GitHubPR | `src/pull-requests/` (production adapter); tests-only fake in `test/` | PullRequests | `open`, `find`, `observe`, exact-SHA status (PR/reviews/checks/requests/gates), configured reviewer request/merge. Original author's Identity grant/scratch allowlist only; tests-only doubles. Missing grant/GitHub unavailable 503; unsafe target/branch 403. |
| C-19 | DevContainer | `src/agent/` (proposed) | AgentTools | **Proposal:** disposable non-root fixed image; bounded resources/networking; one worktree; no credentials/sockets/peers; fail closed. |

### Why these boundaries

- BrowserUI presents; Web checks admission; Identity owns credentials; Sessions owns turns/authorship; Store hides persistence; only PostgresAdapter/Deployment access SQL. AgentAdapter hides SDK/Fixture; GitHubPR is injectable, not OAuth/SDK. PullRequests owns reconciliation/policy, never Store; AgentTools cannot override scope. Background admission/grants differ from readers; no global/other credentials. Artifacts/Memory are independent; production uses real GitHubPR.
- Per-run `(sessionId,runId,operation=pr_open,requestId)` uses server IDs. Replay compares actor, `owner/name`, base/head, 40-hex SHA, title/body (absent differs from empty): mismatch 409. Shared mutation needs admitted original author/active generation; 403/409 otherwise. Observation needs admitted readers; tools stay current-session; Stop/Resume preserves intent. v0.8 `pr_review_request`, `pr_repair`, `pr_merge` similarly replay; changed fields conflict, mutations require original run/author/active generation.
- Commit `pending` before adapter. `open` returns linked/pending/blocked; `find` reconciles first. One exact `(repository,base/head,SHA,title/body)` match links; definitive absence permits retry; ambiguous/multiple/disagreement/unavailable blocks (409/503). Commit PR number/URL, repository, base/head, SHA, actor/run/timestamps before success. At most one PR per intent; another run's association is 409.
- CI: `pending`, `passing`, `failing`, `unknown`; unavailable adapter/GitHub 503. Changed head is `head_changed`/unknown; never reuse green. Bob's missing CI stays `unknown`. Status: `draft/open/merged/closed`, head, checks, reviews, requests/gates; required evidence matches SHA. v0.8 had no polling/automatic merge.
- Merge rechecks open PR, exact head, required checks/reviews, blocking threads, and branch rules (Alice up-to-date); sends tested SHA. Unknown gates/changed head/failed checks/outstanding review block. Reconcile uncertain responses remotely; success needs GitHub-confirmed merged SHA. Redact metadata/errors; never expose payloads/credentials/raw errors. Canonical GitHub links only; no redirects/app fetching/browser writes.
- Legacy artifacts: title 1–120; content 1–32,000; list 20/max 100; server IDs; replay compares session/run/operation/request, actor/title/type/exact original content. Markdown/JSON redacted; raw HTML/scripts inert; links `http`, `https`, `mailto`; JSON text. No automatic artifact/Memory writes. [v0.6 design](../versions/design-v0.6.md) retains details.

## End-to-end flows

### 1. Open and observe a linked PR

1. Alice's admitted active run calls `pr_open` with SHA/request ID; Sessions binds actor/run/session, PullRequests validates scratch allowlist/`main`/`c5/...`, Store commits before GitHubPR; only Alice's DEVICE grant is used.
2. GitHubPR returns a PR; PullRequests commits safe metadata; Bob sees linked PR/actor/SHA/CI and opens GitHub separately. No browser writes; Bob cannot open for Alice; turn claim transfers no authorship. Bob uses his own scratch grant.
3. `pr_observe` checks exact SHA; `pr_status` never mutates; changed head invalidates green. Alice needs passing test/one review/up-to-date; Bob has no CI. Menu shows required/optional evidence and pending requests to configured reviewers only; Alice operator command above. `pr_merge` rechecks and confirms merged SHA.

### 2. Retry, failure and restart

1. Lost create response leaves pending intent; `find` first reconciles exact identity/fields; one match links; definitive absence permits retry; ambiguous/multiple/unavailable never blindly opens. Prove with real scratch PR and unit fake.
2. Concurrent Web/SQL restart/retries share intent/link; identical input replays, changed 409, stopped stays stopped. PR recovery reconciles intents, not execution; separately, registered active runs resume their original SDK ID with explicit reconciliation before writes. Disk replay is standalone; real SQL proves durability/exact SHA, not fakes.
3. Revocation/foreign sessions/stale generations cannot mutate/expose data (401/403/404); storage failure 503 without acknowledgment/partial commit; UI pending/unknown/blocked, lost response is not success. `pr_repair` handles lost merge/recoverable reviewer requests, never blindly repeats. v0.9 had no code/push/dev container; independent M-39/M-46 add bounded original-worktree edits and tested same-branch push for known CI/review failure, not arbitrary comments. M-47 also accepts bounded `pr_repair {comment}` to answer a linked PR question without edits or a repair attempt; it records pending/confirmed and reconciles exact author/body before retry. Three attempts/PR across CI/review/runs/restarts; reads/replay/wait/restart add none. Fourth blocks; third passing but awaiting review can merge. Automatic feedback dispatch is once per blocker/head, at most three, and cannot replace a missing original SDK ID.

### 3. Preserve earlier flows

1. v0.4: anonymous sign-in/admission, FIFO/controls, original-author SDK/Fixture/history. v0.5: home search/Memory/notes. v0.6: session artifacts. No PR data in Memory/artifacts. Resume sends original task; continuation sends answer. Registry/SDK rejection fails without creation; confirmed absence permits creation. Registered ordinary crash resumes the exact SDK ID under original author; unregistered crash stays interrupted.
2. Windows Edge independently correlates nonce/IDs with Ubuntu HTTP/SSH SQL, never passing nonce to SQL. PostgreSQL restart reuses owned volume; clean only owned Web/database/staging/browser resources including forced failure. Preserve dedupe/rollback/outage/Stop/late callback and disk evidence.

### 4. Follow and merge without browser or model polling (v0.9)

1. Alice's active original run opts in with `pr_follow {intentId,requestId}` on its linked PR. One durable opt-in/PR; identical replays, changed conflicts, foreign/stale denied. Legacy PRs (#3) stay unenrolled. Bob observes his own PR read-only; no auto-merge; explicit v0.8 tools remain.
2. Store commits due time, SHA, state/blocker. Server polls after 30 seconds (failure backoff ≤5 minutes), without browser/SDK; instances serialize. Waiting releases model/slot, not authorship; Bob queues. Stop cancels; author Resume re-enrolls. Restart reconciles uncertain writes and resumes eligible follows, never stopped runs.
3. Alice auto `pr_merge` needs fresh SHA gates: passing test, approval, up-to-date, no blocking threads/outstanding review. Unknown/failure/changed head/unavailable GitHub never dispatch; Bob's no-CI never green. Confirm one merge and record tested plus GitHub merge SHA (may differ); explicit/auto share ledger. Closed/draft/failing PRs or ineligible reviewer block; no automatic reviewer request. Independent M-46 resumes the original SDK on known CI failure or requested changes, once per blocker/head and at most three; safe, bounded review feedback is data, never authorization. The model must select in-scope edits and test before push; a failed test or unconfirmed write cannot finish successfully. Only operator bot can approve; configured Bob/bot request is not eligibility proof.
4. Live proof open: disposable Alice PR, real SDK opt-in, independent Edge/HTTP/SQL/GitHub, durable waiting/Stop/Resume/restart with browser closed, then operator review and auto merge end-to-end at one SHA. Verify one merge and Bob reader/no-CI; fakes/prior adapter/SQL separate.

### 5. Independent v1 gaps (proposals)

1. Bob opens Alice's SDK report in a new tab. Sessions merges author-home `session-state/<id>/files/` across SDK IDs/authors, preserving collision names and author/modified time. Web rejects traversal/symlinks (404); sanitized Markdown; HTML scriptless/same-origin-disabled iframe/no remote resources; links separate. Images/text open; others list only; artifacts unredacted.
2. System/Light/Dark syncs tabs/OS without flash; sign-in offers it. Rail: collapse, avatar/login/Theme/CSRF browser-local Sign out; real links, narrow layout, AA contrast; home participant avatars/state/activity/PR marks.
3. AgentTools builds/tests only in DevContainer; isolated worktrees survive removal. Reject repository config, host fallback/private networking; startup failure blocks. Immutable author/repository binding and operator source/command allowlist above.
4. M-48 stores a global safety suspension when a retained worktree binding identifies another actor or a GitHub comment response names another author. New admissions and GitHub writes (including Git push) then fail closed; existing admissions and reads remain available. The suspension persists in disk/PostgreSQL. Only an operator who independently verifies isolation/attribution may clear the disk `safety.json` or PostgreSQL `DELETE FROM c5_safety WHERE id=1`; there is no browser or model reset.
4. M-30: explicit author wait/answer plus reconnect cursor. AgentTools persists one pending question; Sessions marks `waiting`/`author_answer`, releases capacity and exposes text. Only original author answers; request-ID replay resumes same generation unless stopped. Bounded committed event/note cursor; unknown/compacted falls back to full reload.
5. M-31: explicit HTTPS with cert/key together; rejects partial config. Local proof: TLS, secure cookies, sign-in/sign-out, CSRF and protected routes on loopback/LAN; no domain/sudo.
6. M-32: constrained tracked-file create/update/delete with containment/size bounds; never branch/commit/push/merge. Fixed `status`, `diff`, `test`, `typecheck`, optional `build` in non-root networkless containers; arbitrary shell/path/network denied.
7. **Flow 5.7 / M-33 proposal:** expose stored `waiting`/`blocked` in home/session discovery filters and metadata, including comma-separated filters matching any run state. Summary precedence: active, queued, stopped, blocked, waiting, failed, interrupted, completed. `states` stays distinct and ordered; show Waiting/Blocked in filters, rows and run states. Preserve URL filters and shared disk/PostgreSQL behavior; no FIFO/lifecycle/PR changes or blocked PR-to-run inference.
8. **Flow 5.8 / M-34:** Home URL/`session_query` filter `repository` by any stored run's case-insensitive exact `owner/repo`; no creator fallback/GitHub calls/foreign data. Preserve metadata and filters; invalid 400. [Target](../target/design-v1.0.md#agent-tools); unproven.

## Architecture invariants

- **A-01 — Durable acknowledgment.** Commit task/intent before acknowledgment/dispatch; retry/rollback/restart cannot duplicate/partially expose. Test disk/SQL concurrency and crash.
- **A-02 — Stop wins.** Stale callbacks cannot commit/restart stopped runs/actions; Resume preserves authorship/ledger. Stop cancels follow; only author Resume re-enrolls. Known SDK ID never replaced/borrowed; lookup failure ≠ absence. Test late event/PR, queue, author, resume.
- **A-03 — Honest mode.** Fixture labeled; shared no fallback; only AgentAdapter imports SDK/Fixture. GitHubPR real in production, fake tests only; per-author DEVICE. Test failures/revocation; live scratch separate.
- **A-04 — Scoped/independent.** Windows standalone/Ubuntu listener/ownership; no wildcard/sudo/forwarding/unrelated Docker/Archon/Azure; dev containers v1-only. GitHub Alice/Bob scratch, `main`, `c5/...`; parent alone writes arena branch. Test listener/dependency/allowlist.
- **A-05 — Navigation.** Ordinary session/artifact links; reconnect no resubmission; PR new tab. Test navigation, refresh, logout and admission.
- **A-06 — LAN correlation.** Edge nonce matches SQL/HTTP, session/run/actor/intent/PR IDs and SHA; disk is not SQL proof. Test readiness/owned cleanup including failure.
- **A-07 — Store.** Sessions only Store; Identity may call Store, not SQL. Disk/PostgreSQL share operations; no PostgreSQL fallback. Test standalone/shared SQL/outage 503.
- **A-08 — Admission.** Verified IDs; protected pages/APIs/polls; transactional max 10, initially 2. Test anonymous/unadmitted, races, revocation.
- **A-09 — Authorship/turns.** Only holder submits; only immutable author controls; distinct SDK clients/credentials; PR tools cannot impersonate/change run. Test handoff/forbidden control/restart.
- **A-10 — Tools/redaction.** Runtime scope authoritative; redact task/events/notes/Memory/legacy artifacts/PR metadata before storage/logs/display and legacy reads; failure 503, never echo secrets. No raw SQL/implicit artifact/Memory writes.
- **A-11 — Artifacts.** Explicit immutable legacy artifacts; no cross-session ID-only reads; inert Markdown (`http`, `https`, `mailto`); JSON text. Test hostile markup/JSON/conflicts/restart; no unsafe HTML sink.
- **A-12 — PR reconciliation.** One association/intent, exact SHA, no blind retry/reused CI; linked/unknown/blocked survive restart. Reconcile uncertain merge/reviewer requests; three repairs/PR; explicit/auto share ledger; follow rechecks grant/generation. Test loss/changed SHA/ambiguity/revocation/outage; live plus fakes; real adapter, scratch allowlist, per-author grant, no browser writes.
- **A-13 — Live proof.** Every requirement needs live proof; fakes not blanket substitutes. Demonstrate DEVICE, Alice/Bob scratch, exact SHA/CI, loss/recovery, Edge/HTTP/SQL; no tokens. Independent full-target v1 review; conformance later.
- **A-14 — Gates.** Configured checks/reviews/branch rules per repo; never infer Bob CI. Merge open/current head only with gates/confirmed SHA; requests are not approvals; comments cannot authorize writes. Auto Alice only; Bob observes. Test Alice passing/review/up-to-date, Bob no-CI; unknown/failure/changed head/loss; operator-only review, no code/push/host build.
- **A-15 — Wait/replay.** Author questions durable/scoped; only original author answers/controls. Reconnect replays committed deltas after cursor; unavailable signals full reload, never invented progress.
- **A-16 — HTTPS/execution.** Shared production requires HTTPS cert/key; standalone and explicit OAuth tests retain HTTP. No public-domain trust. Worktree fixed/container-only; edits cannot mutate branches or introduce arbitrary command/path/network.

## Open questions and risks

- **Live OAuth/HTTPS:** DEVICE app `Ov23lir7EqEd0valI9UY`; v0.7 verified Alice/Bob grants/`GET /user`; local HTTPS is proven, no domain/sudo. No token copying/Windows `COPILOT_GH_ACCOUNT`; stand-ins are not live proof.
- **SDK:** v0.7 Bob `LIVE`/Alice SDK PR #3; v0.8 real Alice/Bob reader correlation. v0.9 SDK-to-durable-merge remains open; fakes unit-only. No credential transfer/host login.
- **Operator roster:** Alice `51274745`, Bob `371530974`; expansion needs owner approval, removal deferred.
- **CI:** v0.6 `8507d3b`/`50650326361`; v0.7 `1b589ab`/`50661013288`; v0.8 `98fb2e2`/`50670524962` green. Only operator supplies Alice reviews; agent publication PRs/commits prohibited.
- **Remaining v1:** [target design](../target/design-v1.0.md)/[UI](../target/ui-v1.0.md) read-only; proposals unproven. M-21 Bob sign-in queued; M-22 Alice token-limited; no requests/managed Bob. Full-target review/conformance later.
- **Independent:** M-30 wait/replay, M-31 HTTPS, M-32 edits done; M-33 proposed. No grants.

### Questions and answers

No open questions; parent approves v0.9/v1 proposals, immutable repository binding and scoped worktrees. Live proof open; Bob read-only. M-21/M-22 human-owned.
