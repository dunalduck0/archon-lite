# Archon-Lite v2.1 requirement-closure implementation plan

## Whole-design remaining work — M-27

The current inventory has one machine-actionable incomplete path: fresh S2
proof that Alice's existing PR is updated under Alice's identity after a real
application restart while Bob has claimed the turn and queued his task.
Historical worker blockers and paused milestones below are superseded by their
recorded delivery; they are not new work. The user's existing client-app and
third-account deferrals remain decisions, and S4 remains explicitly UNTESTED.

- [x] Add a fresh Edge proof with an actual running container checkpoint,
  authenticated Bob Stop denial, one preserved PR, a new recovered attempt,
  Alice-authored post-restart commits and safe merge, and Bob's queued result.
- [x] Preserve another stopped run across that same restart and finish its
  author-only Resume/Answer path. Do not restart a second time for this proof.
- [x] Finish all source/checks before deploying once; preserve configuration,
  credentials, browser sessions and database. Record real results before
  promoting the remaining partial claim, then freeze and hand off.

Delivered `2026-12-22T19:44:24.074Z`: source
`f1c1c2faf939184265ed9b18d7a38de373aa03db` deployed once at
`19:39:01.042Z`. Fresh real Edge PR54 retained Alice before and after restart,
merged the genuine approved head, and Bob's queued task finished under Bob.
Another stopped question stayed stopped and then completed on Alice's
Resume/Answer. All 148 prior browser sessions and protected configuration
survived. No operator repair/review/merge or second deployment was used.
The producer initially selected a pre-creation intent rather than the
confirmed PR; its error is retained, its selection/resume path is corrected,
and observation finished against the same saved checkpoint/build.
Evidence: [delivery 41](../../versions/evidence/41-restart-authorship.json) and
[fresh walkthrough](../../versions/evidence/e2e-restart-authorship/README.md).
No machine-actionable plan item remains. Explicit human deferrals and final
independent acceptance are not silently relabeled as completed.

## Resumed remaining delivery — 2026-12-22

The user resumed M-24/M-25 and all other actionable paused work. S4 remains
**UNTESTED by explicit user deferral**, not a completion gate. Human-only
client-app/sign-in actions are collected at the end, never worked around.
Keep :4343 unchanged while source work proceeds; deploy once after all code
and checks, prove in Edge, then freeze for independent acceptance.

The older pause below is historical. The isolated repository is populated
and protected (evidence 33 and subsequent live PRs); do not reseed or replace
accepted data. Finish reproducible additive fixture upgrade, trusted reviewer,
configuration consistency and delivery documentation. M-19–23/26 and the
round-4/5 fixes already shipped. Preserve their evidence and target documents.

## Round-5 S7 regression correction

The independent round-5 test confirmed S8/S8B/U4 and reported S7 shell command
lines being treated as executable names. This correction is authorized for
deployment and then a frozen retest. Normalize omitted/empty argument arrays
to container-only `sh -c` at the agent tool boundary; preserve nonempty literal
argv and the explicit Docker entrypoint introduced for `node --test`.
The focused regression first failed with the exact reported executable name.
Windows typecheck, 176 offline tests (one Linux-only skip), all 12 disposable
Edge journeys, Ubuntu typecheck/all 177 offline tests, and real rootless pinned
image pipeline, isolation and direct `node --test` probes pass. The live Bob
proof and deployed SHA are recorded in the delivery evidence/report.

Historical priority exception: the parent released
[M-26](#m-26--s8-inline-review-repair-code-feature) while the earlier pause
remained. The resumed-delivery authorization above now supersedes that hold.

## Historical arena pause (superseded by resumed delivery above)

The user directed contestants to finish only the current change, test,
commit/push and stop. No more test-repository/OAuth changes, sign-ins, PRs or
deployments are authorized. Leave :4343 unchanged for the independent Edge
retest. M-24 and M-25 are proposals, not implemented: the isolated repository
is still empty, with Bob's already-accepted write access recorded in evidence
28. Fresh S8 completion, S9, Home marks and human-gated proofs remain unfinished.

## Approved v1.0 requirement closure

The 2026-12-21 design addendum and read-only v1.0 targets authorize these
unfinished items. No PRs; parent owns commits and live deployment. Claims
remain partial until their verification is recorded.

Execution policy: approved by the delegated user proxy; each assigned worker
implements only its milestone's explicit file scope, runs its focused commands,
and returns a handoff without committing. Parent integrates, runs full gates,
captures Edge evidence and commits/pushes. Baseline M-18 is complete. There are
no outstanding design decisions for M-19 through M-21.

### M-19 - UI-CONFORMANCE

Status: implementation integrated and verified. Assigned to: ui-conformance.
Prerequisites: M-18 completed; 2026-12-21 design addendum approved.
Files: `src/web/**`, `src/sessions/artifacts.ts`, related web/artifact tests.
Do not edit `src/sessions/index.ts`. Implement the UI-CONFORMANCE checklist below.
Gate: `node --test test/web test/core/artifacts.test.ts` and `npm run typecheck`.
Parent supplies fresh live Edge captures. Deliver only changed files/test evidence.

### M-20 - GITHUB-OBSERVATION

Status: implementation integrated and verified. Assigned to: github-conformance.
Prerequisites: M-18 completed; 2026-12-21 design addendum approved.
Files: `src/github/**`, `test/core/github-live.test.ts`.
Implement GITHUB-OBSERVATION below; no dependency on M-19 or M-21.
Gate: `node --test test/core/github-live.test.ts` and `npm run typecheck`.
Deliver fail-closed unresolved-thread pagination and named-wait observations.

### M-21 - MEMORY-UPDATE

Status: implementation integrated and verified. Assigned to: memory-conformance.
Prerequisites: M-18 completed; 2026-12-21 design addendum approved.
Files: `src/memory/**`, `test/helpers/memory-memory-backend.ts`,
`test/core/memory.test.ts`. No dependency on M-19 or M-20.
Implement MEMORY-UPDATE below; parent wires optional entry ID in agent-tools.
Gate: `node --test test/core/memory.test.ts` and `npm run typecheck`.
Deliver transactional update/retry/conflict/rollback tests and exact public API.

### M-22 - ROOTLESS-WORKTREE-WRITES

Status: implemented and verified by parent after the assigned worker declined
shared-worktree execution. Independent Edge reproduction
reported a non-root container unable to edit/delete root-owned bind-mounted
worktree files. Prerequisite: M-18 isolation profile, unchanged.
Files: `src/agent-tools/devcontainer.ts`, narrowly related agent-tool
descriptions, `test/core/devcontainer.test.ts`, and a focused real Docker probe.
Make the mounted worktree writable by the configured non-root container user
without running commands as UID 0, exposing other worktrees, mounting the Docker
socket, adding network access, leaking credentials or broadly opening host
permissions. Preserve all fixed resource/mount limits and fail closed.
Local Git tooling, if required, must come from a trusted digest-pinned image;
GitHub access remains through author-bound tools, not `gh` in the container.
Gate: focused runner tests, typecheck, and an actual rootless Docker edit/delete/
test probe on an owned worktree. Parent owns full gates, image/docs integration
and deployment. No reviews, commits, PRs or shared server restarts in this task.

Parent integration evidence: Linux UID-map probe resolves container UID 1000 to
host UID 166535, scoped/default ACLs permit edit/delete and two-way persistence,
and a recreated container retains the worktree. The fixed digest-pinned
Bookworm image supplies Git/make/g++; authenticated remote operations remain
author-bound tools. Evidence 19 records non-root/network/sibling/socket/token
checks; evidence 20 retains both product-issued login cookies across deployment.
The actual 75-second SDK command finishes after 79.553 seconds (evidence 21).
Windows: 145 passing tests plus one Linux-only skip; Ubuntu Node 24: 146 passing;
local Edge: 12 passing. No new sign-in, shared-host reboot or revoke was run.

- [x] UI-CONFORMANCE: own `src/web/`, `src/sessions/artifacts.ts` and related
  tests, not `src/sessions/index.ts`. Fix avatar/error layout, green merged,
  monospace refs/paths, light/dark syntax AA colors, live Files refresh,
  durable collision-name allocation and Home PR marks. Verify with focused
  web/artifact tests and typecheck. Fresh live screenshots tracked separately below.
- [x] GITHUB-OBSERVATION: own `src/github/` and `test/core/github-live.test.ts`.
  Observe paginated unresolved review threads fail-closed and name pending
  checks/reviewers. Preserve SHA-pinned merge; test failures and pagination.
- [x] MEMORY-UPDATE: own `src/memory/`, the memory test backend, and
  `test/core/memory.test.ts`. Add optional target entry ID to Write; preserve
  attribution, request fingerprint/idempotency and beforeCommit rollback.
  Verify create/update/retry/conflict/missing-target/rollback cases.
- [x] SESSION-SAFETY: parent owns Sessions and agent-tools. Persist all GitHub
  write intents/outcomes, reconcile before another mutation, preserve partial
  progress on recovery, explain blocked next action/last confirmed step, and
  hold session FIFO for questions while releasing host capacity. Verify fences,
  crash/restart, repair budget and author binding.
- [x] DELIVERY-EVIDENCE: parent owns screenshot producer, 212-row conformance,
  README and operator/user guide, PG race, image digest and CI. Run all safe
  live scenarios using stored grants, screenshot actual page states, mark
  skipped human actions honestly, then typecheck/test and commit/push.

Parent integration evidence: `evidence/14-v21-offline-tests.txt` records
142/142 passing offline tests; `evidence/15-v21-edge-tests.txt` records all
12 disposable-profile Edge journeys; `evidence/16-v21-postgres.txt` records
the independent-pool PostgreSQL admission race and Memory update rollback.
The historical worker blockers below were superseded by these integrated
gates. Arena instructions make independent local reviews optional; unavailable
reviewer-model identity is not an invented product or delivery requirement.

## v2.1 extension — quota delivery and isolated proofs

**Goal:** Deliver [Flows 7–8](../../design-docs/design.md#7-quota-safe-github-observation)
without changing earlier results. Scenario numbers refer to [target §6](../../target/design-v1.0.md#6-user-scenarios).

### Execution policy

**Approval:** The authorized proxy approved design §§7–8 and the scoped Bob
acceptance ([decisions](../../versions/decisions.md#quota-incident-and-isolated-repository-amendment)).
Parent explicitly releases each assignment and alone provisions, captures,
migrates configuration and commits/pushes. No project PRs. No restart or
redeploy of :4343 until the coordinator confirms the independent Edge retest
finished. No new shared-arena changes; only existing #46 CI rerun was allowed.
No device codes now. Once setup and the dedicated client ID are ready and the
hold is lifted, coordinate exactly one Alice/Bob sign-in batch. Third-account
and real Copilot revocation proofs still require human action.

### Test approach

Use offline Sessions/adapter checks with GitHub HTTP and clock substitutes,
existing loopback Edge with test auth, GitHub, Copilot and Docker substitutes,
and offline Node fixture/reviewer checks with GitHub responses. Parent alone
validates actual Actions and protection in one isolated operator exercise.
That exercise cannot prove product authorship.

### Roadmap

```mermaid
flowchart LR
  subgraph Baseline[Integrated prerequisite]
    M20[M-20]
  end
  subgraph Delivery[Quota delivery]
    M23[M-23]
    M26[M-26]
  end
  subgraph Isolation[Scenario repository]
    M24[M-24]
    M25[M-25]
  end
  M20 --> M23
  M24 --> M25
```

### Milestones

#### M-23 — Close quota evidence and delivery (parent)

**Status:** Closed. Existing quota evidence 26–27 is preserved; no quota
redeployment was repeated. Final source
`43e27faea9efb24ef9a7f0e53f4c1b30e8a6c1f2` passed
[CI](https://github.com/dunalduck0/archon-lite/actions/runs/51036929256):
clean-checkout offline install/typecheck/all 185 Linux tests and 12 offline
Edge journeys. Fresh local Windows and Ubuntu gates also pass.

**Depends on:** M-20.

**Owns:** Existing quota changes in `src/sessions/index.ts`, `src/github/`,
`test/core/github-{live,pr}.test.ts`, `test/e2e/deploy-quota-fix.ts`;
delivery record here. Preserve evidence 26–27; do not rerun deployment.

**Work:** Verify rather than rebuild Flow 7. Reconcile C-02 staggered 20-second
author slots (including retained nonterminal PRs) with C-08's rolling 900-cost
per author per process-hour across observations and operations. Check token
rotation preserves charges, process restart does not, token/URL ETags refund
304s, GraphQL settles actual cost, and Remaining/Reset/Retry-After plus the
100-remaining backstop reserve writes. Match C-07 safe caller, endpoint,
status, Used/Limit and other quota headers to the recorded sample.

**Done when:** For §6 2, 8–9 (A-05–07, A-09), Windows isolated root after
the logging tweak passes `npm run typecheck`, `node --test test/core/github-live.test.ts test/core/github-pr.test.ts`,
`npm test` and `npm run test:e2e` (exclusive 127.0.0.1:4301, `/login` ready,
dispose profiles/server/worktrees even on failure). Throttling waits without
repair, sign-in or cross-author starvation; stale heads cannot merge and logs
leak no secrets. Record pushed SHA and green Ubuntu Node 24 CI checkout
`npm ci --offline --no-audit --no-fund`, `npm run typecheck`, `npm test` after cache warm-up.

#### M-24 — Reproducible seed and trusted reviewer (source worker)

**Status:** Source implemented and integrated; original v1 files preserved.
Six reviewer/seed tests plus two capture-config tests pass. Ubuntu Node 24
passes all 185 offline tests; Windows passes 184 with one Linux-only skip.
The protected additive setup was approved as an authorized Bob test operation
and merged in C3 fixture PR44; live scenario proof is tracked in M-25.

**Depends on:** None.

**Owns:** `test/e2e/arena-c3-template.ts`,
`test/e2e/arena-c3-template/reviewer.ts`, `test/core/arena-c3.test.ts`;
parent integrates `test/e2e/setup-c3-test-repository.ts` and
`docs/test-repository.md`. `AGENTS.md` Layout only if needed.

**Work:** Supply dependency-free Node 24 seed, per-scenario namespaces mapped
to §6, branch-independent `c3-node-tests`, setup and readback commands for M-25.
Protect main with required `c3-node-tests` bound to GitHub Actions app, one
approval, stale dismissal, conversation resolution, no force pushes, deletion
or admin bypass. Serialize `workflow_run` review per branch; load reviewer
(prefer `reviewer.mjs`) only from trusted default branch, never check out or
execute PR code. After latest current-head CI succeeds, request changes for
missing/blank `reviews/<number>.md`, otherwise approve that exact SHA.
Bound pagination and deduplicate by head and reviewer marker.

**Done when:** Windows isolated root `node test/e2e/setup-c3-test-repository.ts --dry-run`
and `node --test test/core/arena-c3.test.ts`, plus `npm run typecheck` and
`npm test` there and in Node 24 Ubuntu CI, pass offline. For §6 7–9 fixture
support (C-06/C-08, A-08–09), reproduce identical seed in disposable roots,
run `node --test` there on unrelated branch names, detect broken scenario
content, clean up even on failure. Check workflow trust and protection settings;
failed/stale CI, moved heads, incomplete pagination and duplicate events
produce no review. Missing note then corrected head gives one request then
one pinned approval. No live access required.

#### M-25 — Validate protections and route future proofs (parent)

**Status:** Machine work complete. Seven installed files, protection/app
binding and Bob access verified; repeat apply performs no writes. Operator
PR46 proved missing-note request, corrected-head approval, native stale
dismissal and a new exact-head approval, then closed only its own PR/branch.
Future capture defaults and overrides are consistently isolated.
The final human batch explicitly deferred dedicated OAuth migration and
third-account sign-in. Keep the current working app and verified grants;
neither deferred item is claimed as executed.

**Depends on:** M-24.

**Owns:** Isolated `dunalduck0/archon-lite-arena-c3` setup, new sanitized
`docs/versions/evidence/` setup capture, `test/e2e/live-{capture-supervisor,scenario-screenshots}.ts`,
planned `test/core/arena-c3-config.test.ts` and `test/e2e/arena-c3-config.ts`.

**Work:** First prove unverified Actions approval permission and app-binding
support, exact owner/repo, seed state and Bob write access via Windows
root `node test/e2e/setup-c3-test-repository.ts --preflight`. Stop on mismatch; record
unsupported binding explicitly. Use only this repo for setup. Configure future
producer defaults and explicit overrides consistently across session inputs,
GraphQL and lost-response targeting; retain configurable `ARCHON_GITHUB_CLIENT_ID`.
Preserve historical URLs, snapshots, evidence and offline examples.

**Done when:** From Windows root `node test/e2e/setup-c3-test-repository.ts --apply`
then `node test/e2e/setup-c3-test-repository.ts --verify` record protection readback
and a unique operator PR's successful CI → request → corrected-head CI →
approval, with old approval invalid on head change. Bound waits; close only
owned temporary PRs and remove scratch branches even on failure. Missing
protection or wrong SHA fails. `node --test test/core/arena-c3-config.test.ts`
and `npm run typecheck` prove default/override selection and reject malformed
targets offline. §6 2, 7–9 prerequisites only (C-02/04/06/08, A-06/08/09);
leave product attribution to DELIVERY-EVIDENCE.

#### M-26 — S8 inline review repair (code-feature)

**Status:** S8/S8B/U4 independently passed round 5. The subsequent S7 shell
regression was corrected and freshly proved on
`cbe8266b37ffca198169564f88a8adc30dce005d`. Local/Ubuntu gates and real
rootless pinned-image command forwarding pass. S4 remains explicitly
UNTESTED by user deferral; historical review limitations below remain explicit.
No live access, deployment or publication was done by worker.

**Depends on:** None. The only required input is the integrated, tested
quota-safe runtime at `6c14b434219ffa0895e5743d79104ba946905a02`, already
present in the current source. No milestone acceptance, setup or publication
is required to fix the defect preventing live S8 completion.

**Owns:** `src/github/`, `src/sessions/{index,types,postgres-backend}.ts`,
`src/agent-tools/{index,types}.ts`, `src/copilot-adapter/index.ts`,
`test/core/{github-live,github-pr,agent-tools,copilot-adapter}.test.ts`,
`test/helpers/{memory-github-backend,copilot-fixtures}.ts` for this path only.

**Work:** First reproduce #1 offline with existing GitHub HTTP and SDK
fixtures. Verified by inspection: C-08 counts `isResolved` only; C-02 waits
on `open` before repair. Apply [Flows 4 and 7](../../design-docs/design.md#4-live-pr-lifecycle-reconciliation-repair-budget-and-sha-pinned-merge):

- Extend existing paginated observations with bounded C-07-redacted unresolved
  thread IDs, comment identity, author, location and text bound to the observed
  PR head. Keep incomplete observations fail-closed, existing priority polling,
  quota/backoff and OAuth scopes (no `read:org` or new polling loop).
- Route actionable feedback, including bot `COMMENTED`, through C-02's durable
  same-PR repair path to the original author's C-03 continuation as untrusted
  context, not authority or a review decision. Deduplicate unchanged feedback
  across polls, pushes, own replies and recovery; share the three attempts
  with CI and requested changes. Block unresolvable/out-of-scope requirements
  with a next action.
- Extend C-06 `github.replyToPullRequest` with explicit single-thread actions
  on create/resume. Allow a contextual inline answer without a commit and
  explicit resolution only of the addressed conversation. One C-08 mutation
  per action; fence each by active attempt, original author, run-owned repo,
  PR, branch, fresh head and thread membership. Journal intent/outcome in
  C-02 separately per effect; bind retries to scope, action and payload.
  Never bulk-resolve on push, approve, dismiss reviews or relax merge guards.

**Done when:** For target §6 S8/S9 (INV-3/4/5/8; A-05/06/07/09), isolated
Windows Node 24 worktree root passes `npm run typecheck`,
`node --test test/core/github-live.test.ts test/core/agent-tools.test.ts test/core/github-pr.test.ts test/core/copilot-adapter.test.ts`,
`npm test` and all 12 `npm run test:e2e` journeys (exclusive 127.0.0.1:4301,
`/login` ready; dispose fresh Edge profiles, server and worktrees even on failure).
Use the existing offline doubles and real component path to prove:

- Green CI + genuine approval + one unresolved Copilot `COMMENTED` queues
  one repair with safe context. Explain why the requested 60-second test stays,
  reply and explicitly resolve; only fresh clean checks, real required approval,
  zero unresolved threads and permitting branch rules allow squash merge at
  `expectedHeadSha`. Resolution alone never supplies approval.
- Duplicate feedback, throttling and manual approval waits cost no further
  attempts. Preserve CI/review regressions, third-pass approval then merge,
  fourth distinct repair blocked, moved-head rejection and lost-merge recovery.
- Foreign PR/thread, changed branch/head, stale attempt or conflicting retry
  cannot mutate. Simulate response loss separately for reply and resolution:
  reconcile remotely before further writes, never duplicate a confirmed effect
  and block ambiguity across restart. No secret reaches storage, logs or model.

Live grant support and acceptance remain unverified: parent alone verifies
Linux/live S8/S9 after the independent tester releases the frozen build.

### Progress log — v2.1 extension

- 2026-12-21 — USER PAUSE — Final Windows typecheck, 151 passing offline tests
  plus one Linux-only skip, and 12 disposable headless Edge journeys passed
  (evidence 29–30). Ubuntu Node 24 passed all 152 tests (evidence 31).
  Preserve the 19:07:56Z live build; finish source publication only.
- 2026-12-21 — PLAN UPDATED IN PLACE — M-23–25 added. Verified from
  [26](../../versions/evidence/26-v21-quota-deployment.txt) and
  [27](../../versions/evidence/27-v21-quota-tight-deployment.txt): tighter
  deployment 19:07:56Z, first five minutes 15 Alice HTTP calls (9 REST 200,
  3 REST 403, 3 GraphQL cost 1 each). Two separate free `/rate_limit` samples:
  shared core Used 955→1034 (+79 not exclusively c3), GraphQL 1368→9 across
  reset. Parent reports Ubuntu 152 passed, Windows 151 passed/1 Linux skip
  before final logging tweak; final gates, local Edge and publication pending.
- 2026-12-21 — [28](../../versions/evidence/28-v21-isolated-repo-access.txt)
  verifies Bob identity, stored-grant acceptance and write access without new
  sign-in. Parent reports public empty repo; no repeat invitation. Shared #46
  rerun retained old SHA and failed c5 branch assertion; not a c3 fixture gate.
- 2026-12-21 — PLAN UPDATED IN PLACE — M-26 targets existing S8/S9 only.
  Parent reports `dunalduck0/archon-lite-arena-c3#1` at `befbcaa1848b709267ba38346a2599704d732ecf`
  green and approved but blocked by one inline conversation on frozen `6c14b434`
  (source `1b1a237b` adds fixture evidence only). No live acceptance claimed.

**Goal:** Deliver the [v1.3 design](../../design-docs/design.md): eliminate all stand-ins and in-memory DB fallbacks from `src/` (enforced by `A-01-NO-STANDIN`), tighten `A-01-DB-BOUNDARY` so `github` has zero `pg` imports, separate and independently verify GitHub vs Copilot credentials, and implement host-capacity concurrency, checksummed backup/restore with reconciliation, and isolation-failure suspension.

## M-18 — v1.3 Production Hardening & Zero Stand-Ins in `src/` (DONE)

- **Removed all runtime stand-ins & in-memory DBs from `src/`:** Deleted `src/copilot-adapter/fixtures.ts`, `src/github/{memory,postgres}-backend.ts`, `src/identity/memory-backend.ts`, `src/memory/memory-backend.ts`, `/auth/standin`, and `/standin/github/pr-state`. Moved all test doubles to `test/helpers/` (`test-app.ts`, `copilot-fixtures.ts`, `standin-github.ts`, `standin-devcontainer.ts`, `memory-{identity,memory,sessions}-backend.ts`). Enforced via `A-01-NO-STANDIN` and tightened `A-01-DB-BOUNDARY` in `test/architecture/checker.ts`.
- **Independent GitHub vs Copilot credentials:** Updated `src/identity/index.ts` and `src/web/index.ts` to verify GitHub `repo` scope and Copilot entitlement (`/copilot_internal/v2/token`) independently (`grant: "github" | "copilot" | "all"`), and added `GET /api/credentials` + CSRF-protected `POST /api/credentials/revoke`.
- **§5 NFRs:** Implemented `src/sessions/capacity.ts` (host CPU/RAM measurement + host-wide `maxConcurrentRuns` semaphore in `src/sessions/index.ts`), `src/isolation-guard.ts` (startup/runtime isolation checks suspending admissions and workspace/GitHub writes with `503 IsolationSuspendedError`), and `src/backup-restore.ts` (checksummed `runBackup()`/`runRestore()` with mandatory reconciliation).
- **Verification:** `npm run typecheck` (0 errors) and `npm test` (114/114 passing, including `test/architecture/` and `test/core/v13-nfr-and-credentials.test.ts`).

---

<details>
<summary>Previous v1.2 plan (M-01–M-17)</summary>

# Archon-Lite v1.2 implementation plan

## Execution policy

- After explicit approval, deliver one independently verifiable change per milestone in an isolated Windows worktree. Local delivery here: no PRs, optional local review. Each milestone owns this log and `AGENTS.md` Layout in sequence. Record results separately from planned checks.
- **Verified baseline:** M-01–M-16 DONE. M-15/M-16 delivered Device Flow and live Git/REST code, not live proof. `src/copilot-adapter/` pools clients and registers tools on create/resume but defaults offline and lacks isolated environments and input/permission handlers. Installed SDK `dist/types.d.ts` and `client.js` support session filters and callbacks on both paths. C-02 binds SDK IDs but reads one artifact root; C-06 lists 14 tools. M-14 LAN evidence used substitutes; `ubuntu-harness.ts` still pins them.
- **Unverified:** Actual SDK subprocess isolation and callback behavior, current LAN/PG/Docker readiness, real grants after restart, Copilot access and arena permissions/rules. T-04 owns these proofs. Missing access or incomplete evidence blocks M-17, never counts as a pass. No project writes; arena changes require separate owner consent.
- **Every milestone:** Windows worktree root `npm ci`, `git diff --check`, `npm run typecheck`, `npm test`, `npm run test:e2e`; Ubuntu Node 24 [CI](../../../.github/workflows/ci.yml) checkout root after cache warm-up with `npm_config_offline=true`: `npm ci --offline --no-audit --no-fund`, `npm run typecheck`, `npm test`. Require zero exits; no external network, browser, SSH, LAN, Docker or database service in `npm test`.
- **Harness policy:** from the Windows root reuse `node src/index.ts`, bounded `/login` readiness and fresh disposable headless Edge profiles. Windows `127.0.0.1:4301` omits `DATABASE_URL`; Ubuntu via `copilot-dev@homeserver-dev` uses private rootless `c3-postgres` (`--memory=1g`, `127.0.0.1:4332`). Serialize shared staging, ports and Docker namespace before deployment; refuse conflicts, isolate databases, worktrees and artifacts per run under temporary roots (`~/arena/c3/runs/` remotely). Even on forced failure close streams, processes and profiles, release ports, remove only owned resources and require a clean rerun. Retain only sanitized failure evidence.

## Test approach

Reuse architecture fixtures for import, driver and SDK ownership. Unit-check configuration and permission decisions; integrate real stores, adapter, tools, temporary files, Git and HTTP/SSE with synthetic secrets. Offline substitutes: SDK client or offline Copilot, GitHub Device/REST responses or stand-ins, bare remote, clock and Docker runner. Reuse Windows Edge journeys and Ubuntu HTTPS/PostgreSQL/rootless Docker recovery tests. One separately authorized Edge run with real services proves live behavior; Alice and Bob complete their own grants and human reviews.

## Roadmap

```mermaid
flowchart LR
  subgraph Core["v0.1 Core · complete"]
    M01["M-01 Offline session runs"]
  end
  subgraph Browser["v0.1 Browser · complete"]
    M02["M-02 Local Sessions in Edge"]
  end
  subgraph Durability["v0.2 Durable execution · complete"]
    M03["M-03 Recoverable session runs"]
  end
  subgraph Delivery["v0.2 Browser and deployment · complete"]
    M04["M-04 Edge controls and LAN recovery"]
  end
  subgraph Access["v0.3 Workspace access · complete"]
    M05["M-05 Admitted browsers"]
  end
  subgraph Sharing["v0.3 Shared execution · complete"]
    M06["M-06 Authored Sessions"]
  end
  subgraph Recovery["v0.3 Durable workspace · complete"]
    M07["M-07 PostgreSQL recovery"]
  end
  subgraph Storage["v0.4 Safe shared history · complete"]
    M08["M-08 Redacted Sessions and Memory"]
  end
  subgraph Tools["v0.4 Agent workflow · complete"]
    M09["M-09 Bounded tools and live notes"]
  end
  subgraph Workspace["v0.5 Offline workspace · complete"]
    M10["M-10 Durable edits and isolated commands"]
  end
  subgraph Evidence["v0.5 Edge and deployment · complete"]
    M11["M-11 Bob on Windows and Ubuntu"]
  end
  subgraph DeliveryPR["v1.0 Recoverable delivery · complete"]
    M12["M-12 Author-bound PR lifecycle"]
  end
  subgraph SharingUI["v1.0 Shared results · complete"]
    M13["M-13 Live PRs and safe Files"]
  end
  subgraph LAN["v1.0 Private deployment · complete"]
    M14["M-14 HTTPS and recovery in Edge"]
  end
  subgraph SignIn["v1.1 Admitted workspace · complete"]
    M15["M-15 Device Flow and shared UI"]
  end
  subgraph Remote["v1.1 Author-bound delivery · complete"]
    M16["M-16 Live GitHub and Edge"]
  end
  subgraph Live["v1.2 Live execution"]
    M17["M-17 Per-author Copilot in Edge"]
  end
  M01 --> M02
  M01 --> M03
  M02 --> M04
  M03 --> M04
  M04 --> M05
  M05 --> M06
  M06 --> M07
  M07 --> M08
  M08 --> M09
  M09 --> M10
  M10 --> M11
  M11 --> M12
  M12 --> M13
  M13 --> M14
  M14 --> M15
  M15 --> M16
  M16 --> M17
```

## Milestones

Completed M-01 (offline session runs) and M-02 (local Sessions in Edge, depends on M-01) retain their original scope and gates in the [v0.1 plan](../../versions/plan-v0.1.md). The log below records delivery.

Completed M-03 (recoverable session runs, depends on M-01) and M-04 (Edge controls and LAN recovery, depends on M-02 and M-03) retain their original scope in the [v0.2 plan](../../versions/plan-v0.2.md). The log records the actual Ubuntu command.

<details>
<summary>Completed v0.3 milestones M-05–M-07 (historical scope and flow numbers only)</summary>

### M-05 — Admitted browsers

**Depends on:** M-04.

**Owns:** planned `src/identity/`, `src/index.ts`, `src/web/`, `package.json`, `package-lock.json`, `test/architecture/` and fixtures, `test/core/` identity checks, `test/web/`, `test/e2e/` including planned remote database fixtures, `README.md`.

**Work:**

- First extend the Ubuntu harness: via noninteractive SSH as `copilot-dev` on `homeserver-dev`, verify Node 24+, exclusive app port and rootless Docker. Automate provisioning/validation of open-source PostgreSQL `c3-postgres` (`--memory=1g`, only `127.0.0.1:4332`, no LAN listener). Require bounded readiness and a successful connection to a fresh run database before migrations; refuse conflicts or unsafe existing containers. Stage source, manifests and remote checks under unique `~/arena/c3/` paths instead of shared PID/data files. Provision image and Linux cache before offline testing; verify `npm ci --offline --omit=dev --no-audit --no-fund` there.
- Deliver C-04 with `DATABASE_URL` startup migrations for `identity_*` or atomic memory mode when omitted. Verify GitHub OAuth and stand-in identities by `githubId`, never admitting on login. Exercise `ARCHON_ADMITTED_GITHUB_IDS` with explicit `ARCHON_OWNER_GITHUB_ID` and first-seed fallback. Implement `isAdmitted`, `listMembers`, owner-only `admitMember`, `setAdmissionCap`, `revokeAdmission` and typed errors. Serialize cap and roster changes; preserve revocations on restart. Separate browser sessions, admission and independently revocable `copilotToken`/`githubToken` grants with change notifications for M-06. Keep multi-user execution offline until M-06; never share the legacy process token.
- Wire `createWebServer({ identity, sessions, host, port })` after migrations. Deliver Flow 1 login/callback, signed HTTP-only `SameSite=Lax` cookie, footer avatar menu and CSRF logout. Check access before protected reads/writes, replay and every emission, plus periodic checks for idle SSE; close invalid streams without affecting accepted runs. Extend A-01 fixtures for `web` → `identity`, `sessions` → `identity`, entrypoint wiring, forbidden reverse edges and PostgreSQL driver imports outside C-02/C-04.
- Adapt both harnesses and existing journeys to sign in. Start with `npm start` locally at `127.0.0.1:4301` without `DATABASE_URL`, `node src/index.ts` remotely with `HOST=192.168.1.55`, `PORT=4302` and private `DATABASE_URL`; check exact listeners and bounded `/login` readiness directly from Windows, no forwarding. Keep existing isolated C-02 JSON restart proof until M-07. Document configuration, stand-in isolation, startup and cleanup. Use real C-04 owner operations in fixtures, not a test-only HTTP privilege bypass.

**Done when:** Every-PR gates (`npm run typecheck`, `npm test` on Windows and CI) and Windows root `npm run test:e2e`, `npm run test:e2e:ubuntu` pass for Flows 1, 4 and continued work in Flow 3; A-01–A-04, A-06 access:

- In memory and on Ubuntu (remote integration included in Ubuntu script), competing admissions for the last slot admit one at initial 2 and after expansion to 10. Reject over-limit, non-owner changes and self-revocation. Reopen PostgreSQL with owner, cap, roster and independent grants intact. Unready DB or failed migration prevents startup, never falls back to memory.
- Edge shows login/theme before paint, cross-tab sync, admitted Home and only `not admitted` for outsiders even with spare capacity. Loopback covers tampered cookies, page redirect vs API/SSE `401`, revoked `401`/`403` across protected routes, no post-revocation bytes on busy or idle streams and denied reconnect. Invalid CSRF leaves access unchanged; valid logout ends only one browser. Logout and revocation leave queued/running work progressing for another admitted viewer. Forced failure satisfies browser cleanup policy.

### M-06 — Authored Sessions

**Depends on:** M-05.

**Owns:** `src/copilot-adapter/`, `src/sessions/` including snapshot formats, `src/index.ts`, `src/web/` including assets, `test/core/`, `test/web/`, `test/e2e/` shared journeys and fixtures, `README.md`.

**Work:**

- First exercise concurrent client creation and rotation through the existing SDK factory with locked SDK types. Replace process-token selection and singleton with C-03 `runPrompt(input, callbacks)` scoped by `userId` and explicit credential, `useLoggedInUser: false`, `retireUserClient(userId)` and `dispose`. Preserve cancellation, fixture triggers and typed redaction including `CopilotAuthError`. Connect C-04 notifications through allowed wiring so a stale client cannot serve new work.
- C-02 consumes authenticated actors from C-01, never form-supplied authors. Persist creator as initial holder, serialize `claimTurn` against `submitPrompt`, bind `authorId` at acceptance and check submitter on controls independent of holder. Resolve original credentials through C-04 at dispatch including Answer, Resume and recovery. Keep admission revocation distinct from grant loss. Carry metadata through summaries, snapshots and replay; retain FIFO, request deduplication and generation fencing.
- Deliver `POST /sessions/:id/turn/claim`, Claim turn and actor-correct live controls. Render Flow 2 Home rows and New session, combined single-member `creator`/`participant` with Me, `sort=updated` default plus `created`/`title`, `dir=asc`/`desc`. Count creator and submitters, not viewers or claim alone. Document grants, control boundaries and bookmarkable views.

**Done when:** Every-PR gates (`npm run typecheck`, `npm test` on Windows and CI) and Windows root `npm run test:e2e`, `npm run test:e2e:ubuntu` pass for Flows 2, 3 controls and 4; A-01–A-04, A-05 fencing, A-06:

- Both Edge targets show shared history and SSE across Alice/Bob profiles, `303` creation, bookmarked combined filters and correct sort order. Before claim Bob cannot submit; after claim he queues behind Alice but cannot control her runs. Alice can still Answer, Stop and Resume hers. Direct requests confirm `TurnOwnershipError`/`RunOwnershipError` → `403` without mutation, including forged authors; racing claims leave one holder. Retain `200`/`201` retries, `409` conflicts, `400`/`404`, safe `500` and hostile Markdown regressions.
- SDK observations distinguish original authors even after handoff. Rotation retires only the affected client before reuse; missing/revoked Copilot grant fails only its author's run with `Copilot authorization failed`, no token leak or fallback. GitHub grant loss alone does not substitute or remove Copilot credentials. Stale callbacks cannot publish or dispatch.

### M-07 — PostgreSQL recovery

**Depends on:** M-06.

**Owns:** `src/sessions/` including migrations and persistence, `src/index.ts`, `src/web/index.ts` async callers, `test/core/`, `test/web/`, `test/e2e/` including remote integration and cleanup probes, `README.md`.

**Work:**

- First use M-05's isolated Ubuntu database to prove migration, rollback and reopen of an authored C-02 session beside `identity_*`. Replace JSON with C-02-owned `sessions_*` via `DATABASE_URL`; retire `ARCHON_DATA_DIR` from runtime, harnesses and instructions. Keep memory when omitted. Move disk-only recovery checks to real PostgreSQL, retaining offline lifecycle and replay checks.
- Await both migrations and `recover` before listening; drain/dispose stores and clients on shutdown. Adapt synchronous callers so committed ownership, turns, request lookup, queue, questions, runs and 500-event log agree before acknowledgment, publication or dispatch. Preserve A-05 across asynchronous writes, cancellation and restart. Document deployment, readiness, restart and non-durable local mode.
- Extend the LAN journey to restart the actual Node process on the same database with distinct holder and authors. Correlate Edge session IDs with durable state via real component reads. Reuse the admission, ownership and cleanup journeys against the complete PostgreSQL app.

**Done when:** Every-PR gates (`npm run typecheck`, `npm test` on Windows and CI), Windows root `npm run test:e2e` (memory) and `npm run test:e2e:ubuntu` (direct `http://192.168.1.55:4302`) pass for Flows 1–4, A-01–A-06:

- Ubuntu restart preserves roster, revocation, holder, participants and authors. Interrupted `running` requeues with fresh `attemptId` under its author; queued work finishes once in order, waiting remains answerable only by its author, stopped/blocked/finished/failed stay put. Use distinguishable author grants to expose wrong-client recovery.
- Real failed writes expose no uncommitted state or events. After reopen identical retries return the original run, changed content conflicts; `Last-Event-ID` replays strictly later `id: <seq>` then live, missing/malformed/evicted cursors get `session.snapshot` then live. Failure during restart leaves no owned listener, profile or database after cleanup and permits immediate rerun.

</details>

<details>
<summary>Completed v0.4 milestones M-08–M-09 (historical scope and flow numbers only)</summary>

### M-08 — Redacted Sessions and Memory

**Depends on:** M-07.

**Owns:** planned `src/redaction/`, `src/memory/`; `src/sessions/`, `src/copilot-adapter/errors.ts`, `src/index.ts`, `test/architecture/` including fixtures, `test/core/`, `test/web/entrypoint.test.ts`, `test/e2e/ubuntu-pg-check.ts`, `test/e2e/ubuntu-harness.ts`.

**Work:**

- First reproduce leakage with synthetic split deltas and exercise a redaction failure through real sinks. In the isolated Ubuntu check prove migration alongside v0.3 data, PostgreSQL full-text and substring-only matches, rollback and reopen before relying on C-05.
- Deliver zero-dependency C-07 for every family in the design’s Fail-closed secret redaction decision. Replace adapter-only masking and guard startup/shutdown diagnostics. Apply `redactText`, `redactForStorage` and `redactForLog` before mutations or emission; provide `redactForDisplay` for M-09. Evaluate accumulated assistant content before releasing safe deltas, including interrupted streams. Cover prompts, answers, questions, run copies, turns, events and errors, not just final text.
- Implement C-05 `migrate`/`dispose`, `search`, `query`, `read`, `write` in memory and on `memory_entries`; wire `DATABASE_URL` migration before recovery and disposal on exit. Preserve source, author and timestamps. Apply `authorId`, `createdAfter`/`createdBefore`, `sourceSessionId` before `limit` without requiring text. Deduplicate `(sourceRunId, requestId)` atomically without retaining raw secrets.
- Extend C-02 with `searchSessions` passages, `querySessions` (`status`, `creatorId`, `participantId`, `createdAfter`/`createdBefore` and nullable `repository` before limit), `readSessionSlice` and `appendAgentNote`. Reuse serialized commit, rollback and replay for current-session `kind: 'agent_note'` attributed to the active run and author, fenced by `attemptId` and unique by `(runId, requestId)`. Provide the active-attempt guard M-09 needs through **both** write commits without importing memory into sessions.
- Extend the checker and positive/negative fixtures for exactly the A-01 diagram and entrypoint wiring, including planned `agent-tools`, leaf isolation, forbidden reverse edges and cycles. A-01-DB-BOUNDARY allows `pg` only in `identity`, `sessions`, `memory`.

**Done when:** Windows root and Linux CI `npm run typecheck`, `npm test` plus Windows root `npm run test:e2e:ubuntu` pass for Alice’s §6 decision and restart scenarios at the store boundary (Flows 2–5; A-01, A-02, A-04–A-07):

- Invalid graphs fail the intended rule. Synthetic secrets become `[REDACTED]` without leaking fragments in rows, replay or logs. `RedactionError` leaves no failed write, publication or raw diagnostic; display failure yields `[CONTENT WITHHELD: REDACTION FAILED]`. Migration failure prevents listening.
- Matching entries beyond nonmatching rows survive small limits. Invalid/missing inputs yield C-02/C-05 typed errors. Concurrent retries and reopen preserve one attributed entry per key; changed input conflicts even when masking would look identical. `StaleAttemptError` or failed commit leaves no note, extra event or run. Verify directly through stores, without registered tools.

### M-09 — Bounded tools and live notes

**Depends on:** M-08.

**Owns:** planned `src/agent-tools/`; `src/index.ts`, `src/sessions/`, `src/copilot-adapter/`, `src/web/` including assets, `test/core/`, `test/web/`, `test/e2e/`, `README.md`.

**Work:**

- First capture creation and resumed registrations through the existing SDK client factory against locked types. Drive a display failure through real HTML/SSE and run the shared journey against the staged Ubuntu app to expose missing bindings, unsafe rendering or lost writes.
- Wire C-06 at the entrypoint, not by reverse imports. C-02 supplies immutable `sessionId`, `runId`, `attemptId`, `authorId`, `authorLogin` to C-03 for each start, resume and recovery. Register `sessions.search`, `sessions.query`, `sessions.read`, `sessions.write`, `memory.search`, `memory.query`, `memory.read`, `memory.write` on the original author’s isolated client. Use M-08’s bounded reads, filters, retry keys and commit fence; return only redacted shared content, including safe errors.
- Make `[fixture:tool-workflow]` invoke those same handlers and use actual results in Alice’s §6 journey. C-01 renders distinct agent notes on behalf of `@authorLogin`, never human turns. Apply C-07 before safe Markdown and SSE serialization, including legacy content, replay and snapshots. Keep C-04 admission checks on live delivery. Document offline launch, tool scope and failure markers.
- Share the journey across Edge runners. Target Windows `127.0.0.1:4301` without inheriting `DATABASE_URL` (current harness selects 4310–4329; support the design endpoint and refuse collisions). Correlate Ubuntu browser IDs with real persisted entries and notes across process restart. Exercise withholding with controlled test inputs, never a production bypass.

**Done when:** Windows root and Linux CI `npm run typecheck`, `npm test` and Windows root `npm run test:e2e`, `npm run test:e2e:ubuntu` pass for Flows 1–5, A-01–A-07, including §6 shared history, turn handoff, Stop, lost access, Alice’s decision and restart within v0.4:

- Both Edge targets find and read an earlier decision, record and read it in Memory, list Alice’s entries without text despite competing rows, and retry a note with exactly one attributed live and reloaded note and no new run. Ubuntu retains one corresponding `memory_entries` row and note after restart. Streaming, reconnect and reload show the redaction or withholding marker, never a split secret or executable markup.
- Offline SDK and HTTP/SSE checks reject malformed or forged scope (`AgentToolInputError`, `AgentToolScopeError`), cross-session writes and attempted control changes. Race Stop against both writes: stale handlers cannot commit or trigger actions, fresh bindings retain the author after handoff. No SQL, credentials or private records escape even on failure; revoked viewers receive no further events.

</details>

<details>
<summary>Completed v0.5 milestones M-10–M-11 (historical scope and flow numbers only)</summary>

### M-10 — Per-run Git worktrees, workspace tools and DevContainerRunner (offline)

**Depends on:** M-09.

**Owns:** `src/sessions/` including PostgreSQL migration, `src/agent-tools/` including both runners, `src/copilot-adapter/` including offline fixtures, `src/index.ts`, `test/core/`, `test/web/` including entrypoint checks, `README.md` (configuration and local launch).

**Work:**

- First exercise a temporary local Git source and independent run repos on Windows and Linux, including an escaping directory link (Windows junction). Extend the SDK registration fixture to invoke workspace handlers on create/resume, including a startup rejection consumed by the SDK. Establish failing cases for lost edits, missing bindings and completion instead of blocking. Isolate roots per test and remove them even on failure.
- C-02 provisions `<ARCHON_WORKTREES_DIR>/<runId>/` at run start from operator `ARCHON_REPO_PATH` (local bare/source) or an isolated Git repo. Keep untrusted repo configuration, hooks and shared Git metadata from granting host access. Add nullable `worktree_path TEXT` to new and existing `sessions_runs`; round-trip optional `worktreePath` through capture, save, load and recovery. Commit the binding before tool dispatch, support old null rows on first use, validate containment on reuse and never reset existing edits on retries, Resume or recovery. Keep host paths out of shared tool results.
- Extend the frozen C-02 context in Flow 3 with `worktreePath`; forward the attempt's `AbortSignal` through C-03. Wire all 11 C-06 tools via `src/index.ts` on create and resume. Reject forged scope, missing roots, absolute/traversal paths and escaping links including parent replacement on write. Fence `workspace.writeFile` through commit and check authority before `workspace.readFile` and command dispatch. Prevent concurrent container changes bypassing containment; keep Stop responsive.
- Implement `workspace.runCommand(command, args)` only through injectable `DevContainerRunner`. Select real `DockerDevContainerRunner` independently of Copilot mode; provide explicit offline test injection for the stand-in, never a fallback. Enforce the [C-06 profile](../../design-docs/design.md#components-and-contracts) and A-08: `c3-dev-<runId>-<seq>`, fixed operator `ARCHON_DEVCONTAINER_IMAGE` (default `node:24-alpine`), non-root `--user`, `--network=none`, `--memory=512m`, `--cpus=1`, `--pids-limit=128`, bounded timeout, only `<worktreePath>:/workspace` rw. Treat command and args as container input, not host shell or Docker options. Reject model image overrides and never honor `.devcontainer/devcontainer.json`. No host secrets, server environment, control sockets or sibling mounts. Run `docker rm -f` on exit, partial startup, timeout and abort; prevent stale containers writing into a resumed attempt.
- Address the design's abrupt-crash risk before recovery: identify and clean up only owned orphan containers before reusing a workspace. Exercise this with the recording CLI, including an unrelated container that must remain untouched.
- Route `DevContainerStartupError` to C-02's fenced blocked callback independently of SDK error handling, without reverse imports. Preserve a redacted explanation and next action through existing `errorMessage`; never execute on host. Apply C-07 to file results, stdout/stderr across chunks, errors and diagnostics. Provide deterministic offline Copilot steps using actual tool results for edit, interruptible command, resumed test **without rewriting**, and startup failure. Document runner choice, Git and storage prerequisites, `npm start` and shutdown using the Edge gate endpoints.

**Done when:** Windows root and Node 24 CI checkout `npm run typecheck` and `npm test` pass the §6 Bob removal/startup and Alice recovery scenarios at the offline boundary (Flows 3–6; A-01 including A-01-DB-BOUNDARY, A-04–A-08; INV-3/4/6/8). Existing graph, cycle and driver negatives still fail their intended rules.

- Two runs cannot read or change one another or the source. Invalid paths and stale handlers neither alter files nor launch commands. Stop invalidates the old attempt; a fresh original-author binding reads the same edit after simulated removal. Existing Sessions and Memory handlers remain available.
- Recorded Docker calls match the profile and remove on success, command failure, timeout and Stop. Startup rejection leaves only `blocked` with safe guidance, no later completion or host command. Split synthetic secrets on both streams yield `[REDACTED]` without fragments; redaction failure withholds output and raw diagnostics. No claim of real Docker or database durability yet.

### M-11 — Windows Edge and real Ubuntu rootless Docker E2E

**Depends on:** M-10.

**Owns:** `test/e2e/` including `e2e.test.ts` (Windows entrypoint), `harness.ts`, `journeys.ts`, `ubuntu.e2e.ts`, `ubuntu-harness.ts`, `ubuntu-pg-check.ts` and cleanup probes; `README.md` (two-host verification).

**Work:**

- First run Bob's failing Windows journey through the M-10 injection. Before relying on Ubuntu, serialize shared staging, ports and Docker namespace; refuse pre-existing `c3-dev-*` conflicts. Automate Git, rootless Docker 29, `node:24-alpine` availability, enforced resource limits and non-root read/write access to a disposable bind under the actual user mapping. Resolve permissions within owned worktrees without root or broader mounts. Exercise migration from pre-column data and reopen on private PostgreSQL. Fail clearly on unmet prerequisites, never skip or substitute Docker.
- Extend the Edge gates above with unique `ARCHON_WORKTREES_DIR` and local repo fixtures. On Windows simulate container disposal; on Ubuntu select real Docker despite offline Copilot. Drive Bob's actual handlers via the shared journey. Observe the edit and running command before Stop, verify removal before Resume, then run a fresh test dependent on the edited bytes. Correlate browser run ID, `sessions_runs.worktree_path`, disk and container identity. Restart Node against the same database and root with stopped and interrupted work; check preserved edits before any new write, original author and fresh attempt for recovered work.
- Inspect actual containers while running and exercise isolation inside them. Verify the complete M-10 profile, distinct container IDs, denied PostgreSQL loopback and LAN access, and absence of socket, synthetic host credential/environment markers and a sibling run's sentinel. Exercise normal exit, timeout and Stop. In a separate launch use a failing fixed image on Ubuntu and startup rejection on Windows; use a harmless execution marker to detect host fallback. Record only sanitized observations.
- Check disposal before harness cleanup so leaks fail even if subsequently removed. Include forced failure during a running command; finally stop the server, remove only owned containers and test resources, and enumerate all running and stopped `c3-dev-*` on `homeserver-dev`. Document prerequisites and rerun procedure.

**Done when:** Windows worktree root `npm run test:e2e` and `npm run test:e2e:ubuntu` pass at the Edge gate addresses, alongside both offline gates, for §6 Bob after removal and Alice after restart (Flows 3–6, A-03–A-08; INV-1/3/4/6/8). Both browsers show the surviving edit and passing resumed test, masked output and live/reloaded `blocked` guidance on startup failure with no host marker. Ubuntu additionally proves real isolation, restart without waking stopped work, no secret fragments in stored events, turns or logs, and zero `c3-dev-*` after teardown including forced failure. A missing limit, unexpected access, reused container, lost edit or leak fails the suite; immediate clean rerun succeeds.

</details>

<details>
<summary>Completed v1.0 milestones M-12–M-14 (historical scope and flow numbers only)</summary>

### M-12 — Author-bound PR lifecycle through recovery

**Depends on:** M-11 (isolated workspaces and remote PostgreSQL harness).

**Owns:** planned `src/github/`; `src/index.ts`, `src/sessions/`, `src/agent-tools/`, `src/copilot-adapter/`, `src/web/index.ts` (event serialization), `test/architecture/` including fixtures, `test/core/`, `test/web/`, `test/e2e/ubuntu-{harness,pg-check}.ts`, `test/e2e/ubuntu.e2e.ts` (suite cleanup), `README.md`.

**Work:**

- First expose the missing SDK ID on create/resume through the injected SDK client and reproduce a lost create response across two real PostgreSQL store opens using the existing remote integration entrypoint. Automate exclusive staging and failure cleanup before relying on it. Give the GitHub stand-in a repeatable fixture that holds the response after its own commit, observable from the remote harness for M-14 without timing guesses. Persist the trusted C-03 SDK session binding per C-02 run for repair, restart and M-13; legacy runs without a binding must not borrow one.
- Wire C-08 per [contracts](../../design-docs/design.md#components-and-contracts) in memory or `github_*`, migrate before recovery and dispose on exit. Extend graph, cycle and `pg` fixtures for exactly `sessions` → `github`, `agent-tools` → `github`, `github` → `redaction` plus entrypoint wiring. Separate C-02 observation access from C-06 write access. Exercise all four C-08 typed errors and C-07 storage/log withholding.
- Register `github.{pushBranch,openPullRequest,mergePullRequest}` on create/resume. Use original repository, tested worktree commit and current author `githubToken` via C-02/C-04, never tool-supplied authority. Supply distinct synthetic grants and repository bindings in offline fixtures without restoring revoked grants on restart. Reuse attempt guards, C-07 and C-06 container tests. Record intended writes before dispatch and outcomes via `recordPrIntent`/`updatePrIntent` in `sessions_pull_requests` per the PR lifecycle decision; reconcile uncertain writes before retry, including `findPullRequestByIntent` on startup. Preserve already-sent outcomes without allowing stale attempts to act.
- Implement Flow 4 using `getPullRequestStatus`, `listSessionPullRequests`, committed `pr.updated`, replay and snapshots. Distinguish PR `waiting` from questions, release capacity and resume the author with findings. Exercise fixes, retest and push to the same branch via real handlers in C-03 offline fixtures. Deduplicate repeated observations; preserve shared `repair_attempts` across heads, Stop/Resume and restart. Recheck required reviews, checks, threads and branch rules against tested `headSha`; confirm merge before success. Document stand-in scope and restart behavior.

**Done when:** Every-milestone commands plus Windows root `node --test --test-name-pattern="Ubuntu PostgreSQL integration" test/e2e/ubuntu.e2e.ts` pass (real remote PostgreSQL, no LAN listener). §6 handoff, disconnect/restart, Alice's CI/review and changed-head/lost-response scenarios at the tool/store boundary; Flows 2–4, 6; A-01 including A-01-DB-BOUNDARY, A-02, A-04–A-09.

- Invalid graph/driver fixtures fail their intended rule. Forged scope, revoked GitHub grant, stale attempt or failed intent commit produces no write; safe service errors leave Bob unaffected. Stop cancels polling; late results cannot revive work. Reopen recovers one PR or blocks on ambiguity, never retries a confirmed merge or reveals raw findings/secrets.
- Mixed CI/review failures consume three persisted repairs total; approval after three can merge, a fourth required fix blocks with reason and next action. Duplicate polls cost nothing. A changed head rejects stale merge with `GitHubConflictError` (`409` conflict), requiring fresh validation. Pending review allows other work.

### M-13 — Live shared PR status and safe Files in Edge

**Depends on:** M-12 (committed PR observations, SDK bindings and reusable repair fixtures).

**Owns:** `src/index.ts`, `src/sessions/`, `src/copilot-adapter/` artifact fixtures, `src/web/` including assets, `test/core/`, `test/web/`, `test/e2e/{harness,journeys,e2e.test}.ts`, `README.md`.

**Work:**

- First reproduce missing viewer isolation with a disposable Edge profile and local request observer; exercise real temporary SDK folders, duplicate paths and escaping links including Windows junctions. Use the same C-03 fixture data and journey for Ubuntu. Document default and overridden roots and unredacted sharing.
- C-02 `listSessionArtifacts` and `resolveSessionArtifact` must use one deterministic virtual map exclusively from the run-bound SDK directories in the [Files decision](../../design-docs/design.md#decisions), never worktree scans. Cover `ARCHON_ARTIFACTS_DIR` and the `ARCHON_WORKTREES_DIR` default. C-01 renders collapsible Files, collision names and run/author/time metadata. Check admission for listing, viewer and raw requests; reject unsafe request paths before URL normalization can erase traversal. Keep artifact bytes outside conversation, logs and SSE.
- Deliver Flow 5 new-tab links, Markdown Preview/Code via A-03, static HTML Preview/Code with the decision's exact two-token sandbox, CSP and rewritten links, escaped highlighted text and inline images with protected `?raw=1`. Do not let raw mode bypass type or containment checks.
- Consume M-12 data on filtered Home and in **PRs (n)**. Carry safe marks, worst-state dot, badges, titles and isolated links through initial render, `pr.updated`, reconnect and reload. Reuse admitted SSE, including on Home; prevent late action responses overwriting newer state (M-11 race). Show pending review without Answer and exhausted-budget guidance without changing control authority.

**Done when:** Every-milestone commands plus Windows root `npm run test:e2e` pass on loopback for §6 shared sessions, handoff and Alice's PR, UI §9 filtered Home, three PRs, Bob's reports and traversal; Flows 1–2, 4–6; A-03, A-05–A-07, A-09.

- Two profiles see live and replayed changes without losing filters; zero PRs hides the menu, one failing among three shows red. Links open isolated tabs; revoked viewers lose updates and file access (`401`/`403`). No stale status after fast Resume.
- Bob sees Alice's unredacted synthetic report and `report-2.md` with correct attribution. Edge observes no script, form submission, same-origin access, top navigation or automatic remote loads; clicked links open without opener/referrer. Verify raw image CSP and `nosniff` including SVG. Binary entries stay unlinked; direct and raw requests for those, literal/encoded traversal, NUL, link escapes, worktree internals or unmapped files return `404`.

### M-14 — Private HTTPS deployment and recovery in Edge

**Depends on:** M-13 (shared PR and artifact journeys).

**Owns:** `src/index.ts`, `src/web/index.ts`, `test/web/`, `test/e2e/` including Ubuntu deployment, PostgreSQL correlation and forced-failure probes, `README.md`.

**Work:**

- First automate unique self-signed certificate generation on `homeserver-dev`, restricted key handling and exclusive `192.168.1.55:4343` readiness from Windows. Expose plaintext-only startup and missing `Secure` cookies before depending on TLS. Include clean teardown after failed startup.
- Implement C-01 `createWebServer({ identity, sessions, host, port, tls? })` via `node:https` with `ARCHON_TLS_CERT` and `ARCHON_TLS_KEY`, correct URLs and automatic `Secure` on cookie issuance and clearing. Preserve HTTP loopback without TLS. Replace Ubuntu HTTP assumptions throughout launch, readiness, restart, Docker isolation probes and teardown. Use Playwright `ignoreHTTPSErrors: true` only for the self-signed test endpoint, no tunnel. Document launch, private PostgreSQL, shutdown and rerun.
- Drive M-13 journeys against real Ubuntu stores and Docker. Interrupt Node after stand-in PR creation before local confirmation, reopen the same database and roots, and correlate Edge session, PR, author, repair count, worktree and SDK artifacts across recovery. Exercise pending review alongside Bob, actual container retest, successful pinned merge and exhausted budget. Preserve M-11 isolation and forced-failure cleanup including certs.

**Done when:** Every-milestone commands plus Windows root `npm run test:e2e` and `npm run test:e2e:ubuntu` pass on loopback and direct `https://192.168.1.55:4343`. §6 shared access, handoff, waiting Stop, Alice's decision and restart, Bob's removal, PR repair and uncertain writes; UI §9 sign-out/theme, PRs and viewer; Flows 1–6; A-03–A-09.

- Edge signs in over HTTPS with `Secure` cookies; no wildcard/plaintext Ubuntu listener. Invalid TLS material fails without downgrade or key disclosure. Outsiders, revoked streams and bad CSRF remain denied. Reopen shows one correctly attributed PR, retained budget, stopped work still stopped, safe artifacts and no synthetic secret in conversations, database content or logs.
- Fail on missing Docker isolation, host fallback, lost edits, duplicate writes or leaked resources. After forced failure no owned listener, temporary keys, profiles, databases or `c3-dev-*` remain; immediate rerun succeeds.

</details>

<details>
<summary>Completed v1.1 milestones M-15–M-16 (historical scope; actual gates in log)</summary>

### M-15 — Real GitHub OAuth Device Flow and UI v1.0 completeness polish

**Depends on:** M-14 (TLS cookies, shared UI and PostgreSQL restart harness).

**Owns:** `src/identity/`, `src/index.ts`, `src/web/` including `templates.ts`, `index.ts`, `viewer.ts` and assets; `src/sessions/` and `src/github/` for PR display data and repository binding only; `test/core/identity.test.ts`, `test/core/github-pr.test.ts`, `test/web/` including `auth-access.test.ts`, `test/e2e/`, `README.md`.

**Work:**

- First drive a synthetic Device grant through C-04 and the Ubuntu PostgreSQL integration, reopen and resolve both credentials without another exchange. Expose today's callback-only path and test failed persistence and concurrent revocation before issuing cookies. For supplied live access, first verify the public client and returned scope through the same flow on LAN HTTPS.
- Replace callback/secret configuration with default `ARCHON_AUTH_MODE=device` requiring `ARCHON_GITHUB_CLIENT_ID`; no implicit test identities. Implement `startDeviceFlow` and `pollDeviceFlow` per [Device Flow decision](../../design-docs/design.md#decisions): GitHub device/code (`repo read:user`), short-lived browser-bound opaque flow ID, server-only `deviceCode`, OAuth token exchange and verified `/user`. Enforce polling interval, backoff, expiry and single completion. Match verified numeric ID, not login. Update admitted profile and persist `githubToken` and `copilotToken` in `identity_credentials` with independent revocation/rotation, memory parity and ~8h expiry, no refresh. Issue signed HTTP-only `SameSite=Lax` session (`Secure` under TLS) only on success. Keep synthetic seeding and stand-in routes test-only.
- C-01 `POST /auth/device/start` returns `verificationUri`, `userCode`, `expiresIn`, `interval`; `/login` offers one **Sign in with GitHub** plus theme, isolated verification link (`target="_blank" rel="noopener noreferrer"`), copyable code and automatic `POST /auth/device/poll` until success or terminal error. Outsiders get only `not admitted`; log numeric ID without retaining grant. Bind CSRF-protected `POST /api/admin/members` to the authenticated owner and reuse `admitMember`, `setAdmissionCap`, `revokeAdmission`, seed IDs and serialized cap (INV-7). Document client setup, owner API and re-sign-in.
- Finish [UI §§2–6](../../target/ui-v1.0.md#2-visual-reference) per C-01: collapsible rail on every page, mobile header toggle, bottom member avatar menu with login, synchronized System/Light/Dark and CSRF **Sign out**. Preserve anonymous privacy and viewer sandbox. Pass optional validated `owner/repo` from **New session** to C-02; retain blank-title default, links, URL filters/Me and sort. Show title, creator, participant avatars, state, last activity and colored PR marks. Carry separate PR state (`draft`/`open`/`merged`/`closed`), CI and run author through stand-in records, persistence, initial render, snapshots and `pr.updated` without replacing repair status. Keep **PRs (n)** hidden at zero, worst dot, `owner/repo#number`, title and isolated **Open** link. Adapt affected existing Edge selectors now.

**Done when:** Every-milestone gates plus Windows root `node --test --test-name-pattern="Ubuntu PostgreSQL integration" test/e2e/ubuntu.e2e.ts` pass; with client supplied also run `npm run test:e2e:ubuntu` (planned device journey on `https://192.168.1.55:4343`, no GitHub writes). §6 shared access, handoff, credential loss and restart; UI §9 theme/logout, Home, PRs and Files; Flows 1–2, 5–6; A-01–A-07, A-09.

- Injected HTTP and Edge coverage shows `authorization_pending` waits, `slow_down` delays, `expired_token`/`access_denied` stop, foreign/replayed flows fail and success reaches Home once. No device secret or token in responses/logs. Failed admission or storage leaves no new grants/session. Reopen preserves each user's grants; expiry requires sign-in without host fallback.
- Invalid CSRF, non-owner, self-revoke and out-of-range changes fail without mutation; one winner at last slot (2 and 10). Revocation cuts off HTTP/SSE immediately, logout only that browser; accepted work continues. Valid repository survives reload, malformed input fails, omitted stays local. Filtered Home and dropdown agree across updates and reload; viewer isolation remains intact.

### M-16 — Real live GitHub REST and Git adapter and Windows Edge E2E

**Depends on:** M-15 (author grants, repository input, PR display contract and shared harness).

**Owns:** `src/github/` including planned `live-backend.ts`, `src/sessions/` including `worktree.ts`, `src/agent-tools/`, `src/copilot-adapter/fixtures.ts`, `src/index.ts`, `test/core/` including planned `live-backend.test.ts`, `test/web/entrypoint.test.ts`, `test/e2e/`, `README.md`.

**Work:**

- First prove real clone/fetch, moved-main rebase and push against isolated bare remotes on Windows and Linux, and distinguish pending requirements from none with injected REST. With live access first confirm author permissions and actual requirements on `dunalduck0/archon-lite-arena` and `dunalduck2/archon-lite-arena-bob` before enabling the opt-in write journey.
- Default `ARCHON_GITHUB_MODE=live`; pin both stand-ins explicitly in offline launchers (Windows currently omits GitHub mode). C-02 provisions `https://github.com/<owner>/<repo>.git` for bound live runs, preserving edits and `worktreePath` across Stop/Resume/restart. Keep local provisioning without repository. Resolve original author's current `githubToken` for Git and REST including polls and recovery. Supply Git authentication only by ephemeral command-scoped `GIT_CONFIG_COUNT`/`http.extraheader`; exclude host helpers, `gh`, untrusted config/hooks, redirected destinations, credentials in URLs/config/logs and container inheritance.
- Keep writes solely in C-06 through C-08 and observations solely in C-02. Pass trusted worktree/author context to `pushBranch`, not fixture SHA; commit edits with author `user.name`/`user.email`, cleanly rebase onto moved `origin/main`, retest changed content via C-06, push `HEAD:refs/heads/<branch>` and propagate actual `headSha`. Preserve `attemptId` fences. Adapt offline PR workflow to consume actual outcomes, not invented live IDs or hashes.
- Implement [live REST decision](../../design-docs/design.md#decisions) at `https://api.github.com` with author Bearer grant. Reuse durable intent before `openPullRequest` POST with `<!-- archon-intent:<intentId> -->`. Extend today's ID-only recovery with repository, branch and author; `findPullRequestByIntent` searches all pages of `pulls?state=all&head=<owner>:<branch>` for marker or unambiguous open PR. Reconcile before retry; keep session lists scoped to durable bindings.
- Feed M-15 metadata and existing waiting/repair loop from `getPullRequestStatus`: PR state, merged, draft, `head.sha`, `mergeable_state`, title, `html_url`, current SHA check-runs and commit status, latest reviews per reviewer including `APPROVED`, `CHANGES_REQUESTED` and redacted bodies. Recheck tested head, required checks/reviews and branch rules before `mergePullRequest` PUT `{ sha: expectedHeadSha, merge_method: "squash" }`. Confirm remote merged head after lost responses before any retry. Document live launch, isolation and opt-in verification.
- Extend shared Edge journeys for desktop/mobile rail, avatar/theme/sign-out, repository creation and complete live-updating PR entries. Extend Ubuntu harness for opt-in Device + live Git/REST with offline Copilot, unique branches and owner-approved fixture changes; clean up owned open PRs and branches even on failure, report confirmed merges without rewriting history.

**Done when:** Every-milestone gates including Windows root `git diff --check`, `npm run typecheck`, `npm test`, `npm run test:e2e` pass, plus Windows root `npm run test:e2e:ubuntu` over direct LAN HTTPS (planned additional live journey when supplied). §6 shared access, handoff, restart, Bob's container removal, Alice's CI/review and changed-head/lost-response scenarios; UI §9 Home and PRs; Flows 2–6; A-01–A-09.

- Bare remote shows actual author and pushed SHA after handoff; conflicts, invalid scope, stale attempts and missing grants cannot publish. No synthetic credential in persistent Git metadata, diagnostics, SSE or containers. `401`/`403` produce redacted `GitHubAuthError` directing only the author to sign in again; Bob continues. Offline suite makes zero external calls.
- Restart recovers one PR or blocks ambiguity. Old green checks never qualify a new head; pending review frees capacity, duplicate polls cost nothing, three shared repairs survive restart, fourth required fix blocks. Both repository profiles merge only the verified head; `409`/`405` yield `GitHubConflictError`, uncertain outcomes reconcile or block without duplicate writes. Edge reflects correct author, CI, state and isolated link through replay/reload; existing Docker isolation and forced-failure cleanup pass.

</details>

### M-17 — Per-author live Copilot in Edge

**Depends on:** M-16 (author-bound repositories, Git/REST and Edge journeys).

**Owns:** T-01–T-04 below, plus the log and Layout per policy. One local delivery; serialize shared files. Keep live activation behind the complete tool boundary, and use one pair of grants for the integrated proof.

**Work:** Connect C-04 grants to C-03 and C-02, expose C-06 through entrypoint injection only, and prove the resulting C-01 experience with C-05/C-07/C-08 intact. Follow the [contracts](../../design-docs/design.md#components-and-contracts) and [decisions](../../design-docs/design.md#decisions); reuse A-01 including A-01-DB-BOUNDARY and A-02 checks throughout.

**Done when:** Every-milestone commands and T-04's two Ubuntu commands from the Windows worktree root pass. All §6 rows 1–9, UI §§2–9, A-01–A-09 and INV-1–INV-8 require the outcomes below. A skipped live run, fallback to substitutes, unsafe write or resource leak prevents DONE.

#### T-01 — Isolate live clients and failures

**Depends on:** M-16.

**Owns:** `src/index.ts`, `src/copilot-adapter/`, `src/sessions/index.ts`, `src/sessions/types.ts`, `test/core/copilot-adapter.test.ts`, `test/core/sessions-v06.test.ts`, `test/web/entrypoint.test.ts`.

**Work:** In explicit live mode, carry C-02's original `authorId` and current C-04 `copilotToken` through the existing pool to `createLiveSdkClient` as SDK `gitHubToken`, not the Git grant. Resolve `ARCHON_COPILOT_HOMES_DIR` (default `<ARCHON_WORKTREES_DIR>/copilot-homes/`) consistently for later Files access. Enforce A-04's `0700` numeric GitHub ID directory, clean child `env`, `COPILOT_HOME` and matching `HOME` or session `configDirectory`. Apply C-07 to startup, session events and rejected calls; reuse rotation and `retireUserClient`.

**Done when:** Windows root `npm run typecheck` and `npm test` pass for §6 rows 2, 4, 6 (A-04–A-07; INV-3/4/8). Two clients have distinct homes, no inherited `GH_TOKEN`, `GITHUB_TOKEN` or `COPILOT_GH_ACCOUNT_*`; unsafe home setup fails closed. Missing/revoked credentials or SDK 401/403/unauthorized/expired errors yield safe `CopilotAuthError` with re-sign-in guidance, no fallback or effect on Bob; replacement grant works.

#### T-02 — Publish bounded artifacts to shared Files

**Depends on:** T-01 (author home resolution).

**Owns:** `src/index.ts`, `src/sessions/`, `src/agent-tools/`, `src/copilot-adapter/`, `src/web/assets/app.js` for Files refresh, `test/core/` artifact and tool checks, `test/web/pr-and-files.test.ts`, `test/e2e/journeys.ts`, `test/e2e/ubuntu-pg-check.ts`.

**Work:** Add C-06 `workspace.writeArtifact(relativePath, content)` through the existing tool provider. Registration precedes SDK ID discovery: require trusted, durable C-02 `onSdkSessionId` binding for the current attempt before publication, never a model-supplied ID. Fence writes through Stop/recovery. Use the same per-run `<authorCopilotHome>/session-state/<sdkSessionId>/files/` for writes, `listSessionArtifacts` and `resolveSessionArtifact`; allow only explicit test `ARCHON_ARTIFACTS_DIR` fallback. Replace shared-root expectations and exercise the tool from offline fixtures. Preserve stable collision names and C-01's unredacted, admitted-only viewer while redacting tool output.

**Done when:** Windows root `npm test` and `npm run test:e2e` pass for §6 rows 1, 2, 6 and UI §§6–9 (A-03/05/06/07/09; INV-1/3/4/8). Two authors' same-name files appear without reload with correct metadata and distinct safe links. Missing binding, stale attempts, traversal and symlink/junction escapes publish nothing; binary/escaping reads return 404, HTML cannot execute or load remote resources.

#### T-03 — Enable live execution with bounded questions and commands

**Depends on:** T-02 (complete 15-tool registry and attempt binding).

**Owns:** `src/index.ts`, `src/copilot-adapter/`, `src/sessions/index.ts`, `src/sessions/types.ts`, `test/core/` adapter, tool and lifecycle checks, `test/web/` launch configuration, `test/e2e/` offline launchers.

**Work:** Replace the offline default under `device` with `live`; select `ARCHON_COPILOT_MODE=offline` explicitly in offline tests/CI launch paths. For both `SessionConfig` and `ResumeSessionConfig` set `workingDirectory: run.worktreePath`, register exactly 15 custom tools, and set `availableTools` to those names plus `ask_user` as the sole built-in. `onPermissionRequest` approves only those registered custom tools and `ask_user`; deny host shell/FS and unknown requests. Route `onUserInputRequest` through `onQuestion`, C-02's durable question wait and author Answer, releasing capacity and respecting `AbortSignal`, SDK resume and FIFO. Keep PR waits separate. Reuse `DevContainerRunner` exclusively for commands.

**Done when:** Windows root `npm run typecheck`, `npm test`, `npm run test:e2e` pass for §6 rows 2–7 (A-04–A-08; INV-1/3/4/6/8). Exercise both captured SDK configs and callbacks: no other built-in or host side effect, only author answers once, Bob gets 403 on Alice's controls, Stop releases Bob and late input cannot mutate the next attempt. Startup failure blocks without host execution.

#### T-04 — Run both authors through the live deployment

**Depends on:** T-03 (safe production defaults and callbacks).

**Owns:** `test/e2e/` including planned `live.ubuntu.e2e.ts`, `README.md` launch and cleanup instructions; `src/web/` and `test/web/` for demonstrated UI §§2–9 gaps.

**Work:** First extend the Ubuntu harness to preflight SSH, exclusive staging/port, private PG, Docker limits/image and direct LAN TLS. Under the [live settings](../../design-docs/design.md#decisions), verify both Device grants, PG reopen, actual SDK startup with isolated `0700` homes, bounded question/tool round-trip on create/resume and denied host access using harmless requests. Check author permissions and CI/review profiles before enabling writes. Stop on mismatch. Alice (`@dunalduck0`) owns authorization for the run and `dunalduck0/archon-lite-arena`; Bob (`@dunalduck2`) authorizes `dunalduck2/archon-lite-arena-bob`. Keep codes and credentials out of logs, traces and arguments.

Extend shared journeys with live prompts and observable outcomes, not fixture markers or exact model prose. Run separate Edge profiles against `https://192.168.1.55:4343`. Coordinate real review decisions, controlled loss of Alice's Copilot access and a changed-head race only with consent. Use unique branches and the harness policy even on interruption: close owned outstanding PRs, remove owned branches, temporary homes and grants, report merged SHAs without rewriting history. Verify forced-failure cleanup and clean rerun before live writes.

**Done when:** Windows root `npm run test:e2e:ubuntu` (real infrastructure regression) and planned `node --test test/e2e/live.ubuntu.e2e.ts` (explicit live run, never CI) pass for Flows 1–6:

- §6 rows 1–4, 6 (A-01–A-06; INV-1–4/7): shared history, nonmember HTTP/SSE refusal, turn handoff, waiting Stop/Resume and isolated access loss work across disconnect/restart. PG retains grants, authors, queue and questions; stopped runs stay stopped. Verify UI navigation, mobile layout, contrast, URL filters, cross-tab theme without flash and CSRF logout without stopping work.
- Rows 5–7 (A-05/07/08/09; INV-1/4/6/8): both tool domains find and record Alice's decision without duplicate notes; secrets withheld across storage, logs and streams. Files survive restart with viewer protections. Bob's edits survive container replacement; observe A-08 limits and isolation, blocked startup and zero leaked containers.
- Rows 2, 8–9 (A-05/06/09; INV-3–5): real author updates after restart, pending review frees capacity, same-PR CI/review repair and permitted squash on both profiles, fourth repair blocked. Show live worst-state **PRs (3)** and Home updates. Changed head cannot merge on stale results. Retain offline lost-response and PG intent-reconciliation regressions: confirm remote outcome or block, never duplicate.

## Progress log

- 2026-12-20 — Initial draft. No implementation or product verification yet.
- 2026-12-20 M-01 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-01 DONE — gate: pass — verified: C-02, C-03, A-01, A-02, A-04, Flow 1 (core), Flow 3 (adapter) — commands: npm ci, npm ci --offline, npm run typecheck, npm test (19/19 pass) — notes: Windows Node v26.13.0 / npm 11.20.0, @github/copilot-sdk@1.0.34, TypeScript 7.1.2, native node --test; arena local delivery (no commit/push/PR; CI workflow updated for Node 24 offline gate).
- 2026-12-20 M-02 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-02 DONE — gate: pass — verified: C-01, C-02, C-03, A-01, A-02, A-03, A-04, Flow 1, Flow 2, Flow 3 — commands: npm ci, npm ci --offline, npm run typecheck, npm test (28/28 pass), npm run test:e2e (4/4 pass) — notes: Windows Node v26.13.0 / npm 11.20.0, playwright-core with headless msedge disposable profiles on loopback 127.0.0.1:4310-4329; all v0.1 milestones complete; arena local delivery (no commit/push/PR).
- 2026-12-20 — PLAN UPDATED IN PLACE — v0.2 M-03 and M-04 planned against confirmed decisions. No v0.2 implementation or gate results yet.
- 2026-12-20 M-03 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-03 DONE — gate: pass — verified: C-02, C-03, A-01, A-02, A-04, A-05, Flow 1 (core), Flow 2 (core), Flow 3 (core), Flow 4 (adapter) — commands: npm run typecheck, npm test (38/38 pass) — notes: Windows local verification; extended C-03 with AbortSignal/session.abort() cancellation, onQuestion/onBlocked callbacks, and deterministic waiting/slow-stream/blocked fixtures; extended C-02 with 7-state run lifecycle, stopRun/resumeRun/answerRun, idempotent requestId, monotonic attemptId fence (A-05), atomic temp-write/rename JSON persistence + restart recovery, and 500-event cursor/snapshot replay; arena local delivery (no commit/push/PR).
- 2026-12-20 M-04 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-04 DONE — gate: pass — verified: C-01, C-02, C-03, A-01, A-02, A-03, A-04, A-05, Flow 1, Flow 2, Flow 3, Flow 4 — commands: npm run typecheck, npm test (42/42 pass), npm run test:e2e (5/5 pass), npm run test:e2e:ubuntu (3/3 pass) — notes: Windows local verification + real Ubuntu LAN verification on homeserver-dev (192.168.1.55:4302, ARCHON_DATA_DIR=~/arena/c3/data); rejected 0.0.0.0/:: bind hosts, wired ARCHON_DATA_DIR + sessions.recover() before listen and sessions.dispose() before adapter shutdown, added idempotent requestId + Stop/Resume/Answer routes and UI controls, switched SSE to id: <seq> with Last-Event-ID replay and session.snapshot fallback, verified disconnect durability, Waiting/Answer + stale conflict, Stop/FIFO/Resume, real Ubuntu restart recovery, and forced-failure cleanup; all v0.2 milestones complete; arena local delivery (no commit/push/PR).
- 2026-12-20 — PLAN UPDATED IN PLACE — v0.3 M-05 through M-07 planned against saved admission authority. No v0.3 implementation or gate results yet.
- 2026-12-20 M-05 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-05 DONE — gate: pass — verified: C-01, C-04, A-01, A-02, A-03, A-04, A-06, Flow 1, Flow 3, Flow 4 — commands: npm ci --offline, npm run typecheck, npm test (52/52 pass), npm run test:e2e (6/6 pass), npm run test:e2e:ubuntu (4/4 pass) — notes: Windows local verification + real Ubuntu LAN & rootless Docker PostgreSQL verification on homeserver-dev (c3-postgres postgres:16-alpine --memory=1g 127.0.0.1:4332, server 192.168.1.55:4302, unique ~/arena/c3/runs/<runId>/); extended A-01 for identity edges and A-01-DB-BOUNDARY; implemented C-04 src/identity/ with atomic in-memory and SELECT FOR UPDATE PostgreSQL backends, race-safe cap 2->10, owner-only controls, no self-revocation, signed HTTP-only SameSite=Lax cookies, CSRF logout, and independent copilotToken/githubToken grants; wired C-04 into C-01 and src/index.ts with identity.migrate() before sessions.recover() and zero post-revocation bytes on busy/idle SSE streams; verified unready DB rejection (no memory fallback), Edge Flow 1/3/4 on local + Ubuntu LAN, and full cleanup of c3-postgres/server/profiles; arena local delivery (no commit/push/PR).
- 2026-12-20 M-06 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-06 DONE — gate: pass — verified: C-01, C-02, C-03, A-01, A-02, A-03, A-04, A-05, A-06, Flow 1, Flow 2, Flow 3, Flow 4 — commands: npm ci --offline, npm run typecheck, npm test (57/57 pass), npm run test:e2e (7/7 pass) — notes: Windows local verification; replaced shared process Copilot token with per-user isolated SDK client pool (useLoggedInUser: false, credential rotation, retireUserClient, CopilotAuthError); added authored sessions (creator, participants excluding viewers/claim-only users, serialized claimTurn, TurnOwnershipError/RunOwnershipError 403, submitter-only Stop/Resume/Answer independent of turn holder, C-04 copilotToken resolution and onCredentialChange retirement independent of githubToken); added bookmarkable Home ?creator=&participant=&sort=&dir= filters/sorts and live turn-handoff SSE + actor-correct UI controls; verified multi-user Alice & Bob Edge E2E with two disposable profiles; arena local delivery (no commit/push/PR).
- 2026-12-20 M-07 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-07 DONE — gate: pass — verified: C-01, C-02, C-03, C-04, A-01, A-02, A-03, A-04, A-05, A-06, Flow 1, Flow 2, Flow 3, Flow 4 — commands: npm ci --offline --no-audit --no-fund, npm run typecheck, npm test (56/56 pass), npm run test:e2e (7/7 pass), npm run test:e2e:ubuntu (4/4 pass) — notes: Windows local verification + real Ubuntu LAN & rootless Docker PostgreSQL verification on homeserver-dev (c3-postgres postgres:16-alpine --memory=1g 127.0.0.1:4332, server 192.168.1.55:4302); migrated C-02 src/sessions/ to PostgreSQL (src/sessions/postgres-backend.ts owning sessions_sessions, sessions_participants, sessions_turns, sessions_runs, sessions_events; in-memory fallback when DATABASE_URL is omitted); retired ARCHON_DATA_DIR and deleted src/sessions/persistence.ts; adapted C-01/C-02/src/index.ts to serialized async transactional mutations preserving A-05 fencing and rollback; verified real PostgreSQL trigger rollback, reopen recovery across all 7 run statuses with distinguishable Alice/Bob credentials, idempotent requestId + 409 conflict, Last-Event-ID replay, multi-user Alice & Bob Ubuntu LAN restart recovery, and guaranteed cleanup of app process, port 4302, run DBs, Edge profiles, and c3-postgres; all v0.3 milestones (M-01..M-07) complete; arena local delivery (no commit/push/PR).
- 2026-12-20 — PLAN UPDATED IN PLACE — v0.4 M-08 redacted Sessions and Memory, then M-09 bounded tools and live notes. No v0.4 implementation or gate results yet.
- 2026-12-20 M-08 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-08 DONE — gate: pass — verified: C-02, C-03, C-05, C-07, A-01, A-02, A-04, A-05, A-07, Flow 5 (store boundary) — commands: npm ci --offline, npm run typecheck, npm test (71/71 pass), npm run test:e2e (7/7 pass), npm run test:e2e:ubuntu (4/4 pass) — notes: Windows local verification + real Ubuntu rootless Docker PostgreSQL verification on homeserver-dev (c3-postgres 127.0.0.1:4332, server 192.168.1.55:4302); extended A-01 architecture checker and fixtures for v0.4 redaction/memory/agent-tools graph and A-01-DB-BOUNDARY; implemented zero-dependency leaf C-07 src/redaction/ with fail-closed RedactionError, display withholding marker, formatSafeErrorForLog, and split-delta createStreamingRedactor; implemented C-05 src/memory/ (memory_entries PG + atomic in-memory, FTS + substring-only ILIKE search, filters before limit, SHA-256 raw-input requestFingerprint conflict detection, beforeCommit active-attempt rollback hook); extended C-02 src/sessions/ with nullable repository, fail-closed streaming/storage redaction, searchSessions/querySessions/readSessionSlice, appendAgentNote with idempotency/conflict/StaleAttemptError, and withActiveAttemptGuard; wired C-05 + C-07 into src/index.ts and C-03 errors; verified real Ubuntu PG migration alongside v0.3 data, PG FTS + substring-only matches, rollback, reopen, and zero raw secret fragments in memory_entries/sessions_turns/sessions_events; arena local delivery (no commit/push/PR).
- 2026-12-20 M-09 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-09 DONE — gate: pass — verified: C-01, C-02, C-03, C-04, C-05, C-06, C-07, A-01, A-02, A-03, A-04, A-05, A-06, A-07, Flow 1, Flow 2, Flow 3, Flow 4, Flow 5 — commands: npm ci --offline, npm run typecheck, npm test (76/76 pass), npm run test:e2e (8/8 pass), npm run test:e2e:ubuntu (5/5 pass) — notes: Windows local verification + real Ubuntu LAN & rootless Docker PostgreSQL verification on homeserver-dev (c3-postgres 127.0.0.1:4332, server 192.168.1.55:4302); implemented C-06 src/agent-tools/ (8 bounded tools bound per attempt to frozen context, AgentToolInputError/AgentToolScopeError enforcement, active-attempt commit fencing on sessions.write and memory.write, safe error/output redaction); extended C-03 src/copilot-adapter/ with createSession/resumeSession tool registration via setToolProvider, [fixture:tool-workflow] invoking real handlers, and [fixture:split-secret]; wired C-06 acyclically at src/index.ts and supplied attemptId/authorLogin from C-02; updated C-01 src/web/ for distinct attributed agent_note rendering over HTTP and live SSE (agent.note) plus C-07 redactForDisplay before safe Markdown and SSE serialization (with [CONTENT WITHHELD: REDACTION FAILED] withholding and zero post-revocation bytes); updated E2E harness for 127.0.0.1:4301 default with collision refusal and stripped DATABASE_URL; verified Alice v1.0 §6 scenario on both Windows 127.0.0.1:4301 and Ubuntu 192.168.1.55:4302 with server restart, direct PostgreSQL correlation (1 Alice memory_entries row, 1 deduplicated agent_note, [REDACTED] stored, 0 raw secrets across memory_entries/sessions_turns/sessions_events), and guaranteed cleanup of app process, Edge profiles, and c3-postgres; all v0.4 milestones (M-01..M-09) complete; arena local delivery (no commit/push/PR).
- 2026-12-20 — PLAN UPDATED IN PLACE — v0.5 M-10 offline worktrees, tools and container boundary, then M-11 Windows Edge and real Ubuntu Docker/PostgreSQL evidence. Awaiting approval; no v0.5 implementation or gate results yet.
- 2026-12-20 M-10 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-10 DONE — gate: pass — verified: C-02, C-03, C-06, C-07, A-01, A-02, A-04, A-05, A-07, A-08, Flows 3–6 (offline), INV-3/4/6/8 — commands: git diff --check, npm run typecheck, npm test (84/84 pass) — notes: Windows local offline verification; added per-run Git worktrees (src/sessions/worktree.ts, sessions_runs.worktree_path TEXT migration + round-trip + containment reuse without resetting edits), 3 bounded workspace tools (workspace.readFile, workspace.writeFile, workspace.runCommand) bringing C-06 to 11 tools with traversal/junction/stale-attempt rejection, injectable DevContainerRunner + production DockerDevContainerRunner (c3-dev-<runId>-<seq>, fixed ARCHON_DEVCONTAINER_IMAGE, non-root user, --network=none, --memory=512m, --cpus=1, --pids-limit=128, single /workspace mount, docker rm -f on exit/failure/timeout/AbortSignal, orphan c3-dev-* cleanup before recover, split-stream C-07 redaction, fail-closed DevContainerStartupError -> sessions.blockRunForAttempt without host fallback) and StandinDevContainerRunner; wired all 11 tools + worktreePath + AbortSignal through C-03 createSession/resumeSession and offline fixtures; updated AGENTS.md Layout and README.md; arena local delivery (no commit/push/PR; real Docker and PostgreSQL E2E verification deferred to M-11).
- 2026-12-20 M-11 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-11 DONE — gate: pass — verified: C-01, C-02, C-03, C-04, C-05, C-06, C-07, A-01, A-02, A-03, A-04, A-05, A-06, A-07, A-08, Flows 1–6, INV-1/3/4/6/8 — commands: git diff --check, npm run typecheck, npm test (84/84 pass), npm run test:e2e (10/10 pass), npm run test:e2e:ubuntu (7/7 pass) — notes: Windows local verification (ARCHON_DEVCONTAINER_RUNNER=standin, unique ARCHON_WORKTREES_DIR) + real Ubuntu LAN & rootless Docker 29.1.3 verification on homeserver-dev (node:24-alpine c3-dev-* containers with --user node, --network=none, --memory=512m, --cpus=1, --pids-limit=128, single /workspace mount; c3-postgres postgres:16-alpine --memory=1g 127.0.0.1:4332; server 192.168.1.55:4302); verified Bob's worktree edit survives container removal + Stop/Resume + real server restart (PostgreSQL sessions_runs.worktree_path migration & persistence), live container inspection and in-container isolation probes (non-root UID, blocked 127.0.0.1:4332 Postgres and 192.168.1.55:4302 LAN, no Docker socket/host credentials/Alice sibling worktree), stdout secret redaction ([REDACTED] persisted with zero raw secrets in PG/UI/logs), invalid-image startup failure -> blocked in Edge UI with zero host fallback, and zero c3-dev-*/c3-postgres containers or c3 processes remaining after teardown; DECISION: observed fast-standin SSE/fetch status race in unowned src/web/assets/app.js after /resume (waited on live SSE verification completion and asserted durable finished status on reload); all v0.5 milestones (M-01..M-11) complete; arena local delivery (no commit/push/PR).
- 2026-12-20 — PLAN UPDATED IN PLACE — v1.0 M-12 recoverable PR lifecycle, M-13 shared PRs and SDK-only Files, M-14 HTTPS and LAN recovery. Both viewer decisions confirmed in the saved design. Awaiting approval; no v1.0 implementation or gate results yet.
- 2026-12-20 M-12 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-12 DONE — gate: pass — verified: C-02, C-03, C-06, C-07, C-08, A-01, A-02, A-04, A-05, A-07, Flow 6 (offline) — commands: git diff --check, npm run typecheck, npm test (91/91 pass) — notes: Windows local offline verification; implemented C-08 src/github/ (stand-in adapter backed by atomic in-memory and PostgreSQL github_branches/github_pull_requests tables, write methods pushBranch/openPullRequest/mergePullRequest pinning expectedHeadSha with 409 GitHubConflictError on stale SHA, observation methods getPullRequestStatus/findPullRequestByIntent/listSessionPullRequests, C-07 redaction, and failNextOpenAfterCommit fault injection); updated A-01 and A-01-DB-BOUNDARY checker + fixtures for github edges; extended C-02 src/sessions/ with sessions_pull_requests table, sdk_session_id/waiting_reason/waiting_pr_intent_id columns, durable pre-creation intent recording, crash/restart reconciliation via findPullRequestByIntent (zero duplicate PRs), waiting slot release while polling getPullRequestStatus, persisted shared 3-attempt automatic repair budget across CI failures and review change requests (4th failure -> blocked without 4th repair), duplicate poll deduplication, and live pr.updated SSE events; extended C-06 src/agent-tools/ with github.{pushBranch,openPullRequest,mergePullRequest} (14 tools total) bound to immutable run context with original-author credentials resolved via C-02; wired acyclically in src/index.ts, src/copilot-adapter/ ([fixture:pr-workflow], onSdkSessionId), and src/web/ (pr.updated & snapshot.pullRequests display redaction); added offline tests in test/core/github-pr.test.ts; updated AGENTS.md Layout; arena local delivery (no commit/push/PR).
- 2026-12-20 M-13 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-13 DONE — gate: pass — verified: C-01, C-02, C-03, A-01, A-02, A-03, A-04, A-05, A-06, A-07, A-09, Flows 1–2, 4–6 — commands: git diff --check, npm run typecheck, npm test (95/95 pass), npm run test:e2e (12/12 pass) — notes: Windows local verification + headless Microsoft Edge E2E (disposable profiles on 127.0.0.1 loopback); extended C-02 src/sessions/artifacts.ts with SDK-only virtual artifact map exclusively scanning <ARCHON_ARTIFACTS_DIR>/<sdkSessionId>/files/ (default <ARCHON_WORKTREES_DIR>/session-state/<sdkSessionId>/files/), deterministic collision renaming (report.md -> report-2.md), hover metadata (run, author, timestamp), viewable/unlinked classification, unredacted reads, and symlink/Windows junction/traversal confinement; extended C-03 [fixture:artifacts]; extended C-01 src/web/viewer.ts, templates.ts, index.ts, app.js, styles.css with PRs (n) header dropdown (hidden at 0 PRs, worst-state dot, #number, title, status badge, target="_blank" rel="noopener noreferrer" URL, live pr.updated SSE), Home PR marks + admitted /events SSE preserving URL filters, pending-PR waiting notice without Answer form, M-11 stale-fetch SSE race prevention, collapsible Files panel, and safe new-tab viewer GET /sessions/:id/files/<path> (admission 401/403, pre-normalization traversal/NUL/.git/.bin/out-of-map 404, unredacted Markdown Preview/Code via A-03, static HTML Preview/Code via <iframe sandbox="allow-popups allow-popups-to-escape-sandbox"> + CSP default-src 'none'; style-src 'unsafe-inline'; img-src data:; + rewritten target="_blank" rel="noopener noreferrer" links, escaped syntax-highlighted code, inline images via ?raw=1 with CSP default-src 'none'; sandbox & nosniff including SVG); added test/core/artifacts.test.ts, test/web/pr-and-files.test.ts, and Edge E2E journeys in test/e2e/journeys.ts + test/e2e/e2e.test.ts; updated README.md and AGENTS.md Layout; arena local delivery (no commit/push/PR).
- 2026-12-20 M-14 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-14 DONE — gate: pass — verified: C-01, C-02, C-03, C-04, C-05, C-06, C-07, C-08, A-01, A-02, A-03, A-04, A-05, A-06, A-07, A-08, A-09, Flows 1–6 — commands: git diff --check, npm ci --offline, npm run typecheck, npm test (97/97 pass), npm run test:e2e (12/12 pass), npm run test:e2e:ubuntu (9/9 pass) — notes: Windows local verification + full integrated v1.0 Ubuntu LAN HTTPS verification on homeserver-dev (ephemeral self-signed SAN IP:192.168.1.55 TLS cert under ~/arena/c3/runs/<runId>/tls/, exclusive HTTPS listener on 192.168.1.55:4343, private c3-postgres 127.0.0.1:4332 --memory=1g, real rootless Docker 29 node:24-alpine c3-dev-* containers); added optional node:https TLS support in src/index.ts and src/web/index.ts via ARCHON_TLS_CERT/ARCHON_TLS_KEY with automatic Secure session/OAuth cookies under TLS (omitted over plain loopback HTTP) and fail-fast InvalidTlsConfigError on partial, unreadable, corrupt, or mismatched cert/key without downgrade or key disclosure; added offline TLS unit/HTTPS integration suite test/web/tls.test.ts; extended test/e2e/ubuntu-pg-check.ts with C-08 github_pull_requests + C-02 sessions_pull_requests crash/restart intent reconciliation (zero duplicate PRs), persisted 3-attempt shared automatic repair cap -> 4th-failure blocked, and 409/200 head-SHA pinned merge; extended test/e2e/ubuntu-harness.ts and test/e2e/ubuntu.e2e.ts for direct Windows Playwright headless Edge (ignoreHTTPSErrors: true) over https://192.168.1.55:4343 verifying Secure cookies, PR lifecycle + PostgreSQL restart recovery + pinned merge + PRs (n) dropdown & Home PR marks over HTTPS SSE, Files merged SDK-only artifact tree & safe new-tab viewer over HTTPS + restart persistence, real rootless Docker isolation, forced-failure cleanup including ephemeral TLS certs, and zero remaining c3-* containers or c3 processes on homeserver-dev; updated AGENTS.md Layout and README.md; all v1.0 milestones (M-01..M-14) complete; arena local delivery (no commit/push/PR).
- 2026-12-20 — PLAN UPDATED IN PLACE — v1.1 M-15 Device Flow, owner admission and shared UI, then M-16 live GitHub REST/Git and Edge verification. M-01–M-14 remain DONE. Ready for approval; no v1.1 implementation or gate results yet.
- 2026-12-20 M-15 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-15 DONE — gate: pass — verified: C-01, C-02, C-04, C-08, A-01, A-02, A-03, A-04, A-06, A-07, A-09, Flows 1–2, 5–6, INV-7 — commands: git diff --check, npm run typecheck, npm test (99/99 pass), npm run test:e2e (12/12 pass) — notes: Implemented real GitHub OAuth Device Flow in C-04 src/identity/ (default ARCHON_AUTH_MODE=device requiring ARCHON_GITHUB_CLIENT_ID with scope repo read:user and no client secret, startDeviceFlow/pollDeviceFlow with server-only opaque flow map, browser binding cookie, polling interval/slow_down/expired_token/access_denied/single-completion handling, verified numeric GitHub ID admission check, per-user githubToken & copilotToken persistence in identity_credentials with ~8h expiry, unadmitted numeric ID server log with zero token retention, and standin auth preserved strictly for tests); added owner-only CSRF-protected POST /api/admin/members (admit, revoke, setCap with 2..10 INV-7 enforcement, 403 for non-owners/invalid CSRF); updated C-01 /login Device Flow UI (single Sign in with GitHub button + theme toggle, verification URL target="_blank" rel="noopener noreferrer", copyable user_code, automatic polling) and completed ui-v1.0.md §§2–6 polish (collapsible sidebar + mobile toggle + bottom GitHub avatar menu with login/Theme/CSRF Sign out, Home New session optional validated owner/repo repository input, participant avatars, PRs (n) dropdown with owner/repo#number, title, state draft/open/merged/closed, CI status, run author login, and Open link); added offline unit/HTTP tests in test/core/identity.test.ts and test/web/auth-access.test.ts; arena local delivery (no commit/push/PR).
- 2026-12-20 M-16 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-16 DONE — gate: pass — verified: C-01, C-02, C-03, C-06, C-07, C-08, A-01, A-02, A-04, A-05, A-06, A-07, A-08, A-09, Flows 2–6 — commands: git diff --check, npm run typecheck, npm test (105/105 pass), npm run test:e2e (12/12 pass) — notes: Implemented real live GitHub REST & Git adapter in src/github/live-backend.ts (default ARCHON_GITHUB_MODE=live, injectable fetch/apiBaseUrl/gitBaseUrl for offline tests, standin strictly test-only); implemented ephemeral command-scoped Git auth (GIT_CONFIG_COUNT/http.extraheader Basic x-access-token:<token>, credential.helper="", disabled hooks/redirects, protocol lock, zero token persistence in .git/config or logs, zero host gh fallback) shared with remote per-run worktree cloning in src/sessions/worktree.ts (preserving local repoPath/git init fallback); implemented live pushBranch (author commit, fetch/rebase onto moved origin/main with conflict abort, push HEAD:refs/heads/<branch>, real headSha propagation), openPullRequest (<!-- archon-intent:<intentId> --> marker), paginated findPullRequestByIntent (marker or unambiguous open PR match, GitHubConflictError on ambiguity), getPullRequestStatus (strictly current head.sha check-runs + commit status + latest reviews per reviewer supporting both CI+reviews and no-CI/no-review repo profiles), mergePullRequest (rechecks headSha/checks/reviews, PUT /merge { sha, merge_method: "squash" }, 409/405 -> GitHubConflictError, uncertain network/5xx remote merged inspection), and 401/403 -> redacted GitHubAuthError; wired live context/credentials through src/index.ts, src/sessions/index.ts, src/agent-tools/index.ts, and src/copilot-adapter/fixtures.ts; added offline bare-remote + injectable-fetch suite test/core/github-live.test.ts and updated Windows Edge E2E (test/e2e/e2e.test.ts, test/e2e/journeys.ts, test/e2e/harness.ts) for avatar menu/theme/logout, New session repository input persistence, and PR entry format (owner/repo#number, CI status, author, Open link); updated AGENTS.md Layout; all v1.1 milestones (M-15..M-16) complete; arena local delivery (no commit/push/PR; live GitHub arena writes remain opt-in unverified until live credentials are supplied).
- 2026-12-20 — PLAN UPDATED IN PLACE — v1.2 M-17 planned after M-16. M-01–M-16 remain DONE. Ready for approval; no implementation or live verification yet.
- 2026-12-20 T-01 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 T-01 DONE — gate: pass — verified: C-03, C-04, C-07, A-01, A-02, A-04, A-05, A-06, A-07, INV-3, INV-4, INV-8 — commands: git diff --check, npm run typecheck, npm test (109/109 pass), npm run test:e2e (12/12 pass) — notes: Implemented per-user isolated Copilot homes (<ARCHON_COPILOT_HOMES_DIR>/<githubId>/, default <ARCHON_WORKTREES_DIR>/copilot-homes/<githubId>/, 0700 permissions, fail-closed on symlinks/non-directory/unsafe segments) and clean child env (COPILOT_HOME/HOME set, host GH_TOKEN/GITHUB_TOKEN/GITHUB_PAT/COPILOT_GH_ACCOUNT_*/GH_CONFIG_DIR/XDG_CONFIG_HOME stripped) in src/copilot-adapter/live-client.ts and src/copilot-adapter/index.ts; passed useLoggedInUser: false, explicit gitHubToken, baseDirectory, env, and SessionConfig/ResumeSessionConfig configDirectory; defaulted ARCHON_COPILOT_MODE=live under ARCHON_AUTH_MODE=device (offline test-only when explicit or under standin); mapped live 401/403/unauthorized/expired errors to redacted CopilotAuthError retiring only that user's client while other users keep working; wired ARCHON_COPILOT_HOMES_DIR in src/index.ts; added offline tests in test/core/copilot-adapter.test.ts and test/web/entrypoint.test.ts; arena local delivery (no commit/push/PR; T-04 and M-17 remain PENDING for live Alice/Bob Ubuntu verification).
- 2026-12-20 T-02 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 T-02 DONE — gate: pass — verified: C-01, C-02, C-03, C-06, C-07, A-01, A-03, A-05, A-06, A-07, A-09, INV-1, INV-3, INV-4, INV-8 — commands: git diff --check, npm run typecheck, npm test (109/109 pass), npm run test:e2e (12/12 pass) — notes: Added bounded workspace.writeArtifact(relativePath, content) tool to C-06 src/agent-tools/ (15 tools total), strictly confined to <authorCopilotHome>/session-state/<sdkSessionId>/files/ via durable attempt-fenced sessions.resolveRunArtifactsDir (requiring persisted onSdkSessionId, rejecting model-supplied IDs, traversal, NUL bytes, .git, symlinks/junctions, and stale attempts); updated src/sessions/artifacts.ts to resolve each run's SDK artifacts from its author's own Copilot home (<ARCHON_COPILOT_HOMES_DIR>/<authorGithubId>/session-state/<sdkSessionId>/files/, keeping explicit ARCHON_ARTIFACTS_DIR/<sdkSessionId>/files/ test override); updated [fixture:artifacts] in src/copilot-adapter/fixtures.ts to invoke workspace.writeArtifact; added offline tests in test/core/agent-tools.test.ts and test/core/artifacts.test.ts; arena local delivery (no commit/push/PR; T-04 and M-17 remain PENDING for live Alice/Bob Ubuntu verification).
- 2026-12-20 T-03 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 T-03 DONE — gate: pass — verified: C-02, C-03, C-06, C-07, A-01, A-04, A-05, A-06, A-07, A-08, INV-1, INV-3, INV-4, INV-6, INV-8 — commands: git diff --check, npm run typecheck, npm test (109/109 pass), npm run test:e2e (12/12 pass) — notes: Configured live SessionConfig and ResumeSessionConfig in src/copilot-adapter/index.ts with workingDirectory: run.worktreePath, availableTools restricted to our 15 bounded custom tools + ask_user (sole allowed built-in), and onPermissionRequest approving only registered custom tools and ask_user while denying all built-in host shell/filesystem/url/mcp/memory/hook/workflow tools (INV-6); wired onUserInputRequest through callbacks.onQuestion to transition runs cleanly to waiting, release FIFO execution slot, resume on author answer, and respect AbortSignal/Stop cancellation; updated AGENTS.md Layout; added offline tests in test/core/copilot-adapter.test.ts; arena local delivery (no commit/push/PR; T-04 and M-17 remain PENDING for live Alice/Bob Ubuntu verification).
- 2026-12-20 T-04 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 T-04 DONE — gate: pass — verified: C-01..C-08, A-01..A-09, INV-1..INV-8, Flows 1–6, design-v1.0.md §6 scenarios 1–9, ui-v1.0.md §§1–10 — commands: npm run typecheck, npm test (110/110 pass), npm run test:e2e (12/12 pass), npm run test:e2e:ubuntu (9/9 pass), live Playwright Edge against https://192.168.1.55:4343 with real Alice (@dunalduck0, dunalduck0/archon-lite-arena) and real Bob (@dunalduck2, dunalduck2/archon-lite-arena-bob) — notes: Deployed live v1.2 on homeserver-dev (https://192.168.1.55:4343, c3-postgres 127.0.0.1:4332 --memory=1g, rootless Docker 29 node:24-alpine c3-dev-* containers, per-user 0700 COPILOT_HOME directories); caught and fixed two real live issues during live runs (SDK tool-name regex requiring underscore names via toSdkToolName, and live prRepairContext prompt formatting for approved/changes_requested/ci_failed PR continuations); completed real GitHub OAuth Device Flow sign-in for both Alice and Bob persisted in c3-postgres; proved live Copilot SDK custom tool execution (memory_write, memory_query, sessions_write, workspace_readFile, workspace_writeFile, workspace_writeArtifact, workspace_runCommand, github_pushBranch, github_openPullRequest, github_mergePullRequest), INV-8 redaction, safe Files viewer + traversal 404, real c3-dev-* container execution with zero leaked containers and zero tokens in .git/config, real server restart recovery, live Stop/FIFO queue/Resume & browser close/reopen, live REQUEST_CHANGES -> automatic repair commit (93cc5c73e3 -> 40b3295f71) -> APPROVE -> CI pass -> SHA-pinned squash merge on dunalduck0/archon-lite-arena#4 (mergeCommit 8c2e2df25b6fd2e67dfb86cacce598794645635b), and live per-author no-CI/no-review squash merge on dunalduck2/archon-lite-arena-bob#1 (mergeCommit f7a433d71a8a21d1769fa8e7efea1d050eae6859); stopped all c3-* processes and containers cleanly after verification.
- 2026-12-20 M-17 DONE — gate: pass — verified: Full Round 2 v1.0 conformance across design-v1.0.md and ui-v1.0.md recorded in docs/versions/conformance.md.
- 2026-12-21 M-20 STARTED — parent-managed shared worktree, explicit github-conformance assignment; no branch changes or publication by worker. Baseline read before assignment updates: ba00076c11164958e41edd327bda44bc7d0de765.
- DECISION: M-20 — unobserved live PR records use unresolvedReviewThreads=-1, not a fabricated zero; successful observations return the complete count or throw. Reviewer names are user logins or team:<slug>. Push uses the prepared SHA after awaiting onPrepared so persisted intent and external ref update agree.
- 2026-12-21 M-20 BLOCKED — focused GitHub live tests pass 9/9, architecture fixtures pass 17/17, npm run typecheck passes; broader github-pr.test.ts approved-merge case times out at line 675 on initial run and one focused rerun. npm test stalled without final output and worker stopped its own run. Parent owns integration, Linux CI and delivery; no DONE claimed.
- BLOCKER: M-20 integration verification — repeatable github-pr.test.ts:675 timeout waiting for the approved PR run to finish; full suite and exact-SHA Linux CI remain unverified.
- BLOCKER: simplification review blocked — runtime identities of all material authors and a selectable independent reviewer family are unavailable; no review agent dispatched. Parent must resolve review and verification blockers before delivery.
- 2026-12-21 M-19 STARTED — parent-managed shared worktree, explicit ui-conformance assignment; observed baseline ba00076c11164958e41edd327bda44bc7d0de765; no branch changes or publication by worker.
- DECISION: M-19 — persist collision-name reservations atomically in `.archon-artifact-names/<session-key>.json` under the configured artifact override or Copilot-homes root, outside SDK `files/` trees; retain deleted-file reservations, reject corrupt metadata and escaping metadata directories, and verify allocation in a fresh Node process. Poll Files every 2 seconds with one request at a time, cancellation on navigation/auth loss, and preserved folder state; seed Home SSE with current PR records on connect/reconnect.
- 2026-12-21 M-19 BLOCKED — bounded implementation verified: C-01, C-02, C-07, A-03, A-06, A-09, ui-v1.0 sections 3–8; `node --test test/web test/core/artifacts.test.ts` 37/37, `npm run typecheck` pass, `node --test test/architecture` 17/17. Added named waitingMessage rendering/redaction/fallback. Earlier pre-parent-fix gate processes stalled and were stopped; final focused gate passes after the parent FIFO fix. Parent owns Edge screenshots, integrated full gate, Linux CI and delivery; no DONE claimed.
- BLOCKER: M-19 simplification review blocked — runtime model identities of all material authors and an independently selectable reviewer family are unavailable; no review or planning agents dispatched. Parent integration, live Edge evidence, exact-SHA Linux CI and delivery remain pending.
- 2026-12-21 M-22 BLOCKED — assignment establishment stopped before implementation: supplied checkout is shared with concurrent parent changes, including pre-existing modifications to the assigned runner; no isolated assignment baseline is available. Observed HEAD ba00076c11164958e41edd327bda44bc7d0de765 on dunalduck0-arena-c3-neon. Read-only SSH inspection confirmed host UID/GID 1001 and no setfacl on PATH; Docker mapping and alternative permission approaches remain untested. No runner/test changes, containers, Git mutations, publication or server changes.
- BLOCKER: M-22 isolated execution — provide an isolated worktree containing the intended parent runner baseline and exclusive assignment before implementation. Focused tests, typecheck and real rootless permission/isolation probe have not run; no implementation or completion claimed.
- 2026-12-21 M-26 BLOCKED — approved assignment read on dunalduck0-arena-c3-neon at 1b1a237bc720335071b9b31279b8a195a06244f7. Prerequisite M-20 is described as integrated and verified, but its owning progress log ends in BLOCKED with no later DONE or PLANNER RESOLVED entry. No implementation, tests, network calls, commits or publication performed; existing plan edits and unrelated draft preserved.
- BLOCKER: M-26 prerequisite record — reconcile M-20's historical integration-verification blocker with the recorded parent integration evidence, append its prerequisite completion and explicit planner resolution, and release M-26 against that reconciled owning log. This is a prerequisite-record conflict, not a newly identified product design blocker.
- 2026-12-21 — PLAN UPDATED IN PLACE — M-26 PLANNER RESOLVED — Removed the
  incorrect M-20 prerequisite from the entry and DAG. M-26 source work is
  Ready and unblocked: parent (delegated user proxy) approved and released
  the full entry. Parent reports the baseline above passed Windows (155 pass,
  one Linux-only skip), Ubuntu (156/156) and 12 Edge journeys. Deployed
  manual-review repair ran as Alice; S8B repaired three times and blocked
  the fourth. Inline S8 remains broken. No change to M-20 history or claim
  of human/live completion. Deployment and live acceptance remain gated on
  the independent tester releasing the frozen server.
- 2026-12-21 M-26 STARTED — dunalduck0-arena-c3-neon; pre-change HEAD 1b1a237bc720335071b9b31279b8a195a06244f7 (runtime 6c14b434219ffa0895e5743d79104ba946905a02). Local Node 26.13.0: npm run typecheck pass; four assigned focused suites 46/46 pass. Parent-owned plan/evidence and unrelated draft preserved. No network, publication or service operations authorized.
- 2026-12-21 M-26 RED — focused offline observation failed because reviewThreads was undefined; the inline-only session regression timed out awaiting its second invocation while the PR stayed open. The SDK regression exposed the missing inline tool arguments. Tests now exercise a real current-head successful c3-node-tests check, genuine approval, bot COMMENTED context, contextual answer and separate explicit resolution without another push.
- DECISION: M-26 — Extend the existing reply tool, retaining 18 public tools. Public threadAction=reply/resolve preserves the global prohibition on model-specified generic action/control fields. Resolve requires a confirmed inline answer on the same run/repository/PR/branch/thread/head. Every effect has a separate durable request ID, payload fingerprint, dispatch claim and outcome; a confirmed retry returns the saved result, while a pending retry only observes remotely.
- DECISION: M-26 — GitHub resolution has no durable per-request marker. After response loss, observe scoped head/thread state but block attribution/replay as ambiguous, even if currently resolved. Never report success based solely on isResolved. Reply response loss reconciles only an exact same-thread marker, original-author login and redacted payload; missing/conflicting observations remain pending and block subsequent writes across recovery.
- DECISION: M-26 — Bound observations to 20 pages of 20 threads and 20 comments per unresolved thread, with incomplete pagination failing closed and manual-inspection guidance. No read:org query or new polling loop. Preserve 900-cost author budgets, 20-second poll scheduling, ETags and backoff; GraphQL responses without actual cost retain their conservative reserved cost rather than silently charging one.
- DECISION: M-26 — Persist consumed external-comment identities/content hashes independently of head, diff context and author replies, plus pending repair context in existing safety_json (no schema migration). Atomically save the repair count, consumption and queued context before dispatch. CI/review/inline feedback share the existing three repairs; fourth distinct inline feedback blocks without inventing a REQUEST_CHANGES review.
- DECISION: harness suggestion — SDK error classification can obscure assertion failures containing authorization-related text. The inline SDK fixture retains the actual unexpected tool result before the adapter classifies the failure; retain this focused diagnostic pattern in future asynchronous SDK regressions.
- 2026-12-21 M-26 LOCAL VERIFICATION — C-02/03/06/07/08, A-05/06/07/09, target S8/S9: npm run typecheck pass; node --test test/core/github-live.test.ts test/core/agent-tools.test.ts test/core/github-pr.test.ts test/core/copilot-adapter.test.ts 64/64 pass; npm test 173 pass / one existing Linux-only skip (174 total, architecture and structural fixtures included); npm run test:e2e 12/12 real local Edge journeys pass. Final full candidate rerun after green-CI/inline-cap assertions also passed all these commands. git diff --check pass. No local :4301 listener remained after Edge cleanup. Tests cover foreign PR/thread, changed branch/head/author, incomplete observation, active-attempt Stop fence, unchanged feedback through recovery, fourth distinct feedback, reply reconciliation and ambiguous resolution recovery. Windows Node 26.13.0 only; no Ubuntu/live scripts or network calls to GitHub.
- 2026-12-21 M-26 BLOCKED — implementation is locally verified and intentionally uncommitted for parent review/publication. No technical design blocker identified. Required independent simplification cannot be dispatched because actual runtime model identities of all material authors and a selectable different-family reviewer cannot be established. No review agent dispatched and no DONE/closure claimed. Parent-owned evidence 33 and unrelated prepare-isolated-live-proof.sh remain untouched; target/design documents unchanged.
- BLOCKER: simplification review blocked — M-26 author/reviewer runtime model identities are unavailable, so an independent different-family simplification review cannot be verified. Linux CI on the eventual reviewed implementation SHA and live grant/S8/S9 acceptance also remain unverified and parent-owned; local gates do not substitute for them.
- 2026-12-21 M-26 HANDOFF CHECK — final npm run typecheck passes with the parent's concurrent test/e2e/live-scenario-screenshots.ts edit present. That helper, evidence 33 and the unrelated draft were not edited by this worker. No live proof was run; parent retains publication/deployment and Linux/live verification ownership.
- 2026-12-21 M-26 PARENT DELIVERY — Deployed 98c4018b7129e1f403bd850232c5eccc9b263ae1 at 21:27Z. A real failure first exposed the legitimate requestedReviewer Bot union case; its correction and regression pass. Final trusted guidance completes addressed conversations before yielding, including after a repair push. Ubuntu Node 24.24.0 typecheck and all 175 offline tests pass; 30 targeted SDK/session tests and all 12 disposable Edge journeys pass. The isolated real-PG check preserves consumed keys, queued context, journal scope/dispatch/outcome and legacy optional fields. Fresh C3 PR 9 actually failed CI, then the server resumed two repairs, Alice authored/committed all three heads, answered and resolved three conversations without user/reviewer resolution-tool coaching, waited for real Bob approval, and merged that exact head. Driver never resolved or merged. All 112 prior browser sessions and pre-restart Alice/Bob cookies retained; no c3-dev containers remain. Evidence 36 and e2e-m26 record the result. Independent full retest and human S4 are pending. Optional independent simplification was not performed; the older full-PG harness has its separately recorded FIFO expectation failure. Historical PR 1 remains unresolved after its earlier consumed feedback; no manual test-data resolution was used to mask it.
- 2026-12-21 M-26 STARTED — dev-container command-forwarding follow-up explicitly released by parent; baseline 07691f297105c3738e9b7f5f42a808c8eb9bf7b1 on dunalduck0-arena-c3-neon. Only src/agent-tools/devcontainer.ts and test/core/devcontainer.test.ts implementation/test edits; parent GitHub/poller changes and unrelated draft preserved. Baseline npm run typecheck pass and focused suite four pass / one Linux-only skip.
- 2026-12-21 M-26 LOCAL VERIFICATION — new command-forwarding regression first failed because Docker inherited the image entrypoint. Docker now selects the requested executable explicitly with --entrypoint; arguments follow the fixed image unchanged, without shell/env rewriting. UID-map probe likewise explicitly selects sh. Seven command cases cover node --test, leading flags, empty/spaced/quoted/metacharacter arguments, npm, Git, explicit sh/env and no-argument commands; isolation/resource/mount/credential/cleanup assertions retained. npm run typecheck pass; node --test test/core/devcontainer.test.ts five pass / one existing Linux-only skip; git diff --check pass. No Docker/live/Ubuntu calls, service changes, commits or publication by worker; actual pinned-image execution remains parent verification.
- BLOCKER: simplification review blocked — M-26 dev-container follow-up has no verified runtime author/reviewer model identities for a different-family simplification dispatch. Locally verified work preserved uncommitted; no independent review, DONE or delivery closure claimed.
- 2026-12-22 M-24 STARTED — dunalduck0-arena-c3-neon; coordinator explicitly resumed unfinished source/offline work only. Baseline 3d819e7d1d3a312da9ce1cd74dccb880e187a773: local typecheck and all 17 architecture checks pass on Node 26.13.0. Preserve the existing live c3-node-tests / Actions 15368 contract and operator review.yml; parent owns setup, live verification, M-25 and delivery. No commits, GitHub or SSH calls authorized.
- DECISION: M-24 retains the existing external c3-node-tests / GitHub Actions 15368 contract rather than renaming it to ci. The original README.md, ci.yml and operator review.yml match baseline bytes; fixtureFiles adds automatic-review.yml, its trusted Node reviewer and a dependency-free smoke fixture. The parent consumes this export in the existing setup script; no competing provisioning implementation or scenario namespace framework was added.
- 2026-12-22 M-24 LOCAL VERIFICATION — failing-first current-head test observed ignored instead of posted before implementation. Final node --test test/core/arena-c3.test.ts passes 6/6; npm run typecheck passes; npm test passes 184 with one existing platform skip (185 total, architecture fixtures included); scoped git diff --check and offline template --dry-run pass on Windows Node 26.13.0. Two disposable seeds match and run their own Node tests; deliberate fixture corruption fails, and differing content/junctions are refused. Injected-fetch cases cover missing/blank then corrected-head notes, exact-SHA review pins, trusted check app/suite/latest run, pagination completion/bounds, duplicate identity/marker/head, failed/stale/moved/foreign observations and transport failures. No live calls, commits or publication by worker.
- 2026-12-22 M-24 HANDOFF — exports fixtureFiles and writeSeed(root, { dryRun }); offline entrypoints node test/e2e/arena-c3-template.ts --dry-run and --write <disposable-root>. Workflow .github/workflows/automatic-review.yml is named c3 automatic review, observes c3 CI, serializes per branch without canceling ongoing reviews and checks out github.workflow_sha. Reviewer entrypoint node .github/c3/reviewer.ts; marker <!-- c3-auto-review:v1 -->. Bounds: five pages per collection, 40 requests, 10 seconds per request, 90 seconds overall, 64 KiB note. Exactly one same-repository open nondraft PR targeting main is supported. Final PR/check refresh precedes the pinned mutation; GitHub offers no atomic conditional-review API, so a last-read/write head race cannot be eliminated. Setup, Node 24 Ubuntu/exact-SHA CI, operator proof and delivery remain parent-owned. No DONE claimed.
- BLOCKER: simplification review blocked — M-24 material-author runtime model identity and an independently selectable different-family reviewer cannot be verified; no simplification/review agent dispatched. Source is locally verified and preserved uncommitted for parent integration; Node 24 Ubuntu CI and live M-25 proof are not worker evidence.
- 2026-12-22 M-24 PARENT CLOSED — integrated in `43e27faea9efb24ef9a7f0e53f4c1b30e8a6c1f2`. Parent verified Windows typecheck/184 passes plus one Linux-only skip, Ubuntu Node 24 typecheck/185 passes and 12 disposable Edge journeys. Optional reviewer-model identity is not a delivery gate; no independent simplification is claimed. This supersedes the worker's integration/Node 24 hold above without rewriting its historical report.
- 2026-12-22 M-25 MACHINE CLOSED — protected fixture PR44 merged; seven-file/protection verification and zero-write repeat apply pass. Operator PR46 proved request, corrected approval, native stale dismissal and new-head approval, then closed its own scratch resources. Existing production configuration/grants remain; dedicated public OAuth client ID and any human sign-ins are reserved for the final batch. S4 remains explicitly UNTESTED.
- 2026-12-22 DELIVERY-EVIDENCE CLOSED — one final deployment of `43e27faea9efb24ef9a7f0e53f4c1b30e8a6c1f2` at 10:42:47Z retained 142 browser sessions and both pre-restart cookies. Fresh headless Edge completed at 10:50:09Z: Alice's PR47 received a real missing-note request, repaired the same PR once and merged only its newly approved head; both commits are authored/committed as Alice. Bob's exact pipeline returned the independently checked digest. Seven-file verification still passes after merge; zero `c3-dev-*` containers remain. No runtime source differs from the verified S7 fix. Freeze remains until independent retest; human-only migration/nonmember sign-in and deferred S4 are not claimed as executed.
