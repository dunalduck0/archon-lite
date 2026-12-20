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
- `src/copilot-adapter/`: C-03 boundary around `@github/copilot-sdk` (`useLoggedInUser: false`), typed adapter errors, redaction, and deterministic offline stand-in fixtures.
- `src/sessions/`: C-02 in-memory session store, turn/run history, per-session FIFO queue, and live subscriber pub/sub.
- `src/web/`: C-01 HTTP/SSE server, server-rendered HTML templates, safe Markdown renderer (A-03), and static CSS/JS assets (`src/web/assets/`).
- `test/architecture/`: Static structural checks enforcing A-01, A-02, and A-04, with valid and invalid fixtures under `test/architecture/fixtures/`.
- `test/core/`: Offline unit and integration tests for C-02 (`sessions`) and C-03 (`copilot-adapter`).
- `test/web/`: Offline unit and loopback HTTP/SSE integration tests for C-01 (`web`), safe Markdown (A-03), and `src/index.ts`.
- `test/e2e/`: Playwright headless Microsoft Edge end-to-end UI harness, forced-failure cleanup probe, and browser tests (Windows local; excluded from CI).

## Environments

- **Windows developer machine (local):** Node.js 24+, TypeScript, single local application server on port `4301` (default). Must show clean typecheck (`npm run typecheck`), passing unit/integration tests (`npm test`), and passing Playwright headless Microsoft Edge (`msedge.exe` with a fresh disposable user-data directory) end-to-end UI verification against the running local server.
- **GitHub Actions CI (Linux, Ubuntu):** `ubuntu-latest` with Node.js 24 (`.github/workflows/ci.yml`). Must show clean `npm ci && npm test` completely offline with no live Copilot or GitHub network calls.
- **Ubuntu server (`homeserver-dev`, `~/arena/c3/`, ports 4300–4399):** Reserved for v0.2+ remote deployment and Docker/PostgreSQL verification. Not used for v0.1 runtime or verification.
