# Archon-Lite v0.1 design

## Scope and assumptions

An engineer starts the single Node.js + TypeScript Archon-Lite server locally on Windows (default port `4301`), opens **Sessions** in Microsoft Edge, creates a session from the Home page, submits a prompt, and watches the assistant's Markdown response stream live over Server-Sent Events (SSE). The engineer can switch between System, Light, and Dark themes without a flash on load, keep the theme synced across tabs, and open any session in the same tab or a new tab via real links. If a prompt is empty, a session ID is unknown, or the Copilot backend fails mid-run, the UI shows a clear error (`400`/`404` or a `failed` run state) without crashing the server or losing existing in-memory history.

### Decisions

- **Incremental v0.1 slice toward v1.0 targets:** Build the core single-user local Sessions experience now while keeping component boundaries aligned with the read-only v1.0 targets ([v1.0 design](../target/design-v1.0.md), [v1.0 UI](../target/ui-v1.0.md)) so later versions extend rather than rewrite. Deferred out of v0.1: disk persistence (v0.2), PostgreSQL and GitHub OAuth / multi-user admission (v0.3), shared memory, dev containers, PR lifecycle, and artifact file trees (later versions).
- **Single TypeScript / Node.js 24+ application server:** Run `web`, `sessions`, and `copilot-adapter` in one process with explicit contracts (`C-01`..`C-03`) and strict one-way dependencies.
- **Home page UI:** Lists all sessions as real `<a>` links (click opens, right-click opens in new tab/window), includes a collapsible left sidebar, a "New session" form, and a System/Light/Dark theme switcher (remembered per browser, synced across tabs, no flash on load, coder-friendly neutral palette inspired by LibreChat).
- **Session page UI:** Displays conversation history with safe Markdown rendering (raw HTML escaped; only `http`, `https`, and `mailto` link schemes allowed), a prompt composer, and live SSE streaming of the active run.
- **In-memory storage, single local user:** No database, disk persistence, or sign-in in v0.1.
- **Explicit SDK boundary and offline stand-in:** `copilot-adapter` wraps `@github/copilot-sdk` with `useLoggedInUser: false` and explicit token/client lifecycle, and provides a deterministic mock/stand-in implementation for offline automated tests and when no live Copilot token is configured.
- **Browser verification approach:** Verify UI behavior on Windows using Playwright with headless Microsoft Edge (`msedge.exe`) and a fresh disposable user-data directory. Evidence: [edge-ssh-probe.md](edge-ssh-probe.md) **demonstrated** launching headless Edge with a disposable profile via Playwright against a Windows loopback server; Archon-Lite's own pages, theme sync, and SSE streaming are **still assumed** until verified in v0.1.
- **Proposal — Bind to loopback by default:** Listen on `127.0.0.1` (port `4301`, configurable via `PORT`/`HOST`) so the unauthenticated v0.1 server is not exposed to the LAN by default.
- **Proposal — Server-rendered HTML with lightweight static CSS/JS:** Render Home and Session pages on the server and serve plain static CSS/JS assets (inline no-FOUC theme bootstrap, `EventSource` live updates, safe Markdown renderer) to keep the build simple and avoid unnecessary frontend framework overhead in v0.1.
- **Proposal — FIFO prompt queue per session:** Because `queued` is part of the run status model, submitting a prompt while a run is active in the same session queues the new run in FIFO order and starts it automatically when the active run finishes or fails.
- **Proposal — Optional session title:** If the user submits the "New session" form with a blank title, derive a default title (e.g., `"Untitled session"` or trimmed first prompt text once submitted).

### Assumptions and boundaries

- **Trust boundary:** Single local developer on `127.0.0.1` is trusted to create sessions and submit prompts in v0.1. Assistant output and Markdown content are treated as untrusted for browser execution (never rendered as raw HTML or executable script).
- **Durability:** In-memory state is cleared on server restart. No crash recovery or persistence is expected in v0.1.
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
| C-01 | web | `src/web/` | Process entrypoint (`src/index.ts`) | Starts/stops HTTP server (`createWebServer({ sessions, host, port })`). Routes: `GET /` (Home page), `POST /sessions` (create session & redirect), `GET /sessions/:id` (Session page), `POST /sessions/:id/prompts` (submit prompt), `GET /sessions/:id/events` (SSE stream), static `/assets/*` (CSS/JS). Renders safe Markdown and no-FOUC theme switcher. Returns `400` on invalid input, `404` on unknown session, `500` with safe error response on unexpected failure. |
| C-02 | sessions | `src/sessions/` | `web`, process entrypoint (`src/index.ts`) | Manages sessions, turns, runs (`queued` \| `running` \| `finished` \| `failed`), in-memory store, and live pub/sub (`createSession`, `listSessions`, `getSession`, `submitPrompt`, `subscribe`). Rejects unknown session IDs (`SessionNotFoundError`) and empty prompts (`InvalidPromptError`). Converts adapter failures into `failed` run state with a safe error message and publishes a terminal failure event without throwing unhandled rejections. |
| C-03 | copilot-adapter | `src/copilot-adapter/` | `sessions`, process entrypoint (`src/index.ts`) | Thin boundary around `@github/copilot-sdk` exposing `runPrompt(input, callbacks)` (streams text deltas and signals completion or failure) and explicit client lifecycle (`dispose`). Live mode requires an explicit token and enforces `useLoggedInUser: false` (never falls back to host login). Deterministic stand-in mode is selected when no live token is configured or when explicitly injected for tests. Reports missing credentials or SDK errors as typed adapter errors. |

### Why these boundaries

- **`web`** alone knows HTTP routing, status codes, HTML templates, SSE wire framing (`text/event-stream`), static assets, safe Markdown sanitization, and theme persistence/sync. It hides browser and transport concerns from `sessions`.
- **`sessions`** alone knows session/turn data structures, the run state machine (`queued` → `running` → `finished` | `failed`), per-session execution ordering, in-memory storage, and subscriber fan-out. When v0.2 adds disk persistence and v0.3 adds PostgreSQL, storage changes stay behind `sessions`.
- **`copilot-adapter`** alone imports `@github/copilot-sdk` and knows SDK client creation, explicit token handling (`useLoggedInUser: false`), and streaming event translation. Hiding the SDK behind `C-03` keeps `sessions` and `web` testable offline with the deterministic stand-in and isolates SDK upgrades.

## End-to-end flows

### 1. Create a session, submit a prompt, and stream the response

1. Engineer opens `http://127.0.0.1:4301/` in Microsoft Edge. `web` calls `sessions.listSessions()` and returns the server-rendered Home page with the collapsible sidebar, "New session" form, theme switcher, and session list.
2. Engineer submits the "New session" form (`POST /sessions`). `web` calls `sessions.createSession()`, which stores the new session in memory and returns its ID. `web` redirects (`303`) to `/sessions/:id`.
3. Edge loads `/sessions/:id`. `web` calls `sessions.getSession(id)` and renders conversation history (escaped/sanitized Markdown), the prompt composer, and opens an `EventSource` to `/sessions/:id/events`.
4. Engineer submits a prompt (`POST /sessions/:id/prompts`). `web` validates non-empty text and calls `sessions.submitPrompt(id, prompt)`. `sessions` appends the user turn, creates a run (`queued`, then `running` if no other run is active), publishes status events, and calls `copilot-adapter.runPrompt(...)`.
5. As `copilot-adapter` emits text deltas, `sessions` appends them to the assistant turn and publishes SSE delta events. `web` streams each event to connected browsers, which render updated safe Markdown live.
6. When `copilot-adapter` finishes, `sessions` marks the run `finished` and publishes the terminal event.
7. **Failure paths:** If the prompt is blank, `web` returns `400` and displays a validation message. If `:id` does not exist, `web` returns `404`. If `copilot-adapter` errors mid-run, `sessions` transitions the run to `failed`, stores a redacted error message, publishes the failure event, and starts the next queued run (if any).

### 2. Theme switching and multi-tab navigation

1. On every page load, an inline `<head>` script reads the stored theme (`system`, `light`, or `dark`) from `localStorage` and sets `data-theme` on `<html>` before stylesheets paint, preventing a flash of the wrong theme.
2. When the engineer changes the theme in the switcher, client JS updates `localStorage`, updates `data-theme`, and other open tabs listen to the `storage` event (plus `matchMedia('(prefers-color-scheme: dark)')` when in `system` mode) to update immediately without reloading.
3. Every session row in the Home list and sidebar is a real `<a href="/sessions/:id">` link, so normal click navigates in-tab and right-click or middle-click opens a new tab/window using native browser behavior.

### 3. Live SDK vs. deterministic stand-in selection

1. At server startup, `src/index.ts` checks for explicit Copilot token configuration (e.g., environment variable) and selects either the live `@github/copilot-sdk` adapter (`useLoggedInUser: false`) or the deterministic stand-in adapter.
2. In automated tests and CI, the deterministic stand-in is always used; it emits predictable streamed chunks (including Markdown and edge-case inputs on demand) with zero external network calls.
3. If live mode is explicitly requested without a valid token, `copilot-adapter` rejects initialization or the run with an explicit credential error rather than falling back to a logged-in host account.

## Architecture invariants

- **A-01 — Component dependency direction.** Imports flow strictly `web` → `sessions` → `copilot-adapter` (with `src/index.ts` wiring them). No reverse imports or cycles. *Checkable by static/structural import test.*
- **A-02 — No Archon or Azure dependencies.** No imports, packages, or runtime dependencies on Archon or Azure services/SDKs (maps to v1.0 INV-2). *Checkable by static `package.json` and source import check.*
- **A-03 — Safe Markdown rendering.** All Markdown rendered in conversations escapes raw HTML (`<script>`, inline event handlers, raw tags) and allows only `http`, `https`, and `mailto` link schemes (blocking `javascript:`, `data:`, etc.). *Checkable by unit tests and Playwright E2E tests.*
- **A-04 — Explicit SDK credential boundary.** Live SDK client configuration always sets `useLoggedInUser: false`; automated tests and CI use the deterministic stand-in and make no live external network calls. *Checkable by unit tests and static check on `src/copilot-adapter/`.*

## Open questions and risks

- **Live `@github/copilot-sdk` streaming API details (risk):** The exact `@github/copilot-sdk` v-current method signatures and Node 24 behavior on Windows will be verified during implementation; keeping the SDK isolated in `src/copilot-adapter/` prevents API adjustments from leaking into `sessions` or `web`.
- **Proposals awaiting confirmation:** Default loopback bind (`127.0.0.1`), FIFO per-session prompt queuing, server-rendered HTML + plain static assets, and default blank-title handling are marked as proposals above for your confirmation.
