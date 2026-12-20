# Archon-Lite v0.6

**Goal:** Deliver [Flow 5: Create, list and read session artifacts](../../design-docs/design.md#5-create-list-and-read-session-artifacts) without changing Memory, home or standalone authority.

## Execution policy

Parent owns approval, snapshots, report, single version commit, push and CI on `arena/c5-mai` only. No PR or other GitHub writes. Start implementation only on explicit approval. Serialize tasks and fixed-port runs. Each task owns its focused checks and fixtures in `test/`, setup in `README.md` and syntax coverage in `package.json` alongside paths below. Start from a failing case; retain sanitized evidence only.

All commands start at the isolated Windows worktree root with Node 24 after `npm ci`, under [Environments](../../../AGENTS.md#environments). **Local** = `npm test` and `npm run typecheck` (syntax). **Disk** = `npm run test:browser` with standalone Fixture, temporary disk directory and disposable Edge on loopback. **SQL** = `npm run test:ubuntu -- --store-only` staging current sources via strict SSH/scp to `homeserver-dev` for real PostgreSQL 17. Reuse unique `c5-` resources, refuse ownership/port conflicts, await database readiness and `/health` where applicable. Verify owned cleanup in finally even on failure; unknown cleanup fails the run.

## Test approach

Offline Node for validation, redaction, import and sink restrictions, SDK registration and real disk/process integration. Ubuntu PostgreSQL for concurrency, admission, rollback and recovery. Playwright Edge for navigation and rendering locally and against shared LAN Express with independent Ubuntu HTTP and SSH SQL. Only GitHubOAuth and the external CopilotSDK client are substituted; explicitly select labeled Fixture. [CI](../../../.github/workflows/ci.yml) runs `npm ci` and `npm test --if-present`, not Edge or SQL.

**Verified by inspection:** [v0.5 evidence](../../versions/plan-v0.5.md#progress-log) covers both harnesses. Sessions sanitizes tasks and caps them at 4,000 characters; Fixture consumes `fixture:tools` tasks. Use registered handlers directly for original-secret comparisons and maximum content. Store has disk locks/rename and transactional Memory guards. Fixture currently emits results immediately after tool calls. **Unverified, not prerequisites:** live OAuth, HTTPS and authenticated Ubuntu SDK.

## Roadmap

Completed scope and dependencies through [M-05](../../versions/plan-v0.5.md#milestones) stay in the linked snapshots.

```mermaid
flowchart TD
  subgraph Recall["v0.5 · Complete"]
    M05["M-05 · Find, remember and note"]
  end
  subgraph Reports["v0.6 · Session artifacts"]
    M06["M-06 · Publish and reopen safe run results"]
  end
  M05 --> M06
```

## Milestones

### M-06 · Publish and reopen safe run results

**Depends on:** [M-05](../../versions/plan-v0.5.md#milestones).

**Owns:** T-12–T-15 below.

**Work:** Follow [C-01–C-16](../../design-docs/design.md#components-and-contracts): prove the scoped lifecycle in standalone, then shared transactions before exposing protected reads. Keep independent LAN observation separate from product code.

**Done when:** Local, Disk, SQL and T-15's LAN commands prove Flow 5 with Flows 1–4 intact ([A-01–A-11](../../design-docs/design.md#architecture-invariants)). Bob reopens Alice's redacted result; retries don't multiply records and denied readers get nothing.

#### T-12 · Create and recover standalone artifacts

**Depends on:** [M-05](../../versions/plan-v0.5.md#milestones).

**Owns:** planned `src/artifacts/`, `src/agent/`, `src/sessions/`, `src/store/{common,index}.js`.

**Work:** C-03–C-07/C-10/C-15/C-16. Bind `artifact_create` `{requestId,title,type,content}`, `artifact_list` `{limit,offset}` and `artifact_read` `{id}` to current session, run generation and operator via Sessions → AgentTools → Artifacts → Store. Extend SDK allowlist, inventory checks and Fixture handlers only for supported backends. Validate title 1–120, content 1–32,000, Markdown or complete JSON. Reuse redaction for title and Markdown; recursively protect JSON keys and string values including credential fields, preserving valid JSON. Withhold on failure. Compare originals privately using the existing digest pattern before transformation. Atomically persist immutable server ID, attribution, creation time and replay identity under disk serialization; keep records out of ordinary session projections.

**Done when:** Local (Flows 2/5; A-01–A-03/A-07/A-09–A-11) exercises registered handlers and real disk recovery. Same session/run/operation/request ID replays one ID concurrently and after reopen; changed actor/title/type/exact original content conflicts (409), including equivalent JSON or equally masked inputs. Different runs are independent. Verify metadata only (default 20, max 100, offset), typed read, invalid bounds/type/JSON 400, scope overrides 403, foreign/missing 404, stale generation 409. Redaction or write failure gives safe 503 without acknowledgment or partial state; no secrets in files, logs, results or errors. Ordinary tasks create nothing.

#### T-13 · Commit shared artifacts under the original author's authority

**Depends on:** T-12.

**Owns:** `src/artifacts/`, `src/agent/tools/`, `src/sessions/`, `src/store/`.

**Work:** C-03–C-05/C-09/C-11/C-12/C-14–C-16. Extend the same handlers to PostgreSQL with idempotent schema and transactional replay uniqueness. Reuse same-client admission and active-generation checks at commit; bind immutable author, not current turn holder. Keep reads scoped and independent of Memory, including on recovery.

**Done when:** Local and SQL (Flows 1–2/4–5; A-01–A-03/A-07–A-11) verify T-12's contract on PostgreSQL via real Sessions and independent connections. Competing creates commit once; SQL confirms sanitized typed content and attribution, no Memory effect. Bob can list/read after claiming, not impersonate Alice. Revocation, stale calls across Stop/Resume, rollback, outage and failed redaction leave no unauthorized change, unsafe output, dispatch or fallback. Recovery retains IDs and conflicts.

#### T-14 · Open protected, inert artifact URLs

**Depends on:** T-13.

**Owns:** `src/web/`, `src/sessions/`, `web/`, `src/agent/fixture/`.

**Work:** C-01–C-03/C-07/C-10/C-12/C-16. Web checks Identity and calls Sessions → Artifacts for planned GET pages `/sessions/:id/artifacts` and APIs `/api/sessions/:id/artifacts`, each plus `/:artifactId`. Check association on direct access. Add ordinary session links, bounded metadata and attributed detail; no home surface or write route. Build Markdown with safe DOM, escape raw HTML, disable scripts/forms/images/iframes, allow only `http`, `https`, `mailto` links, keep relative links inert. JSON is text. Extend disk Edge harness for real post-restart creation replay: allow deterministic Stop after Fixture create commits and before completion, then Resume the same run, not just task resubmission.

**Done when:** Local, SQL and Disk (Flows 1–3/5; A-02/A-04/A-05/A-07–A-11) show admitted reads, anonymous API 401/sign-in page, unadmitted or revoked 403, missing/foreign 404, invalid pagination 400 and safe 503. No browser writes or content in list responses. Edge follows links, opens new tabs, refreshes and goes back without dispatch. Hostile markup, disguised protocols and relative URLs produce no active nodes, execution or resource loads; permitted links work. Check no artifact `innerHTML` sink. Separate standalone restart and Resume return the original operator artifact once.

#### T-15 · Correlate shared results across Web and database restarts

**Depends on:** T-14.

**Owns:** `scripts/ubuntu.js`, `scripts/ubuntu-remote.js`, `test/ubuntu.js`, `test/harness.test.js`.

**Work:** C-01/C-02/C-07/C-08/C-11–C-13/C-15/C-16. Extend [Flow 3](../../design-docs/design.md#3-windows-edge-to-ubuntu-nonce-recovery-and-cleanup) with Alice's Fixture task and Bob's tool and ordinary URL reads. Reuse T-14's controlled replay and hostile inputs. Independently observe artifacts via session-ID-only SSH SQL and separately authenticated Ubuntu HTTP, never feeding SQL the Edge nonce or expected artifact IDs. No test write API.

**Done when:** `npm run test:ubuntu` (Flows 1–5; A-01–A-11) passes both readiness probes and existing identity, FIFO, controls and Memory/notes checks. Separate Edge profiles at `192.168.1.55:4501` confirm denied access and inert rendering. Match fresh nonce, session/run/request/artifact IDs, actor, type and redacted content with Ubuntu HTTP and SQL as exposed, before and after Web then same-volume database restart with Web stopped; same-run replay leaves one record. `npm run test:ubuntu -- --force-failure` exits nonzero after live submission; `npm run test:ubuntu -- --database-only` passes timeout proof. Verify owned PIDs, listeners, container, volume, staging and profiles gone in all paths.

## Progress log

Immutable history: [v0.1](../../versions/plan-v0.1.md#progress-log), [v0.2](../../versions/plan-v0.2.md#progress-log), [v0.3](../../versions/plan-v0.3.md#progress-log), [v0.4](../../versions/plan-v0.4.md#progress-log), [v0.5](../../versions/plan-v0.5.md#progress-log).

- 2026-12-20 M-05 DONE — parent confirmed `5736c5657205918f83e32ac6ae4da3910e747e44`, CI `50637779790` succeeded.
- 2026-12-20 PLAN UPDATED IN PLACE — parent approved saved v0.6 design and exact map. M-06 and T-12–T-15 designed, not enforced.
- 2026-12-20 T-12 STARTED — arena/c5-mai; pre-change HEAD 5736c5657205918f83e32ac6ae4da3910e747e44; parent approves T-12 only and owns final single commit/push/CI, no PR or live GitHub writes. Baseline npm test (31/31), npm run typecheck and git diff --check passed.
- 2026-12-20 T-12 PROGRESS — failing-first registered handler tests exposed absent artifact tools; added disk-backed scoped typed artifacts, recursive JSON/Markdown/title redaction, original digests and concurrent/reopened replay, with no ordinary session projection or automatic Memory. PostgreSQL implementation remains T-13; shared disk simulation verifies original author and stale generations. Independent simplifier `claude-sonnet-5` (runtime Claude family) recommended two net duplicate removals, applied; retained separate artifact bounds/messages. Local quality `gpt-5.3-codex` (runtime listing verified) approved; security `gemini-4-neon` (runtime Google Gemini family) found prefixed/compound credential fields, max-JSON redaction expansion and direct Store return redaction; separate failing-first regressions reproduced all three and fixes passed. Focused tests 7/7; `npm test` 38/38; `npm run typecheck`; `npm run test:browser` (disposable standalone/shared Edge); `git diff --check` passed. Parent owns final single commit/push/CI; no PR or live GitHub writes.
- BLOCKER: T-12 reviewed implementation SHA and final Linux CI/publication remain parent-owned; this assignment explicitly forbids commit/push and assigns final real remote gates to the parent. T-13 not started.
- DECISION: cached Node 24.24.0 (offline npm exec) ran `npm run typecheck` and disposable Edge successfully; a first parallel full suite had one transient Fixture assertion (no artifacts at failure), then isolated Fixture and serial full Node 24 suite (38/38) passed. No unrelated filesystem or remote writes.
- 2026-12-20 PLANNER RESOLVED — parent explicitly reviewed T-12 and waived the intermediate reviewed-SHA/publication blocker for the single final version commit; parent owns final CI and real remote gates.
- 2026-12-20 T-12 DONE — parent accepted prerequisite and explicitly waived intermediate publication/CI; T-13 ready.
- 2026-12-20 T-13 STARTED — arena/c5-mai; pre-change HEAD 5736c5657205918f83e32ac6ae4da3910e747e44 (T-12 working tree present); parent assigns T-13 only and owns final single commit/CI and real remote gates. Baseline cached Node 24 offline suite 38/38, typecheck and git diff --check passed.
- 2026-12-20 T-13 PROGRESS — failing-first PostgreSQL tests exposed absent registration, Store methods and reader scope. Added idempotent c5_artifacts with composite session/run FK and replay uniqueness, transaction/session/advisory locking, same-client admission, active generation/original author checks, bounded scoped reads independent of Memory, and admitted reader scope without a current turn. Real PostgreSQL integration covers independent clients, sanitized SQL, retries/conflicts, Bob reads after claiming, revocation, rollback, redaction, outage and recovery. Independent simplifier `claude-sonnet-5` (Claude family) found no net cuts; quality `gpt-5.3-codex` (OpenAI GPT-5 family) and security `gemini-4-neon` (Google Gemini family) approved. Cached Node 24 offline suite 42/42, typecheck, disposable standalone/shared Edge and git diff --check passed; final real SQL/CI remain parent-owned. No commit/PR/live GitHub writes; T-14 not started.
- DECISION: the inherited T-12 SDK/Fixture assertion was transient when the offline suite and Edge ran concurrently; isolated and serial Node 24 reruns passed, and a safe SDK failure diagnostic was retained. Local gates were serialized for final verification.
- 2026-12-20 T-13 DONE — gate: pass — verified: C-03–C-05/C-09/C-11/C-12/C-14–C-16, A-01–A-03/A-07–A-11 — commands: cached Node 24 offline suite 42/42, typecheck, disposable Edge, git diff --check — notes: base 5736c5657205918f83e32ac6ae4da3910e747e44; parent explicitly waived intermediate reviewed-SHA/publication blockers for the single final commit and owns final real PostgreSQL/CI; no commit/push/PR.
- 2026-12-20 T-14 STARTED — arena/c5-mai; pre-change HEAD 5736c5657205918f83e32ac6ae4da3910e747e44 (T-12/T-13 working tree present); parent accepts T-13 and assigns T-14 only, owns final commit/CI and real remote gate. Baseline cached Node 24 offline suite 42/42, typecheck and git diff --check passed.
- 2026-12-20 T-14 PROGRESS — failing-first HTTP/renderer/Resume tests exposed missing routes and unsafe raw-HTML nesting; added protected ordinary/API list/detail, admission before association, strict bounded pagination and fail-closed 503, inert Markdown/JSON DOM, ordinary links and standalone stopped-run Resume. Fixture `fixture:pause` commits scoped tools before a deterministic generation-0 pause; Resume increments generation and replays the same run/IDs after disk restart. Independent simplifier `claude-sonnet-5` (Claude family) found one unused pseudo-marker branch, removed; independent quality `gpt-5.3-codex` (OpenAI GPT-5 family) and security `gemini-4-neon` (Google Gemini family) approved. Focused tests 4/4; cached Node 24 offline suite 46/46; typecheck; disposable standalone/shared Edge including hostile markup, JSON text, allowed-link interception, Stop, real process restart and unchanged replay IDs; git diff --check passed. Real PostgreSQL integration checks are wired in `test/identity-postgres.js`; SQL/CI remain parent-owned. No commit/PR/live GitHub writes.
- DECISION: the initial standalone restart harness used a 1800 ms Fixture delay; under load the existing interrupted assertion timed out once at browser.js:65. Raised only that harness's initial delay to 5000 ms so it reliably remains active after progress 1 and process stop; a subsequent standalone/shared Edge rerun passed. The 1800 ms delay remains for subsequent fail/replay service starts. Node 24.24.0 cached offline and full gates ran serially.
- 2026-12-20 T-14 DONE — gate: pass — verified: C-01–C-03/C-07/C-10/C-12/C-16, A-02/A-04/A-05/A-07–A-11 — commands: focused 4/4; cached Node 24 offline suite 46/46; npm run typecheck; disposable standalone/shared Edge; git diff --check — notes: base 5736c5657205918f83e32ac6ae4da3910e747e44; parent explicitly waived intermediate reviewed-SHA/publication blockers for the single final commit and owns real SQL/CI; no commit/push/PR. T-15 not started.
- 2026-12-20 T-15 STARTED — arena/c5-mai; pre-change HEAD 5736c5657205918f83e32ac6ae4da3910e747e44 (T-12–T-14 working tree present); parent accepts T-14, assigns T-15 only and owns final gate/commit/CI; no PR/commit. Baseline cached Node 24 offline suite 46/46, typecheck and git diff --check passed.
- 2026-12-20 T-15 PROGRESS — failing-first harness test exposed absent independent session-only artifact SQL; added SQL and separately authenticated Ubuntu Bob HTTP list/detail observations. Shared Edge Flow 5 creates Alice Markdown/JSON through Fixture, Bob claims and reads via scoped tools and ordinary URLs, and independently correlates nonce/session/run/request/artifact IDs, actor/type/redacted content via SQL (session ID only) and Bob HTTP. Anonymous 401, outsider 403, cross-session 404, invalid pagination 400, hostile markup/protocols/relative links inert, JSON text, allowed link and no Memory were exercised. Alice Stop survives Web and same-volume PostgreSQL restarts; original author Resume generation 1 replays the same two IDs without multiplying records. Independent simplifier `claude-sonnet-5` (Claude family) found duplicated observer logout; shared helper applied and gates rerun. Quality `gpt-5.3-codex` (OpenAI GPT-5 family) and security `gemini-4-neon` (Google Gemini family) approved. Real full Ubuntu flow, forced failure cleanup and database timeout passed; cached Node 24 offline suite 47/47, typecheck, disposable standalone/shared Edge and git diff --check passed. No commit/PR/live GitHub writes.
- DECISION: existing shared sign-out could race polling 401 reload with explicit navigation; wait for URL commit before waiting for sign-in UI, preserving the 401 proof. The synthetic token in Markdown follows an escaped newline plus a space so the token boundary is recognized by the existing redactor; JSON password is independently redacted. Anonymous Edge profile is created then closed; final cleanup verifies the whole temporary profile root absent. No product behavior changed for these harness fixes.
- 2026-12-20 T-15 DONE — gate: pass — verified: C-01/C-02/C-07/C-08/C-11–C-13/C-15/C-16, A-01–A-11 — commands: focused 2/2; cached Node 24 offline 47/47; npm run typecheck; npm run test:ubuntu; npm run test:ubuntu -- --force-failure (expected exit 1 after live submission and cleanup); npm run test:ubuntu -- --database-only; disposable standalone/shared Edge; git diff --check — notes: base 5736c5657205918f83e32ac6ae4da3910e747e44; real artifact nonce c5-afc7fe4a5bcb47029024f418a1b19dd3, session 2806f460-1a82-469a-b8b3-c01dd1127412, Alice run 1de13c10-202c-4941-9b65-05be45b12f4b generation 1, Bob run 3156097a-9b51-40bd-bdb6-1ea7d4cce797, request c23fbc3c-bf83-4056-8f14-58f3afd47f88, IDs 8ebbbef1-cd2f-4ff0-bb7d-a4f676a11961 and 526d3c56-eb3d-4e5e-bcd3-a0d0ce4a6f06; parent owns final commit/CI and waived intermediate publication blockers, no commit/push/PR. v0.7 not started.
- 2026-12-20 M-06 DONE — parent independently reran full real shared Edge/HTTP/SQL, nonce `c5-46fb6d5522464516a636d83106d51a78`, artifact session `5c027357-3bb7-4166-bdc4-762e1616f3b9`; 47/47 offline, typecheck and disposable Edge passed. Parent owns single version publication.
