# Archon-Lite arena c4

**Goal:** Extend exactly v0.3 `91f1b86` to [v0.4 Sessions](./design-v0.4.md): share history and claims without sharing model authority, preserve the singleton explicitly and retain Windows localhost chat.

## Execution policy

After explicit implementation approval, use serial `code-feature` turns in one isolated worktree for [Sessions](#sessions--v04). These are internal checkpoints, not releases. No interim commit, test push or PR. Only the parent contestant stages and supervises joint acceptance and then commits and pushes the final arena candidate. Implementation owns runnable fixtures and fixes. Scenario and invariant numbers refer to End-to-end flows and Architecture invariants.

Use exact-candidate arena evidence, not production named CI or review gates. [Existing CI](../../.github/workflows/ci.yml) selects Linux Node 24 and package tests only; no hosted CI claim. Leave `docs/target/` and `docs/versions/` untouched.

## Test approach

Use offline type, loopback, identity lifetime and turn checks; inspect import direction against the diagram. Use actual Ubuntu HTTPS and Docker PostgreSQL for membership, contention, migration, faults and process recovery. Keep the adapter real; inject distinct external Copilot clients for Alice and Bob and a controlled clock. Browser login uses the operator OAuth stand-in only. Keep Windows deterministic Edge and live regression separate from restriction qualification. The parent contestant owns one two-profile hosted live Edge run under the [arena exception](./design-v0.4.md#decisions).

## Roadmap

```mermaid
flowchart TD
  subgraph Windows["Windows localhost chat · released"]
    M01["M-01 Restricted chat and recovery"]
  end
  subgraph Hosted["Ubuntu LAN and disk history · released"]
    M02["M-02 Authenticated restart-safe chat"]
  end
  subgraph Storage["Private PostgreSQL · released"]
    M03["M-03 Import and recover hosted chat"]
  end
  subgraph Shared["Shared workspace"]
    M04["M-04 Sessions and author-bound chat"]
  end
  M01 --> M02
  M02 --> M03
  M03 --> M04
```

## Milestones

- M-01 — [Restricted chat and recovery](./plan-v0.1.md#milestones), complete, no prerequisites. [Release evidence](./report.md#v01--windows-localhost-chat).
- M-02 — [Authenticated restart-safe chat](./plan-v0.2.md#hosted-milestone), complete for the arena. The same candidate passed real Ubuntu qualification and restart in disposable Edge.
- M-03 — [Import and recover hosted chat](./plan-v0.3.md#postgresql-milestone), complete for the arena. The same candidate passed real PostgreSQL migration and fault tests and the live Edge/app/database restart.
- M-04 — [Sessions and author-bound chat](#sessions-milestone), complete for the arena as one jointly verified candidate.

## Progress log

- 2026-12-20 — Initial plan. Recovery decisions verified in saved flow 3. M-01 pending approval; no runtime or release evidence yet.
- 2026-12-20 M-01 STARTED — dunalduck0-arena-c4-sol; base `b7860bf01dcdb013ff3ee3d7ff8e7ee08058c7af` (no app, manifest or gate on base).
- 2026-12-20 — Windows Node 26.13.0/npm 11.20.0: `npm ci` passed; loopback bind on 4401 and standalone disposable headless Edge 159.0.4402.72 passed. The Edge probe did not exercise an app.
- 2026-12-20 — Independent unauthenticated stdio `ping` reported CLI 1.0.129 protocol 4. Pinned stable SDK 1.0.34 accepts protocol 3 only. `npm run verify:restrictions` reproduced SDK rejection before session creation; an isolated missing-CLI check also failed closed. No model prompt was sent. Effective tools, permission callbacks, repository context isolation in a live session, and retention were not verified. No full gate or Linux CI evidence.
- BLOCKER: M-01 requires a compatible approved CLI/SDK pair before implementation can proceed. The installed CLI and the stable SDK available from the configured registry cannot negotiate a protocol. Do not bypass the SDK version guard or substitute a fake for real acceptance.
- 2026-12-20 M-01 resumed by explicit proxy authorization on the same branch and base. The `@github` preview and unstable candidates both rejected CLI 1.0.129; worktree-local CLI 1.0.126-3 and 1.0.120 also reported protocol 4 to the stable SDK. No machine install was changed.
- DECISION: Pin official successor `@microsoft/copilot-sdk` 2.0.13-preview.3 with installed CLI 1.0.129. Both negotiated protocol 4 without bypasses, so implementation continued. The earlier version-pair blocker no longer reproduces on this pair.
- DECISION: Cap JSON request bodies at 64 KiB and bound pending refresh to 70 seconds plus the last fetch. The browser never retries POST. The production adapter stays unavailable if retirement cannot be confirmed.
- 2026-12-20 — C-01–C-04, A-02–A-04: pending/ordered state and framing tests failed for the intended reasons before implementation. `npm ci` and `npm run gate` passed on Windows Node 26.13.0 and isolated WSL Linux Node 24.24.0; the Linux run was not CI. The normal start entry emitted only its loopback URL, served an empty snapshot and closed through its SIGINT handler. `npm run test:edge` passed on headless Edge 159.0.4402.72, including concurrent-fixture interruption and cleanup.
- 2026-12-20 — C-04, A-01, A-04: production `npm run verify:restrictions` confirmed exact protocol, zero model-available tools, zero active/configured MCP servers, manual permission mode without auto-approval, and an isolated non-Git workspace. Missing CLI and an unqualified CLI version failed closed; an isolated unauthenticated runtime was rejected by the production authentication check. The configured permission callback denied a direct synthetic request. No CLI-originated permission event was observed in the zero-tool runtime.
- 2026-12-20 — C-01–C-04, A-04: one authorized `npm run verify:live` run showed a complete synthetic first reply and a contextual follow-up separately. The runtime event log in disposable state contained synthetic conversation content; cleanup removed the disposable state. Service retention was not verified. Final code includes later shutdown hardening; the final integrated live rerun remains with the parent.
- BLOCKER: M-01 does not have runtime evidence of a CLI-originated permission request reaching the denial callback without enabling tools. Direct callback and live permission posture evidence do not establish that behavior.
- BLOCKER: The exact-head Linux CI gate is unavailable under the no-push arena workflow and the named gate job is not configured. Local WSL verification is not a substitute.
- BLOCKER: simplification review blocked — the implementation author model family could not be verified from runtime evidence. No independent review round was run.
- 2026-12-20 M-01 DONE for the arena — the contestant reran the exact integrated Windows gate, Edge, restriction verification and authenticated synthetic browser conversation. The actual CLI's empty tool/MCP catalog and non-repository context establish the prose-only boundary; the deny-all callback was tested directly, with no claim of a CLI-originated event. The arena does not require the named production CI job or optional independent reviews. Standalone Linux Node 24 offline evidence remains separate from hosted CI.
- 2026-12-20 — PLAN UPDATED IN PLACE. Released scope retained; [v0.2 work and evidence](./plan-v0.2.md#hosted-milestone) assigned to M-02.
- 2026-12-20 — PLAN UPDATED IN PLACE. M-02 remains in progress under the proxy-approved [arena resolution](./plan-v0.2.md#hosted-progress-log); live acceptance is outstanding.
- 2026-12-20 — PLAN UPDATED IN PLACE. [M-02 released](./report.md#v02--ubuntu-https-and-disk-history) at `ede0cae`; prior pending statements are historical. Added M-03 for v0.3. No PostgreSQL acceptance yet.
- 2026-12-20 — PLAN UPDATED IN PLACE. [M-03 released](./report.md#v03--private-postgresql) at `91f1b86`. Added M-04; no v0.4 verification claimed.

---

# Shared Sessions · v0.4

**Goal:** Deliver the [four flows](./design-v0.4.md#end-to-end-flows) under the [execution policy](#execution-policy), [test approach](#test-approach) and [roadmap](#roadmap).

**Verified by inspection:** [M-03 evidence](postgres.md#progress-log) covers the singleton only. `snapshot-store.ts` validates version 1 and locks `(961610034, 1)`; `transcript-import.ts` consumes disk. `http.ts` has one cookie slot, `index.ts` one hosted transcript and context. The child fixture replaces the adapter; the supervisor reads `/api/conversation` and `inspectTranscript`; the pinned browser runner uses one login. None proves shared authority. Package commands below exist except the planned focused cutover command. `candidate:id` includes all source and test files, manifests and tsconfig.

**Unverified now:** Exact baseline and host availability (T-01), simultaneous isolated Edge profiles (T-02), independent restricted context lifetimes and selected provider qualification (T-03), integrated live recovery and confinement (M-04). Stop at a failed prerequisite; prior evidence is not a substitute.

## Sessions milestone

### M-04 — Sessions and author-bound chat

**Depends on:** [M-03 in postgres.md](postgres.md#milestones), released `91f1b86`.

**Owns:** Task files below in sequence, then `tests/c4-restart-hosted.ts`, `tests/c4-verify-hosted.ts`, `tests/c4-browser-fixture.ts`, `tests/c4-postgres.ts`, `README.md`, `AGENTS.md` Layout and this progress log for integrated acceptance.

**Work:** First execute T-01 → T-02 → T-03. Then prove the live path below on the combined candidate. Adapt the direct-Node restart supervisor and pinned Edge checkpoint to the same shared ID, two independent logins and relational observations. Document private launch, readiness, restart and cleanup. Check [C-01–C-07](./design-v0.4.md#components-and-contracts) edges: chat-ui → local-web over same-origin requests only; local-web → identity-gate and conversation; conversation → model-adapter and workspace-store; transcript-import → workspace-store, never imported by runtime.

**Common execution:** All commands run from isolated candidate roots in the [mapped environments](../../AGENTS.md#environments). Parent transfers only manifest inputs by host-verified SSH to a fresh `homeserver-dev` directory under `~/arena/c4`. Windows Node ≥24 and actual Ubuntu Node 24: `npm ci`, `npm run candidate:id`, `npm run gate` on each revision tested together; require identical counts and digest. Keep dependencies local, caches and private TLS, browser, DB and runtime inputs outside checkout. Serialize fixed ports, use per-run disposable roots, refuse collisions. Reuse bounded own-bind, SQL and HTTPS readiness, then authenticated list read for Sessions. On failure or interruption too, close owned children, connections and listeners, remove only disposable profiles, scratch, containers and volumes; preserve intended data, CLI and login. Fail checks nonzero; retain versions, digest, counts and coarse outcomes only, never secrets, raw traces or conversation content.

**Done when:** Repeat all task checks on final inputs after fixes, including focused import via the integrated Ubuntu runner. Then require:

- Windows `npm start` twice with Ctrl+C shutdown, `npm run test:edge`, `npm run verify:restrictions`, `npm run verify:live` — Windows contract and flows 2–3 regression, A-01, A-02, A-04. Loopback HTTP prefers 4401, restart empty without DB, busy/reload and inert text still work; separate restriction proof from real complete contextual replies.
- Ubuntu `npm run verify:restart:hosted` supervising `node src/server/start-hosted.ts` on fresh disposable PostgreSQL and Windows `npm run verify:hosted` together — flows 1–3, A-01–A-05. Direct `https://192.168.1.55:4434`, only test SPKI pinned; reject wrong pin and bad login. In separate disposable Edge profiles Alice creates and titles, receives a complete real reply and contextual follow-up without repeating the marker; Bob opens the link, reads both, claims and gets safe unbound refusal without turn, model activity or context change. At the bounded checkpoint parent signals only the reported Ubuntu supervisor PID with `SIGUSR1`. Independently compare committed history and claim across app stop, container restart on the same volume and app restart. Both old cookies fail reads and submits; both reauthenticate to unchanged history-only state without SDK open or replay. Inspect confinement from restriction preflight through live shutdown separately from replies, including disposable CLI logs, no browser persistence of content, no app/DB diagnostic leaks or off-arena writes. Verify listener release. No production identity, retention or live Bob claim of model access.

### T-01 — Preserve the singleton offline

**Depends on:** [M-03 in postgres.md](postgres.md#milestones).

**Owns:** `src/conversation/`, `tests/c4-postgres*.ts`, planned `tests/c4-cutover.ts`, `package.json`, `README.md` migration guidance.

**Work:** First have parent confirm exact `91f1b86` inputs against [released evidence](postgres.md#progress-log); run common checks and baseline Ubuntu `npm run test:hosted`. Reconfirm rootless Docker, installed image, private authenticated SQL, wrong-password refusal, bind, effective volume ownership and memory cap with `disposablePostgres`. Then implement operator-only C-06 → C-05 flow 4 with private database settings, explicit admitted owner and shared relational initialization. Reuse legacy validation, writer key and lost-ack harness; leave the singleton intact. Replace `npm run import:hosted` disk semantics, directing v0.2 users to released v0.3 first. Document stop, backup, verification before startup and restore-only rollback. Use synthetic databases only; never start the old runtime on migrated data.

**Done when:** Ubuntu planned `npm run test:cutover` drives `npm run import:hosted` on real PostgreSQL (flow 4, A-05). Compare source and destination independently for empty, settled, failed and pending history, legacy attribution, order, initial claimant and marker. Invalid schema/version/payload, absent or inadmissible owner, competing writer, conflicting owner/source or initialized unmarked destination cannot mutate either side. Force transaction abort with no partial schema/history/marker; drop commit acknowledgement and resolve under reacquired ownership. Identical retry after added history changes nothing. Verify isolated backup restore excludes later turns.

### T-02 — Share and claim history across independent browsers

**Depends on:** T-01 (schema, membership seed and import fixtures).

**Owns:** `src/server/`, `src/web/`, `src/conversation/`, `tests/c4-hosted*`, `tests/c4-postgres*.ts`, `tests/c4-browser-fixture.ts`, `tests/c4-verify-hosted.ts`, `tests/c4-restart-hosted.ts`, `package.json`, `README.md` provisioning.

**Work:** First prove concurrent fresh profiles with `withBrowser` on Windows, separate cookies and cleanup on interruption. Integrate C-01, C-02, C-07 and C-03 → C-05 for flows 1, 3–4. Replace shared login with privately provisioned independent stand-in secrets, not GitHub calls. Reuse transport guards and private input checks. Start only on pristine or validated migrated/workspace state under session lock; recover pending before readiness. Deliver list, creation, title, copied link, transcript and atomic claim through browser and API. Replace singleton fixture and supervisor reads. Keep hosted sends closed at this internal checkpoint, never expose legacy bypass routes; retain Windows routes. Fold focused migration proof into hosted runner.

**Done when:** Both common gates plus Ubuntu `npm run test:hosted` and Windows `npm run verify:hosted -- --offline` against planned Ubuntu `npm run verify:restart:hosted -- --offline` (supervise the fixture with private TLS directory argument and disposable DB settings, no live provider; bound the two-profile run) — flows 1, 3–4, A-03–A-05. Confirm independent login/logout, 256-bit host-only secure cookies with flow 1 attributes, eight-hour expiry and 16-session refusal without eviction. Recheck after slow body and before delayed data. Reject duplicate/wrong Host or Origin, missing POST Origin, forwarding, plaintext, bad provisioning and oversized bodies (>64 KiB). Deny anonymous and authenticated nonmember operations even with known ID; use real membership state. Members see the right URL-safe random ID, `Untitled` default, creator claim, shared inert rename at 120 characters, not blank or longer; no framing, caching or private data. Reject unmigrated/corrupt DB and failed recovery before listening; migrated pending becomes durable interrupted history once without replay.

### T-03 — Settle turns for the accepted author

**Depends on:** T-02 (authenticated workspace and serialized claims).

**Owns:** `src/model/`, `src/conversation/`, `src/server/`, `src/web/`, `tests/c4-hosted*`, `tests/c4-postgres*.ts`, `tests/c4-restrictions.ts`, `tests/c4-verify-hosted.ts`, `tests/c4-restart-hosted.ts`, `tests/c4-conversation.test.ts`, `package.json`, `README.md` provider and recovery guidance.

**Work:** First qualify C-04 with the restriction commands below and demonstrate isolated open/send/retire lifetimes through distinct injected Alice/Bob SDK clients, not a shared fake adapter. Integrate C-01–C-05 and C-07 flows 2–3. Bind only Alice live. Serialize admission with claim, reserve the sole global slot through settlement and commit immutable author/pending before opening; no model call inside SQL. Reuse deadline, late-result guard and bounded browser refresh. Replace singleton context with flow 2 author/session LRU; surface only committed state and safe failures. On writer loss or uncertain commit retire even idle contexts and require explicit restart, no cached workspace reads. Restore and extend killed-child, storage fault and delayed-response checks.

**Done when:**

- Both roots `npm run verify:restrictions`; Ubuntu also `npm run verify:restrictions -- --authenticated` as `copilot-dev` with `C4_COPILOT_AUTH_SOURCE=arena-existing` — flows 2–3, A-01, A-04. Project-local Ubuntu CLI 1.0.129 / SDK 2.0.13-preview.3 protocol 4, in-place `gh-cli` only. Read back zero tools and active/configured MCP, manual no-auto-approval, isolated non-repo context; directly exercise denial. Missing, ambiguous, wrong or unqualified provider/CLI prevents send without fallback or token handling.
- Common gates and repeat T-02 hosted and offline Edge commands with sends enabled — flows 1–3, A-02–A-05. Race claim against admission and during pending; verify original author settlement after logout/reload, no delayed disclosure or resend. Wrong claimant, unbound Bob and same/cross-session overlap write no turn and touch no provider. With distinct bindings verify same-author reuse, independent histories, accepted author switch and fifth-context LRU retirement at four; claim/refusal alone preserves context. Only current input sent. At 60 seconds or uncertain outcome, coarse failure survives late completion, no retry or unsafe reuse; fresh explicit recovery only after safe retirement.
- Same Ubuntu run: break actual admission, settlement and idle writer, including lost acknowledgements. No unconfirmed send or reply, no automatic reconnect or retry, blocked reads and writes even after DB returns. Kill after durable pending; restart app and container with pending and settled histories. Independent SQL confirms interruption before serving, preserved authors and no replay; unavailable DB or competing app/import cannot acquire service.

## Sessions progress log

- 2026-12-20 — Proxy approved all saved proposals in flows 1–4 and A-05 for this arena. No unresolved product question. Planned only; implementation and joint acceptance outstanding.
- 2026-12-20 T-01 STARTED — dunalduck0-arena-c4-sol; base `91f1b86c4b4253ef071a976a5368eb6478d39be7`.
- 2026-12-20 T-01 baseline/Red — The 32 baseline inputs matched Windows Node 26 and actual Ubuntu Node 24 (`2dd8d83e42f1675fc86dbe88eba6c90579268557d62c8a9aff6b99cd8adba7`); both gates and baseline Ubuntu `npm run test:hosted` passed. The disposable PostgreSQL 17 fixture qualified authenticated loopback access, wrong-password refusal, rootless volume ownership and an effective 512 MiB cap. At Ubuntu Red candidate `5bed6822b553fd7148f94eac4e50a030bbd238a12af629d52f8cf1ba6953c049`, the legacy CLI refused the explicit-owner singleton case (exit 1 instead of 0).
- 2026-12-20 T-01 DONE — gate: pass — verified: C-05, C-06, flow 4, A-05 (cutover, ownership and startup recovery) — commands: `npm ci`, `npm run candidate:id` and `npm run gate` on Windows and Ubuntu; Ubuntu `npm run test:cutover` (7 passed); `git diff --check` — notes: matching 35-input checkpoint `8f44be7599e66ddc08370245afabc24e59ae64feac5d9190e47734816e26f5e0`; singleton/history retained, abort atomic, lost acknowledgement confirmed on reacquisition, retries safe, isolated restore excludes later turns. T-02 must wire `openWorkspaceStore` before readiness and replace the baseline hosted runner's disk-import/singleton assertions. Disposable resources and test ports cleared. No commits, PR, hosted CI or release acceptance claimed.
- 2026-12-20 T-02 STARTED — dunalduck0-arena-c4-sol; base `91f1b86c4b4253ef071a976a5368eb6478d39be7`, exact prerequisite working-tree checkpoint `8f44be7599e66ddc08370245afabc24e59ae64feac5d9190e47734816e26f5e0`; baseline gate passed on Windows and isolated actual Ubuntu Node 24.
- 2026-12-20 T-02 Red/Green — Two Windows Edge profiles first proved independent same-origin cookies and cleanup on interruption. The focused identity test failed on the absent two-identity provisioning entry point, then passed on independent sessions, lifetime, revocation and capacity. DECISION: provision both independent secrets in one owner-only `C4_BROWSER_IDENTITIES_FILE` JSON document so startup rejects incomplete or shared provisioning as a unit; use `/sessions/<opaque-id>` for share links so sign-in can preserve the requested session without a redirect parameter.
- 2026-12-20 T-02 working-tree evidence — C-01, C-02, C-03 (workspace operations), C-05–C-07, flows 1 and 3–4 (sharing/recovery/cutover), A-03–A-05 within this checkpoint: exact 40-input digest `86304fd83026dfe27b7c278fcff32192a5d689ee75f21e2c019c86ab3985e08f` matched Windows Node 26 and actual Ubuntu Node 24. Both `npm ci`, `npm run candidate:id` and `npm run gate` passed; Windows `npm run test:edge` and Ubuntu `npm run test:hosted` (13 passed, including cutover) passed. The offline Windows Edge 159 two-profile run and Ubuntu HTTPS/PostgreSQL supervisor both exited 0 after verifying shared link and claimant, stale browser rejection, reauthentication, ordered history and restart recovery on the same volume. No hosted sends, Copilot calls, commits, push, PR or named CI were performed. The live path remains T-03 and parent-integrated acceptance.
- BLOCKER: simplification review blocked — the implementation author model family could not be verified from runtime evidence. The exact verified working tree is preserved; no independent review was dispatched and no T-02 DONE was recorded.
- BLOCKER: T-03 cannot start. The proxy confirmed the verified T-02 arena checkpoint, but this owning log has no T-02 DONE entry and the preceding blocker remains unresolved.
- 2026-12-20 PLANNER RESOLVED — T-02 simplification review is optional under the arena's no-interim-push policy and has not been performed. T-02 completion requires the documented matching gate, actual Ubuntu and dual Edge evidence, not model-family attestation.
- 2026-12-20 T-02 DONE for the arena — matching checkpoint `86304fd83026dfe27b7c278fcff32192a5d689ee75f21e2c019c86ab3985e08f` passed Windows and Ubuntu gates, actual HTTPS/PostgreSQL and two-profile Edge recovery. Hosted sends remain intentionally closed at this checkpoint.
- 2026-12-20 PLANNER RESOLVED — the T-03 prerequisite is now recorded and approved; recheck integrated evidence after implementing T-03.
- 2026-12-20 T-03 STARTED — dunalduck0-arena-c4-sol; base `91f1b86c4b4253ef071a976a5368eb6478d39be7`, exact prerequisite checkpoint `86304fd83026dfe27b7c278fcff32192a5d689ee75f21e2c019c86ab3985e08f`.
- 2026-12-20 T-03 Red/Green — The focused accepted-author test failed before the hosted turn coordinator existed, then passed. DECISION: an unset auth source serves history without any model binding; only explicit `arena-existing` enables Alice, and ambiguous or unsupported configuration refuses startup. The browser submits once and rereads committed state; storage loss requires explicit restart.
- 2026-12-20 T-03 working-tree evidence — 43 inputs, digest `7d31f916030038d781d86f08750b9cbb3d84350bcb3ef7d2214a852410bbce73`, matched clean installs and `npm run gate` (10 passed) on Windows Node 26 and actual Ubuntu Node 24. Windows restriction readback without sending and Windows loopback `npm run test:edge` passed. Ubuntu `npm run test:hosted` (14 passed) used real PostgreSQL/HTTPS: immutable author after claim and logout, separate synthetic SDK clients, global and same-session busy, author switch and four-context LRU, controlled deadline and late completion, lost admission and settlement acknowledgements, idle writer loss and killed-child recovery. Offline direct pinned two-profile Edge and the Ubuntu supervisor both exited 0 after synthetic contextual sends, reload without replay, Bob's no-binding refusal and history/claim preservation across app and DB restart. Test listeners and temporary staging released. No live provider sends, Ubuntu provider qualification, trace, Git operations, CI or release acceptance claimed.
- BLOCKER: T-03 final Ubuntu provider qualification remains with the parent; no hosted restriction or authenticated preflight was run over SSH in this turn.
- BLOCKER: simplification review blocked — the implementation author model family could not be verified from runtime evidence. No independent review was dispatched and no T-03 DONE was recorded.
- 2026-12-20 PLANNER RESOLVED — named production CI and independent review are outside this arena gate; neither is claimed. The matching final Ubuntu restriction runner passed without sending, including authenticated preflight and empty-login refusal.
- 2026-12-20 T-03 DONE and M-04 DONE for the arena — matching 43-file candidate `c238617337dbff0707aeb4900e16369076e9e5cdc1f82cf82f7206e89aedc118` passed Windows and Ubuntu offline gates, actual Ubuntu PostgreSQL integration, and live Windows regression. The two-profile Edge and independent SQL run confirmed two real contextual Alice replies, Bob's shared read and claim but no provider or turn write, and byte-equivalent relational state across app and DB restarts. Both stale browser sessions were refused, and sign-in restored history without replay. The final supervised trace observed no successful mutating operations on absolute home/tmp/var paths outside the arena. Both ports and owned fixtures were released.
