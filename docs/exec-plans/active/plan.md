# Shared Sessions v0.4

**Goal:** Prove the [four design flows](../../design-docs/design.md#end-to-end-flows): two Sessions can progress while authors retain control across handoff and restart.

## Execution policy

After explicit implementation approval, deliver one local change: dispatch, controls and recovery must share the same fence. Follow [Environments](../../../AGENTS.md#environments). Direct Ubuntu gates, optional review; contestant owns release and publication after local handoff.

## Test approach

Reuse offline import and Model checks, real Ubuntu HTTP/worker/PostgreSQL integration and Windows Edge over pinned HTTPS. Substitute only deterministic OAuth and per-author SDK clients, explicitly enabling the shared SDK test fixture for questions. Keep single-user `npm run live` separate.

## Roadmap

```mermaid
flowchart TD
  subgraph Release["Durable execution"]
    M-04["M-04 Concurrent Sessions and author controls"]
  end
```

## Milestones

### M-04 — Concurrent Sessions and author controls

**Depends on:** [M-03 delivered](../../versions/plan-v0.3.md#progress-log).

**Owns:** `src/web/`, `src/sessions/`, `src/store/`, `src/model/`, `test/` including launchers and fixtures, `README.md`.

**Work:**

1. First demonstrate overlapping, independently releasable SDK calls and a delayed callback after cancellation through the Ubuntu harness. Replace serial-only expectations, not the real scheduler. Reuse isolated SSH staging, `npm ci`, `npm start` checks, readiness and restart controls; document fixture selection and cleanup. Refuse occupied ports and always remove owned processes, profiles, storage and staging; retain sanitized outcomes only.
2. C-02/C-03, A-02: keep serialized mutations on the dedicated lock connection. Replace global serial drain with two distinct Session slots, oldest eligible FIFO heads first. Advance PostgreSQL run version on every transition; compare run, state and version for controls, dispatch and every callback. Recover under lock per flow 3, detaching legacy interrupted blockers from newer work.
3. C-02–C-04, A-01–A-03: pass saved author, full successful context, task and saved answers to cancellable generation. Commit reply with success, actionable failure or structured wait atomically. Apply flow 4 author checks and invalidation; keep answered waits stoppable (“Answer saved; awaiting capacity”) ahead of followers. Resume preserves progress but replaces unanswered question IDs.
4. C-01/C-02, A-02/A-03: extend authenticated polling with separate head and queue, shared question/answer history, blocker step, reason and next action. Submit author-only controls with observed version and applicable question ID; rebuild from committed state after reconnect.

**Done when:**

From a fresh Windows worktree root after `npm ci`, use existing launchers; new outcomes are planned.

- Flows 1–4, A-01–A-03: `npm run remote -- postgres` runs `npm test --if-present` then `npm run test:postgres` on homeserver-dev. Retain import, permission/tool denial, 16 KiB, explicit stand-in, admission, unsafe write, claim and author-bound retry checks. No uncertain acknowledgment, credential fallback or questions from ordinary text.
- Same gate, flows 3–4, A-02/A-03: show two overlapping Sessions, never three or same-Session overlap. Wait, Stop, failure and success free slots; waits and blockers hold followers until released. Reject nonauthor, stale, duplicate, blank and busy Resume writes. Stop cancels; late results cannot write or dispatch even after same-run Resume. Competitor exits unchanged; lock loss stops serving and dispatch, cancels calls and requires fresh startup.
- Same gate, flows 3–4, A-02/A-03: across repeated app/database restarts preserve identities, outcomes, queues, questions and stops; continue saved answers once before followers. Block uncertain runs once without replay. Verify legacy migration leaves newer heads intact and Stop then free-Session Resume restores confirmed progress under fresh fences.
- Flows 1–4, A-02/A-03: `npm run edge -- --force-failure` fails cleanly then `npm run edge` passes. Retain two-profile admission, sign-out, literal history, URL filters, sorting, themes and narrow/wide checks. After claim and reconnect show queue and blocker guidance; only the author can answer or Stop/Resume. Independently match submissions and controls in PostgreSQL.

## Progress log

- [Archived M-01 and M-02 history](../../versions/plan-v0.2.md#progress-log).
- 2026-12-20 — PLAN UPDATED IN PLACE. M-03 designed, not enforced. Verified from archive and source: restart controller, nonce check and single-profile launch exist; Web lacks admission and Model defaults to a real client. Concurrent profile isolation unverified; prove first.
- BLOCKER: M-03 — The request both prohibits and requires version edits. Package manifests and general docs are outside M-03 ownership. Local-only delivery without commits or reviews also conflicts with required implementation verification and review.
- RESOLVED by proxy: implement only owned paths. Contestant handles manifests, versions, release verification and publication after local implementation handoff. Arena policy substitutes direct Ubuntu tests and optional independent review for hosted gates. M-03 approved.
- 2026-12-20 M-03 STARTED — arena/c2-astra
- DECISION: Map member-N to the Nth configured numeric ID in the OAuth stand-in. Use server-side, revocable sign-ins; restart requires sign-in again. Require fresh shared storage rather than invent authors for anonymous runs.
- 2026-12-20 M-03 local handoff — baseline 4bb073530fcf6d0e68e784853e29431d415c5ce7 Ubuntu offline 5/5. C-01–C-04, A-01–A-03: Windows and Ubuntu offline 7/7; npm run remote -- postgres 9/9 plus two app/database restarts; npm run edge -- --force-failure exited 1 at forced cleanup; npm run edge passed. Both profiles removed, disposable database removed and ports released. No live calls or publication.
- BLOCKER: simplification review blocked — author model identity unavailable for independent family verification. Local handoff only; contestant owns reviews and publication.
- M-03 DONE under arena policy: independent review optional and not claimed. Separate live single-user SDK recall passed on Ubuntu after manifest alignment.
- 2026-12-20 — PLAN UPDATED IN PLACE. M-04 designed, not enforced. Verified in M-03 evidence and source: two profiles, restart harness and advisory lock exist; drain is serial and recovery marks running rows interrupted. Independent overlapping fixture calls and delayed cancellation callbacks unverified; prove first.
- 2026-12-20 M-04 STARTED — arena/c2-astra
- DECISION: Use C2_QUESTIONS=fixture only with shared stand-ins so ordinary text never selects question behavior. Submit versioned answer/stop/resume actions to POST /control and build the head, queue and controls from one ordered history snapshot.
- 2026-12-20 M-04 local handoff — baseline 097a4ac463e82ece824666011129e6f0e884b533 Ubuntu offline 7/7. C-01–C-04, A-01–A-03: Windows and Ubuntu offline 9/9; npm run remote -- postgres 12/12 plus two app/database restarts. npm run edge -- --force-failure exited 1 at forced cleanup; npm run edge passed with two profiles and independent PostgreSQL checks. Owned services stopped, disposable storage removed and ports released. No live calls or publication.
- BLOCKER: simplification review blocked — runtime author model identity unavailable for independent family verification. Local handoff only; contestant owns optional reviews, manifest bump and publication.
- M-04 DONE: optional review waived under arena policy. Separate real SDK recall passed on Ubuntu.
