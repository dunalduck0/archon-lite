# Archon-Lite v0.7

**Goal:** Prove [scratch PR delivery](../../design-docs/design.md#end-to-end-flows) with the original author's DEVICE grant, one durable association after response loss and honest exact-SHA status.

## Execution policy

One version milestone; implementation requires explicit approval. Parent alone owns snapshots, report, single commit, `arena/c5-mai` push and CI. No agent commits or publication PRs. Only the product may create scratch PRs under [Environments](../../../AGENTS.md#environments): Alice only now, pre-existing `c5/...` → `main`. No pushes, comments, repair or merge by the product. Serialize overlapping edits and fixed ports. Each task owns its focused fixtures/checks in `test/`, commands in `package.json` and setup in `README.md`. Start with a failing case; retain only sanitized IDs, statuses and timings, never grants, codes, cookies or raw responses.

All commands start at the isolated Windows worktree root with Node 24 after `npm ci`, under [Environments](../../../AGENTS.md#environments). **Local** = `npm test` and `npm run typecheck` (syntax). **Disk** = `npm run test:browser` with standalone Fixture, temporary disk directory and disposable Edge on loopback. **SQL** = `npm run test:ubuntu -- --store-only` staging current sources via strict SSH/scp to `homeserver-dev` for real PostgreSQL 17. Reuse unique `c5-` resources, refuse ownership/port conflicts, await database readiness and `/health` where applicable. Verify owned cleanup in finally even on failure; unknown cleanup fails the run.

## Test approach

Offline Node for validation, registration, import boundaries and fault permutations; real disk/Edge for standalone replay; real PostgreSQL for races, admission and rollback. Only external GitHub PR/OAuth services and CopilotSDK client may be doubled; labeled Fixture for deterministic tests only. [CI](../../../.github/workflows/ci.yml) runs `npm ci` and `npm test --if-present`, not SQL or live proof.

Every requirement also needs live evidence on its real surface. Parent coordinator owns the shared SDK/DEVICE scratch exercise with Alice and personal Bob `dunalduck2/archon-lite-arena-bob`. Combine Edge, authenticated HTTP, independent SSH SQL and GitHub observations. Carry pending live checks forward without blocking unrelated work; never count doubles, skipped checks or HTTP as proof of live integrations or HTTPS.

**Verified by inspection:** [prior evidence](../../versions/plan-v0.6.md#progress-log), Fixture pause/tools and Ubuntu store runner remain. Sessions attaches GitHubPR; Identity seals grants; PostgreSQL has `c5_identity_grants` and `c5_pull_requests`; Web and `renderPRs` already expose the list. **Unverified:** integration, live credentials/heads, SDK completion and independent live observation; first proofs below. HTTPS remains outstanding.

## Roadmap

Keep completed standalone work. Prove the transaction boundary before risking a write; reuse the live UI driver for destructive restart checks in a separate owned deployment. v1 requires independent confirmation of the entire [target design](../../target/design-v1.0.md) and [UI](../../target/ui-v1.0.md); conformance rows later.

```mermaid
flowchart TD
  subgraph Reports["v0.6 · Complete"]
    M06["M-06 · Publish and reopen safe run results"]
  end
  subgraph Delivery["v0.7 · Scratch delivery"]
    M07["M-07 · Reconcile and inspect session PRs"]
  end
  M06 --> M07
```

## Milestones

### M-07 · Reconcile and inspect session PRs

**Depends on:** [M-06](../../versions/plan-v0.6.md#milestones).

**Owns:** T-16–T-20 below.

**Work:** Connect [C-01–C-18](../../design-docs/design.md#components-and-contracts) through existing tools, both Stores and protected reads. PullRequests alone reconciles; GitHubPR uses Identity, never Store. Carry T-16/T-17 replay and observation cases into real service runs below.

**Done when:** Local, SQL, Disk and T-19/T-20 commands prove Flows 1–3 ([A-01–A-13](../../design-docs/design.md#architecture-invariants)) including both real authors: one association or honest uncertainty after restart, never stale green or transferred authority. Missing live evidence leaves M-07 pending.

#### T-16 · Recover one standalone open after a lost response

**Depends on:** [M-06](../../versions/plan-v0.6.md#milestones).

**Owns:** `src/pull-requests/`, `src/sessions/`, `src/agent/tools/`, `src/agent/fixture/`, `src/store/{common,index}.js`.

**Work:** Completed offline C-03–C-07/C-10/C-15/C-17/C-18. Scoped `pr_open`, separate atomic disk ledger, private [replay identity](../../design-docs/design.md#why-these-boundaries), independent test `open`/`find` simulator and lookup-only recovery.

**Done when:** Local (Flows 1–3; A-01–A-04/A-07/A-09–A-12) proved pending before dispatch, link before success, one open across loss/race/restart, Stop fencing, explicit retry only after absence, invalid 400, forged 403, conflicting replay/ownership 409 and safe 503 without partial state.

#### T-17 · Observe the linked SHA without carrying green forward

**Depends on:** T-16.

**Owns:** `src/pull-requests/`, `src/agent/tools/`, `src/sessions/`, `src/store/{common,index}.js`.

**Work:** C-03/C-04/C-07/C-10/C-15/C-17/C-18. Bind `pr_observe {intentId}` to current-session reader scope and active calling run. Extend simulator with explicit bounded `observe` by linked PR and exact SHA; persist safe status separately from immutable association. Provide bounded metadata reads without remote calls.

**Done when:** Local (Flows 1–2; A-01–A-03/A-07/A-09/A-10/A-12) drives pending, passing, failing and unknown through registered tools. After passing, changed head yields `head_changed`/unknown across reopen; mismatched CI never supplies green. Missing/foreign intent 404, stale callback 409, unavailable adapter 503. No polling, open or remote mutation from observation or reads; no unsafe URLs, raw payloads or secrets in files, history, logs or output.

#### T-18 · Serialize shared delivery under the original author

**Depends on:** T-17.

**Owns:** `src/{store,pull-requests,sessions,identity}/`, `src/agent/tools/`, `src/agent/index.js`, `src/web/server.js`, `test/{postgres,identity-postgres}.js`.

**Work:** First exercise schema re-init and competing real Sessions through the SQL runner. C-02–C-07/C-09–C-18: reuse parent ledger, grant cipher and adapter. Resolve reverse Store imports of `protectPR`, stale simulated-only tool/check assumptions and SDK credential fallback into GitHubPR. Enforce DEVICE-only verified author, admission/generation before and after calls, and allowed target before intent. Verify branch SHA before POST, reject redirects and never treat incomplete/disagreeing lookup as absence. Keep admitted observation distinct from write ownership.

**Done when:** Local and SQL (Flows 1–3; A-01–A-04/A-07–A-13, SQL portion) show encrypted author isolation across reopen, one committed pending then exclusive sanitized link under concurrent retry, no Memory/artifact copy. Unsafe base/branch/repo or impersonation 403, stale/changed input or ambiguity 409, missing grant, rollback or outage 503; no blind POST, disk fallback or late commit after Stop/revocation. Repeat remote cases live in T-19/T-20.

#### T-19 · Follow Alice's real scratch PR from the session

**Depends on:** T-18.

**Owns:** `src/web/`, `src/sessions/`, `src/identity/`, `src/agent/`, `src/pull-requests/`, `web/`, `scripts/ubuntu{,-remote}.js`, `test/{helpers,browser,ubuntu}.js`.

**Work:** First prove disk child replay via test-only injection and shared `/health` via real `src/web/server.js` (current Ubuntu tests force synthetic OAuth). Alice and Bob signed in via `GITHUB_CLIENT_ID=Ov23lir7EqEd0valI9UY`; Bob personal account `dunalduck2` and repository `dunalduck2/archon-lite-arena-bob` are live. C-01–C-08/C-10/C-12/C-13/C-15/C-17/C-18: protected GET and safe DOM checks, Fixture pause locally and opt-in shared Edge driver. The real Alice SDK opened PR #3; Bob independently read the protected API and ran his own SDK prompt.

**Done when:** Local, SQL, Disk and planned `npm run test:ubuntu -- --live-alice` (Flows 1–3; A-01–A-05/A-07–A-10/A-12/A-13) show session-only `GET /api/sessions/:id/pull-requests` (20 default/100 max), 400 invalid, 401 anonymous, 403 denied/revoked, 404 missing, safe 503. Disk Stop/restart/Resume retains one intent. Live Edge opens only canonical new-tab PR with actor and SHA; independently verify Alice's passing test, one review and up-to-date head. Denied/expired DEVICE or missing grant never substitutes credentials. No markup execution, deceptive links, browser writes, implicit observation or redispatch on refresh/sign-out.

#### T-20 · Independently correlate shared recovery and cleanup

**Depends on:** T-19 driver and safety checks; no dependency on completing human sign-in to build the harness.

**Owns:** `scripts/ubuntu.js`, `scripts/ubuntu-remote.js`, `test/ubuntu.js`, `test/harness.test.js`, recovery fixes in `src/{sessions,store,pull-requests,identity,agent}/`.

**Work:** First prove separate authenticated Ubuntu HTTP (existing observer accepts only standin), session-ID-only SSH SQL and durable key reuse after owned restart. Personal Bob ID/repo and distinct DEVICE/SDK sign-in are verified; never use managed account. C-01–C-18: extend T-19 driver with isolated profiles and test-only response loss after real creation, not fabricated GitHub results. Compare remote counts, Edge and backend without passing expected nonce/IDs/SHA to SQL. Use coordinator-confirmed scratch conditions for ambiguity, CI transitions and changed head; missing conditions stay pending. Preserve process identity checks and same-volume restart with Web down.

**Done when:** `npm run test:ubuntu`, planned `npm run test:ubuntu -- --live-recovery` (Alice) and `npm run test:ubuntu -- --live-authors` (both) prove Flows 1–3, A-01–A-13. Match fresh nonce, session/run/actor/request/intent/PR and SHA at `192.168.1.55:4501`, HTTP and SQL. Pending after loss becomes one exact link across restart and concurrent explicit replay; stopped stays stopped. Repeat T-18 negatives live, including unavailable lookup, blocked disagreement and definitive absence. Observe pending/failing/passing only on linked SHA, changed head and no CI unknown. Bob reads Alice's link but acts only as Bob. Preserve admission limits, FIFO, author controls, client retirement, history, Memory/notes and inert artifacts. `npm run test:ubuntu -- --force-failure` fails after submission; `npm run test:ubuntu -- --database-only` proves timeout cleanup. No owned PIDs, listeners, container, volume, staging, grant data or profiles left on any exit.

## Progress log

Immutable [v0.6 history including links to v0.1–v0.5](../../versions/plan-v0.6.md#progress-log).

- 2026-12-20 PLAN UPDATED IN PLACE — parent confirms M-06 at `8507d3bd1888bf254c7a83b0303154a80a654019`, CI `50650326361` succeeded. Saved design and map approved. M-07 / T-16–T-20 designed, not enforced.
- 2026-12-20 T-16 STARTED — arena/c5-mai; pre-change HEAD `8507d3bd1888bf254c7a83b0303154a80a654019`; parent approves T-16 only, owns final commit/push/CI, no commit/PR/live GitHub writes. Baseline offline suite 47/47, typecheck and git diff --check passed; cached Node 24.24.0 available. Existing saved design/plan/map/report edits were already present.
- 2026-12-20 T-16 PROGRESS — failing-first tests exposed missing `pr_open`; implemented a standalone atomic disk PR ledger separate from ordinary session projections, per-run original actor/generation fencing, pending-before-dispatch, find-before-retry, exact private replay digest, exclusive pending/linked ownership and safe redacted external inputs. Added independent test-only simulator and 10 focused cases; registered Fixture/SDK tools without a live default. Simplifier `claude-sonnet-5` (Claude family) found duplicated artifact/PR scope; `prScope` now delegates it. Local quality `gpt-5.3-codex` (GPT-5 family) and security `gemini-4-neon` (Google Gemini family) approved after fixes and final recheck. Cached Node 24.24.0 full offline suite 57/57, syntax and `git diff --check` passed. No commit/PR/live GitHub writes; T-17 not started.
- DECISION: reject dot-prefixed repository names except the canonical GitHub special `.github` name; exact dot segments and deceptive dot-prefixed paths must not become PR links.
- BLOCKER: final reviewed implementation SHA, Linux CI and publication remain parent-owned; this assignment explicitly forbids commit/push/PR and assigns final real remote gates to the parent.
- 2026-12-20 PLANNER RESOLVED — parent explicitly reviewed T-16 and waived the intermediate reviewed-SHA/Linux-CI blocker for the single final version commit; parent owns final gates.
- 2026-12-20 T-16 DONE — parent accepted prerequisite and explicitly waived intermediate publication/CI; T-17 ready.
- 2026-12-20 T-17 STARTED — arena/c5-mai; pre-change HEAD `8507d3bd1888bf254c7a83b0303154a80a654019` (T-16 working tree present); parent assigns T-17 only and owns single final commit/CI. Baseline cached Node 24 offline suite 57/57, typecheck and `git diff --check` passed.
- DECISION: explicit observation exposes top-level `ci` and `state: head_changed` when applicable; metadata retains the immutable linked state plus nested safe observation and never calls the adapter.
- 2026-12-20 T-17 DONE — gate: pass — verified: C-03/C-04/C-07/C-10/C-15/C-17/C-18, A-01–A-03/A-07/A-09/A-10/A-12 — commands: focused 5/5, cached Node 24 offline 62/62, typecheck, `git diff --check` — notes: base `8507d3bd1888bf254c7a83b0303154a80a654019`; parent explicitly waived intermediate SHA/CI for the single final commit and owns final gates; independent simplifier `claude-sonnet-5` (Claude) found no cuts, quality `gpt-5.3-codex` (GPT-5) and security `gemini-4-neon` (Google Gemini) approved. No commit/PR/live writes; T-18 not started.
- 2026-12-20 T-18 STARTED — arena/c5-mai; pre-change HEAD `8507d3bd1888bf254c7a83b0303154a80a654019` (T-16/T-17 working tree present); parent accepts T-17, assigns T-18 only and owns final commit/real gates. Baseline cached Node 24 offline suite 62/62, typecheck and `git diff --check` passed.
- 2026-12-20 PLAN UPDATED IN PLACE — Round 2 parent-approved design. T-16/T-17 retained offline; parent adapter, DEVICE grants, SQL ledger and protected UI present, not verified. T-18 integration underway. Alice readiness pending coordinator; personal Bob forthcoming. No live or publication gate claimed.
- 2026-12-20 ROUND 2 LIVE — Alice `dunalduck0` and Bob `dunalduck2` DEVICE grants persisted in PostgreSQL, independent `GET /user` returned each matching login, Bob's real SDK returned `LIVE`. Alice's real SDK called scoped `pr_open` after permission fix; GitHub PR #3 open at exact SHA `d95a8b0abfcdd45d1154de1ee00b5a71e7d7b375`, session `7eb25228-dc78-42c7-92b1-19ba98f51045`. Independent GitHub GET and protected HTTP for Alice/Bob confirmed URL/SHA. Real PostgreSQL focused reconciliation passed. Offline Edge pending/link verified; no live browser-cookie transfer.
