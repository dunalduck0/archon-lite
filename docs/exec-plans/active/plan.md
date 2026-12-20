# Archon-Lite v0.1 implementation plan

Status: completed

**Goal:** Create and revisit local sessions in Edge, stream safe Markdown and recover from a failed prompt without losing history. The [design](../../design-docs/design.md) owns behavior. References below use its **End-to-end flows** and **Architecture invariants**. The user confirmed all four proposals, including a default for blank titles.

## Execution policy

- Start only after explicit approval. One independently verified change per milestone; arena delivery is local verification and a scoped commit on the active feature branch by the owning session. No PRs or remote review steps.
- Use an isolated Windows worktree. Paths and npm scripts below are planned unless noted. Each milestone also owns `README.md` (commands), `AGENTS.md` (Layout only) and this progress log, in sequence. Record actual results separately from planned CI checks.
- **Verified by inspection:** no manifest, source, tests or harness yet. [CI](../../../.github/workflows/ci.yml) selects Ubuntu Node 24 but currently skips absent packages and permits a missing test script. The [probe](../../design-docs/edge-ssh-probe.md) verified isolated Edge 159 on loopback, not this app.
- **Unverified:** SDK compatibility, clean offline install and Windows toolchain compatibility (M-01); real page streaming and theme behavior in disposable Edge (M-02). No remote server, database or live account required.

## Test approach

Use offline structural dependency checks, unit checks for adapter configuration and Markdown, and real in-process session and loopback HTTP/SSE integration. Use the design's deterministic C-03 implementation for all prompt runs; only the external SDK client needs a stand-in for boundary checks. Keep Playwright headless Edge separate from `npm test` for browser-only behavior. Neither suite proves live Copilot access.

## Roadmap

```mermaid
flowchart LR
  subgraph Core
    M01["M-01 Offline session runs"]
  end
  subgraph Browser
    M02["M-02 Local Sessions in Edge"]
  end
  M01 --> M02
```

## Milestones

### M-01 — Offline session runs

**Depends on:** None.

**Owns:** `package.json`, `package-lock.json`, `tsconfig.json`, `.github/workflows/ci.yml` (existing), `src/copilot-adapter/`, `src/sessions/`, `test/core/`, `test/architecture/` including fixtures.

**Work:**

- First verify Windows Node/npm versions (reported 26.13/11.20), resolve a Node 24-compatible `@github/copilot-sdk` and typecheck its streaming, credential and disposal APIs. Prove a lockfile-based clean offline install with a populated cache. Make cache provisioning reproducible on a cold runner before the offline gate; distinguish dependency acquisition from verification. Replace CI's conditional skip with mandatory install and tests.
- Provide the TypeScript scaffold and C-03 `runPrompt(input, callbacks)` and `dispose`, including live selection with explicit token only, `useLoggedInUser: false`, typed failures and deterministic no-token mode. Supply reusable controlled chunks, hostile Markdown and mid-run failure inputs for both milestones.
- Implement C-02 `createSession`, `listSessions`, `getSession`, `submitPrompt`, `subscribe` over in-memory history. Expose ordered run status, deltas and terminal notifications to multiple subscribers without HTTP concerns. Enforce A-01/A-02/A-04 across present and future source with dependency rules, manifest checks and focused SDK ownership/configuration checks.

**Done when:** Windows worktree root: `npm ci`, `npm run typecheck`, `npm test`; Ubuntu Node 24 CI checkout root: `npm ci && npm test` with npm offline mode. Require zero exits; missing cached dependencies must fail rather than fetch. Flows 1 (core) and 3 (adapter), A-01/A-02/A-04:

- Blank titles get a default. Blank prompts and unknown IDs raise `InvalidPromptError` and `SessionNotFoundError` without mutation. Subscribers observe matching partial and final history. Same-session FIFO advances after `finished` and redacted `failed` without unhandled rejection; another session progresses independently.
- Default and injected offline modes never start a live client. Forced live without credentials fails explicitly; SDK failures are typed and client resources released. Structural checks reject forbidden edges, cycles, Archon/Azure dependencies and SDK imports outside C-03.

### M-02 — Local Sessions in Edge

**Depends on:** M-01.

**Owns:** `src/index.ts`, `src/web/` including assets, `test/web/`, `test/e2e/` including harness and fixtures, `package.json`, `package-lock.json`.

**Work:**

- First prove the browser path with a real Home page smoke run: `npm run test:e2e` starts the app with explicit stand-in selection on a unique loopback port, waits for a bounded successful Home response, then opens Playwright headless `channel: 'msedge'` in a new verified temporary user-data directory. Fail closed if isolation or readiness fails. Always close browser, streams, server and adapter and remove the profile, including after forced failure; keep only sanitized failure diagnostics.
- Wire C-01 `createWebServer({ sessions, host, port })` and C-02/C-03 selection and shutdown in `src/index.ts`. Document `npm start`, `127.0.0.1:4301`, `HOST`/`PORT` and explicit live configuration. Deliver all C-01 routes, server-rendered Home and Session, lightweight static assets, native links, sidebar, composer and Flow 2 theme behavior.
- Bridge C-02 subscriptions to `text/event-stream` and `EventSource`, releasing disconnected subscribers. Keep streamed and reloaded history consistent and apply A-03 to both. Reuse M-01 fixtures and boundary checks; keep browser launch out of CI.

**Done when:** Windows worktree root: `npm ci`, `npm run typecheck`, `npm test`, `npm run test:e2e`; Ubuntu Node 24 CI checkout root: offline `npm ci && npm test`. Require zero exits for flows 1–3 and A-01–A-04:

- HTTP integration observes `303` creation, live deltas before terminal status, safe `400`/`404`/unexpected `500` responses and intact history after failure. Startup without a token uses C-03 offline; explicit credential errors never trigger host login.
- Edge creates and reopens sessions in the same and new tabs, collapses the sidebar, sees partial then complete output and a visible failure followed by queued recovery. Raw tags and handlers stay inert; only `http`, `https`, `mailto` links survive streaming and reload. Verify pre-stylesheet `data-theme`, System response to OS changes, Light/Dark persistence and cross-tab sync without reload. A forced harness failure exits nonzero, leaves no owned resources and permits an immediate clean rerun.

## Progress log

- 2026-12-20 — Initial draft. No implementation or product verification yet.
- 2026-12-20 M-01 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-01 DONE — gate: pass — verified: C-02, C-03, A-01, A-02, A-04, Flow 1 (core), Flow 3 (adapter) — commands: npm ci, npm ci --offline, npm run typecheck, npm test (19/19 pass) — notes: Windows Node v26.13.0 / npm 11.20.0, @github/copilot-sdk@1.0.34, TypeScript 7.1.2, native node --test; arena local delivery (no commit/push/PR; CI workflow updated for Node 24 offline gate).
- 2026-12-20 M-02 STARTED — dunalduck0-arena-c3-neon
- 2026-12-20 M-02 DONE — gate: pass — verified: C-01, C-02, C-03, A-01, A-02, A-03, A-04, Flow 1, Flow 2, Flow 3 — commands: npm ci, npm ci --offline, npm run typecheck, npm test (28/28 pass), npm run test:e2e (4/4 pass) — notes: Windows Node v26.13.0 / npm 11.20.0, playwright-core with headless msedge disposable profiles on loopback 127.0.0.1:4310-4329; all v0.1 milestones complete; arena local delivery (no commit/push/PR).
