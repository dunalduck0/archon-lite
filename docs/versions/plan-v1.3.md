# Archon-Lite v1.3 — Live text redaction

**Goal:** Prove [§6 live text redaction](../../design-docs/design.md#6-user-scenarios) through actual SDK return, retry, reopening and reuse. Prior evidence: [v1.2 continuity](../../versions/plan-v1.2.md#progress-log) and [v1.1 return and earlier regressions](../../versions/plan-v1.1.md#progress-log) retain target §6, UI §9 and INV-1–8 history, not proof of this delta.

## Execution policy

One local handoff after explicit implementation approval, direct verification only. Follow [Environments](../../../AGENTS.md#environments) and the approved [generated output proposal](../../design-docs/design.md#7-design-decisions). Preserve earlier modes and tests separately. No shared services, provider credentials, OAuth, GitHub, Git, PRs, reviews, `ask_user`, tools, new stand-ins or target/archive edits. No conformance or provider exactly-once claim.

## Test approach

Offline Node checks exercise real Sessions policy, Model framing, retry and lifecycle decisions alongside existing import checks. Keep the existing SDK double only for offline regression. One integrated run owned by the contestant: Windows Edge directly to Lite on Ubuntu with private PostgreSQL and the real isolated single-user text SDK. Use SSH for staging and independent observations, not browser transport.

## Roadmap

```mermaid
flowchart TD
  subgraph Redaction["Protected live exchange"]
    M-15["M-15 Live text redaction"]
  end
```

## Milestones

### M-15 — Live text redaction

**Depends on:** Completed [M-14](../../versions/plan-v1.2.md#progress-log); no active dependencies.

**Owns:** `src/web/` (composer, retry, list and history), `src/sessions/index.js` and `src/sessions/content.js` (checking and context), `src/store/index.js` (acceptance, retry and history), `src/model/index.js` (SDK boundary); `test/policy.test.js`, `test/model.test.js` (offline), `test/browser.js`, `test/profile.js`, `test/remote.js`, `test/database.js`, `test/fixture.js` (protected live run and observations).

**Work:**

1. First prove the unverified live observation path in `npm run live`. Extend `singleUserSmoke()` fixture observations by request ID and version. Generate harmless values per run, keep `C2_LITERALS` consistent across restarts and ask for assembly from separate safe fragments. On Ubuntu compare the actual `sendAndWait` request and raw return in memory against both intended kinds (§7), private committed data and captured logs. Confirm the detector rejects missing matches and detects a generated leak in memory. Never forward unchecked history, payloads, assertion diffs or errors into diagnostics or evidence. Missing visibility or a sanitized echo cannot pass.
2. Web → Sessions → PostgreSQL (C-01–03, INV-1/3/4/8): apply [§3](../../design-docs/design.md#live-text-redaction) using `contentPolicy`, `accept` and `retry`. Check whole originals before persistence and any excerpt, including re-entry. Preserve surrounding text, `[redacted]`, keyed original comparison and author/origin-scoped opaque pending state. Exercise the visible excerpt boundary, not just tool snippets. Prevent form restoration, errors or retry storage from resurfacing originals.
3. Sessions → Copilot SDK (C-02–04, INV-3/4/8): carry the policy through final serialized Model input including rebuilt successful pairs and actual reply before acceptance. Preserve framing, the 16 KiB ceiling, cancellation and version fences. Fail closed without override on check failure; no unchecked dispatch, published unsafe reply or failed pair in later context. Keep observation separate from enforcement.

**Done when:** From an isolated Windows Node 24 worktree root run `npm ci`, `npm test`, `npm run live -- --force-failure`, then `npm run live`. In the fresh `~/arena/c2/c2-UUID/` stage on `homeserver-dev` (Ubuntu 26 Node 24) retain `npm ci --no-audit --no-fund` and `npm test --if-present` for direct offline parity. No workflow invocation.

- Offline (§6 canaries, withholding and retry; INV-1–4/8): suite passes, including overlapping matches, a match introduced by final framing, malformed context and reply, and different originals with identical redactions. Show safe failure before send for unchecked input and a failed attempt without reply or successful context for unchecked output.
- Setup (§6 protected return, INV-4/7/8): refuse occupied resources. Require fresh SSH stage, ready rootless loopback PostgreSQL, exclusive worker and pinned `https://192.168.1.55:4201` (unkeyed 403, exact-origin header 200). Forced failure exits nonzero and permits clean rerun. Always remove owned listeners, profile, keys, stage, container and volume, including after interruption.
- Edge (§6 bookmarked return and lost response, INV-1/3/4/8): retain M-13 wide composer/list, Me filters, narrow URL return, navigation, theme, native tab and UTC comparisons. Drop a New session acknowledgement after commit; show “Acceptance pending”, prevent replacement across tabs and reopen to the original run without auto-POST. Also cut before acceptance and explicitly retry the absent ID. Duplicate clicks and matching retries return one committed pair; changed text or destination conflicts; deliberate repeated words get a fresh ID.
- Same run (§6 disconnect, restarts, FIFO, Resume and recall, INV-1/3/4/8): match Edge submissions and controls to private request, session, author, version, sequence, text, reply and activity records and actual sends at each boundary. Show progress with Edge closed. Interrupt active work with queued followers at each separate restart; database loss stops execution, no work before ownership. Unknown heads block without replay; followers remain pending with reasons. Stop releases FIFO, including cancellation during active execution. Reject stale controls, late writes and busy Resume. Verify stopped survives restart; explicitly Resume when free for one new attempt on that run. Recall a pre-restart success without restating it. No extra dispatch on retry or recovery. Record sanitized outcomes here: unfinished observations pending; missing evidence, SDK errors or intervention blocked with reason and next action.

- Live delta (§6 canaries and withholding, INV-3/4/8): send an unlabeled configured literal crossing a cutoff and a distinct unconfigured labeled value. Edge shows safe surrounding text and replacements without exposed prefixes in snippets, history or restored browser state after retry and reopening. Changed originals masking alike conflict under one ID. Send an escaped lone surrogate via protected Edge JSON through the real checker: safe visible withholding, no acceptance or send; transport rejection alone fails.
- Require both generated matches in actual SDK output but neither protected value in actual requests including post-restart follow-up, PostgreSQL, logs, retry state, displayed results, errors or observations. Confirm redacted replies in reopened history and successful-only rebuilt context.

## Progress log

- Prior log through M-14: [archived intact](../../versions/plan-v1.2.md#progress-log).
- 2026-12-20 — PLAN UPDATED IN PLACE. M-15 designed, not enforced. Verified by source: Sessions checks submissions and Model results; Store compares original fingerprints and selects committed text for titles. Model serializes after field checks without checking the final prompt. The fixture reports sends and aborts, not content comparisons. Genuine assembly and leak-safe observation across restarts remain unverified; prove first with the same harness needed for acceptance.
- BLOCKER: 2026-12-20 M-15 — No pre-change SHA supplied for the mandatory baseline, and Git actions are prohibited. Provide verified baseline revision and branch metadata outside Git. Windows default Node is 26, not the required 24. Live proof pending; no services started.
- RESOLVED: contestant verified arena/c2-astra 51f6f8ab8718d41bddf75744be99c1b863ccd23c and direct Linux baseline 25/25. Windows `npm exec --offline --package=node@24 -- node -v` returned v24.24.0.
- 2026-12-20 M-15 STARTED — arena/c2-astra
- 2026-12-20 M-15 DECISION: Limit live list and sidebar titles to 80 UTF-16 units plus ellipsis without splitting a surrogate pair, after checking the whole text. Clear the submitted live draft immediately; retry requires re-entry. Withhold rather than rewrite a match across JSON framing to preserve structure.
- 2026-12-20 M-15 proof first — actual send and both assembled return matches verified before the missing excerpt failed in Edge. One timing run finished before closed-browser observation; rerun confirmed progress while closed. The Resume probe initially compared a new claim with the old send. Matched by exact attempt version and completion order instead; released the stalled owned SSH client after remote teardown. Offline red checks reproduced unchecked framing and a false refusal at a masked JSON field boundary.
- 2026-12-20 M-15 verified local source — C-01–04, INV-1–4/7/8. Node 24.24.0 Windows npm ci and npm test 27/27; Ubuntu 26 npm ci --no-audit --no-fund and npm test --if-present 27/27. Forced failure exited 1 with cleanup; fresh npm run live passed. Pinned 403/200, safe cutoff, native tabs, Me bookmark, compact return, UTC and theme checks passed. Both generated matches in raw SDK output, neither in observed prompts, committed records or captured logs. Reopened redacted pair, identical-mask conflict, explicit absent retry, dropped response recovery, 422 visible withholding without acceptance, separate Lite and PostgreSQL interruptions, FIFO, Stop, Resume and successful-only recall passed. 12 committed requests, 13 observed sends including explicit Resume. No provider exactly-once claim. No remaining stages, profiles, containers, volumes or listeners.
- BLOCKER: simplification review blocked — no verified implementation commit or independently established author and reviewer model families. Local source proof passed; contestant retains review and publication. No Git writes, GitHub CI or DONE.
- M-15 DONE under the isolated text boundary. No claim about authorization, tool execution or GitHub delivery.
