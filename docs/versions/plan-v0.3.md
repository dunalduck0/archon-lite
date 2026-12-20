# Archon-Lite arena c4

**Goal:** Move released Ubuntu chat to [private PostgreSQL](./design-v0.3.md) with explicit v0.2 import, durable history without model replay and unchanged Windows localhost chat.

## Execution policy

After explicit implementation approval, one `code-feature` turn for the [cutover](#postgresql-hosted-chat--v03). Use End-to-end flows and Architecture invariants as scenario and invariant references. No interim commits, PR or test push; only the contestant publishes the final candidate to the arena branch. Parent stages and supervises acceptance; code-feature owns runnable scripts and fixes.

Use exact-candidate arena evidence, not production named CI or review gates. [Existing CI](../../.github/workflows/ci.yml) selects Linux Node 24 and package tests only; no hosted CI claim. Leave `docs/target/` and `docs/versions/` untouched.

## Test approach

Keep offline lifecycle, validation and loopback checks plus deterministic Windows Edge. Use real Ubuntu processes, HTTPS and Docker PostgreSQL for synthetic migration, storage faults and crash recovery; only the external model (existing fake adapter) and clock need stand-ins. Review imports and configuration separately from production restriction, missing-login and write-boundary checks. The contestant owns Windows live regression and one direct disposable Edge run through Ubuntu live replies and app/database restart under the [arena exception](./design-v0.3.md#decisions).

## Roadmap

```mermaid
flowchart TD
  subgraph Windows["Windows localhost chat · released"]
    M01["M-01 Restricted chat and recovery"]
  end
  subgraph Hosted["Ubuntu LAN and disk history · released"]
    M02["M-02 Authenticated restart-safe chat"]
  end
  subgraph Storage["Private PostgreSQL"]
    M03["M-03 Import and recover hosted chat"]
  end
  M01 --> M02
  M02 --> M03
```

## Milestones

- M-01 — [Restricted chat and recovery](./plan-v0.1.md#milestones), complete, no prerequisites. [Release evidence](./report.md#v01--windows-localhost-chat).
- M-02 — [Authenticated restart-safe chat](./plan-v0.2.md#hosted-milestone), complete for the arena. The same candidate passed real Ubuntu qualification and restart in disposable Edge.
- M-03 — [Import and recover hosted chat](#postgresql-milestone), complete for the arena. The same candidate passed real PostgreSQL migration and fault tests and the live Edge/app/database restart.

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

---

# PostgreSQL cutover · v0.3

**Goal:** Prove [flows 1–5](./design-v0.3.md#end-to-end-flows) across the change of hosted authority. Follow the [execution policy](#execution-policy), [test approach](#test-approach) and [roadmap](#roadmap).

**Verified by reading:** [Released evidence](./report.md#v02--ubuntu-https-and-disk-history) covers the restricted Linux provider and pinned browser checkpoint on disk only. `openSnapshotStore` validates state but locks a directory; `createHostedConversation` already settles interruption before serving. Admission failure currently need not block later submits. Both the Linux integration runner and restart supervisor inspect `transcript.json`. `package.json` provides the commands below except the planned importer; `candidate:id` covers `src/`, `tests/`, both package files and `tsconfig.json`.

**Unverified:** Actual resource availability and isolation at run time, candidate compatibility and live qualification on both hosts. The reported free DB port and idle shared listener are not reservations.

## PostgreSQL milestone

### M-03 — Import and recover hosted chat

**Depends on:** [M-02 in hosted-chat.md](hosted-chat.md#milestones), released `ede0cae`.

**Owns:** `src/conversation/` (C-03, C-05, planned C-06), `src/server/` (C-02 private inputs and startup), `src/web/` (C-01 storage notices), `tests/` including fixtures, DB lifecycle and supervision, `package.json`, `package-lock.json`, `README.md`, `AGENTS.md` Layout and this log. Preserve C-04 in `src/model/` unchanged.

**Work:**

1. First requalify the [mapped environments](../../AGENTS.md#environments) with the baseline commands below. Parent repeats [candidate staging](./plan-v0.2.md#hosted-milestone) from an isolated Windows worktree to a fresh `homeserver-dev` directory under `~/arena/c4` over verified SSH; copy only manifest inputs, never dependencies or private state. Verify matching inputs, gates, Edge availability and authenticated no-prompt restriction readback before inference. On actual Ubuntu check rootless Docker, installed `postgres:17-alpine`, shared 4434 availability and loopback port. Prove private authenticated SQL readiness, rejection of wrong credentials, effective mounts, ownership, bind and memory limit with an owned disposable instance before relying on it. Stop on failed qualification.
2. Automate that resource proof in `npm run test:hosted` and reuse it for supervision. Serialize fixed ports; refuse collisions rather than stopping another run. Use unique c4-prefixed containers, databases and private persistent volumes, ≤1 GB per container, only `127.0.0.1:4435` (free 4400–4499 alternative if occupied), no sudo or forwarding. Bound SQL, own-listener, login-page and authenticated read readiness. Scope npm cache per process to private local scratch on each host; keep Ubuntu scratch, TLS, operator and DB inputs outside checkout under `~/arena/c4`. Never pass DB or web secrets to Edge beyond required web access, CLI, command lines or diagnostics.
3. Replace disk persistence in [C-05](./design-v0.3.md#components-and-contracts), not the Windows memory path. Follow the proxy-selected A-05 approach: singleton version and validated JSONB, session advisory ownership on the committing connection shared as a protocol by app and importer. Distinguish unused from initialized empty, corrupt or inaccessible. No silent reconnect. Reuse C-03 admission, settlement and recovery with explicit restart after lost ownership or uncertain storage (flow 3); retire context even on idle loss, suppress late completion and expose at most confirmed history plus safe blocked state through C-02/C-01. Preserve the 60-second deadline and separate model boundary.
4. Add operator-only `npm run import:hosted` (planned C-06 → C-05), no runtime importer. Reuse private file checks and v0.2 validation, retaining pending. Follow flow 5's transactional source digest and snapshot, resolving lost acknowledgement under ownership. Document private configuration, provisioning, verification before first app start, explicit recovery and rollback limits in `README.md`. Exercise only synthetic source and destination; never cut over intended history during tests.
5. Adapt the existing killed-child fixture and direct-Node supervisor, replacing disk observations and synthetic store faults with independent real DB observations and faults. Keep scripts bounded, exit nonzero on failure and clean up on interruption too: stop owned children, close connections/listeners, remove only owned disposable profiles, scratch and test resources after restart checks. Preserve installed CLI, local authorization, source and intended volumes. Record counts/digest, versions, effective resource bounds, command outcomes and coarse failure/write classes only; no raw traces, credentials or conversation content.

**Done when:** From those candidate roots (Windows Node ≥24, actual Ubuntu Node 24), `npm ci`, `npm run candidate:id` and `npm run gate` pass on both with identical file count and digest. Rerun on final inputs after fixes. Require all of:

- Windows `npm start` (Ctrl+C and restart), `npm run test:edge`, `npm run verify:restrictions`, `npm run verify:live` — flows 1–3 and Windows flow 4, A-01–A-04. Loopback HTTP prefers 4401, no DB needed, restart empty. Retain inert rendering, pending reload, overlap refusal, timeout/late discard and explicit fresh recovery. Require independent restriction evidence and real complete contextual replies.
- Ubuntu `npm run test:hosted` — flows 1–4, A-02–A-05. Keep real LAN HTTPS with controlled model, stale/absent access, duplicate or wrong Host/Origin, missing POST Origin, forwarded authority, plaintext and invalid input refusals before admission, cookie/cache/framing defenses. Observe whole committed snapshots during overlap and reload. Kill the app after durable pending; restart app and container on the same volume with both pending and settled cases. Require durable interruption before readiness, once-visible prompt, no automatic open/send, history-only notice after login, timeout stable against late replies and only new explicit input sent.
- Same Ubuntu command — flows 1, 3–5, A-02, A-05. Competing app/import, invalid version/payload, unavailable DB or failed recovery cannot start a writer or overwrite history. Break actual storage at admission (zero sends), settlement (no unconfirmed reply even to concurrent readers) and idle ownership loss. Exercise uncertain commit; require coarse failure, retirement, blocked submissions even after DB return, no disk fallback or blind retry, explicit restart reading only committed state.
- Same Ubuntu command driving `npm run import:hosted` — flows 4–5, A-05. Refuse wrong owner, unsafe mode/type, malformed encoding, invalid shape or turn sequence without mutation. Verify settled and pending import, forced transaction abort leaving neither partial state nor marker, lost acknowledgement resolved by marker, identical retry after history advances unchanged, different source or initialized unmarked destination refused. Compare untouched source and independently read destination before startup; demonstrate rollback point excludes new DB turns.
- Both hosts `npm run verify:restrictions`; Ubuntu also `npm run verify:restrictions -- --authenticated` — flows 1, 3, A-01, A-04. Use project-local CLI 1.0.129 on Linux with SDK 2.0.13-preview.3, protocol 4, `C4_COPILOT_AUTH_SOURCE=arena-existing` as `copilot-dev` via in-place `gh-cli` only. No token handling or fallback. Require zero tools, zero active/configured MCP servers, manual deny-all posture, direct denial and isolated non-repo context. Missing selected login, ambiguous selection, wrong CLI or unverifiable restrictions must prevent sending; retain separate scoped empty-login rejection.
- After deterministic and restriction checks, parent runs Ubuntu `npm run verify:restart:hosted` supervising `node src/server/start-hosted.ts` on fresh real PostgreSQL; Windows `npm run verify:hosted` live — flows 1–4, A-01–A-05. One disposable headless Edge profile directly at `https://192.168.1.55:4434`, test SPKI only. Reject wrong pin and bad login; require authenticated complete real reply and contextual follow-up without repeating the marker. At the bounded checkpoint signal the reported Ubuntu supervisor PID with `SIGUSR1`. Stop app, independently compare committed state across container restart on the same volume, restart app without opening SDK or replaying. In that same browser reject old cookie reads and submits, reauthenticate and compare ordered history with context-loss notice. Stop supervisor and verify listener release. Check CLI write confinement through preflight and live cleanup separately from reply evidence; inspect app/DB diagnostics for leaks and disposable CLI log confinement. No claim about remote retention, scoped production login or CLI-originated denial.

## PostgreSQL progress log

- 2026-12-20 — Proxy approved the v0.3 design including the approaches labelled Proposal in flows 3 and 5 and A-05. M-03 planned, not implemented or verified.
- 2026-12-20 M-03 STARTED — dunalduck0-arena-c4-sol; base `ede0caea70a3d6c3ded8351c19af20b2eee2f49a`.
- DECISION: Use one directly connected PostgreSQL client per writer, no pool; store a version-1 row and import digest in `public.c4_transcript`. Use a private JSON connection settings file with an implicit IPv4 loopback host.
- DECISION: Reject transcript strings PostgreSQL JSONB cannot represent (U+0000 or unpaired surrogates) without rewriting history. Refuse them before hosted admission or import; leave Windows memory behavior unchanged.
- 2026-12-20 M-03 EVIDENCE — exact `ede0cae` Ubuntu scratch passed install, candidate ID, gate and the released hosted test. The new focused admission test failed on Ubuntu before implementation because the old path did not block later submissions, then passed as part of both candidate gates.
- 2026-12-20 M-03 EVIDENCE — matching 32-file candidate `2dd8d83e42f1675fc86dbe88eba6c90579268557d62c8a9aff6b99cd8dbadba7` passed install, typecheck and gate on Windows Node 26.13.0 and actual Ubuntu Node 24.24.0. Windows direct startup/restart gave empty snapshots at loopback 4401 and clean Ctrl+C exits; disposable Edge, restriction verification and both live contextual replies passed. No CI run claimed.
- 2026-12-20 M-03 EVIDENCE — C-01–C-06, A-01–A-05 (partial A-04): Ubuntu `test:hosted` passed fixed LAN HTTPS, exclusive writer, actual PostgreSQL 17 faults, lost acknowledgements, migration, independent committed reads and app/container restart on the same volume. Confirmed rootless Docker, loopback auth and wrong-password refusal, postgres-owned private data, effective 512 MiB cap, and owned resource cleanup. Authenticated arena preflight passed without a model call; ambiguous provider and empty scoped login were rejected.
- BLOCKER: Final live hosted Edge acceptance and CLI write-confinement trace on this candidate are pending the parent-supervised run. Working tree only; no publication or `DONE`.
- 2026-12-20 M-03 DONE for the arena — matching candidate passed actual Ubuntu gates and authenticated restriction qualification; disposable Edge completed a real reply and contextual follow-up, then recovered the four committed messages after PostgreSQL and app restarts without replay. The final supervised process trace observed no successful mutating operations on absolute home/tmp/var paths outside the arena. The app, database container and volume shut down, and both ports were idle. Hosting CI, independent reviews, scoped production login and service retention are not claimed.
