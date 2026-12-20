# Archon-Lite v0.4 implementation plan

Status: completed

**Goal:** Let Alice retrieve a decision, share it in Memory and leave one attributed note without exposing secrets or transferring run authority. Use the [design](../../design-docs/design.md)'s End-to-end flows and Architecture invariants for the v0.4 scope of [v1.0 §6](../../target/design-v1.0.md#6-user-scenarios).

## Execution policy

- After explicit approval, one PR per milestone through the owning session. Work in an isolated Windows worktree; each milestone owns this log and `AGENTS.md` Layout in sequence. Record actual results separately from planned checks.
- **Verified:** M-07 results and `test/e2e/ubuntu-pg-check.ts` establish PostgreSQL rollback and reopen; `src/sessions/index.ts` serializes mutations with `withSessionLock` but appends raw deltas. `src/index.ts` migrates before recovery; C-03 currently creates streaming SDK sessions without tools. The architecture checker knows only four product components.
- **Unverified:** split-secret and failure handling plus real memory migration/search (M-08); per-attempt SDK bindings, display withholding and the complete two-host workflow (M-09). Live GitHub OAuth remains outside these offline proofs.
- **Every PR:** Windows worktree root `npm ci`, `npm run typecheck`, `npm test`; Ubuntu Node 24 [CI](../../../.github/workflows/ci.yml) checkout root after existing cache warm-up, with `npm_config_offline=true`: `npm ci --offline --no-audit --no-fund`, `npm run typecheck`, `npm test`. Require zero exits; missing offline dependencies fail without fetching. No browser, SSH, LAN or database service in `npm test`.
- **Edge gates:** from the same Windows root run `npm run test:e2e` (loopback, no `DATABASE_URL`) and `npm run test:e2e:ubuntu` (direct `http://192.168.1.55:4302`, no tunnel). Reuse harness launch of `node src/index.ts`, bounded `/login` readiness and fresh disposable headless `msedge.exe` profiles. Serialize fixed listeners and shared Ubuntu staging before copying; isolate databases and run directories under `~/arena/c3/` on `homeserver-dev` as `copilot-dev`. Retain private rootless `c3-postgres` (`--memory=1g`, `127.0.0.1:4332`). Even on forced failure close streams, profiles and owned processes, release ports and remove only owned resources; require clean rerun and sanitized diagnostics.

## Test approach

Extend static import and cycle fixtures. Use offline units for redaction, queries and tool scope; integrate real stores, adapter, HTTP and SSE in memory. Use Ubuntu PostgreSQL for full-text search, commit races and restart; share Playwright Edge journeys across both hosts. Substitute only GitHub OAuth/profile responses (`ARCHON_AUTH_MODE=standin`) and the external Copilot SDK (`ARCHON_COPILOT_MODE=offline`, injected SDK client for registration). Use synthetic secrets and deterministic failure inputs, not replacement Archon-Lite components.

## Roadmap

```mermaid
flowchart LR
  subgraph Core["v0.1 Core · complete"]
    M01["M-01 Offline session runs"]
  end
  subgraph Browser["v0.1 Browser · complete"]
    M02["M-02 Local Sessions in Edge"]
  end
  subgraph Durability["v0.2 Durable execution · complete"]
    M03["M-03 Recoverable session runs"]
  end
  subgraph Delivery["v0.2 Browser and deployment · complete"]
    M04["M-04 Edge controls and LAN recovery"]
  end
  subgraph Access["v0.3 Workspace access · complete"]
    M05["M-05 Admitted browsers"]
  end
  subgraph Sharing["v0.3 Shared execution · complete"]
    M06["M-06 Authored Sessions"]
  end
  subgraph Recovery["v0.3 Durable workspace · complete"]
    M07["M-07 PostgreSQL recovery"]
  end
  subgraph Storage["v0.4 Safe shared history"]
    M08["M-08 Redacted Sessions and Memory"]
  end
  subgraph Tools["v0.4 Agent workflow"]
    M09["M-09 Bounded tools and live notes"]
  end
  M01 --> M02
  M01 --> M03
  M02 --> M04
  M03 --> M04
  M04 --> M05
  M05 --> M06
  M06 --> M07
  M07 --> M08
  M08 --> M09
```

## Milestones

Completed M-01 (offline session runs) and M-02 (local Sessions in Edge, depends on M-01) retain their original scope and gates in the [v0.1 plan](../../versions/plan-v0.1.md). The log below records delivery.

Completed M-03 (recoverable session runs, depends on M-01) and M-04 (Edge controls and LAN recovery, depends on M-02 and M-03) retain their original scope in the [v0.2 plan](../../versions/plan-v0.2.md). The log records the actual Ubuntu command.

<details>
<summary>Completed v0.3 milestones M-05–M-07 (historical scope and flow numbers only)</summary>

### M-05 — Admitted browsers

**Depends on:** M-04.

**Owns:** planned `src/identity/`, `src/index.ts`, `src/web/`, `package.json`, `package-lock.json`, `test/architecture/` and fixtures, `test/core/` identity checks, `test/web/`, `test/e2e/` including planned remote database fixtures, `README.md`.

**Work:**

- First extend the Ubuntu harness: via noninteractive SSH as `copilot-dev` on `homeserver-dev`, verify Node 24+, exclusive app port and rootless Docker. Automate provisioning/validation of open-source PostgreSQL `c3-postgres` (`--memory=1g`, only `127.0.0.1:4332`, no LAN listener). Require bounded readiness and a successful connection to a fresh run database before migrations; refuse conflicts or unsafe existing containers. Stage source, manifests and remote checks under unique `~/arena/c3/` paths instead of shared PID/data files. Provision image and Linux cache before offline testing; verify `npm ci --offline --omit=dev --no-audit --no-fund` there.
- Deliver C-04 with `DATABASE_URL` startup migrations for `identity_*` or atomic memory mode when omitted. Verify GitHub OAuth and stand-in identities by `githubId`, never admitting on login. Exercise `ARCHON_ADMITTED_GITHUB_IDS` with explicit `ARCHON_OWNER_GITHUB_ID` and first-seed fallback. Implement `isAdmitted`, `listMembers`, owner-only `admitMember`, `setAdmissionCap`, `revokeAdmission` and typed errors. Serialize cap and roster changes; preserve revocations on restart. Separate browser sessions, admission and independently revocable `copilotToken`/`githubToken` grants with change notifications for M-06. Keep multi-user execution offline until M-06; never share the legacy process token.
- Wire `createWebServer({ identity, sessions, host, port })` after migrations. Deliver Flow 1 login/callback, signed HTTP-only `SameSite=Lax` cookie, footer avatar menu and CSRF logout. Check access before protected reads/writes, replay and every emission, plus periodic checks for idle SSE; close invalid streams without affecting accepted runs. Extend A-01 fixtures for `web` → `identity`, `sessions` → `identity`, entrypoint wiring, forbidden reverse edges and PostgreSQL driver imports outside C-02/C-04.
- Adapt both harnesses and existing journeys to sign in. Start with `npm start` locally at `127.0.0.1:4301` without `DATABASE_URL`, `node src/index.ts` remotely with `HOST=192.168.1.55`, `PORT=4302` and private `DATABASE_URL`; check exact listeners and bounded `/login` readiness directly from Windows, no forwarding. Keep existing isolated C-02 JSON restart proof until M-07. Document configuration, stand-in isolation, startup and cleanup. Use real C-04 owner operations in fixtures, not a test-only HTTP privilege bypass.

**Done when:** Every-PR gates (`npm run typecheck`, `npm test` on Windows and CI) and Windows root `npm run test:e2e`, `npm run test:e2e:ubuntu` pass for Flows 1, 4 and continued work in Flow 3; A-01–A-04, A-06 access:

- In memory and on Ubuntu (remote integration included in Ubuntu script), competing admissions for the last slot admit one at initial 2 and after expansion to 10. Reject over-limit, non-owner changes and self-revocation. Reopen PostgreSQL with owner, cap, roster and independent grants intact. Unready DB or failed migration prevents startup, never falls back to memory.
- Edge shows login/theme before paint, cross-tab sync, admitted Home and only `not admitted` for outsiders even with spare capacity. Loopback covers tampered cookies, page redirect vs API/SSE `401`, revoked `401`/`403` across protected routes, no post-revocation bytes on busy or idle streams and denied reconnect. Invalid CSRF leaves access unchanged; valid logout ends only one browser. Logout and revocation leave queued/running work progressing for another admitted viewer. Forced failure satisfies browser cleanup policy.

### M-06 — Authored Sessions

**Depends on:** M-05.

**Owns:** `src/copilot-adapter/`, `src/sessions/` including snapshot formats, `src/index.ts`, `src/web/` including assets, `test/core/`, `test/web/`, `test/e2e/` shared journeys and fixtures, `README.md`.

**Work:**

- First exercise concurrent client creation and rotation through the existing SDK factory with locked SDK types. Replace process-token selection and singleton with C-03 `runPrompt(input, callbacks)` scoped by `userId` and explicit credential, `useLoggedInUser: false`, `retireUserClient(userId)` and `dispose`. Preserve cancellation, fixture triggers and typed redaction including `CopilotAuthError`. Connect C-04 notifications through allowed wiring so a stale client cannot serve new work.
- C-02 consumes authenticated actors from C-01, never form-supplied authors. Persist creator as initial holder, serialize `claimTurn` against `submitPrompt`, bind `authorId` at acceptance and check submitter on controls independent of holder. Resolve original credentials through C-04 at dispatch including Answer, Resume and recovery. Keep admission revocation distinct from grant loss. Carry metadata through summaries, snapshots and replay; retain FIFO, request deduplication and generation fencing.
- Deliver `POST /sessions/:id/turn/claim`, Claim turn and actor-correct live controls. Render Flow 2 Home rows and New session, combined single-member `creator`/`participant` with Me, `sort=updated` default plus `created`/`title`, `dir=asc`/`desc`. Count creator and submitters, not viewers or claim alone. Document grants, control boundaries and bookmarkable views.

**Done when:** Every-PR gates (`npm run typecheck`, `npm test` on Windows and CI) and Windows root `npm run test:e2e`, `npm run test:e2e:ubuntu` pass for Flows 2, 3 controls and 4; A-01–A-04, A-05 fencing, A-06:

- Both Edge targets show shared history and SSE across Alice/Bob profiles, `303` creation, bookmarked combined filters and correct sort order. Before claim Bob cannot submit; after claim he queues behind Alice but cannot control her runs. Alice can still Answer, Stop and Resume hers. Direct requests confirm `TurnOwnershipError`/`RunOwnershipError` → `403` without mutation, including forged authors; racing claims leave one holder. Retain `200`/`201` retries, `409` conflicts, `400`/`404`, safe `500` and hostile Markdown regressions.
- SDK observations distinguish original authors even after handoff. Rotation retires only the affected client before reuse; missing/revoked Copilot grant fails only its author's run with `Copilot authorization failed`, no token leak or fallback. GitHub grant loss alone does not substitute or remove Copilot credentials. Stale callbacks cannot publish or dispatch.

### M-07 — PostgreSQL recovery

**Depends on:** M-06.

**Owns:** `src/sessions/` including migrations and persistence, `src/index.ts`, `src/web/index.ts` async callers, `test/core/`, `test/web/`, `test/e2e/` including remote integration and cleanup probes, `README.md`.

**Work:**

- First use M-05's isolated Ubuntu database to prove migration, rollback and reopen of an authored C-02 session beside `identity_*`. Replace JSON with C-02-owned `sessions_*` via `DATABASE_URL`; retire `ARCHON_DATA_DIR` from runtime, harnesses and instructions. Keep memory when omitted. Move disk-only recovery checks to real PostgreSQL, retaining offline lifecycle and replay checks.
- Await both migrations and `recover` before listening; drain/dispose stores and clients on shutdown. Adapt synchronous callers so committed ownership, turns, request lookup, queue, questions, runs and 500-event log agree before acknowledgment, publication or dispatch. Preserve A-05 across asynchronous writes, cancellation and restart. Document deployment, readiness, restart and non-durable local mode.
- Extend the LAN journey to restart the actual Node process on the same database with distinct holder and authors. Correlate Edge session IDs with durable state via real component reads. Reuse the admission, ownership and cleanup journeys against the complete PostgreSQL app.

**Done when:** Every-PR gates (`npm run typecheck`, `npm test` on Windows and CI), Windows root `npm run test:e2e` (memory) and `npm run test:e2e:ubuntu` (direct `http://192.168.1.55:4302`) pass for Flows 1–4, A-01–A-06:

- Ubuntu restart preserves roster, revocation, holder, participants and authors. Interrupted `running` requeues with fresh `attemptId` under its author; queued work finishes once in order, waiting remains answerable only by its author, stopped/blocked/finished/failed stay put. Use distinguishable author grants to expose wrong-client recovery.
- Real failed writes expose no uncommitted state or events. After reopen identical retries return the original run, changed content conflicts; `Last-Event-ID` replays strictly later `id: <seq>` then live, missing/malformed/evicted cursors get `session.snapshot` then live. Failure during restart leaves no owned listener, profile or database after cleanup and permits immediate rerun.

</details>

### M-08 — Redacted Sessions and Memory

**Depends on:** M-07.

**Owns:** planned `src/redaction/`, `src/memory/`; `src/sessions/`, `src/copilot-adapter/errors.ts`, `src/index.ts`, `test/architecture/` including fixtures, `test/core/`, `test/web/entrypoint.test.ts`, `test/e2e/ubuntu-pg-check.ts`, `test/e2e/ubuntu-harness.ts`.

**Work:**

- First reproduce leakage with synthetic split deltas and exercise a redaction failure through real sinks. In the isolated Ubuntu check prove migration alongside v0.3 data, PostgreSQL full-text and substring-only matches, rollback and reopen before relying on C-05.
- Deliver zero-dependency C-07 for every family in the design’s Fail-closed secret redaction decision. Replace adapter-only masking and guard startup/shutdown diagnostics. Apply `redactText`, `redactForStorage` and `redactForLog` before mutations or emission; provide `redactForDisplay` for M-09. Evaluate accumulated assistant content before releasing safe deltas, including interrupted streams. Cover prompts, answers, questions, run copies, turns, events and errors, not just final text.
- Implement C-05 `migrate`/`dispose`, `search`, `query`, `read`, `write` in memory and on `memory_entries`; wire `DATABASE_URL` migration before recovery and disposal on exit. Preserve source, author and timestamps. Apply `authorId`, `createdAfter`/`createdBefore`, `sourceSessionId` before `limit` without requiring text. Deduplicate `(sourceRunId, requestId)` atomically without retaining raw secrets.
- Extend C-02 with `searchSessions` passages, `querySessions` (`status`, `creatorId`, `participantId`, `createdAfter`/`createdBefore` and nullable `repository` before limit), `readSessionSlice` and `appendAgentNote`. Reuse serialized commit, rollback and replay for current-session `kind: 'agent_note'` attributed to the active run and author, fenced by `attemptId` and unique by `(runId, requestId)`. Provide the active-attempt guard M-09 needs through **both** write commits without importing memory into sessions.
- Extend the checker and positive/negative fixtures for exactly the A-01 diagram and entrypoint wiring, including planned `agent-tools`, leaf isolation, forbidden reverse edges and cycles. A-01-DB-BOUNDARY allows `pg` only in `identity`, `sessions`, `memory`.

**Done when:** Windows root and Linux CI `npm run typecheck`, `npm test` plus Windows root `npm run test:e2e:ubuntu` pass for Alice’s §6 decision and restart scenarios at the store boundary (Flows 2–5; A-01, A-02, A-04–A-07):

- Invalid graphs fail the intended rule. Synthetic secrets become `[REDACTED]` without leaking fragments in rows, replay or logs. `RedactionError` leaves no failed write, publication or raw diagnostic; display failure yields `[CONTENT WITHHELD: REDACTION FAILED]`. Migration failure prevents listening.
- Matching entries beyond nonmatching rows survive small limits. Invalid/missing inputs yield C-02/C-05 typed errors. Concurrent retries and reopen preserve one attributed entry per key; changed input conflicts even when masking would look identical. `StaleAttemptError` or failed commit leaves no note, extra event or run. Verify directly through stores, without registered tools.

### M-09 — Bounded tools and live notes

**Depends on:** M-08.

**Owns:** planned `src/agent-tools/`; `src/index.ts`, `src/sessions/`, `src/copilot-adapter/`, `src/web/` including assets, `test/core/`, `test/web/`, `test/e2e/`, `README.md`.

**Work:**

- First capture creation and resumed registrations through the existing SDK client factory against locked types. Drive a display failure through real HTML/SSE and run the shared journey against the staged Ubuntu app to expose missing bindings, unsafe rendering or lost writes.
- Wire C-06 at the entrypoint, not by reverse imports. C-02 supplies immutable `sessionId`, `runId`, `attemptId`, `authorId`, `authorLogin` to C-03 for each start, resume and recovery. Register `sessions.search`, `sessions.query`, `sessions.read`, `sessions.write`, `memory.search`, `memory.query`, `memory.read`, `memory.write` on the original author’s isolated client. Use M-08’s bounded reads, filters, retry keys and commit fence; return only redacted shared content, including safe errors.
- Make `[fixture:tool-workflow]` invoke those same handlers and use actual results in Alice’s §6 journey. C-01 renders distinct agent notes on behalf of `@authorLogin`, never human turns. Apply C-07 before safe Markdown and SSE serialization, including legacy content, replay and snapshots. Keep C-04 admission checks on live delivery. Document offline launch, tool scope and failure markers.
- Share the journey across Edge runners. Target Windows `127.0.0.1:4301` without inheriting `DATABASE_URL` (current harness selects 4310–4329; support the design endpoint and refuse collisions). Correlate Ubuntu browser IDs with real persisted entries and notes across process restart. Exercise withholding with controlled test inputs, never a production bypass.

**Done when:** Windows root and Linux CI `npm run typecheck`, `npm test` and Windows root `npm run test:e2e`, `npm run test:e2e:ubuntu` pass for Flows 1–5, A-01–A-07, including §6 shared history, turn handoff, Stop, lost access, Alice’s decision and restart within v0.4:

- Both Edge targets find and read an earlier decision, record and read it in Memory, list Alice’s entries without text despite competing rows, and retry a note with exactly one attributed live and reloaded note and no new run. Ubuntu retains one corresponding `memory_entries` row and note after restart. Streaming, reconnect and reload show the redaction or withholding marker, never a split secret or executable markup.
- Offline SDK and HTTP/SSE checks reject malformed or forged scope (`AgentToolInputError`, `AgentToolScopeError`), cross-session writes and attempted control changes. Race Stop against both writes: stale handlers cannot commit or trigger actions, fresh bindings retain the author after handoff. No SQL, credentials or private records escape even on failure; revoked viewers receive no further events.

## Progress log

- 2026-12-20 — Initial draft. No implementation or product verification yet.
- 2026-12-20 M-01 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-01 DONE — gate: pass — verified: C-02, C-03, A-01, A-02, A-04, Flow 1 (core), Flow 3 (adapter) — commands: npm ci, npm ci --offline, npm run typecheck, npm test (19/19 pass) — notes: Windows Node v26.13.0 / npm 11.20.0, @github/copilot-sdk@1.0.34, TypeScript 7.1.2, native node --test; arena local delivery (no commit/push/PR; CI workflow updated for Node 24 offline gate).
- 2026-12-20 M-02 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-02 DONE — gate: pass — verified: C-01, C-02, C-03, A-01, A-02, A-03, A-04, Flow 1, Flow 2, Flow 3 — commands: npm ci, npm ci --offline, npm run typecheck, npm test (28/28 pass), npm run test:e2e (4/4 pass) — notes: Windows Node v26.13.0 / npm 11.20.0, playwright-core with headless msedge disposable profiles on loopback 127.0.0.1:4310-4329; all v0.1 milestones complete; arena local delivery (no commit/push/PR).
- 2026-12-20 — PLAN UPDATED IN PLACE — v0.2 M-03 and M-04 planned against confirmed decisions. No v0.2 implementation or gate results yet.
- 2026-12-20 M-03 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-03 DONE — gate: pass — verified: C-02, C-03, A-01, A-02, A-04, A-05, Flow 1 (core), Flow 2 (core), Flow 3 (core), Flow 4 (adapter) — commands: npm run typecheck, npm test (38/38 pass) — notes: Windows local verification; extended C-03 with AbortSignal/session.abort() cancellation, onQuestion/onBlocked callbacks, and deterministic waiting/slow-stream/blocked fixtures; extended C-02 with 7-state run lifecycle, stopRun/resumeRun/answerRun, idempotent requestId, monotonic attemptId fence (A-05), atomic temp-write/rename JSON persistence + restart recovery, and 500-event cursor/snapshot replay; arena local delivery (no commit/push/PR).
- 2026-12-20 M-04 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-04 DONE — gate: pass — verified: C-01, C-02, C-03, A-01, A-02, A-03, A-04, A-05, Flow 1, Flow 2, Flow 3, Flow 4 — commands: npm run typecheck, npm test (42/42 pass), npm run test:e2e (5/5 pass), npm run test:e2e:ubuntu (3/3 pass) — notes: Windows local verification + real Ubuntu LAN verification on homeserver-dev (192.168.1.55:4302, ARCHON_DATA_DIR=~/arena/c3/data); rejected 0.0.0.0/:: bind hosts, wired ARCHON_DATA_DIR + sessions.recover() before listen and sessions.dispose() before adapter shutdown, added idempotent requestId + Stop/Resume/Answer routes and UI controls, switched SSE to id: <seq> with Last-Event-ID replay and session.snapshot fallback, verified disconnect durability, Waiting/Answer + stale conflict, Stop/FIFO/Resume, real Ubuntu restart recovery, and forced-failure cleanup; all v0.2 milestones complete; arena local delivery (no commit/push/PR).
- 2026-12-20 — PLAN UPDATED IN PLACE — v0.3 M-05 through M-07 planned against saved admission authority. No v0.3 implementation or gate results yet.
- 2026-12-20 M-05 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-05 DONE — gate: pass — verified: C-01, C-04, A-01, A-02, A-03, A-04, A-06, Flow 1, Flow 3, Flow 4 — commands: npm ci --offline, npm run typecheck, npm test (52/52 pass), npm run test:e2e (6/6 pass), npm run test:e2e:ubuntu (4/4 pass) — notes: Windows local verification + real Ubuntu LAN & rootless Docker PostgreSQL verification on homeserver-dev (c3-postgres postgres:16-alpine --memory=1g 127.0.0.1:4332, server 192.168.1.55:4302, unique ~/arena/c3/runs/<runId>/); extended A-01 for identity edges and A-01-DB-BOUNDARY; implemented C-04 src/identity/ with atomic in-memory and SELECT FOR UPDATE PostgreSQL backends, race-safe cap 2->10, owner-only controls, no self-revocation, signed HTTP-only SameSite=Lax cookies, CSRF logout, and independent copilotToken/githubToken grants; wired C-04 into C-01 and src/index.ts with identity.migrate() before sessions.recover() and zero post-revocation bytes on busy/idle SSE streams; verified unready DB rejection (no memory fallback), Edge Flow 1/3/4 on local + Ubuntu LAN, and full cleanup of c3-postgres/server/profiles; arena local delivery (no commit/push/PR).
- 2026-12-20 M-06 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-06 DONE — gate: pass — verified: C-01, C-02, C-03, A-01, A-02, A-03, A-04, A-05, A-06, Flow 1, Flow 2, Flow 3, Flow 4 — commands: npm ci --offline, npm run typecheck, npm test (57/57 pass), npm run test:e2e (7/7 pass) — notes: Windows local verification; replaced shared process Copilot token with per-user isolated SDK client pool (useLoggedInUser: false, credential rotation, retireUserClient, CopilotAuthError); added authored sessions (creator, participants excluding viewers/claim-only users, serialized claimTurn, TurnOwnershipError/RunOwnershipError 403, submitter-only Stop/Resume/Answer independent of turn holder, C-04 copilotToken resolution and onCredentialChange retirement independent of githubToken); added bookmarkable Home ?creator=&participant=&sort=&dir= filters/sorts and live turn-handoff SSE + actor-correct UI controls; verified multi-user Alice & Bob Edge E2E with two disposable profiles; arena local delivery (no commit/push/PR).
- 2026-12-20 M-07 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-07 DONE — gate: pass — verified: C-01, C-02, C-03, C-04, A-01, A-02, A-03, A-04, A-05, A-06, Flow 1, Flow 2, Flow 3, Flow 4 — commands: npm ci --offline --no-audit --no-fund, npm run typecheck, npm test (56/56 pass), npm run test:e2e (7/7 pass), npm run test:e2e:ubuntu (4/4 pass) — notes: Windows local verification + real Ubuntu LAN & rootless Docker PostgreSQL verification on homeserver-dev (c3-postgres postgres:16-alpine --memory=1g 127.0.0.1:4332, server 192.168.1.55:4302); migrated C-02 src/sessions/ to PostgreSQL (src/sessions/postgres-backend.ts owning sessions_sessions, sessions_participants, sessions_turns, sessions_runs, sessions_events; in-memory fallback when DATABASE_URL is omitted); retired ARCHON_DATA_DIR and deleted src/sessions/persistence.ts; adapted C-01/C-02/src/index.ts to serialized async transactional mutations preserving A-05 fencing and rollback; verified real PostgreSQL trigger rollback, reopen recovery across all 7 run statuses with distinguishable Alice/Bob credentials, idempotent requestId + 409 conflict, Last-Event-ID replay, multi-user Alice & Bob Ubuntu LAN restart recovery, and guaranteed cleanup of app process, port 4302, run DBs, Edge profiles, and c3-postgres; all v0.3 milestones (M-01..M-07) complete; arena local delivery (no commit/push/PR).
- 2026-12-20 — PLAN UPDATED IN PLACE — v0.4 M-08 redacted Sessions and Memory, then M-09 bounded tools and live notes. No v0.4 implementation or gate results yet.
- 2026-12-20 M-08 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-08 DONE — gate: pass — verified: C-02, C-03, C-05, C-07, A-01, A-02, A-04, A-05, A-07, Flow 5 (store boundary) — commands: npm ci --offline, npm run typecheck, npm test (71/71 pass), npm run test:e2e (7/7 pass), npm run test:e2e:ubuntu (4/4 pass) — notes: Windows local verification + real Ubuntu rootless Docker PostgreSQL verification on homeserver-dev (c3-postgres 127.0.0.1:4332, server 192.168.1.55:4302); extended A-01 architecture checker and fixtures for v0.4 redaction/memory/agent-tools graph and A-01-DB-BOUNDARY; implemented zero-dependency leaf C-07 src/redaction/ with fail-closed RedactionError, display withholding marker, formatSafeErrorForLog, and split-delta createStreamingRedactor; implemented C-05 src/memory/ (memory_entries PG + atomic in-memory, FTS + substring-only ILIKE search, filters before limit, SHA-256 raw-input requestFingerprint conflict detection, beforeCommit active-attempt rollback hook); extended C-02 src/sessions/ with nullable repository, fail-closed streaming/storage redaction, searchSessions/querySessions/readSessionSlice, appendAgentNote with idempotency/conflict/StaleAttemptError, and withActiveAttemptGuard; wired C-05 + C-07 into src/index.ts and C-03 errors; verified real Ubuntu PG migration alongside v0.3 data, PG FTS + substring-only matches, rollback, reopen, and zero raw secret fragments in memory_entries/sessions_turns/sessions_events; arena local delivery (no commit/push/PR).
- 2026-12-20 M-09 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-09 DONE — gate: pass — verified: C-01, C-02, C-03, C-04, C-05, C-06, C-07, A-01, A-02, A-03, A-04, A-05, A-06, A-07, Flow 1, Flow 2, Flow 3, Flow 4, Flow 5 — commands: npm ci --offline, npm run typecheck, npm test (76/76 pass), npm run test:e2e (8/8 pass), npm run test:e2e:ubuntu (5/5 pass) — notes: Windows local verification + real Ubuntu LAN & rootless Docker PostgreSQL verification on homeserver-dev (c3-postgres 127.0.0.1:4332, server 192.168.1.55:4302); implemented C-06 src/agent-tools/ (8 bounded tools bound per attempt to frozen context, AgentToolInputError/AgentToolScopeError enforcement, active-attempt commit fencing on sessions.write and memory.write, safe error/output redaction); extended C-03 src/copilot-adapter/ with createSession/resumeSession tool registration via setToolProvider, [fixture:tool-workflow] invoking real handlers, and [fixture:split-secret]; wired C-06 acyclically at src/index.ts and supplied attemptId/authorLogin from C-02; updated C-01 src/web/ for distinct attributed agent_note rendering over HTTP and live SSE (agent.note) plus C-07 redactForDisplay before safe Markdown and SSE serialization (with [CONTENT WITHHELD: REDACTION FAILED] withholding and zero post-revocation bytes); updated E2E harness for 127.0.0.1:4301 default with collision refusal and stripped DATABASE_URL; verified Alice v1.0 §6 scenario on both Windows 127.0.0.1:4301 and Ubuntu 192.168.1.55:4302 with server restart, direct PostgreSQL correlation (1 Alice memory_entries row, 1 deduplicated agent_note, [REDACTED] stored, 0 raw secrets across memory_entries/sessions_turns/sessions_events), and guaranteed cleanup of app process, Edge profiles, and c3-postgres; all v0.4 milestones (M-01..M-09) complete; arena local delivery (no commit/push/PR).
