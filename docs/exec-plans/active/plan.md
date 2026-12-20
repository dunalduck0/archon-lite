# Verify a repository change v0.7

**Goal:** Alice binds a synthetic snapshot and members can reconnect to see what changed and whether those edits really built and passed tests. Deliver [design flow 8](../../design-docs/design.md#8-verify-a-repository-change) without changing flows 1–7.

## Execution policy

After explicit implementation approval, keep binding, edit publication and verification together: only a result for the same confirmed revision proves success. Follow [Environments](../../../AGENTS.md#environments). Synthetic files only; no repository creation, `git init`, Git writes, live GitHub, review or PR lifecycle. Direct arena tests and local source/evidence handoff before contestant publication.

## Test approach

Ubuntu offline/CI: existing import checks plus target, edit and execution policy. Ubuntu integration: real components, filesystem, PostgreSQL and rootless Docker for enforcement, exits, fencing and recovery. Windows Edge: two profiles over pinned HTTPS for handoff and reconnect. Substitute only deterministic OAuth and per-author SDK clients; keep the live smoke separate.

## Roadmap

```mermaid
flowchart TD
  subgraph Verification["Isolated snapshot verification"]
    M-07["M-07 Verify a repository change"]
  end
```

## Milestones

### M-07 — Verify a repository change

**Depends on:** None outstanding; [completed baseline and prior history](../../versions/plan-v0.6.md#progress-log).

**Owns:** `src/web/`, `src/sessions/`, `src/store/`, `src/model/`, `test/` including synthetic catalog, fixtures and launchers, `package.json` for offline selection, `README.md` for setup, readiness, limits and cleanup.

**Work:**

1. First prove the unverified runtime on `homeserver-dev` in the staged harness: verify the trusted local Node digest, non-root execution and effective flow 8.3 isolation with bounded synthetic workloads, including limit failures and removal. Automate enforcement checks for each launch. Missing image or unenforceable isolation blocks dispatch; no pull or host fallback.
2. C-01–C-03, A-02/A-03/A-05: extend Web submission and Sessions validation with optional repository ID. Match Store retries including requested target before fresh resolution. Atomically accept the catalog snapshot, repository and saved author; claims and Resume cannot change them. Preserve untargeted runs.
3. C-02–C-04, A-01–A-06: initialize one private workspace per run outside Files. Only the explicit shared SDK fixture may request bounded confined regular-file edits. Reuse checked actions and authorization across retries. Stage immutable revisions and publish pointers with fenced receipts in one Store transaction. Never expose unconfirmed changes or reseed missing confirmed state.
4. C-02/C-03, A-01–A-05: within existing scheduler slots run fixed build then test on a disposable copy keyed by run, fence and revision, ignoring snapshot settings. Fence each dispatch and result; persist checkpoints and require both current successful exits for verified success. Extend cancellation to remove owned containers on Stop or lock loss; reconcile leftovers before reuse under exclusive ownership.
5. C-01/C-02, A-03/A-05/A-06: use admitted history and polling for target, changed paths and separate passed, failed or not-run results. Apply flow 6 before storing or showing derived content, including failure reason and next action. No artifact exception for workspace data.

**Done when:**

From an isolated Windows Node 24 worktree root after `npm ci`, run existing launchers serially with planned flow 8 extensions. Reuse fresh SSH staging, occupied-port refusal, fixture `ready` and PostgreSQL nonce confirmation. Preserve flows 1–7. Even on failure verify removal of owned containers, services, storage, profiles and staging; hand off only sanitized evidence.

- `npm run remote -- postgres` runs `npm test --if-present` then `npm run test:postgres` on `homeserver-dev`. Offline (8.1–3, A-01/A-04/A-05): reject malformed targets, command overrides and oversized edits; preserve import isolation.
- Same Ubuntu integration (8.1–5, A-01–A-06): reject unavailable fixture, unknown or changed target, escapes, links and unchecked edits. After catalog change and claim, identical retry returns original binding; repeated edit commits once. Verify actual pass/pass, failed build with test not run and failed test despite fixture success text. Demonstrate no network, host services, secrets, runtime socket or sibling files; enforce ≤1 GB memory, CPU, process, storage, output and time bounds. Build writes leave retained edits unchanged.
- Same integration (3–5, 8.5, A-02–A-05): race Stop and ownership loss against edits and checks. No late publication, next dispatch or stale success. After app/database restart reconcile owned leftovers without touching unrelated containers; uncertain work blocks without replay. Author Stop then Resume retains edits under a fresh fence; missing or inconsistent state blocks.
- Windows `npm run edge -- --force-failure` exits nonzero at forced cleanup, then `npm run edge` passes against protected Ubuntu HTTPS (8.1/4, A-03/A-05/A-06). Alice selects a target; both profiles after handoff and reconnect see the PostgreSQL-confirmed binding, paths, verified success and a separate checked failure with next action. No workspace in Files or secret in results, records or logs.

## Progress log

- 2026-12-20 — PLAN UPDATED IN PLACE. [Prior log](../../versions/plan-v0.6.md#progress-log) archived. M-07 designed, not enforced. Verified by source and prior evidence: Store version checks and receipts, Sessions cancellation, SSH launchers, rootless PostgreSQL restart and two Edge profiles. Node image availability and effective snapshot limits remain unverified; prove first in M-07.
- 2026-12-20 M-07 STARTED — arena/c2-astra
- 2026-12-20 M-07 baseline only — e4761779c705504de73b828d3d5d6a8e844914bf, Windows Node 24.24.0 npm ci; npm run remote -- postgres: Ubuntu offline 15/15, integration 14/14 and restart checks passed. npm run edge -- --force-failure exited 1 at forced cleanup; npm run edge passed both profiles. No flow 8 proof.
- BLOCKER: M-07 work 1 — homeserver-dev rootless Docker inventory contains only PostgreSQL and pgvector images. No trusted local Node image or approved digest available to prove isolation before implementation. Requires operator-provisioned trusted image and digest; no pull or host fallback attempted.
- RESOLVED: contestant provisioned and inspected official Docker Hub Node 24 Alpine separately before implementation. Approved local image node@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f (amd64). Dispatch remains pull-never.
- 2026-12-20 M-07 DECISION: restrict fixture edits to existing flat regular files, stage checked revisions privately and send a fresh copy to each fixed check so build writes cannot affect tests or retained edits. Use a trusted in-container supervisor to enforce time and output even after worker death; discard output and report checked status only.
- 2026-12-20 M-07 local source handoff — arena/c2-astra, uncommitted over e4761779c705504de73b828d3d5d6a8e844914bf. C-01–C-04, A-01–A-06: Windows Node 24.24.0 npm ci and npm test 17/17; npm run remote -- isolation passed before binding work; npm run remote -- postgres on Ubuntu 26.04.1 passed offline 17/17 and integration 19/19, plus crash, database restart, reconciliation and Resume proof. npm run edge -- --force-failure exited 1 at forced cleanup; npm run edge exited 0 with both protected profiles and independent PostgreSQL confirmation. Owned containers, storage, ports, profiles and staging cleaned. No live SDK, Git writes or GitHub actions.
- BLOCKER: M-07 formal closure only — requested handoff stops before commit; contestant owns subsequent review and release gates. No reviewed implementation SHA or CI evidence claimed.
- M-07 DONE: direct gates accepted; isolated live SDK recall also passed. No hosted gate claimed.
