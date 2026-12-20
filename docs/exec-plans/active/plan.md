# Archon-Lite v0.3

**Goal:** Prove the [v0.3 flows](../../design-docs/design.md#end-to-end-flows) on the same Ubuntu service backed by real PostgreSQL, retaining standalone Windows and explicit Ubuntu disk use.

## Execution policy

Use the [mapped environments](../../../AGENTS.md#environments) on `arena/c5-mai`. All commands below start at an isolated Windows worktree root; Ubuntu steps run via strict noninteractive SSH/scp to `homeserver-dev` only. Parent alone snapshots, commits, pushes and reports CI; no PR or other GitHub writes. Implementation requires separate approval. Serialize the live checks on the fixed endpoints; competing deployments must refuse rather than displace the owner.

**Verified:** [Report](../../versions/report.md) and log below establish Edge/LAN, transfer, Node 24, disk recovery, rootless Docker and prior CI. Ubuntu caches `postgres:17-alpine` (`sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325`). Ubuntu SDK authentication remains outstanding; no credential transfer or host-login fallback.

## Test approach

Use [Linux Node 24 CI](../../../.github/workflows/ci.yml) (`npm ci`, `npm test --if-present`), disposable Windows Edge and real Ubuntu Docker/SQL, Store, Sessions and HTTP. Only substitute the external SDK client for controlled failures and explicitly select labeled Fixture for browser checks. Missing prerequisites fail; Fixture is not live SDK proof.

## Roadmap

M-03 has three serial assignments: owned database lifecycle, transactions, then independent browser proof. Reuse transfer and cleanup.

```mermaid
flowchart TD
  subgraph Local["v0.1 · Windows Sessions"]
    M01["M-01 · Run, stop and reopen"]
  end
  subgraph LAN["v0.2 · Ubuntu hosting"]
    M02["M-02 · Submit from Edge and recover on Ubuntu"]
  end
  subgraph Database["v0.3 · PostgreSQL"]
    M03["M-03 · Recover LAN Sessions from PostgreSQL"]
  end
  M01 --> M02 --> M03
```

## Milestones

### M-01 · Run, stop and reopen (complete)

**Depends on:** None.

**Owns:** `package.json`, `package-lock.json`, `.gitignore`, `README.md` (local setup and mode diagnostics), `web/`, `src/web/`, `src/sessions/`, `src/store/`, `src/agent/` including `fixture/`, `test/` (checks and synthetic inputs).

**Work:** Delivered [original scope and checks](../../versions/plan-v0.1.md#milestones): C-01–C-07 Windows loopback Sessions with durable polling, cancellation and labeled execution.

**Done when:** Create, run and return / Stop and failures (A-01–A-05) passed Windows `npm test`, `npm run test:browser` and real `npm run smoke:sdk`: ordered recovery, no dispatch on failed writes, no late result after Stop and `sdk/completed`. See log for Linux evidence.

### M-02 · Submit from Edge and recover on Ubuntu (complete)

**Depends on:** M-01.

**Owns:** `src/web/index.js`, `src/web/server.js`, `web/app.js`, `package.json`, `scripts/`, `test/`, `README.md`.

**Work:** Delivered [v0.2 scope](../../versions/plan-v0.2.md#milestones): exact LAN exception, browser UUID fallback, scoped deployment and independent Ubuntu disk observation.

**Done when:** All three v0.2 flows (A-01–A-06) passed `npm test`, `npm run typecheck`, `npm run test:browser`, `npm run test:ubuntu` and expected nonzero `npm run test:ubuntu -- --force-failure` with owned cleanup. See log for SDK limitation and CI.

### M-03 · Recover LAN Sessions from PostgreSQL

**Depends on:** M-02.

**Owns:** Union of T-01–T-03 below, in that order; new paths and CLI flags are planned.

**Work:** Deliver [C-01–C-11](../../design-docs/design.md#components-and-contracts) through the existing BrowserUI → Web → Sessions paths. Keep SQL behind Store → PostgresAdapter except for Deployment's independent observation and verification. No migration, disk mirror, pgvector or new SDK requirement.

**Done when:** All three linked flows ([A-01–A-07](../../design-docs/design.md#architecture-invariants)) pass the task commands below from Windows, including expected failures with no false acknowledgment or resource leak. Record separate parent-reported Linux CI on the published implementation SHA.

#### T-01 · Own a disposable Ubuntu database

**Depends on:** M-02.

**Owns:** `scripts/ubuntu.js`, `scripts/ubuntu-remote.js`, `test/ubuntu.js`, `README.md` (database prerequisites and lifecycle check).

**Work:** [Flow 3](../../design-docs/design.md#3-windows-edge-to-ubuntu-nonce-recovery-and-cleanup): unique staging under `~/arena/c5/`; rootless Docker 29, cached `postgres:17-alpine`, ≤1 GB, private `127.0.0.1:4502`, authenticated SQL. Own `c5-postgres-<id>`, matching volume and `c5-postgres` database independently of Web. Revalidate ownership; credentials stay on Ubuntu, never in source/output. Restart on the same volume; clean after partial startup/timeout.

**Done when:** Windows `npm ci`; `npm run test:ubuntu -- --database-only` proves authenticated SQL, limits/bind/version, nonce durability across restart, conflicts and cleanup after timeout (A-04, A-06). Fresh SSH verifies listener/container/volume/staging gone; uncertain cleanup fails.

#### T-02 · Commit each accepted task once

**Depends on:** T-01.

**Owns:** `package.json`, `package-lock.json`, `src/store/` including planned `postgres/`, `src/sessions/index.js`, `src/web/`, `scripts/ubuntu.js`, `scripts/ubuntu-remote.js`, `test/`, `README.md` (selection, readiness and integration command).

**Work:** Pin `pg@8.16.3`; verify Windows/Ubuntu `npm ci` and idempotent real schema setup. C-02–C-05/C-09–C-11: Web composes through Sessions; preserve disk `Store` and request validation. [Store boundary](../../design-docs/design.md#why-these-boundaries): explicit `STORE_BACKEND=disk|postgres`, standalone default disk; PostgreSQL requires `DATABASE_URL` and never falls back. Recover before listening; live `/health`; close on failure/shutdown. SQL enforces unique identities, session-scoped request IDs and event sequence. Serialize `change`; duplicate precedes active conflict; rollback failures; commit before acknowledgment/dispatch; Stop precedes cancellation; terminal callbacks cannot change state. Preserve interruption reason and no replay.

**Done when:** Windows `npm ci`, `npm run typecheck`, `npm test`, `npm run test:browser`, `npm run test:ubuntu -- --store-only` pass (A-01–A-04, A-07). Real Ubuntu PostgreSQL, HTTP/Sessions and AgentAdapter; controlled external SDK client only.

- Independent clients: identical requests → one run/dispatch; distinct competing task → 409; another session may reuse ID. Retry returns original; SQL rejects duplicate keys; polling shows committed ordered events; preserve 400/404/409 and labeled failures.
- Forced rollback after write: 503, no partial rows/dispatch. Outage: Web `/health`/storage 503, never disk success; invalid startup fails; restore proves recovery. Invoke captured Sessions callback after Stop; SQL remains unchanged.

#### T-03 · Prove the Ubuntu default from Windows Edge

**Depends on:** T-02.

**Owns:** `scripts/ubuntu.js`, `scripts/ubuntu-remote.js`, `test/ubuntu.js`, `test/helpers.js`, `README.md` (launch, backend choice, restart, teardown, safe diagnostics).

**Work:** [Flow 3](../../design-docs/design.md#3-windows-edge-to-ubuntu-nonce-recovery-and-cleanup): connect T-01/T-02 via C-08; retain PID/socket/snapshot checks, exact LAN and two-sided health. Ubuntu defaults to PostgreSQL; explicit disk needs no Docker. Labeled Fixture; separate SSH `docker exec … psql` and Ubuntu HTTP observers receive IDs, never nonce.

**Done when:** All three flows (A-01–A-07), from Windows with backend unset unless noted:

- `npm run deploy:ubuntu -- start/status/stop`: owned resources only; Ubuntu/Windows `http://192.168.1.55:4501/health` readiness; release both listeners; verify cleanup, competing start, mismatched stop and incomplete transfer.
- `npm run test:ubuntu`: include T-02 checks; compare fresh nonce, session/link, run/request IDs, mode/state/ordered events across Edge POST, SQL and Ubuntu HTTP. Stop second run, retain failure, interrupt active run via Web restart. Restart PostgreSQL with same volume while Web is stopped; reopen/refresh and retry same IDs: unchanged terminal history, visible interruption, no replay/duplicate. Explicit disk preserves prior flow.
- `npm run test:ubuntu -- --force-failure`: nonzero after Edge submission with both services live. Verify Edge/profile, local state, Web PID/listeners, container/volume/staging/data removed; preserve unrelated resources. Unverified cleanup fails.

## Progress log

- 2026-12-20 — Initial v0.1 plan. M-01 pending implementation and verification.
- 2026-12-20 M-01 STARTED — arena/c5-mai; baseline b7860bf01dcdb013ff3ee3d7ff8e7ee08058c7af; parent owns commits/push/PR (no PR), user authorized dependencies.
- 2026-12-20 M-01 PROGRESS — npm install/clean npm ci (0 vulnerabilities; npm warns koffi install script not covered); npm test (7/7), npm run typecheck, git diff --check, and npm run test:browser (real disposable Edge) pass. Real default npm start smoke through Edge: sdk/completed, progress “Copilot SDK is processing the task.” and “hello”, result “hello”; no fixture fallback in the final smoke. Prior fallback and execution-failure attempts were corrected (SDK empty mode needs baseDirectory; tool filters must use supported source patterns). Forced browser failure exited 1 and its finally block verified disposable resource deletion. Isolated Ubuntu 26.04/Node v24.11.1 copied checkout: npm ci and npm test (7/7) passed; no remote CI SHA/PR exists because parent owns Git publication and requested no commit/push/PR.
- BLOCKER: remote CI on an implementation SHA is unavailable to this agent; parent owns commit/push and explicitly requested no publication by this agent. Isolated Ubuntu Node 24 equivalent passed; no PR or local reviewer was requested in this arena.
- 2026-12-20 M-01 COMPLETE — prior CI blocker resolved: [report](../../versions/report.md) records GitHub Actions run `50605029984` successful on `bc561f7353f5cf3954678ba00cdd00e4169c2203`.
- 2026-12-20 PLAN UPDATED IN PLACE — M-02 planned from approved v0.2 design and environment map. Ubuntu hosting, SDK and cleanup evidence pending; designed, not enforced.
- 2026-12-20 M-02 STARTED — arena/c5-mai; baseline bc561f7353f5cf3954678ba00cdd00e4169c2203; parent owns commit/push (no PR). Windows npm ci, npm test (7/7), npm run typecheck, npm run test:browser and git diff --check passed on the baseline. Strict SSH to homeserver-dev: Ubuntu Node v24.24.0, npm 11.21.3, writable ~/arena/c5/, 4501 free; Windows OpenSSH 9.5 lacks DisableForwarding, so use supported ClearAllForwardings=yes (plus host config’s disabled forwarding).
- 2026-12-20 M-02 PROGRESS — exact LAN/UUID fallback red first (npm test failed at old loopback-only listener); green npm test (7/7), npm run typecheck, npm run test:browser (also forced absence of randomUUID), git diff --check. `npm run test:ubuntu` passed normal: Ubuntu Node 24 locked install and bundled Linux SDK runtime, Windows/Ubuntu health, Edge plain HTTP nonce `c5-7b1da687d2324a649f7bc6ff3371a4ad`, session `88865fb6-e5d8-40aa-8fea-5b22853c01d6`, run `7e7aeaee-cb47-486f-a928-4c05059426cd`, independent SSH disk/backend equality, ordered fixture events, Stop/late state, restart/history, fixture failure, competing start, mismatched stop and incomplete transfer. SDK attempt separately: mode sdk, state failed, `Copilot SDK unavailable: usable credentials were not found.`; no system `copilot` binary, but the locked npm Linux runtime exists and started; real `sdk/completed` remains unproven, no credential transfer/login fallback. Forced `npm run test:ubuntu -- --force-failure` exited 1 as expected after Edge submission; finally closed Edge and removed profile, process, listener and unique disk/staging; independent SSH afterward showed empty `~/arena/c5/` and no listener. Manual CLI `npm run deploy:ubuntu -- start`, `status`, `stop` passed (PID 178689, exit and listener false); scoped manual cleanup independently showed empty staging and no listener. Simplification: runtime unknown ID (GPT family, explicitly selected gpt-5.3-codex), two proven no-op reductions applied (redundant LAN guard and unused import); checks rerun afterward. No PR/review publication or local commit/push by this agent; parent owns publication.
- DECISION: Windows OpenSSH 9.5 does not recognize DisableForwarding; use ClearAllForwardings=yes plus strict BatchMode, StrictHostKeyChecking and no password prompts, with the host’s forwarding disabled.
- BLOCKER: implementation-SHA Linux CI and publication remain parent-owned; no commit/push by this agent and no M-02 CI SHA available here. Parent handles publication; no PR in this arena.
- 2026-12-20 M-02 COMPLETE — CI blocker resolved. Read-only Actions lookup confirmed [run 50607731653](https://github.com/dunalduck0/archon-lite/actions/runs/50607731653) completed successfully on `arena/c5-mai` at `f482ff06726593255e7612de4d4a4cd98f5203f8`, matching the saved report.
- 2026-12-20 PLAN UPDATED IN PLACE — M-03 planned from approved v0.3 design. Database lifecycle, transactional integration and LAN proof pending; designed, not enforced.
- 2026-12-20 T-01 STARTED — arena/c5-mai; baseline f482ff06726593255e7612de4d4a4cd98f5203f8; parent explicitly approved and owns commit/push (no PR); unchanged baseline npm test (7/7), npm run typecheck and git diff --check passed on Windows.
- 2026-12-20 T-01 PROGRESS — standalone Ubuntu real Docker 29.1.3 / cached postgres:17-alpine SHA-256 84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325; authenticated SQL (including wrong-password rejection), nonce durability across same-volume restart, competing allocation/mismatch, timeout after allocation and exact container/volume/private listener/staging cleanup passed. `npm run test:ubuntu -- --database-only` passed (nonce c5-7386b8cd1c7f4330b9121c4e95478d23); forced variant exited 1 as expected after nonce c5-c6f2f233447f4cd4b96cd6544aa8e7eb, with fresh SSH verification of cleanup for c5-902b0772eebb4b759ba69c4202e7f231. Windows `npm test` (7/7), `npm run typecheck`, `git diff --check` passed. Preserved default disk command passed separately; Ubuntu SDK still reports usable credentials unavailable, and no credentials were transferred. No commit/push/PR by this agent; parent owns publication and implementation-SHA CI.
- DECISION: Docker CLI does not support `--env-file -` or `/dev/stdin` on this host; use an owner-only Ubuntu env file outside source and pass SQL credentials over private stdin, never process args/logs. Official PostgreSQL initialization leaves localhost TCP trust rules, so prepend owned SCRAM rules to the database configuration before readiness; validate those rules and wrong-password rejection.
- BLOCKER: simplification review blocked — the simplifier returned “No worthwhile simplification found” but the runtime did not expose its actual model ID/family; explicit selection of gpt-5.3-codex is not runtime identity evidence. No independent review or T-01 DONE claimed; parent owns publication/CI.
- 2026-12-20 T-01 PROGRESS — Windows `npm ci` passed (0 vulnerabilities; npm warns koffi install script not covered); reran `npm test` (7/7) and `npm run typecheck` green. Final preserved default `npm run test:ubuntu` passed (nonce c5-af026ebe9c06436dae04c3160197dfda); independent SSH confirmed empty `~/arena/c5/` and no 4502 listener. No package/src edits.
- 2026-12-20 PLANNER RESOLVED — parent proxy explicitly waives optional reviewer/simplifier identity and remote CI is published once per version, not per internal task. T-01 functional evidence is verified from the agent: real PostgreSQL lifecycle, SQL restart durability, conflicts and cleanup. T-01 prerequisite accepted for T-02; parent owns final version CI.
- 2026-12-20 T-01 DONE — gate: pass for assigned database lifecycle; commands: npm test, npm run typecheck, npm run test:ubuntu -- --database-only (and forced failure); notes: parent proxy waiver of optional reviewer and parent-owned version publication.
- 2026-12-20 T-02 STARTED — arena/c5-mai; pre-change HEAD f482ff06726593255e7612de4d4a4cd98f5203f8 (T-01 working tree already present); parent explicitly approves, owns commit/push/CI, no PR; optional reviewer/simplifier identity waiver applies. Unchanged Windows npm ci, npm test (7/7), npm run typecheck, npm run test:browser and git diff --check passed.
- 2026-12-20 T-02 PROGRESS — pinned pg 8.16.3; real Ubuntu PostgreSQL 17 via T-01 lifecycle and locked Ubuntu npm ci passed `npm run test:ubuntu -- --store-only`: independent Store connections/Sessions and actual AgentAdapter controlled external SDK, identical request/one dispatch, distinct 409, cross-session reuse, SQL unique keys and sequences, rollback AFTER INSERT/no partial rows/no dispatch, live HTTP 503/outage restoration, Stop/late callbacks and restart/no replay. Windows `npm install`, clean `npm ci`, `npm test` (9/9), `npm run typecheck`, `npm run test:browser`, `git diff --check` passed; preserved `npm run test:ubuntu` passed (disk/Edge/cleanup; SDK auth remains unavailable). Optional reviewer/simplifier skipped under explicit parent waiver; no commit/push/PR by this agent. Parent owns version snapshot/report and implementation-SHA CI publication.
- BLOCKER: T-02 implementation-SHA Linux CI/publication is parent-owned and unavailable to this agent; no local commit/push permitted. Real Ubuntu PostgreSQL verification passed separately.
- 2026-12-20 PLANNER RESOLVED — parent owns single version publication/CI and waives optional reviewer identity; T-02 functional verification passed.
- 2026-12-20 T-02 DONE — gate: pass for transactional Store; commands: npm test (9/9), npm run typecheck, npm run test:browser, npm run test:ubuntu -- --store-only; notes: real PostgreSQL concurrency, rollback, outage and late Stop evidence; parent owns version publication.
- 2026-12-20 T-03 STARTED — arena/c5-mai; baseline f482ff06726593255e7612de4d4a4cd98f5203f8 (T-01/T-02 working tree present); parent explicitly approves, waives optional reviewers and owns commit/push/CI (no PR). Baseline Windows npm ci, npm test (9/9), npm run typecheck and git diff --check passed.
- 2026-12-20 T-03 PROGRESS — PostgreSQL now defaults for Ubuntu deploy/test; explicit disk retains no-Docker flow. Independent `docker exec … psql` session SQL (observer receives only the session ID) and separate Ubuntu HTTP are compared to Edge POST/IDs, ordered state/events, Stop, fixture failure, Web interruption/reopen, same-volume PostgreSQL restart while Web is stopped and terminal same-ID retries without duplicate. Default `npm run test:ubuntu` passed: CLI `npm run deploy:ubuntu -- start/status/stop` ID c5-a505a26e4b224c8ea9279831f4c02456 (owned DB+Web, volume retained at stop then disposed); store checks passed; Edge nonce c5-d4e554dd80954e08a5cba1a1154f5739, session 4c950e05-33e6-4086-a36b-1b67949753d2, run f57de937-f4d0-420a-87c3-03057a04b65b. `npm run test:ubuntu -- --force-failure` exited 1 as intended after Edge nonce c5-0a12bbdcf494445ba1763d83bae37efd with Web+DB live; fresh SSH verified container=false, volume=false, listener=false, staging=false and Windows LAN listener false. `STORE_BACKEND=disk npm run test:ubuntu` passed (nonce c5-a2e9ca5a13d54825a07f607af195f7c1); separate SDK attempt in disk flow: mode sdk, state failed, `Copilot SDK unavailable: usable credentials were not found.`; no credential transfer. Final Windows npm ci (0 vulnerabilities), npm test (9/9), npm run typecheck, npm run test:browser, git diff --check and offline `npm run test:ubuntu -- --selection-check` passed. Independent final Ubuntu SSH: staging=0, Web listener=0, PostgreSQL listener=0. Optional reviewers skipped under explicit parent waiver; no local commit/push/PR.
- BLOCKER: implementation-SHA Linux CI/publication is parent-owned and unavailable to this agent; no local commit/push permitted. Functional Windows and real Ubuntu PostgreSQL verification passed; parent owns version publication/CI as resolved for prior internal tasks.
- 2026-12-20 PLANNER RESOLVED — parent owns single version publication/CI and waives optional reviewer identity; T-03 functional verification passed.
- 2026-12-20 T-03 DONE — gate: pass for integrated PostgreSQL Edge flow; commands: npm test (9/9), npm run typecheck, npm run test:browser, npm run test:ubuntu and forced failure; notes: parent independently reran default PostgreSQL integration, nonce c5-fc520bf788a64c40b4a3e7cf44a8cfe6.
- 2026-12-20 M-03 DONE — gate: pass; verified: T-01, T-02, T-03; commands: npm test, npm run typecheck, npm run test:browser, npm run test:ubuntu; notes: parent owns commit/push/CI.
