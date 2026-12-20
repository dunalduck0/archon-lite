# Deliver a synthetic PR v0.8

**Goal:** Alice leaves during review. Bob can reconnect and see whether the exact tested head merged or why delivery stopped. Implement [design flow 9](../../design-docs/design.md#9-deliver-a-synthetic-pr); preserve flows 1–8.

## Execution policy

After explicit implementation approval, keep one delivery change: recovery, repair and display must agree on the same verified head. Follow [Environments](../../../AGENTS.md#environments); no repository creation, Git operations or GitHub API. Run direct Ubuntu and Edge gates, then hand off local source and sanitized evidence before contestant publication. Code reviews are optional.

## Test approach

Ubuntu offline/CI: import isolation and deterministic delivery policy. Ubuntu integration: real components, PostgreSQL, private revisions and rootless Docker for effects, races, recovery and retests. Windows Edge: two profiles against protected Ubuntu HTTPS, independently confirmed in PostgreSQL. Substitute only OAuth, per-author SDK clients and the synthetic PR service (including checks and reviews).

## Roadmap

```mermaid
flowchart TD
  subgraph Delivery["Verified synthetic delivery"]
    M-08["M-08 Deliver a synthetic PR"]
  end
```

## Milestones

### M-08 — Deliver a synthetic PR

**Depends on:** None outstanding; [M-07 verified revisions and isolated checks](../../versions/plan-v0.7.md#milestones) are complete.

**Owns:** `src/web/`, `src/sessions/`, `src/store/`, `src/model/` (fixture continuation only), `test/` including fixtures and launchers, `README.md` for opt-in, proof and cleanup.

**Work:**

1. C-01–C-03, A-01–A-04/A-07: first prove lost-response recovery in the Ubuntu PostgreSQL harness: separately commit simulated remote state in Store, suppress acknowledgment and recover the effect after restart. Bind explicit delivery mode alongside the retry-matched target and author. For delivery only, have Sessions use the verified revision and digest instead of finishing.
2. C-02/C-03, A-02–A-05/A-07: extend fenced Store writes with flow 9.2 intents and reconciliation for push, open, reply and merge. Retain one branch and PR per delivery. Separate confirmed facts from permission to advance. Restore background observation without treating PR waits as answerable questions; release slot and SDK request but hold FIFO. Revalidate changed heads and enforce flow 9.5 at mutation, not just at poll.
3. C-02–C-04, A-01–A-05/A-07: check feedback under flow 6 before use. Reply to questions without edits. Group findings and durably charge each distinct repair before continuing the original author's fixture. Reuse fenced edits and flow 8 containers for each fix on the same PR; preserve the shared three-pass budget across all continuations.
4. C-01/C-02, A-03/A-05–A-07: extend admitted history and Web polling with the simulated Session header dropdown, hidden when empty. Use flow 9.6's proposed summary and details to distinguish pending approval, blockers and confirmed outcomes. No GitHub links or new action authority.

**Done when:**

From an isolated Windows Node 24 worktree root after `npm ci`, run existing launchers serially with planned flow 9 extensions. Reuse fresh SSH staging, occupied-port refusal, fixture `ready` and PostgreSQL nonce confirmation. Verify removal of owned containers, services, storage, profiles and staging even on failure.

- `npm run remote -- postgres` runs `npm test --if-present` then `npm run test:postgres` on `homeserver-dev`. Offline (9.1/4/5, A-01/A-05/A-07): retain import checks; reject unsafe feedback and each ineligible merge condition.
- Same Ubuntu integration (9.1–3, A-01–A-05/A-07): reject missing fixtures, changed retries and unverified publication. Lose responses across app/database restarts: adopt unique effects once, retry only proven misses with fresh authority, block ambiguity. Race Stop and lock loss: retain confirmed effects without stale advancement. Restored waits free capacity for other Sessions, not followers; current observations wake once.
- Same integration (9.3–5, A-02–A-05/A-07): handoff never redirects repairs. Questions leave edits unchanged; mixed CI/review polls, pushes, restart and Stop/Resume neither double-charge nor reset. Require real build/test passes before each update. Block unknown heads, unresolved or out-of-scope changes and pass four with next action. Reject stale evidence and merge races; after fix three wait for approval then confirm only the exact eligible head. No feedback secrets in records or logs.
- Windows `npm run edge -- --force-failure` exits nonzero at forced cleanup, then `npm run edge` passes (9.6, A-03/A-05–A-07). Both profiles see no empty control, then live multiple PRs with correct count, worst status, authors, heads, checks, reviews, attempts and blocker or merge details matching PostgreSQL through claim and reconnect. Retain protected access and Files isolation.

## Progress log

- 2026-12-20 — PLAN UPDATED IN PLACE. [M-07 and prior history](../../versions/plan-v0.7.md#progress-log) archived. Verified by source and direct M-07 evidence: fenced target handling, isolated checks, restart harness and two protected profiles. Separate remote commit recovery remains unverified; prove first in M-08. Designed, not enforced.
- 2026-12-20 M-08 STARTED — arena/c2-astra (local handoff, baseline 9f29ce73466c4321ca9451f696a953e179ac4847)
- 2026-12-20 M-08 DECISION: opt in with `C2_DELIVERY=fixture` and `delivery: true` to preserve verification-only submissions. A simulated question is identified by checked text on its head so repeated observations do not duplicate replies.
- 2026-12-20 M-08 local source handoff — C-01–C-04, A-01–A-07. Windows Node 24.24.0 `npm ci`, `npm test` (18 passed); `npm run remote -- postgres` on Ubuntu 26.04.1 Node 24.24.0 (18 offline, 27 integration passed), separate commit and lost-open recovery after app/database restart, actual isolated retests, Stop/ownership and merge races. `npm run edge -- --force-failure` exited 1 at forced cleanup; `npm run edge` passed both protected profiles with PostgreSQL confirmation. No remaining listeners on 4201/4202, c2 containers, volumes, run stages or Edge profiles.
- BLOCKER: simplification review blocked — no verified implementation commit or independently confirmed reviewer family at the pre-commit handoff. Review, commit, exact-SHA verification and release remain with the contestant; no local test blocker.
- M-08 DONE under arena direct gates; additional isolated live text recall passed. Optional independent review not claimed.
