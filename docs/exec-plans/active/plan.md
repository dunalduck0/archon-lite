# Protect author access v0.9

**Goal:** Alice signs out during review. Bob can follow and claim the Session but cannot lend Alice authority to merge. Implement [Identity](../../design-docs/design.md#10-protect-author-access) and [browser access and navigation](../../design-docs/design.md#1-sign-in-and-find-a-session) across the existing flows.

## Execution policy

One implementation turn after explicit approval: replace the shared admission path and its browser consumers together so neither old fixture membership nor stale UI can bypass revocation. Follow [Environments](../../../AGENTS.md#environments); no repository creation, Git operations or GitHub API. Keep single-user live text separate. Hand off local source and sanitized direct Ubuntu and Edge evidence before contestant publication. Reviews are optional.

## Test approach

Ubuntu offline/CI: extend import fixtures and deterministic admission and grant policy checks. Ubuntu integration: real components, PostgreSQL and rootless Docker for authorization races, recovery and delivery. Windows Edge: independent profiles and sibling tabs on protected Ubuntu HTTPS, with PostgreSQL confirmation. External stand-ins only: GitHub OAuth, separate Copilot and repository grants, per-author SDK clients, synthetic repository and PR service including checks and reviews.

## Roadmap

```mermaid
flowchart TD
  subgraph Access["Shared access and author authority"]
    M-09["M-09 Protect author access"]
  end
```

## Milestones

### M-09 — Protect author access

**Depends on:** [M-08 synthetic delivery](../../versions/plan-v0.8.md#progress-log), complete.

**Owns:** planned `src/identity/` (membership, browser access and grant decisions), `src/store/` (durability and atomic checks), `src/web/` (protected routes and UI), `src/sessions/` (execution and delivery), `src/model/` (client lifecycle), `test/` including fixtures and launchers, `README.md` for fixture setup, owner operations, isolation recovery and proof.

**Work:**

1. First prove the unverified isolation path (C-02–C-05, A-01–A-04/A-07): inject mismatched author attribution via the external fixture before unattended dispatch. Demonstrate refusal, execution fencing and durable suspension of admissions and writes through app/database restart; reopen only after restored isolation is verified. Reuse Store ownership and serialization, not a second worker or process-only switch.
2. C-01–C-03/C-05, A-02–A-06: replace Sessions’ ten-member bootstrap and Web login map authority with Identity over Store. Separate candidate fixture accounts from two initial verified IDs; provide owner-only expansion through ten and revocation. Adapt existing multi-member fixtures to exercise approval instead of mutating arrays. Recheck browser access and membership on protected reads, polls, files and mutations; preserve atomic authorization at writes and flow 2 retry semantics. Revoke only the signing-out browser, clear its tabs including late responses, not accepted work.
3. C-02–C-05, A-01–A-05/A-07: resolve current saved-author authority under flow 10.2 at generation, continuation and direct repository operations, including snapshot access, observation, reconciliation and dispatch. Retire superseded clients before new work; retain Model-only SDK ownership. Keep stored content and author controls independent of grants. Distinguish ordinary denial from suspension; preserve fenced receipts, confirmed effects, repair budget and verified-head checks.
4. C-01/C-02/C-05, A-03/A-05–A-07: extend polling, URL filters, existing sort and theme controls for flow 1’s simulated sign-in, shared linked home with New task first, participant avatars, PR marks, collapsible sidebar and bottom avatar menu. Apply theme before paint across sign-in, Session and file views; sync tabs without sharing browser access between profiles.

**Done when:**

From an isolated Windows Node 24 worktree root after `npm ci`, run existing launchers serially with planned extensions below. Reuse unique SSH staging, occupied-port refusal, fixture `ready`, pinned HTTPS and per-request LAN header. Confirm browser submissions and controls independently in PostgreSQL by nonce/run. Verify cleanup of owned listeners, containers, storage, profiles and staging even on failure; retain only sanitized outcomes.

- `npm run remote -- postgres` runs `npm test --if-present` then `npm run test:postgres` on `homeserver-dev`. Offline (1/10, A-01/A-03): allow Web → Sessions, Identity; Sessions → Identity, Store, Model; Identity → Store. Reject reverse edges, misplaced SDK imports, name-based admission, missing stand-ins and wrong author/service/repository/operation.
- Same Ubuntu integration (1–5/7/10, A-01–A-06): start with two, reject duplicate and non-owner additions, race two distinct candidates at nine and admit exactly one. Restart retains approvals and revocations. Deny stale sessions, LAN-key-only access and cross-site logout. New members see retained content without source grants. Preserve prior queue, ownership, control, tool and Files proofs.
- Same integration (3–6/8–10, A-01–A-05/A-07): rotate and revoke between wait and continuation and between intent and dispatch. Observe client retirement, no fallback or unauthorized effect, checked service-specific next action without secret leakage or global shutdown. Prove step 1 suspension and recovery separately. Retain actual container retests, lost-response reconciliation and conditional merge; Bob’s claim and grants cannot rescue Alice’s denied merge.
- Windows `npm run edge -- --force-failure` exits nonzero at forced cleanup, then `npm run edge` passes (1–4/7/9/10, A-02/A-03/A-05–A-07). Sign out one profile during review: its tabs clear and lose protected updates and file access; the other still follows accepted work and can claim. After reconnect show author-only answer/Stop/Resume despite grant loss and denied merge matching Store. Verify shared home metadata, prompt-only avatars, PR states, combined Me filters and both sort directions through sharing, reload and Back. Check narrow/wide navigation, avatar menu, System default and OS changes, Light/Dark persistence, first paint, tab sync, AA contrast and matching syntax palettes.

## Progress log

- 2026-12-20 — PLAN UPDATED IN PLACE. [M-07 and prior history](../../versions/plan-v0.7.md#progress-log) archived. Verified by source and direct M-07 evidence: fenced target handling, isolated checks, restart harness and two protected profiles. Separate remote commit recovery remains unverified; prove first in M-08. Designed, not enforced.
- 2026-12-20 M-08 STARTED — arena/c2-astra (local handoff, baseline 9f29ce73466c4321ca9451f696a953e179ac4847)
- 2026-12-20 M-08 DECISION: opt in with `C2_DELIVERY=fixture` and `delivery: true` to preserve verification-only submissions. A simulated question is identified by checked text on its head so repeated observations do not duplicate replies.
- 2026-12-20 M-08 local source handoff — C-01–C-04, A-01–A-07. Windows Node 24.24.0 `npm ci`, `npm test` (18 passed); `npm run remote -- postgres` on Ubuntu 26.04.1 Node 24.24.0 (18 offline, 27 integration passed), separate commit and lost-open recovery after app/database restart, actual isolated retests, Stop/ownership and merge races. `npm run edge -- --force-failure` exited 1 at forced cleanup; `npm run edge` passed both protected profiles with PostgreSQL confirmation. No remaining listeners on 4201/4202, c2 containers, volumes, run stages or Edge profiles.
- BLOCKER: simplification review blocked — no verified implementation commit or independently confirmed reviewer family at the pre-commit handoff. Review, commit, exact-SHA verification and release remain with the contestant; no local test blocker.
- M-08 DONE under arena direct gates; additional isolated live text recall passed. Optional independent review not claimed.
- 2026-12-20 — PLAN UPDATED IN PLACE. [M-08 archive](../../versions/plan-v0.8.md#progress-log). Verified by source and recorded gates: serialized Store, per-author client lookup, polling, PostgreSQL restart and two-profile launchers. Existing array revocation does not prove durable isolation; M-09 starts with that unverified path. Designed, not enforced.
- 2026-12-20 M-09 STARTED — arena/c2-astra
- 2026-12-20 M-09 DECISION: Treat C2_IDS as stable fixture candidates, seed the first two once, and use owner-only POST /members for approval and revocation. Expire browser sessions on worker replacement. Require separate C2_COPILOT_GRANTS and C2_REPOSITORY_GRANTS stand-ins and explicit C2_VERIFY_ISOLATION=fixture for verified reopening so neither sign-in nor restart restores authority.
- 2026-12-20 M-09 local source handoff — C-01–C-05, A-01–A-07, baseline 99d108bf54ecb33ed23a61ae79454c16a1d723da. Windows Node 24.24.0 npm ci, npm test (18 passed), git diff --check. npm run remote -- postgres on Ubuntu 26.04.1 Node 24.24.0: 18 offline and 31 integration passed, including concurrent last admission, attribution fence through app/database restart and failed recovery, client retirement, grant loss, reconciliation and real container retests. npm run edge -- --force-failure exited 1 at forced cleanup; npm run edge passed both protected profiles, sibling clearing, theme checks and PostgreSQL-confirmed controls and denied merge. Verified ports 4201/4202, c2 containers, volumes, run stages and disposable profiles clear. Local assignment ends before commit; no GitHub actions or live SDK smoke.
- BLOCKER: simplification review blocked — pre-commit handoff has no verified implementation SHA or confirmed independent reviewer family. No local verification blocker; optional reviews, commit, exact-SHA gates and release remain with the contestant.
- M-09 DONE: separate live regression initially failed because single-user mode supplied false rather than no lease. Corrected optional lease, reran offline checks and verified live Edge reply and recall. Optional review waived.
