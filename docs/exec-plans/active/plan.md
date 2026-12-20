# Shared Sessions v0.3

**Goal:** Prove the [three design flows](../../design-docs/design.md#end-to-end-flows) across two members, handoff and restart without changing who owns accepted work.

## Execution policy

One release after explicit implementation approval: admission, durable authorship and execution must agree before sharing history. Follow [Environments](../../../AGENTS.md#environments); use Node 24 and `npm ci` at each isolated root. Commands exist; shared behavior is planned.

## Test approach

Keep import and Model checks offline in CI. Exercise real HTTP, workers and PostgreSQL on homeserver-dev; drive protected HTTPS from Windows Edge. Substitute only deterministic OAuth and per-author SDK clients, both explicitly selected. Keep `npm run live` separate; single-user recall cannot prove shared authorization.

## Roadmap

```mermaid
flowchart TD
  subgraph Release["Shared release"]
    M-03["M-03 Shared Sessions and turn handoff"]
  end
```

## Milestones

### M-03 — Shared Sessions and turn handoff

**Depends on:** [M-02 delivered](../../versions/plan-v0.2.md#progress-log).

**Owns:** `src/web/`, `src/sessions/`, `src/store/`, `src/model/`, `test/` including launchers and fixtures, `README.md`.

**Work:**

1. First verify two simultaneous disposable Edge profiles against the staged Ubuntu fixture: both reach pinned HTTPS with the per-run header, neither inherits the other's browser state, and missing headers fail. Reuse SSH staging and readiness checks; refuse occupied ports and always clean up owned profiles, processes, containers and temporary files, retaining sanitized stage/outcome only.
2. C-01/C-02, A-01/A-03: document and exercise shared `npm start` with ten distinct GitHub IDs and both stand-ins. Replace anonymous access with verified sign-in and admission on every protected operation. Sign-out revokes access and clears data despite polling, not accepted work.
3. C-02/C-03, A-02/A-03: allow every admitted member to read all Sessions. Extend locked PostgreSQL transactions for creation with creator as holder, turn claims and holder-checked acceptance. Reconcile exact author-bound retries before checking current holder. Persist immutable creator, creation time and turn authors separately from holder and activity.
4. C-02/C-04, A-01–A-03: keep serial drain and guarded recovery; pass the committed author and full successful context at execution to Model. Replace implicit shared SDK defaults with author-specific selection or actionable failure.
5. C-01/C-02, A-03: extend linked history and polling with authored turns, claims and flow 1 home metadata, themes and URL filters. Apply approved participant semantics (accepted prompts only) and [home sorts](../../target/ui-v1.0.md#5-home-page): title, creation date and last activity both ways, newest activity first by default.

**Done when:**

- Execute and recover, A-01: Ubuntu CI `npm test --if-present` preserves import boundaries and tool/permission denial; unsafe configuration and input over 16 KiB fail without truncation.
- Flows 1–2, A-01–A-03: Windows `npm run remote -- postgres` runs `npm run test:postgres` on homeserver-dev. Missing stand-ins prevent shared startup. Deny unknown or signed-out access, forged authorship, foreign hosts, cross-origin writes, blanks and missing Sessions. Race claims and submissions: stale writes fail; identical retries survive handoff and uncertain commits without duplicate runs or premature acknowledgment. Changed inputs or authors conflict.
- Flow 3, same command, A-01–A-03: pause generation through handoff and sign-out; saved authors execute serially, missing credentials never fall back. A second worker loses on lock contention without mutation. Ownership loss stops service and late writes. Across two app/database restarts on the same data, preserve replies, IDs and identities, interrupt once without replay, finish queued work oldest first once and recall only successes on fresh follow-up.
- Flows 1–3, A-02/A-03: Windows `npm run edge -- --force-failure` exits nonzero and cleans up, then `npm run edge` passes. Two profiles sign in, share literal history, claim, submit, sign out and reconnect after restart; independently match browser prompts and authors in PostgreSQL. Distinguish all six orders on differing data, restore combined Creator AND Participant filters on reload/Back, exclude mere claimants and readers, and exercise system/light/dark and narrow/wide controls.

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
