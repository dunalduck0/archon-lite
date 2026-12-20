# Repository map

Archon-Lite is a self-hosted web interface for working with GitHub Copilot sessions in Microsoft Edge.

## Documents

- [Design](docs/design-docs/design.md): what the product must do and why, its components, contracts and flows. Written by `talk-feature`.
- [Plan](docs/exec-plans/active/plan.md): the order of work and its progress. Written by `plan-feature`.
- [PR workflow](docs/pr-workflow.md): how local verification, optional reviews and commits work.
- [v1.0 Target](docs/target/README.md): read-only v1.0 destination design (`design-v1.0.md`) and UI design (`ui-v1.0.md`) that incremental versions grow toward.
- [Edge + SSH probe](docs/design-docs/edge-ssh-probe.md): verification evidence for Playwright headless Microsoft Edge with disposable profiles on Windows and Ubuntu SSH checks.

## Layout

<!-- The repository's folders and what each one holds. Only `code-feature` maintains this section: it updates it to match the folders before publishing each milestone. No other agent edits it. -->

- `.github/workflows/`: GitHub Actions CI workflow (`ci.yml`) running offline Node 24 install, typecheck, and tests.
- `docs/`: Design docs (`docs/design-docs/`), active implementation plans (`docs/exec-plans/active/`), workflow policy (`docs/pr-workflow.md`), read-only v1.0 targets (`docs/target/`), and version snapshots (`docs/versions/`).
- `src/`: Process entrypoint (`src/index.ts`) wiring C-01, C-02, and C-03.
- `src/copilot-adapter/`: C-03 boundary around `@github/copilot-sdk` (`useLoggedInUser: false`), `AbortSignal` cancellation, typed adapter errors, redaction, and deterministic offline stand-in fixtures (`[fixture:waiting]`, `[fixture:slow-stream]`, `[fixture:blocked]`, `[fixture:fail-mid-run]`, `[fixture:hostile-markdown]`).
- `src/sessions/`: C-02 durable session store (`src/sessions/index.ts`), atomic JSON disk persistence (`src/sessions/persistence.ts`), 7-state run lifecycle, idempotent `requestId` lookup, per-session FIFO queue, execution-generation fencing (A-05), and 500-event cursor/snapshot replay pub/sub.
- `src/web/`: C-01 HTTP/SSE server (rejecting wildcard binds `0.0.0.0`/`::`, idempotent prompt submission, Stop/Resume/Answer routes, `Last-Event-ID` SSE replay and `session.snapshot` fallback), server-rendered HTML templates with run controls and pending-question forms, safe Markdown renderer (A-03), and static CSS/JS assets (`src/web/assets/`).
- `test/architecture/`: Static structural checks enforcing A-01, A-02, and A-04, with valid and invalid fixtures under `test/architecture/fixtures/`.
- `test/core/`: Offline unit and integration tests for C-02 (`sessions`) and C-03 (`copilot-adapter`).
- `test/web/`: Offline unit and loopback HTTP/SSE integration tests for C-01 (`web`), safe Markdown (A-03), and `src/index.ts`.
- `test/e2e/`: Playwright headless Microsoft Edge end-to-end UI harnesses (`harness.ts`, `ubuntu-harness.ts`), shared v0.2 journeys (`journeys.ts`), forced-failure cleanup probe (`forced-failure-probe.ts`), local Windows loopback suite (`e2e.test.ts`), and real Ubuntu LAN deployment/restart suite (`ubuntu.e2e.ts`) (excluded from CI).

## Environments

- **Windows developer machine (local):** Node.js 24+, TypeScript, single local application server bound to `127.0.0.1:4301` (default, optional `ARCHON_DATA_DIR`). Must show clean typecheck (`npm run typecheck`), passing offline unit/integration tests (`npm test`), and passing Playwright headless Microsoft Edge (`msedge.exe` with a fresh disposable user-data directory) end-to-end UI verification against the local server.
- **Ubuntu server (`homeserver-dev`, user `copilot-dev`, `~/arena/c3/`, ports 4300–4399):** Active v0.2 remote deployment target running the single Node.js 24+ server with `ARCHON_DATA_DIR` set, binding exclusively to `192.168.1.55` on a dedicated port in `4300–4399` (default `4302`, never `0.0.0.0`). Must show passing Playwright headless Microsoft Edge E2E verification from Windows directly over the LAN to `http://192.168.1.55:4302` (SSH port forwarding is disabled on `homeserver-dev`), including disk persistence and restart recovery. Docker/PostgreSQL verification on this host is reserved for v0.3+.
- **GitHub Actions CI (Linux, Ubuntu):** `ubuntu-latest` with Node.js 24 (`.github/workflows/ci.yml`). Must show clean `npm ci && npm test` completely offline with no live Copilot or GitHub network calls.
