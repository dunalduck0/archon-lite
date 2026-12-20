# Shared Sessions and memory v0.5

**Goal:** Alice can save a decision and Bob can retrieve it with its source in another Session, without duplicate effects or unsafe disclosures. Retain [flows 1–4 and deliver flows 5–6](../../design-docs/design.md#end-to-end-flows).

## Execution policy

After explicit implementation approval, deliver one local change under [Environments](../../../AGENTS.md#environments). Keep both tool sets, redaction and recovery together: neither reads nor writes can ship without checked content and fenced receipts. Direct Ubuntu and Edge gates; reviews optional. Contestant owns release and publication after local handoff.

## Test approach

Reuse offline import fixtures for dependency direction and offline behavior checks for SDK isolation, bounds and content policy. Exercise authorization, effects, leakage and recovery through real HTTP, worker and PostgreSQL on Ubuntu. Use two Windows Edge profiles over pinned HTTPS for shared presentation. Substitute only deterministic OAuth and per-author SDK clients, explicitly enabling fixture questions and scripted calls. Keep single-user `npm run live` separate; no live multi-account claim.

## Roadmap

```mermaid
flowchart TD
  subgraph Baseline["Delivered execution"]
    M-04["M-04 Concurrent Sessions and author controls"]
  end
  subgraph Shared["Safe shared decisions"]
    M-05["M-05 Shared tools and redaction"]
  end
  M-04 --> M-05
```

## Milestones

### M-05 — Shared tools and redaction

**Depends on:** [M-04 delivered](../../versions/plan-v0.4.md#milestones), [local evidence](#progress-log).

**Owns:** `src/web/`, `src/sessions/`, `src/store/`, `src/model/`, `test/` including launchers and fixtures, `README.md`.

**Work:**

1. First prove the unverified harness capabilities below. Extend the Ubuntu fixture to pause an explicit call across Stop, retry the same call after app/database restart with stable fingerprint configuration and expose a changed input that redacts identically. Drive a real checker failure and demonstrate detection of synthetic leakage with a positive capture control outside product sinks. Start with failing behavior checks; do not replace Sessions or Store. Document safe configuration, fixture selection and cleanup in `README.md`.
2. C-01–C-04, A-02/A-05: apply the single [flow 6 policy](../../design-docs/design.md#6-withhold-unsafe-content) in Sessions to complete values before use or truncation, including prior history, derived text, retries and errors. Pass only checked content to Store, Model and Web; restrict diagnostics to fixed codes. Preserve flow 2 original-input equality despite replacement, without saving originals.
3. C-02/C-04, A-01–A-03: extend cancellable generation only for explicit per-author shared stand-in calls (call ID, operation, arguments → safe result or denial). Bind the accepted author, run, Session and version in Sessions. Revalidate before continuing generation. Retain empty SDK inventory, permission denial and the 16 KiB serialized ceiling.
4. C-02/C-03, A-02–A-05: implement [flow 5](../../design-docs/design.md#5-save-and-retrieve-shared-decisions) on the serialized lock connection. Check ownership, admission, running state and fence even for reads and retries. Commit attributed safe receipts with effects; reconcile stable per-run call IDs across fences using keyed fingerprints. Require observed entry version for memory updates. Keep append-only agent notes separate from prompts, controls and queue state.
5. C-01/C-02, A-03–A-05: extend authenticated history polling to distinguish literal agent notes from human turns and show safe sourced answers after reconnect. Provide no browser tool route or authority from generated content.

**Done when:**

From a fresh Windows Node 24 worktree root after `npm ci`, run existing launchers serially. Reuse isolated SSH staging, occupied-port refusal, `npm start` checks, fixture readiness and nonce confirmation. On success or failure remove owned services, storage, profiles and staging; retain only sanitized evidence. New outcomes below are planned.

- `npm run remote -- postgres` runs `npm test --if-present` then `npm run test:postgres` on homeserver-dev. Retain [M-04 proofs](../../versions/plan-v0.4.md#milestones) for flows 1–4, A-01–A-03. Offline, flows 5–6, A-01/A-05: reject unauthorized SDK tools, missing selections, overflow and permission requests. No invocation from browser data, keywords, retrieved text or ordinary replies. Exercise every flow 6 class including secrets spanning snippet boundaries and checker failure.
- Same Ubuntu integration, flow 5, A-01–A-04: search Sessions, passages and memory; query without text by Session status or memory author before limiting; read bounded history and sourced entries by ID. Show stable ID order, incomplete markers at 20 items or 8 KiB, rejection beyond 4 KiB input or 16 distinct calls per run across continuations. Deny malformed, unknown and scope-changing calls; return no SQL, credentials or private records.
- Same integration, flows 2–6, A-02–A-05: verify current-Session note append and memory create/update against PostgreSQL after handoff. Reject stale updates and changed operation or arguments, including same-redaction collisions for calls and submissions. Stop or lock loss bars late reads, retries, writes and continuation even after Resume. No uncertain acknowledgment or automatic replay; after restart and deliberate recovery an authorized identical retry returns the saved result with one committed effect and original attribution.
- Same integration, flow 6, A-05: synthetic secrets absent from persisted records including receipts, captured logs and HTTP output across all flow 6 surfaces. Failed checks return a fixed safe error without affected write or raw fallback.
- Windows `npm run edge -- --force-failure` exits nonzero at forced cleanup then `npm run edge` passes against protected homeserver-dev HTTPS. Retain M-04 browser proofs for flows 1–4. Flows 5–6, A-03–A-05: after claim and reconnect both profiles see a distinct safe note; Bob retrieves Alice’s decision and source in another Session without raw secrets. Independently match browser activity and attribution in PostgreSQL.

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
- 2026-12-20 — PLAN UPDATED IN PLACE. M-05 designed, not enforced. Proxy approved design proposals; flow 6 now specifies detection scope. Verified by M-04 evidence and source: `shared` injects author clients, `execute` carries cancellation, Store serializes versioned writes but compares original prompt text directly; Model has no shared action handler. Existing package scripts, SSH staging and Edge controller cover restart and cleanup. Unverified: controlled tool replay with stable keyed comparison and checker-failure/leak detection through this harness; prove first in M-05.
- BLOCKER: M-05 — At 90f35b24a4f3dbe499708ca499d544d06c888efe the arena reserves commits for the contestant and specifies direct local verification only. The required implementation commit and exact-SHA Linux Verification Gate conflict with that workflow; package.json has no gate script and CI defines only Linux tests. Stopped before implementation.
- RESOLVED: contestant verified Linux baseline directly (9/9). The implementation assignment ends at source handoff before the commit phase. Post-handoff gates and publication belong to the contestant, not implementation. Direct Ubuntu and Edge are the arena acceptance criteria.
- 2026-12-20 M-05 STARTED — arena/c2-astra
- DECISION: Use a separate stable 32-byte C2_FINGERPRINT_KEY and HMAC-SHA256 over original text or schema-ordered calls, so retries survive restart without retaining originals. Select scripted calls with C2_TOOLS=fixture on injected shared clients only. Supply additional literals through C2_LITERALS JSON.
- 2026-12-20 M-05 local source handoff — 90f35b24a4f3dbe499708ca499d544d06c888efe; C-01–C-04, A-01–A-05 implementation and launcher checks added. Windows Node 26 offline 9/9 baseline, 13/13 after changes; syntax and whitespace checks passed. PostgreSQL and Edge scripts not executed here. No services started or GitHub writes.
- BLOCKER: M-05 delivery only — source assignment ends before commit. Direct Ubuntu/PostgreSQL and Windows Edge evidence, commit and publication remain with the contestant; no DONE claimed.
- M-05 DONE: contestant ran Ubuntu offline 13/13 and PostgreSQL 14/14 plus restart checks. Forced cleanup, two-profile Edge rerun and separate real SDK recall passed.
