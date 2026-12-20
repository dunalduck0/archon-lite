# Arena c3 — Version Progress Report

Contestant: **c3** (Gemini 4 Neon)  
Branch: `arena/c3-neon`  
Ubuntu workspace: `~/arena/c3/` (ports `4300–4399`, `c3-` prefix)

*(Version entries are appended as each version is completed and verified.)*

## v0.1 — Local Copilot SDK Web UI

- **What it adds:** Single TypeScript / Node.js 24+ application server (`src/index.ts`, `src/web/`, `src/sessions/`, `src/copilot-adapter/`) with server-rendered Home and Session pages, collapsible sidebar, real `<a href>` links, System/Light/Dark no-FOUC cross-tab-synced theme switcher, SSE live streaming, per-session FIFO prompt queue, safe Markdown rendering (`A-03`), `@github/copilot-sdk@1.0.34` boundary (`useLoggedInUser: false`) with deterministic offline stand-in, architecture lint checks (`A-01`, `A-02`, `A-04`), and Playwright headless Microsoft Edge E2E suite.
- **Start / end time:** `2026-12-20T00:35:19-08:00` → `2026-12-20T01:01:05-08:00`
- **Word counts:** Design: 1,653 words (`docs/versions/design-v0.1.md`); Plan: 1,040 words (`docs/versions/plan-v0.1.md`).
- **Verification evidence:**
  - `npm ci --no-audit --no-fund` — pass (exit 0)
  - `npm ci --offline --no-audit --no-fund` — pass (exit 0)
  - `npm run typecheck` — pass (`tsc --noEmit`, exit 0)
  - `npm test` — pass (28/28 tests across `test/architecture`, `test/core`, `test/web`, completely offline)
  - `npm run test:e2e` — pass (4/4 Playwright headless Microsoft Edge tests with disposable user-data directory on loopback ports `4310–4329`, covering Home/Session flows, SSE streaming, safe Markdown, theme persistence/OS reactivity/cross-tab sync, failure+FIFO recovery, and forced-failure resource cleanup)
  - `git diff --check` — pass (exit 0)
- **Deferred (and outstanding live proof):**
  - Live `@github/copilot-sdk` network call with a real Copilot token (stand-in verified offline; outstanding live proof).
  - Disk persistence, Ubuntu deployment, durable runs/Stop/Resume/recovery (v0.2).
  - PostgreSQL storage, GitHub OAuth sign-in, admission roster, per-user SDK clients, turn ownership (v0.3).
  - Shared memory, redaction (INV-8), agent tools (v0.4); dev container isolation (v0.5); PR lifecycle, repair budget, artifacts file tree, HTTPS (v0.6/v1.0).
- **Blockers:** None.
