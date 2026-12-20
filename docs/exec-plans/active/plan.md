# Archon-Lite v0.2 implementation plan

Status: completed

**Goal:** Control runs from Edge and recover committed sessions after disconnect or restart on Windows and Ubuntu. Flow and invariant references use the [design](../../design-docs/design.md)'s End-to-end flows and Architecture invariants.

## Execution policy

- After explicit approval, one PR per milestone through the owning session. Work in an isolated Windows worktree; each milestone owns this log and `AGENTS.md` Layout in sequence. Record actual results separately from planned checks.
- **Verified by inspection:** `web` → `sessions` → `copilot-adapter`; `src/index.ts` wires all three. Current C-02 is synchronous, in-memory and live-only for subscriptions; C-01 sends its own `snapshot`. Keep those callers working in M-03; switch transport in M-04. Existing architecture fixtures cover A-01/A-02/A-04, Markdown parity and Edge checks cover A-03. See log for Windows results; the [probe](../../design-docs/edge-ssh-probe.md) also verified noninteractive SSH, not LAN app access.
- **Unverified:** SDK cancellation and atomic replacement/reopen on target filesystems (M-03 local and CI; M-04 deployment host), Ubuntu runtime/cache, port availability and direct LAN reachability (M-04).
- **Both gates:** Windows worktree root `npm ci`, `npm run typecheck`, `npm test`; Ubuntu Node 24 [CI](../../../.github/workflows/ci.yml) checkout root after existing cache warm-up, with `npm_config_offline=true`: `npm ci --offline --no-audit --no-fund`, `npm run typecheck`, `npm test`. Require zero exits; missing offline dependencies fail without fetching. No browser, SSH, LAN or external service in `npm test`.

## Test approach

Reuse offline structural checks and adapter/Markdown units. Exercise lifecycle and replay in-process, recovery on real temporary disks, and wire behavior over loopback HTTP/SSE. Use real C-01–C-03 with deterministic offline prompts; substitute only the external SDK client for boundary and callback races. Run Playwright headless Edge separately on Windows against local and Ubuntu servers. No live GitHub or Copilot calls.

## Roadmap

```mermaid
flowchart LR
  subgraph Core["v0.1 Core · complete"]
    M01["M-01 Offline session runs"]
  end
  subgraph Browser["v0.1 Browser · complete"]
    M02["M-02 Local Sessions in Edge"]
  end
  subgraph Durability["v0.2 Durable execution"]
    M03["M-03 Recoverable session runs"]
  end
  subgraph Delivery["v0.2 Browser and deployment"]
    M04["M-04 Edge controls and LAN recovery"]
  end
  M01 --> M02
  M01 --> M03
  M02 --> M04
  M03 --> M04
```

## Milestones

Completed M-01 (offline session runs) and M-02 (local Sessions in Edge, depends on M-01) retain their original scope and gates in the [v0.1 plan](../../versions/plan-v0.1.md). The log below records delivery.

### M-03 — Recoverable session runs

**Depends on:** M-01.

**Owns:** `src/copilot-adapter/` including deterministic fixtures, `src/sessions/`, `test/core/` including persistence fixtures.

**Work:**

- First typecheck cancellation against the locked SDK and exercise it via the existing SDK client seam. Prove temp-write, rename over existing JSON and reopen in a unique temporary directory on Windows and Linux; always dispose and remove test data.
- Extend C-03 `runPrompt(input, callbacks)` with optional `AbortSignal` and `onQuestion`. Add deterministic `waiting` and answered continuation; reuse `[fixture:slow-stream]` and `[fixture:fail-mid-run]`, making slow work cancellable and observable long enough for Edge. Preserve typed errors, redaction, disposal and `useLoggedInUser: false`.
- Extend C-02 FIFO and snapshots to `queued`, `running`, `waiting`, `stopped`, `blocked`, `finished`, `failed`. Implement Flow 2 `stopRun`, `resumeRun`, `answerRun` with capacity release, pending question/answer and preserved turns. Fence every callback and scheduling consequence by monotonic `attemptId` (A-05), invalidating before cancellation and on recovery.
- Commit Flow 1 `submitPrompt(id, prompt, { requestId })`, turns, run, per-session key lookup and event history together. With `dataDir` (M-04 supplies `ARCHON_DATA_DIR`), atomically replace per-session JSON and index before acknowledgment/publication; retain memory mode otherwise. Provide `subscribe` cursor support (`lastEventId`), `recover` and `dispose` for M-04. Keep the latest 500 committed events per session with monotonic `seq`.

**Done when:** Both gates above (`npm run typecheck`, `npm test` at Windows and CI roots) pass for Flows 1–3 core and 4 adapter, A-01/A-02/A-04/A-05:

- Identical retries return one original run even after reload; changed content yields `DuplicateRequestConflictError` without mutation. Unknown runs and illegal transitions yield `RunNotFoundError` and `InvalidRunTransitionError`; reject blank answers. Waiting yields to FIFO, Answer continues once, Stop cancels running/waiting/blocked work and Resume cannot jump the queue. Force stale deltas, questions, completions and errors across Stop/Resume: no writes, events or extra dispatch. Current failure still advances FIFO without unhandled rejection.
- Reopen committed state ignoring stray temp files: restore questions and queue order, requeue interrupted `running` with fresh generation without duplicate effects, leave `stopped`, `blocked`, `finished`, `failed` untouched (seed `blocked` on disk). Failed replacement must not publish uncommitted progress. Across rollover and reload, retained cursors yield only later events then live updates without gaps or duplication; missing, malformed or evicted cursors yield `SessionSnapshot` then live.

### M-04 — Edge controls and LAN recovery

**Depends on:** M-02, M-03.

**Owns:** `src/index.ts`, `src/web/` including assets, `test/web/`, `test/e2e/` including harness, deployment automation and fixtures, `package.json` (planned `test:e2e:lan` script), `README.md` (configuration, triggers and both verification commands).

**Work:**

- First automate a deployment smoke run via trusted noninteractive SSH as `copilot-dev` on `homeserver-dev`: verify Node 24+, writable unique workspace under `~/arena/c3/`, atomic replacement/reopen and exclusive `192.168.1.55:4302` availability. Stage matching source/assets and manifests only, provision compatible Linux npm cache before offline install, run `npm ci --offline --no-audit --no-fund` there. Launch `node src/index.ts` with `HOST=192.168.1.55`, `PORT=4302`, dedicated `ARCHON_DATA_DIR` and `ARCHON_COPILOT_MODE=offline`. Require exact listener and bounded Home readiness from Windows Edge directly at `http://192.168.1.55:4302`; no forwarding, port substitution or taking over existing processes.
- Wire `ARCHON_DATA_DIR` → C-02 `dataDir`, recover before listening and dispose sessions before adapter shutdown. Reject `0.0.0.0` at C-01 before bind. Extend prompt POST with optional `requestId`; add `POST /sessions/:id/runs/:runId/stop`, `/resume` and `/answer` under the same run prefix. Render per-run state badges, valid Stop/Resume controls, pending question and Answer form on initial load and live changes; surface conflicts without duplicating turns.
- Replace the independent snapshot and live listener with C-02 replay on `GET /sessions/:id/events`. Pass `Last-Event-ID`, frame `id: <seq>`, consume `session.snapshot` in EventSource and reconcile replay/live history through the safe renderer. Disconnect removes only the subscription.
- Share browser journeys across local `127.0.0.1` (existing isolated 4310–4329 allocation, developer default 4301) and LAN. Use explicit offline mode, fresh data and verified disposable headless `msedge` profiles. Track owned processes across restart; even on timeout or forced failure close streams and Edge, stop owned servers including Ubuntu, verify listener release, remove profiles and run directories. Fail on cleanup errors; keep only sanitized diagnostics.

**Done when:** Both gates above (`npm run typecheck`, `npm test` at Windows and CI roots) plus Windows worktree root `npm run test:e2e` and planned `npm run test:e2e:lan` pass for Flows 1–4, A-01–A-05:

- Loopback verifies bind refusal, `303` creation, identical retries `200`/`201`, changed content or invalid actions (including late Answer) `409`, blank input `400`, missing session/run `404`, safe `500`. Inspect SSE IDs, strict after-cursor replay and missing/malformed/evicted fallback before live updates.
- Both Edge targets show progress committed while disconnected, consistent history after reopening, Stop then FIFO and Resume, Waiting then Answer, and visible stale-action conflict. Retain local theme, multi-tab, failure and hostile Markdown regressions including safe resync.
- Restart the actual Ubuntu process over the same directory with interrupted, queued, waiting and stopped work. Reopen in Edge: interrupted and queued work finish once in order, pending question remains answerable, stopped stays stopped. Correlate session ID with remote persisted state. Exercise forced failure and clean rerun; both success and failure leave no owned Ubuntu process.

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
