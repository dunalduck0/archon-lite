# Archon-Lite v0.2 design

## Scope and assumptions

An engineer runs the single Node.js 24+ TypeScript Archon-Lite server either locally on Windows (`127.0.0.1:4301`) or on the Ubuntu server (`homeserver-dev`, binding exclusively to `192.168.1.55` on a dedicated port in `4300–4399`, default `4302`, never `0.0.0.0`), and opens **Sessions** in Microsoft Edge (directly over the LAN to `http://192.168.1.55:4302` for Ubuntu verification, since SSH port forwarding is disabled on `homeserver-dev`). The engineer creates a session, submits prompts (with optional idempotency keys), watches safe Markdown stream live over Server-Sent Events (SSE), answers agent questions when a run enters `waiting`, and stops or resumes runs from the UI. Closing Edge does not interrupt execution: reconnecting replays missed SSE events via `Last-Event-ID` or syncs from a full snapshot. When `ARCHON_DATA_DIR` is configured, committed sessions, turns, runs, pending questions, and event logs persist atomically on disk and recover cleanly across server restarts without restarting stopped runs.

### Decisions

- **Incremental v0.2 slice toward v1.0 targets:** Evolve v0.1 in place toward the read-only v1.0 targets ([v1.0 design](../target/design-v1.0.md), [v1.0 UI](../target/ui-v1.0.md)) by adding Ubuntu LAN deployment, disk-backed persistence, and the durable run lifecycle (`docs/target/design-v1.0.md` §3 and INV-4). Deferred to later versions: PostgreSQL, GitHub OAuth, multi-user admission, and turn ownership (v0.3); shared memory, redaction, and agent tools (v0.4); dev container isolation (v0.5); PR lifecycle, artifact file trees, and HTTPS (v0.6/v1.0).
- **Single TypeScript / Node.js 24+ application server:** Keep `web`, `sessions`, and `copilot-adapter` in one process with explicit contracts (`C-01`..`C-03`) and strict one-way dependencies. Server-rendered HTML with lightweight static CSS/JS, real `<a href="/sessions/:id">` links, collapsible sidebar, no-FOUC System/Light/Dark theme switcher synced across tabs, optional blank-title default, and safe Markdown rendering carry forward from v0.1.
- **Ubuntu LAN deployment and local loopback:** On Ubuntu (`homeserver-dev`, user `copilot-dev`, `~/arena/c3/`), bind exclusively to `192.168.1.55` on a dedicated port in `4300–4399` (default `4302`; never `0.0.0.0`). Local Windows loopback (`127.0.0.1:4301`) continues to work for local development and tests.
- **Disk-backed persistence behind `C-02`:** When `ARCHON_DATA_DIR` is set, `src/sessions/` persists sessions, turns, runs, pending questions, and per-session monotonic event logs as atomic write-temp-then-rename JSON files (per session plus an index). When `ARCHON_DATA_DIR` is omitted, in-memory mode remains available for fast unit tests. No database yet (PostgreSQL comes in v0.3).
- **Durable run states and FIFO queue:** Run states are `queued`, `running`, `waiting` (needs user answer), `stopped`, `blocked`, `finished`, and `failed`. New prompts in a busy session queue in FIFO order per session.
- **Idempotent prompt submission:** `POST /sessions/:id/prompts` accepts an optional `requestId`. Repeating the same `requestId` with identical prompt content returns the original run (`200`/`201`, no duplicate). Reusing `requestId` with different prompt content returns `409 Conflict` (`DuplicateRequestConflictError`).
- **Disconnect durability and SSE replay:** Closing Edge does not stop execution. Every committed session event carries a monotonic per-session sequence ID (`id: <seq>`). Reconnecting to `GET /sessions/:id/events` with `Last-Event-ID` replays committed events after that cursor, or falls back to a full session snapshot if the cursor is unavailable.
- **Stop and Resume:** `POST /sessions/:id/runs/:runId/stop` and `POST /sessions/:id/runs/:runId/resume` (with UI buttons) control runs. Stop is valid for `running`, `waiting`, or `blocked` runs; it immediately prevents late callbacks from committing progress, cancels active execution or waits, and starts the next queued task in FIFO order. Stopped runs stay stopped across restarts. Resume is valid for `stopped` runs; it queues or starts the run when the session is free without interrupting other queued tasks.
- **Waiting and Answer:** The deterministic offline stand-in supports a `waiting` prompt trigger that emits a pending question and releases execution capacity. The user submits an answer via `POST /sessions/:id/runs/:runId/answer` (and a UI answer form) to resume execution, unless the run was stopped.
- **Restart recovery and stale-callback fence:** On startup with `ARCHON_DATA_DIR`, `sessions` reloads committed state, restores queued tasks and unanswered `waiting` questions, recovers previously `running` runs cleanly, and never restarts `stopped` runs. Late or stale callbacks from stopped or superseded executions are ignored (`A-05`).
- **Explicit SDK boundary and offline stand-in:** `copilot-adapter` wraps `@github/copilot-sdk` with `useLoggedInUser: false` and explicit token/client lifecycle, and provides a deterministic offline stand-in for automated tests and local/Ubuntu verification without live Copilot calls.
- **Browser verification approach:** Verify UI behavior on Windows using Playwright with headless Microsoft Edge (`msedge.exe`) and a fresh disposable user-data directory against both Windows loopback (`127.0.0.1:4301`) and Ubuntu LAN (`http://192.168.1.55:4302`). Evidence: [edge-ssh-probe.md](edge-ssh-probe.md) **demonstrated** launching headless Edge with a disposable profile via Playwright on Windows and noninteractive Ubuntu SSH checks; direct LAN Edge-to-Ubuntu Archon-Lite verification, disk persistence, and restart recovery are **still assumed** until verified in v0.2.
- **Execution generation fence and restart recovery policy:** Assign each run execution attempt a monotonic generation token (`attemptId`). On Stop or restart, increment/invalidate the active token so late deltas, completions, or errors from prior attempts are dropped. On startup, transition previously `running` runs back to `queued` and dispatch them in FIFO order so interrupted runs recover cleanly without duplicate side effects.
- **Bounded on-disk event log with snapshot fallback:** Persist the most recent 500 committed events per session with monotonic sequence IDs (`seq`). If `Last-Event-ID` is missing, malformed, or older than the retained window, emit a `session.snapshot` SSE event carrying the current `SessionSnapshot` before streaming subsequent live events.
- **Typed invalid-transition errors:** Return `409 Conflict` (`InvalidRunTransitionError`) when calling `stop` outside `running`/`waiting`/`blocked`, `resume` outside `stopped`, or `answer` outside `waiting`; return `400 Bad Request` for blank answers and `404 Not Found` (`RunNotFoundError`) for unknown run IDs.
- **Cooperative cancellation on `C-03`:** Pass an optional `AbortSignal` and `onQuestion` callback in `copilot-adapter.runPrompt(...)` so `sessions` can abort in-flight work immediately on Stop and handle the deterministic `waiting` trigger cleanly behind `C-03`.

### Assumptions and boundaries

- **Trust boundary:** Single trusted operator on local loopback (`127.0.0.1:4301`) or private LAN (`192.168.1.55:4302`) in v0.2; no authentication or multi-user admission yet (v0.3). Binding `0.0.0.0` is prohibited. Assistant output and Markdown remain untrusted for browser execution (never rendered as raw HTML or executable script).
- **Durability:** When `ARCHON_DATA_DIR` is configured, committed session state, queues, pending questions, and recent events survive clean shutdowns and server restarts via atomic file replacement. In-memory mode (no `ARCHON_DATA_DIR`) is non-durable by design for unit tests. Single-host restart recovery is provided, not high availability.
- **Network isolation in tests:** Automated unit, integration, and Playwright E2E tests run completely offline using the deterministic stand-in adapter and never call external GitHub or Copilot endpoints.

## Component dependency diagram

```mermaid
flowchart TD
  web --> sessions
  sessions --> copilot-adapter
```

## Components and contracts

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | web | `src/web/` | Process entrypoint (`src/index.ts`) | Starts/stops HTTP server (`createWebServer({ sessions, host, port })`). Rejects `0.0.0.0` bind addresses. Routes: `GET /` (Home page), `POST /sessions` (create session & redirect), `GET /sessions/:id` (Session page with Stop/Resume controls and waiting-question answer form), `POST /sessions/:id/prompts` (submit prompt with optional `requestId`), `POST /sessions/:id/runs/:runId/stop`, `POST /sessions/:id/runs/:runId/resume`, `POST /sessions/:id/runs/:runId/answer`, `GET /sessions/:id/events` (SSE stream with `id: <seq>`, `Last-Event-ID` replay, and `session.snapshot` fallback), static `/assets/*`. Renders safe Markdown and no-FOUC theme switcher. Maps errors to `400`, `404`, `409` (conflict/invalid transition), or safe `500`. |
| C-02 | sessions | `src/sessions/` | `web`, process entrypoint (`src/index.ts`) | Manages sessions, turns, durable runs (`queued` \| `running` \| `waiting` \| `stopped` \| `blocked` \| `finished` \| `failed`), pending questions, idempotent `requestId` lookup, monotonic per-session event log, FIFO queue, execution-generation fencing, and optional atomic disk persistence (`dataDir` from `ARCHON_DATA_DIR`, or in-memory when omitted). Public operations: `createSession`, `listSessions`, `getSession`, `submitPrompt`, `stopRun`, `resumeRun`, `answerRun`, `subscribe` (with `lastEventId` replay/snapshot support), `recover` / startup reload, and `dispose`. Typed errors: `SessionNotFoundError`, `RunNotFoundError`, `InvalidPromptError`, `DuplicateRequestConflictError`, `InvalidRunTransitionError`. Converts adapter failures into `failed` run state without unhandled rejections. |
| C-03 | copilot-adapter | `src/copilot-adapter/` | `sessions`, process entrypoint (`src/index.ts`) | Thin boundary around `@github/copilot-sdk` exposing `runPrompt(input, callbacks)` (streams text deltas, optional `AbortSignal` cancellation, optional waiting-question hook in offline stand-in, and completion/failure signaling) and explicit client lifecycle (`dispose`). Live mode requires an explicit token and enforces `useLoggedInUser: false` (never falls back to host login). Deterministic stand-in mode supports predictable streaming, hostile Markdown, mid-run failure, slow/cancellable runs, and a `waiting` question trigger. Reports missing credentials or SDK errors as typed adapter errors. |

### Why these boundaries

- **`web`** alone knows HTTP routing, status codes, HTML templates, SSE wire framing (`id:` / `Last-Event-ID`), static assets, safe Markdown sanitization, and theme persistence/sync. It hides browser and transport concerns from `sessions`.
- **`sessions`** alone owns session/turn/run state, the 7-state run lifecycle, idempotency, per-session FIFO scheduling, execution fencing (`A-05`), event sequencing, and disk persistence (`ARCHON_DATA_DIR`). Keeping atomic JSON storage inside `src/sessions/` means v0.3 can swap in PostgreSQL behind `C-02` without changing `web` or `copilot-adapter`.
- **`copilot-adapter`** alone imports `@github/copilot-sdk` and knows SDK client creation, explicit token handling (`useLoggedInUser: false`), cancellation wiring, and deterministic offline triggers. Hiding the SDK behind `C-03` keeps `sessions` and `web` testable offline and isolates SDK upgrades.

## End-to-end flows

### 1. Create a session, submit idempotent prompts, and stream with SSE replay

1. Engineer opens `/` in Microsoft Edge (locally on `http://127.0.0.1:4301/` or over LAN on `http://192.168.1.55:4302/`). `web` calls `sessions.listSessions()` and renders the Home page.
2. Engineer submits "New session" (`POST /sessions`). `web` calls `sessions.createSession()`, which persists the new session atomically (if `ARCHON_DATA_DIR` is set) and returns its ID. `web` redirects (`303`) to `/sessions/:id`.
3. Edge loads `/sessions/:id`, renders history, run controls, and any pending `waiting` question, and opens `EventSource` to `/sessions/:id/events`.
4. Engineer submits a prompt (`POST /sessions/:id/prompts`, optionally with `requestId`). `web` validates non-empty text and calls `sessions.submitPrompt(id, prompt, { requestId })`.
   - If `requestId` matches an existing run in the session with identical prompt content, `sessions` returns the original run without creating a duplicate (`200`/`201`).
   - If `requestId` matches an existing run with different prompt content, `sessions` throws `DuplicateRequestConflictError` and `web` returns `409`.
5. Otherwise, `sessions` atomically commits the user turn, assistant turn placeholder, and `queued` run, appends a monotonic event (`seq`), and starts the run (`running`) if no other run holds execution capacity.
6. As `copilot-adapter` emits deltas, `sessions` verifies the execution generation token (`A-05`), persists/appends deltas, and publishes `id: <seq>` SSE events.
7. **Disconnect & reconnect:** Closing Edge ends only the HTTP/SSE connection; `sessions` continues executing and committing events. When Edge reconnects with `Last-Event-ID: <seq>`, `sessions` replays all committed events with sequence `> <seq>`, or emits a `session.snapshot` event if the cursor is unavailable or evicted.

### 2. Waiting for user input, Stop, and Resume

1. **Waiting & Answer:** When the deterministic stand-in hits the `waiting` prompt trigger, it emits a question and yields. `sessions` commits the pending question, transitions the run to `waiting`, releases execution capacity (so another queued task can run if appropriate or the session stays responsive), and publishes an SSE event. Edge displays the question and answer form. Submitting `POST /sessions/:id/runs/:runId/answer` records the answer and resumes the run unless it was stopped.
2. **Stop:** While a run is `running`, `waiting`, or `blocked`, the engineer clicks **Stop** (`POST /sessions/:id/runs/:runId/stop`). `sessions` immediately invalidates the active execution generation token, cancels the active `AbortSignal` / clears any pending wait, transitions the run to `stopped`, persists the state, publishes the `stopped` event, and starts the next `queued` run in FIFO order. Any late delta, completion, error, or answer for the stopped attempt is ignored (`A-05`).
3. **Resume:** For a `stopped` run, the engineer clicks **Resume** (`POST /sessions/:id/runs/:runId/resume`). `sessions` transitions the run back to `queued` (preserving its prompt and prior turns) and starts it when the session is free without interrupting already active or earlier queued runs.

### 3. Server restart recovery (`ARCHON_DATA_DIR`)

1. On startup with `ARCHON_DATA_DIR`, `src/index.ts` initializes `sessions` with the configured directory and invokes recovery before accepting requests.
2. `sessions` loads all persisted session files and the session index from disk, ignoring any leftover temporary write files.
3. Unanswered `waiting` runs are restored in `waiting` state with their pending question visible in the UI. `queued` runs remain queued in FIFO order. Previously `running` runs are transitioned to `queued` (with a fresh generation token) and scheduled to run cleanly. `stopped`, `finished`, `failed`, and `blocked` runs remain in their persisted states — **stopped runs are never restarted**.

### 4. Theme switching, multi-tab navigation, and adapter mode selection

1. An inline `<head>` script reads the stored theme (`system`, `light`, `dark`) from `localStorage` before paint to prevent FOUC; changes sync across tabs via `storage` and `matchMedia`. Session rows are real `<a href="/sessions/:id">` links.
2. At startup, `src/index.ts` selects live `@github/copilot-sdk` (`useLoggedInUser: false`, explicit token required) or the deterministic offline stand-in. Automated tests, CI, and Ubuntu v0.2 verification use the offline stand-in with zero external network calls.

## Architecture invariants

- **A-01 — Component dependency direction.** Imports flow strictly `web` → `sessions` → `copilot-adapter` (with `src/index.ts` wiring them). No reverse imports or cycles. *Checkable by static/structural import test.*
- **A-02 — No Archon or Azure dependencies.** No imports, packages, or runtime dependencies on Archon or Azure services/SDKs (maps to v1.0 INV-2). *Checkable by static `package.json` and source import check.*
- **A-03 — Safe Markdown rendering.** All Markdown rendered in conversations escapes raw HTML (`<script>`, inline event handlers, raw tags) and allows only `http`, `https`, and `mailto` link schemes (blocking `javascript:`, `data:`, etc.). *Checkable by unit tests and Playwright E2E tests.*
- **A-04 — Explicit SDK credential boundary.** Live SDK client configuration always sets `useLoggedInUser: false`; automated tests and CI use the deterministic stand-in and make no live external network calls. *Checkable by unit tests and static check on `src/copilot-adapter/`.*
- **A-05 — Durable run recovery and stale-callback fence.** Committed session state, queues, pending questions, and run states survive server restarts when `ARCHON_DATA_DIR` is set; stopped runs never restart on recovery; and late/stale callbacks from stopped or superseded executions can never commit progress, change run state, or trigger follow-on actions (maps to v1.0 INV-4). *Checkable by unit, persistence/restart integration, and Playwright E2E tests.*

## Open questions and risks

- **LAN firewall and port hygiene on `homeserver-dev` (risk):** Windows Edge must reach `http://192.168.1.55:4302` directly over the LAN without SSH port forwarding; if a host firewall rule or stale process occupies port `4302`, Ubuntu E2E verification will fail until cleared. Binding exclusively to `192.168.1.55` (never `0.0.0.0`) limits exposure to the private LAN interface.
- **File-based JSON write contention (risk):** Atomic temp-file-then-rename persistence per session is sufficient for single-process v0.2 workloads, but high-frequency delta writes could increase disk I/O if flushed on every token; batching or flushing on state transitions and completed chunks while ensuring committed events are durable before acknowledgment mitigates this until PostgreSQL replaces file storage in v0.3.
