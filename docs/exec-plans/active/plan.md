# Archon-Lite v1.2 — Live text continuity

**Goal:** Prove [§6 return and interrupted work](../../design-docs/design.md#6-user-scenarios) without replacing a submission or replaying an uncertain attempt. [Archived v1.1 progress](../../versions/plan-v1.1.md#progress-log) owns history through M-13, including retained shared, Memory, artifact, delivery and isolation regression evidence (target §6, UI §9, INV-1–8), not live proof of those integrations.

## Execution policy

One local source handoff after explicit implementation approval. The v1.2 proposals are proxy-approved. Follow [Environments](../../../AGENTS.md#environments); preserve earlier modes and tests separately. No shared proof or credentials, new credential handling, new stand-ins, external OAuth/GitHub, Git, PR, review or target/archive edits. No conformance, external account or provider exactly-once claim.

## Test approach

Keep Ubuntu CI offline: existing import and model checks plus deterministic retry, authority and lifecycle decisions. Retain the existing offline SDK double only for model regression. One integrated live run owned by the contestant: Windows Edge directly to real Lite on Ubuntu, private PostgreSQL and isolated single-user text SDK without tools. Interrupt actual traffic and processes, never synthesize responses. Use private SSH for independent observations, not browser transport.

## Roadmap

```mermaid
flowchart TD
  subgraph Continuity["Return to the accepted run"]
    M-14["M-14 Live text continuity"]
  end
```

## Milestones

### M-14 — Live text continuity

**Depends on:** None beyond completed [M-13](../../versions/plan-v1.1.md#progress-log).

**Owns:** `src/web/` (composer, history and protected routes), `src/sessions/index.js`, `src/sessions/content.js` (authority and scheduling), `src/store/index.js` (committed lookup and fences), `src/model/index.js` (SDK boundary); `test/policy.test.js`, `test/model.test.js` (offline), `test/browser.js`, `test/profile.js`, `test/remote.js`, `test/database.js`, `test/fixture.js` (live proof).

**Work:**

1. First prove the unverified observation path in `npm run live`: extend `withEdge` to fully exit and relaunch the same disposable profile with `protectNative` restored before navigation. Extend the live history-only command channel to observe unfinished rows and independently restart Lite and the owned database on unchanged data. Capture sanitized actual `sendAndWait` invocations keyed by request and attempt version outside the worker across exits, not claims or final counts alone. Demonstrate an in-flight send, closed-browser progress and ownership loss/reacquisition; missing or ambiguous evidence blocks proof. Synchronize on real events, not sleeps.
2. Web → Sessions → PostgreSQL (map C-01–03, INV-1/3/4/8): replace memory-only pending recovery per [§3](../../design-docs/design.md#submission-and-recovery). Coordinate tabs before POST, persist only the opaque unresolved ID scoped by origin and author. Resolve through an admitted, author-bound read without submission. Distinguish absence from unavailable status; require explicit original input re-entry if lost. Reuse transactional `accept`, requested destination and fingerprint checks across restarts. Keep Identity admission unchanged.
3. Sessions → Copilot SDK and Web → Sessions (C-01–04, INV-1/3/4/8): reuse exclusive ownership, sequenced claims, unknown-result recovery, versioned control/finish, cancellation and finished-only context. Close gaps exposed by the live proof. Distinguish queued dependencies, blocked recovery, stopped work and new attempts in history; label `live` tasks and assistant replies. Preserve redaction, input limits and tool denial.

**Done when:** From an isolated Windows Node 24 worktree root run `npm ci`, `npm test`, `npm run live -- --force-failure`, then `npm run live`. Live stages on `homeserver-dev` (Ubuntu 26 Node 24); retain `npm ci --no-audit --no-fund` and `npm test --if-present` there. CI uses `npm ci` and `npm test --if-present`.

- Offline (§6 lost response and controls, INV-1–4/8): existing suite passes; real policy rejects changed author, unauthorized controls and stale attempts, distinguishes unavailable from absent and excludes non-successes from context. Retain cancellation and late callback checks.
- Setup (§6 protected return, INV-4/7/8): refuse occupied resources. Require fresh SSH stage, ready rootless loopback PostgreSQL, exclusive worker and pinned `https://192.168.1.55:4201` (unkeyed 403, exact-origin header 200). Forced failure exits nonzero and permits clean rerun. Always remove owned listeners, profile, keys, stage, container and volume, including after interruption.
- Edge (§6 bookmarked return and lost response, INV-1/3/4/8): retain M-13 wide composer/list, Me filters, narrow URL return, navigation, theme, native tab and UTC comparisons. Drop a New session acknowledgement after commit; show “Acceptance pending”, prevent replacement across tabs and reopen to the original run without auto-POST. Also cut before acceptance and explicitly retry the absent ID. Duplicate clicks and matching retries return one committed pair; changed text or destination conflicts; deliberate repeated words get a fresh ID.
- Same run (§6 disconnect, restarts, FIFO, Resume and recall, INV-1/3/4/8): match Edge submissions and controls to private request, session, author, version, sequence, text, reply and activity records and actual sends at each boundary. Show progress with Edge closed. Interrupt active work with queued followers at each separate restart; database loss stops execution, no work before ownership. Unknown heads block without replay; followers remain pending with reasons. Stop releases FIFO, including cancellation during active execution. Reject stale controls, late writes and busy Resume. Verify stopped survives restart; explicitly Resume when free for one new attempt on that run. Recall a pre-restart success without restating it. No extra dispatch on retry or recovery. Record sanitized outcomes here: unfinished observations pending; missing evidence, SDK errors or intervention blocked with reason and next action.

## Progress log

- 2026-12-20 — PLAN UPDATED IN PLACE. M-14 designed, not enforced. Verified by source and [M-13 evidence](../../versions/plan-v1.1.md#progress-log): `singleUserSmoke()`, protected native return, reply/recall and finished-row correlation exist. `app.js` loses pending state on exit; `withEdge` deletes the profile and the live database branch accepts only finished history. Combined interruption and dispatch proof unverified; first work above.
- 2026-12-20 M-14 STARTED — arena/c2-astra (93cfb07b8a3e14085ba2b5fca65d73051f628207). Windows and staged Ubuntu Node 24.24.0 baseline 23/23.
- 2026-12-20 M-14 DECISION: Use an origin-local Web Lock and only an unresolved UUID under the live author key. A protected read returns the committed pair or explicit null; unavailable status keeps Send locked. Absence offers Retry original with manual destination and text re-entry, never automatic submission.
- 2026-12-20 M-14 proof first — the original history channel rejected unfinished work; the red run needed its stalled local SSH client stopped after database teardown. Added bounded observation waits. Verified actual SDK invocation while running, progress with Edge fully closed, separate ownership release/reacquisition and protected same-profile recall before changing recovery. Subsequent red checks exposed missing pending protection, queued dependency text and abort evidence.
- 2026-12-20 M-14 verified local source — C-01–04, INV-1–4/7/8. Windows Node 24.24.0 npm ci and npm test 25/25. Ubuntu 26 Node 24.24.0 npm ci --no-audit --no-fund and npm test --if-present 25/25; separate node test/remote.js store 3/3 including late writes and rollback. npm run live -- --force-failure exited 1 at forced cleanup; clean npm run live passed with pinned Edge 403/200, wide and narrow return, Me filters, themes, native tab, UTC history, real isolated single-user text SDK without tools and PostgreSQL.
- 2026-12-20 M-14 live outcomes — dropped committed 202, two tabs pending, closed-browser completion and lookup without POST; before-commit cut absent, same-ID explicit retry, matching retry, conflicts and deliberate repeat verified. Separate active Lite and PostgreSQL interruptions each produced one blocked unknown head and two unchanged queued followers. Ownership restored, stale controls and busy Resume refused, Stop cancelled active work and advanced FIFO. Stopped survived restart; explicit Resume and successful recall verified. 12 committed requests, 13 observed sendAndWait invocations including one deliberate new attempt; no replay observed. No provider exactly-once claim. Final checks found no c2 stages, profiles, containers, volumes or listeners on 4201/4202.
- BLOCKER: simplification review blocked — M-14 local source handoff has no verified implementation commit or independently confirmed author/reviewer model families. No local proof blocker. Contestant retains optional review and release; no Git or GitHub actions, exact-SHA CI or DONE.
- M-14 DONE: direct single-user interruption and dispatch checks accepted. Independent conformance review remains outstanding.
