# Archon-Lite v1.0 — one self-hosted release

**Goal:** Operate the complete synthetic [Sessions deployment](../../design-docs/design.md) and [UI](../../design-docs/ui-v1.0.md) outside the test harness, recover it safely and size it from observed work. Keep [completed scope and history through M-09](../../versions/plan-v0.9.md#progress-log).

## Execution policy

After explicit implementation approval, three serial, independently verified local source handoffs on the same branch. Each is one PR-sized change; the contestant alone publishes one commit for v1.0. No agent Git operations, PRs, reviews or hosted gate. Append direct evidence here at each handoff. No intermediate release.

Follow [contract map and Environments](../../../AGENTS.md#v10-arena-contract-map). All commands below start at an isolated Windows Node 24 worktree root after `npm ci`, one at a time. Each handoff runs `npm run remote -- postgres` (fresh SSH stage on `homeserver-dev`, Ubuntu 26 Node 24 `npm ci`, `npm test --if-present`, `npm run test:postgres`) and `npm run edge` (two Windows profiles against Ubuntu), plus its checks below. Preserve existing modes. New commands marked planned use the same staging and limits. Refuse occupied resources, await database and application readiness, verify browser mutations independently by run/nonce, remove only owned listeners, profiles, containers, volumes, keys and stages even on failure. Keep sanitized results, not credentials or raw traces.

## Test approach

Reuse offline import and deterministic policy checks under the existing Ubuntu CI command. Exercise real Lite components, PostgreSQL and rootless Docker on Ubuntu for deployment, recovery and measured scheduling. Use pinned Windows Edge for browser behavior. Substitute only OAuth, distinct Copilot and repository grants, per-author SDK clients, repositories, Git operations and GitHub (including links, checks and reviews). Separate real single-user text regression under the contestant’s existing authentication; no tools or shared-access claim.

## Roadmap

```mermaid
flowchart TD
  subgraph Deploy["Interactive operation"]
    M-10["M-10 Integrated deployment"]
  end
  subgraph Recover["Disaster recovery"]
    M-11["M-11 Restore against current effects"]
  end
  subgraph Size["Measured operation"]
    M-12["M-12 Capacity and terminal outcomes"]
  end
  M-10 --> M-11
  M-11 --> M-12
```

## Milestones

### M-10 — Interactive integrated deployment

**Depends on:** None beyond the completed baseline.

**Owns:** `src/web/` (startup, HTTPS, UI), `src/identity/` (admission and grants), `src/sessions/` (orchestration, Agent tools and Memory), `src/model/` (SDK boundary), `src/store/` (private persistence), `test/` (fixtures, direct launchers and checks), `package.json`, `README.md` (operator commands). Later units serialize changes to these same paths.

**Work:**

1. First prove independent operation (unverified): stage only `src` and manifests for the server, no test imports, launcher IPC or prearranged test sequence. Existing `src/web/start.js` calls `shared()` on loopback; `test/fixture.js` alone supplies the full client and homes to `shared`. Reuse Web `start(config, lan)` and the explicit fixture capabilities in an operator mode. Supply private setup, start, readiness, interactive Edge attach/detach, restart and teardown instructions and reusable automation. Browser exit must not own server lifetime.
2. Web → Identity/Sessions, Sessions → Identity/SDK, SDK → Agent tools (§2, INV-1–8): enable all shared stand-ins together, not by prompt privilege or browser-selected credentials. Provide interactive synthetic tasks for questions, both domains’ search/query/read/write, SDK Files, snapshot edits, actual isolated checks and simulated delivery through repair and merge. Allow independent service inputs such as grant changes and pending reviews through private fixture controls, never browser approvals. Retain Model-only SDK import and domain-owned Store access. Reuse the same path for proof and operation.

**Done when:**

- Planned `npm run deploy`, `npm run attach`, `npm run restart`, `npm run teardown` operate one private stage via SSH; `npm run edge -- --deployed` automates that lifecycle. From protected readiness at `https://192.168.1.55:4201` through fresh attach after restart, enforce certificate pin and per-request `X-C2-Key` only for that origin. Refuse wrong pin, absent key, unadmitted reads/subscriptions, missing stand-ins and competing worker. No public database or container controls. `npm run edge -- --deployed --force-failure` exits nonzero and leaves the next clean run usable.
- Same deployed run (§6 shared Edge, claim, Stop, grant loss, earlier decision, disconnect, container and PR flows; UI §9; INV-1–8): two independent profiles share real links, filters, theme, inert artifacts and live PRs. Show FIFO handoff, author-only controls, no credential fallback, attributed idempotent notes and filtered memory, edits surviving replacement containers, pending review then tested-head merge. Verify redaction failure withholds content. Correlate PostgreSQL, container and simulated effects; no Azure, Archon or live writes.

### M-11 — Restore against independent current simulated effects

**Depends on:** M-10 (operator lifecycle and integrated workloads).

**Owns:** `src/store/`, `src/sessions/`, `src/identity/`, `src/web/start.js`, `test/`, `package.json`, `README.md` (backup, restore, proof and cleanup).

**Work:** First prove the unverified rollback boundary: take a checkpoint, advance the simulated service, restore older local state and read the newer effect before any dispatch. `src/store/actions.js` and `delivery.js` currently share PostgreSQL state with the journal. Keep authoritative simulated effects and current checks/reviews independently durable outside the restored set; neither recreate them from local receipts nor roll them back. Preserve normal ownership and dispatch fences.

Sessions, Identity, Memory and Agent tools (§3 recovery, §5 operations, INV-1/3–8): provide repeatable protected consistent backup and fresh isolated restore of PostgreSQL, deployment keys including `C2_FINGERPRINT_KEY`, revisions, SDK files and bindings. Check integrity, ownership, scope, attribution and isolation before reopening. Reuse intent reconciliation under current author grants; reconcile outstanding effects before enabling writes. Preserve stops, waits, repair counts, reservations and retry identity. Document operator recovery and safe disposal.

**Done when:** Planned `npm run remote -- restore` on Ubuntu and `npm run edge -- --restored` against the restored deployment (§6 handoff, restart, replaced container, PR feedback and lost response/head race; UI §9 Files and PRs; INV-1/3–8) show a fresh volume and file roots recover stable names, notes, queues, controls and retained edits. Confirm post-backup commit/open/merge once against current service evidence, reject stale green heads and stale callbacks. Missing keys/files, corruption, conflicting ownership, attribution failure, unavailable or ambiguous effects prevent unsafe progress with a redacted reason and next action, no replay, fallback or false success. Verify suspension where required and clean up both generations even after failed restore.

### M-12 — Measured capacity and terminal outcomes

**Depends on:** M-11 (exercise recovered work and current effects under load).

**Owns:** `src/store/` and `src/sessions/` (scheduler and recovery), `src/web/`, `src/identity/`, `src/model/` (observed scenario gaps only), `test/`, `package.json`, `README.md` (measurement, selected setting and evidence).

**Work:** First measure unverified safe concurrency on `homeserver-dev` with the integrated and restored workloads. Record baseline, then compare bounded candidate settings under concurrent active Sessions, queued followers and answer/CI/review waits. Capture CPU, memory, throughput, queue delays, failures and interruptions before choosing a setting with demonstrated headroom. Replace Store’s SQL `running < 2` constraint with measured host admission, not a new product constant. Keep serialized FIFO, command bounds and no elapsed run expiry (§5, Sessions, Agent tools, INV-4/6).

Extend existing direct checks only for missing terminal behavior across [§6](../../design-docs/design.md#6-user-scenarios) and [UI §9](../../design-docs/ui-v1.0.md#9-user-scenarios). Reproduce and fix observed gaps in their owning components. Record sanitized outcomes alongside each proof, including interrupted work, pending review, last confirmed step, blockers and next action; distinguish waiting from success. Reuse earlier unchanged evidence.

**Done when:**

- Planned `npm run remote -- capacity` on Ubuntu (§6 claim, Stop, concurrent authors, restart, container and required review; INV-3–6) reproduces measured selection, at least two active Sessions, visible overflow and slot/model release during waits. Stop advances FIFO; late results cannot restart work. Recovered waits continue without timeout. Container startup failure blocks without host execution.
- `npm run edge -- --deployed` and direct PostgreSQL checks above (§6 all nine, UI §9 all five, INV-1–8) show outcomes at selected capacity, including third repair awaiting approval versus fourth blocked, independent client failure, changed-head refusal and uncertain-effect recovery. Show Participant: Me new-tab navigation, Markdown and inert HTML, traversal 404, three simulated PR links with failing worst status, OS theme sync and browser-only logout while work continues. Tie observations to run records and current effects. Separately `npm run live` from Windows against Ubuntu shows real text reply and recall or reports failure without substitution.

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
- 2026-12-20 — PLAN UPDATED IN PLACE. [Archived through M-09](../../versions/plan-v0.9.md#progress-log). Verified by source and prior direct evidence: protected two-profile launcher, admission and grant fences, PostgreSQL recovery and isolated retests. Independent full deployment, rollback against current effects and measured capacity remain unverified; prove first in M-10, M-11 and M-12 respectively. One v1.0 local delivery sequence; designed, not enforced.
- 2026-12-20 M-10 STARTED — arena/c2-astra (local source, baseline c7627dae4f6fab9e4f429a507c89472f7b66c372)
- 2026-12-20 M-10 DECISION: Explicit operator mode supplies per-author synthetic clients and slash tasks through the fenced tool channel. Only private SSH fixture commands reach the stage-local Unix socket for durable grant changes and head-specific review inputs. Edge browser-managed background navigation returned 403 without the header; route Ctrl/middle-click through a page-opened tab, retaining actual links and origin checks.
- 2026-12-20 M-10 DECISION: One PostgreSQL run observed peak 1 instead of 2 in the existing 10 ms overlap test. An unchanged retry and the final full gate both passed 31/31. No scheduler or expectation changes. Narrowed integrated link selection to the accepted Session ID after a search task repeated its title; paired new-tab waits with clicks so failure reaches teardown.
- 2026-12-20 M-10 local source handoff — C-01–05, A-01–07, INV-1–8. Windows Node 24.24.0 npm ci, npm test (19 passed), git diff --check. npm run remote -- postgres on homeserver-dev Node 24.24.0 (19 offline, 31 integration passed); npm run edge passed retained flows. npm run deploy, attach -- --check, private grant deny/restore, restart, fresh attach and teardown passed without staging test/. npm run edge -- --deployed --force-failure exited 1 at forced cleanup; clean npm run edge -- --deployed passed wrong pin/key and worker refusal, two profiles, FIFO and author controls, grant loss through restart, note retry and Memory, withholding, inert tabs, retained container edits, stale-head refusal, pending review and exact tested-head simulated merge against PostgreSQL. Confirmed ports 4201/4202, c2 containers, volumes, stages, temporary profiles and markers clear. No Git writes, live SDK, GitHub or release actions.
- BLOCKER: simplification review blocked — pre-commit source handoff has no verified implementation SHA or independently verified reviewer model family. No local test blocker. Review, publication and exact-SHA release verification remain with the contestant.
- M-10 DONE: direct handoff accepted for M-11. Optional review waived; one combined release commit follows M-12.
- 2026-12-20 M-11 STARTED — arena/c2-astra (c7627dae4f6fab9e4f429a507c89472f7b66c372 plus M-10 source handoff)
- 2026-12-20 M-11 DECISION: Retried the unchanged Ubuntu baseline once because M-10 reported intermittent overlap. Both npm run remote -- postgres runs reached integration and failed test/web.test.js:340 (peak 1, expected 2 during 10 ms fake calls). Windows Node 24 npm test passed 19/19. Confirmed both stages removed, 4201/4202 clear and no c2 containers or volumes.
- BLOCKER: M-11 baseline concurrency failure persisted on retry. Resolve the pre-existing overlap failure before restore implementation; no scheduler or test changes made.
- RESOLVED: contestant replaced the 10 ms sleep with a release barrier after observing two simultaneous model calls. No scheduler change. Ubuntu PostgreSQL baseline passed 31/31. Resume M-11.
- 2026-12-20 M-11 DECISION: Use cold, owner-only checkpoints and an independently authenticated, atomically published simulator file outside both PostgreSQL generations. Keep current grants outside the image. Require the original database for ownership, membership and version/Stop fences; refuse incompatible work or repair history rather than silently losing it. This is single-host synthetic rollback, not host-loss recovery.
- 2026-12-20 M-11 local source handoff — resumed on arena/c2-astra, unchanged HEAD c7627dae4f6fab9e4f429a507c89472f7b66c372 plus accepted M-10 and contestant barrier. C-01–05, A-01–07, INV-1/3–8. Red: older local journal missed later open/merge; a restored waiting PR remained waiting after confirmed merge. Green: Windows Node 24.24.0 npm ci, npm test 19/19, git diff --check; npm run remote -- postgres on homeserver-dev 19 offline and 31/31 integration, npm run edge passed. npm run remote -- restore passed fresh and repeated restore, retained tested revision, retry identity, one push/open/merge before deliberate Resume, stale control/callback and green-head rejection, conflict, missing/corrupt inputs, ambiguous/unavailable/denied service and durable attribution suspension. npm run edge -- --restored passed both profiles, stable duplicate names, note, FIFO, author controls, retained repair, newer grant denial and independently confirmed merge. npm run deploy, backup, restore, attach -- --check and teardown passed. Confirmed 4201/4202, owned containers, volumes, stages including backups, Edge profiles and marker clear. No Git writes, GitHub or live services.
- BLOCKER: simplification review blocked — requested pre-commit handoff has no verified implementation SHA or independently verified reviewer family. No local verification blocker. Contestant retains optional reviews, commit and exact-SHA release verification after M-12.
- M-11 DONE: direct handoff accepted for M-12. Cold rollback requires original ownership evidence; no claim of recovery after total host loss.
- 2026-12-20 M-12 STARTED — arena/c2-astra (c7627dae4f6fab9e4f429a507c89472f7b66c372 plus accepted M-10 and M-11 handoffs)
- 2026-12-20 M-12 DECISION: Private C2_CAPACITY=4 on homeserver-dev; keep two as the unconfigured shared compatibility setting. Unchanged Ubuntu baseline 19 offline, 31 integration passed. Initial restored load: 2 slots at 1.44 verified/s, requested 3 still peaked at 2. After parameterizing admission, first comparison at 2/3/4 yielded 1.41/1.89/2.42 verified/s, 34/44/60% host non-idle CPU. Chose the fastest measured setting with headroom. Two existing tests saturated only two slots; filled all four before restart and ownership loss, keeping separate explicit two-slot barriers.
- 2026-12-20 M-12 DECISION: Deployed Edge initially found zero simulated PR links. Open each same-origin record in a protected tab with the selected PR highlighted, not an external service. Worst failed/blocked status uses a red dot.
- 2026-12-20 M-12 local source handoff — C-01–05, A-01–07, INV-1–8. Windows Node 24.24.0 npm ci, npm test 19/19, git diff --check. npm run remote -- capacity on Ubuntu 26 Node 24.24.0: restored batches at 2/3/4 peaked at 2/3/4 with overflow, 26/35/48% CPU, minimum available 13983/13941/13879 MiB, 1.27/1.73/2.56 verified/s and max observed queue 4548/2953/1511 ms, no batch failures or interruptions. Answer, CI and required review waits held no clients. One separate interruption after acceptance blocked with unknown result, late reply fenced; inspect, Stop then Resume. Stop advanced Bob's follower; Alice's grant denial did not affect Bob. Late CI did not restart stopped work. Docker unavailable at build request blocked before tests; restore isolation then Stop/Resume.
- 2026-12-20 M-12 terminal evidence — npm run remote -- postgres 19 offline and 31 integration passed including saved-answer FIFO, changed-head refusal, interrupted checks and lost open adopted once. npm run remote -- restore passed independent push/open/merge reconciliation and refusal of unsafe recovery. npm run edge, npm run edge -- --restored and npm run edge -- --deployed passed: protected profiles, claim and author controls, earlier decision, idempotent note and Memory, Participant: Me tab, Markdown and inert HTML, traversal 404, disconnect/restart, retained edits and verified merge. Both system-theme tabs changed; browser logout did not cancel delivery. Three protected simulated PR links matched records; repair three passed checks but awaited approval, fourth request blocked without merge, manual review required. Separate npm run live passed text reply and recall. Confirmed 4201/4202, c2 containers, volumes, run stages, profiles and markers clear. No Git writes or real GitHub actions.
- BLOCKER: simplification review blocked — pre-commit handoff has no verified implementation SHA or independently confirmed reviewer family. No local test blocker. Contestant retains review, commit and release gates.
- M-12 DONE: direct capacity and scenario proofs accepted for the combined synthetic release. Independent review optional and not claimed. Live external integrations remain outside arena acceptance.
