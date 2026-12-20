# Archon-Lite v0.4

**Goal:** Prove [shared identity and turns](../../design-docs/design.md#end-to-end-flows) without losing explicit standalone.

## Execution policy

Run serially from isolated Windows `arena/c5-mai` root (`npm ci`), using [mapped environments](../../../AGENTS.md#environments). Parent alone snapshots, reports, commits and pushes; no PR or other GitHub writes. Live OAuth/HTTPS and Ubuntu SDK authentication remain outstanding.

## Test approach

Offline Node mode/import and disk HTTP; real Ubuntu PostgreSQL/Express concurrency and failures; disposable Playwright Edge locally and over LAN. Substitute only GitHubOAuth and external SDK clients; explicitly select labeled Fixture for browser runs. [CI](../../../.github/workflows/ci.yml) runs `npm ci`, `npm test --if-present`.

## Roadmap

Completed scope and gates: [M-01](../../versions/plan-v0.1.md#milestones), [M-02](../../versions/plan-v0.2.md#milestones), [M-03 and T-01–T-03](../../versions/plan-v0.3.md#milestones).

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
  subgraph Shared["v0.4"]
    M04["M-04 · Share Sessions"]
  end
  M01 --> M02 --> M03 --> M04
```

## Milestones

### M-04 · Share Sessions

**Depends on:** M-03.

**Owns:** T-04 through T-06; each owns `test/`, `README.md` and `package.json` for fixtures/setup/syntax, serially.

**Work:** Integrate [C-01–C-13](../../design-docs/design.md#components-and-contracts); do not dispatch shared work before author isolation.

**Done when:** Flows 1–3 (A-01–A-09) pass commands below, including denial/cleanup. Parent records published-SHA CI.

#### T-04 · Admit browsers

**Depends on:** M-03.

**Owns:** `src/identity/`, `src/{web,sessions,store}/`, `web/`, `scripts/`.

**Work:** C-01–C-04/C-08–C-13: shared default requires PostgreSQL; explicitly select standalone in legacy harnesses. Web → real Identity → Store and injectable GitHubOAuth. Sign-in/out, actor/roster, protected page/API/poll, shared mutations guarded until T-05.

**Done when:** `npm test`, `npm run typecheck`, `npm run test:browser` preserve disk and reject shared disk/auto/implicit test login. `npm run test:ubuntu -- --store-only` proves opaque cookie hashes, stable ID after rename, browser-only logout, 401/403 denials, failed OAuth/PKCE/state replay, origin rejection and racing roster cap (A-04/A-05/A-07/A-08).

#### T-05 · Execute as submitter

**Depends on:** T-04.

**Owns:** `src/`, `web/`.

**Work:** C-01–C-07/C-09/C-12: creator turn, claims, immutable Identity author, author-only controls through serialized Store change, FIFO and UI rights. Resolve credentials through Identity; distinct shared per-author SDK clients/cache, `useLoggedInUser: false`, SDK default. Legacy shared runs stay unattributed/uncontrollable.

**Done when:** Repeat T-04 checks (A-01–A-03/A-07–A-09). Independent connections prove nonholder submission/non-author controls 403; identical retry once even after claim; changed actor/content 409; rollback/outage 503 without dispatch. Stop commits before cancellation; stale callbacks inert across same-ID Resume behind queued work; queued/active repeats never redispatch; completed 409. Restart interrupts active, preserves stopped, drains queued once. Lost admission/credentials fail safely; rotating Alice retires only her client; Bob continues; no host/global fallback.

#### T-06 · Correlate shared Edge history

**Depends on:** T-05.

**Owns:** `scripts/`.

**Work:** C-01/C-02/C-08/C-11: [Flow 3](../../design-docs/design.md#3-windows-edge-to-ubuntu-nonce-recovery-and-cleanup) deploy/observers; authenticate independent Ubuntu HTTP; explicit test OAuth/Fixture; no credential transfer. Reuse staging/conflict/cleanup.

**Done when:** `npm run test:ubuntu` defaults shared/PostgreSQL (A-01–A-09): both health probes; separate Edge profiles show denials, claim, queue, author controls, sign-out during execution and new-tab reopen. Match nonce/identities/turn/IDs/history across Edge POST, session-ID-only SSH SQL and Ubuntu HTTP across Web then same-volume DB restart. `npm run test:ubuntu -- --force-failure` exits nonzero after submission; `--database-only` retains timeout proof. Verify owned profiles/PIDs/listeners/container/volume/staging gone even after timeout; uncertain cleanup fails.

## Progress log

- 2026-12-20 — [Append-only v0.1–v0.3 history](../../versions/plan-v0.3.md#progress-log) remains preserved in its immutable snapshot; M-01–M-03 and T-01–T-03 complete. The latest v0.3 remote CI was run `50614481885` at `1edf9c9752838b868beccea91a70b1f3984cfa91`, successful.
- 2026-12-20 PLAN UPDATED IN PLACE — approved v0.4 design; M-04 designed, not enforced.
- 2026-12-20 T-04 STARTED — arena/c5-mai; pre-change HEAD 1edf9c9752838b868beccea91a70b1f3984cfa91; parent explicitly approves, owns commit/push/CI, no PR; optional reviewer waiver explicit. Unchanged Windows npm test (9/9), npm run typecheck, npm run test:browser and git diff --check passed. M-03 DONE is confirmed in this plan.
- 2026-12-20 T-04 PROGRESS — npm test (12/12), npm run typecheck, npm run test:browser (disposable Edge), npm run test:ubuntu -- --selection-check and git diff --check passed. `npm run test:ubuntu -- --store-only` passed on real Ubuntu PostgreSQL 17: opaque cookie hash/SQL, stable account rename, browser-only logout, 401/403 and revoked polling without data, failed OAuth exchange, invalid PKCE, invalid/expired/replayed state, origin rejection, competing roster cap and direct SQL cap. Shared run/turn mutations return clear 409 until T-05. No dependency/version changes; no commit/push/PR by this agent. Parent owns single version publication/CI, as resolved for prior internal tasks; optional reviewer waived.
- 2026-12-20 T-04 DONE — gate: pass for assigned admission; commands: npm test, npm run typecheck, npm run test:browser, npm run test:ubuntu -- --store-only, npm run test:ubuntu -- --selection-check, git diff --check; notes: baseline 1edf9c9752838b868beccea91a70b1f3984cfa91; parent owns implementation-SHA CI/publication; optional reviewer waiver applies.
- 2026-12-20 T-05 STARTED — arena/c5-mai; pre-change HEAD 1edf9c9752838b868beccea91a70b1f3984cfa91 (T-04 working tree present); parent explicitly approves, waives optional reviewer and owns commit/push/CI, no PR. Unchanged Windows npm test (12/12), npm run typecheck and git diff --check passed. T-04 DONE confirmed in this plan.
- 2026-12-20 T-05 PROGRESS — failing-first shared tests exposed missing turn holder and per-author SDK clients. Implemented durable creator/claim, FIFO, immutable authors, author-only Stop/Resume, stale generation guards and recovery, per-author SDK credential/cache rotation without global/host fallback, and protected UI actor/roster/turn/queue/controls. Real Ubuntu PostgreSQL store suite passed independent connections, SQL author/generation/turn, queued concurrency, rollback/no dispatch, shared HTTP 503/no dispatch and recovery; `npm test` (15/15), `npm run typecheck`, `npm run test:browser` (standalone and two-profile shared Edge), `npm run test:ubuntu -- --store-only`, `npm run test:ubuntu -- --selection-check`, and `git diff --check` passed. A test-only SQL reconnection error was corrected by creating a fresh pg client; the real store suite then passed. Optional reviewer waived by parent; no commit/push/PR or version changes by this agent. Parent owns publication/CI.
- BLOCKER: implementation-SHA Linux CI/publication is parent-owned and unavailable to this agent; no local commit/push permitted. Functional Windows and real Ubuntu PostgreSQL checks passed; parent owns version publication/CI as resolved for prior internal tasks.
- 2026-12-20 PLANNER RESOLVED — parent owns single version publication/CI; T-05 functional evidence passes, optional review waived.
- 2026-12-20 T-05 DONE — gate: pass; commands: npm test (15/15), npm run typecheck, npm run test:browser, npm run test:ubuntu -- --store-only; notes: author/turn/queue/recovery and per-author SDK isolation; parent owns version publication.
- 2026-12-20 T-06 STARTED — arena/c5-mai; pre-change HEAD 1edf9c9752838b868beccea91a70b1f3984cfa91 (T-04/T-05 working tree present); parent explicitly approves, waives optional reviews, owns commit/push/CI and no PR. Baseline Windows npm ci, npm test (15/15), npm run typecheck, npm run test:browser and git diff --check passed. T-05 DONE confirmed.
- 2026-12-20 T-06 PROGRESS — failing-first offline SQL selection exposed missing turnHolder; implemented independent SQL author/turn/queue/generation, separate Ubuntu HTTP Bob OAuth sign-in/logout (session ID only, no Edge cookie/nonce passed to observer), and explicit synthetic Alice/Bob/Fixture for the default shared PostgreSQL harness. Fixed remote startup’s shadowed process-identity function and closed/unreferenced child descriptors before readiness; cleaned only verified orphan PIDs from failed attempts. Default `npm run test:ubuntu` passed: nonce c5-0b41ae39f8884fef8e920a20dd8541a2, session a692ddc1-a1a6-48de-8ff0-45842a7a9257, run 32ae2362-d5b6-428e-9de0-fe73a78991cf; independent Edge POST/Ubuntu HTTP/SSH SQL agreed on nonce, authors, turn, request/run IDs and ordered history across Web then same-volume PostgreSQL restart with Web stopped. Three real disposable Edge profiles covered anonymous 401, Alice/Bob sign-in, shared history, Alice initial turn, Bob claim and FIFO, forbidden Stop/Resume, author attribution and UI controls, Alice sign-out during active work, anonymous new tab then Alice reopen without replay, retries and conflicts. `npm run test:ubuntu -- --force-failure` exited 1 as intended after nonce c5-f9c91eb444d048faa619d3acba9a00e3 with shared Web+DB live; independent cleanup verified owned Web/DB listeners, process, container, volume, staging and three profiles absent. `npm run test:ubuntu -- --database-only` passed timeout allocation/cleanup proof; `npm run test:ubuntu -- --store-only` passed real T-04/T-05 PostgreSQL tests; `npm run test:ubuntu -- --selection-check` passed. Explicit `IDENTITY_MODE=standalone STORE_BACKEND=disk npm run test:ubuntu` passed nonce c5-ad39059171934cd7aca7be508a0fcacc; separate SDK attempt reported usable credentials unavailable, no credential transfer. Windows npm ci, npm test (15/15), npm run typecheck, npm run test:browser and git diff --check passed. Live GitHub OAuth/operator setup/HTTPS and Ubuntu real SDK authentication remain outstanding; explicit stand-ins only. Optional reviews waived; parent owns report/snapshot/commit/CI and no PR.
- BLOCKER: T-06 implementation-SHA Linux CI/publication is parent-owned and unavailable to this agent; no commit/push permitted. Functional Windows and real Ubuntu PostgreSQL verification passed.
- 2026-12-20 PLANNER RESOLVED — parent owns version publication/CI; T-06 functional evidence passes, optional review waived.
- 2026-12-20 T-06 DONE — gate: pass; commands: npm test (15/15), npm run typecheck, npm run test:browser, npm run test:ubuntu and forced failure; notes: parent independently reran shared default nonce c5-1a83e65f592c4a088cef47d5b9bd3a70.
- 2026-12-20 M-04 DONE — gate: pass; verified: T-04, T-05, T-06; commands: npm test, npm run typecheck, npm run test:browser, npm run test:ubuntu; notes: parent owns commit/push/CI.
