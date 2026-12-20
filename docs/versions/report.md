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

## v0.2 — Ubuntu Deployment, Disk Persistence, and Durable Runs

- **What it adds:** Atomic temp-write-then-rename disk persistence (`ARCHON_DATA_DIR`, `src/sessions/persistence.ts`), full 7-state run lifecycle (`queued`/`running`/`waiting`/`stopped`/`blocked`/`finished`/`failed`), idempotent `requestId` submission (`409` on mismatch), Stop/Resume/Answer routes & UI controls, monotonic `attemptId` stale-callback fencing (`A-05`), 500-event replay log with SSE `id: <seq>` and `Last-Event-ID` replay / `session.snapshot` fallback, wildcard bind (`0.0.0.0`/`::`) rejection, and automated Ubuntu deployment (`homeserver-dev`, `~/arena/c3/app`, `192.168.1.55:4302`) with LAN Playwright headless Edge restart-recovery verification.
- **Start / end time:** `2026-12-20T01:01:05-08:00` → `2026-12-20T01:34:30-08:00`
- **Word counts:** Design: 2,385 words (`docs/versions/design-v0.2.md`); Plan: 1,558 words (`docs/versions/plan-v0.2.md`).
- **Verification evidence:**
  - `git diff --check` — pass (exit 0)
  - `npm run typecheck` — pass (`tsc --noEmit`, exit 0)
  - `npm test` — pass (42/42 tests across `test/architecture`, `test/core`, `test/web`, completely offline, 1.7s)
  - `npm run test:e2e` — pass (5/5 Windows Playwright headless Edge tests on loopback `127.0.0.1:4310–4329`, 17.8s)
  - `npm run test:e2e:ubuntu` — pass (3/3 Windows Playwright headless Edge tests over LAN to Ubuntu `http://192.168.1.55:4302` on `homeserver-dev`, 31.9s; verified disconnect durability, Waiting/Answer, Stop/FIFO/Resume, real Ubuntu server restart recovery with stopped runs staying stopped, and clean shutdown leaving port `4302` free)
- **Deferred (and outstanding live proof):**
  - Live `@github/copilot-sdk` network call with real credentials (outstanding live proof).
  - PostgreSQL storage, GitHub OAuth sign-in stand-in, admission roster, per-user SDK clients, turn ownership, Creator/Participant home filters (v0.3).
  - Shared memory, redaction (INV-8), agent tools (v0.4); dev container isolation (v0.5); PR lifecycle, repair budget, artifacts file tree, HTTPS (v0.6/v1.0).
- **Blockers:** None.
