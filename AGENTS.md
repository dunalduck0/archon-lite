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
- `src/`: Process entrypoint (`src/index.ts`) wiring C-01, C-02, C-03, and C-04.
- `src/copilot-adapter/`: C-03 boundary around `@github/copilot-sdk` (`useLoggedInUser: false`), isolated per-user SDK client pool with rotation and `retireUserClient(userId)`, `AbortSignal` cancellation, typed adapter errors (`CopilotAuthError`, etc.), redaction, and deterministic offline stand-in fixtures (`[fixture:waiting]`, `[fixture:slow-stream]`, `[fixture:blocked]`, `[fixture:fail-mid-run]`, `[fixture:hostile-markdown]`).
- `src/identity/`: C-04 identity store (`index.ts`, `types.ts`, `errors.ts`, `memory-backend.ts`, `postgres-backend.ts`) owning `identity_*` PostgreSQL tables (migrated on startup when `DATABASE_URL` is set; atomic in-memory fallback when omitted), GitHub OAuth / stand-in auth, race-safe admission cap (2..10), owner-only roster controls, signed HTTP-only browser sessions, CSRF tokens, and independently revocable `copilotToken` / `githubToken` credentials.
- `src/sessions/`: C-02 durable session store (`index.ts`, `types.ts`, `errors.ts`, `postgres-backend.ts`) owning `sessions_*` PostgreSQL tables (migrated on startup when `DATABASE_URL` is set; in-memory fallback when omitted), per-session serialized async mutations with transactional rollback, authored sessions (creator, participants, serialized `claimTurn` turn ownership, submitter-only Stop/Resume/Answer controls), per-author `copilotToken` resolution and `onCredentialChange` retirement, Home filtering/sorting, 7-state run lifecycle, idempotent `requestId` lookup, per-session FIFO queue, execution-generation fencing (A-05), and 500-event cursor/snapshot replay pub/sub.
- `src/web/`: C-01 HTTP/SSE server (rejecting wildcard binds `0.0.0.0`/`::`, signed cookie/admission checks on all protected pages, APIs, and active SSE streams, `/login`, OAuth/stand-in sign-in, CSRF-protected `POST /logout`, bookmarkable Home `?creator=&participant=&sort=&dir=` filters/sorts, `POST /sessions/:id/turn/claim`, idempotent prompt submission, submitter-only Stop/Resume/Answer routes with `403` enforcement, `Last-Event-ID` SSE replay and `session.snapshot` fallback), server-rendered HTML templates with sidebar avatar menu, turn-holder bar, actor-correct run controls, and pending-question forms, safe Markdown renderer (A-03), and static CSS/JS assets (`src/web/assets/`).
- `test/architecture/`: Static structural checks enforcing A-01 (including `identity` edges and PostgreSQL driver boundary `A-01-DB-BOUNDARY`), A-02, and A-04, with valid and invalid fixtures under `test/architecture/fixtures/`.
- `test/core/`: Offline unit and integration tests for C-02 (`sessions.test.ts`, `sessions-v02.test.ts`, `sessions-v06.test.ts`), C-03 (`copilot-adapter.test.ts`), and C-04 (`identity.test.ts`).
- `test/web/`: Offline unit and loopback HTTP/SSE integration tests for C-01 (`server.test.ts`), authored sessions & Home filters (`authored-sessions.test.ts`), admission/cookie/CSRF/SSE revocation (`auth-access.test.ts`), safe Markdown (`markdown.test.ts`, A-03), and `src/index.ts` (`entrypoint.test.ts`).
- `test/e2e/`: Playwright headless Microsoft Edge end-to-end UI harnesses (`harness.ts`, `ubuntu-harness.ts`), shared journeys (`journeys.ts`), remote Ubuntu PostgreSQL integration check (`ubuntu-pg-check.ts`), forced-failure cleanup probe (`forced-failure-probe.ts`), local Windows loopback suite (`e2e.test.ts`), and real Ubuntu LAN + rootless Docker PostgreSQL suite (`ubuntu.e2e.ts`) (excluded from CI).

## Environments

- **Windows developer machine (local):** Node.js 24+, TypeScript, single local application server bound to `127.0.0.1:4301` (default; in-memory storage when `DATABASE_URL` is omitted, optional `DATABASE_URL` for PostgreSQL, and `ARCHON_AUTH_MODE=standin` for offline verification). Must show clean typecheck (`npm run typecheck`), passing offline unit/integration tests (`npm test`), and passing Playwright headless Microsoft Edge (`msedge.exe` with a fresh disposable user-data directory) end-to-end UI verification against the local server.
- **Ubuntu server (`homeserver-dev`, user `copilot-dev`, `~/arena/c3/`, ports 4300–4399):** Active v0.3 remote deployment target running the single Node.js 24+ server with `DATABASE_URL` connected to open-source PostgreSQL inside rootless Docker (container `c3-postgres`, `--memory=1g`, bound privately to `127.0.0.1:4332`, never exposed to LAN), binding exclusively to `192.168.1.55` on a dedicated port in `4300–4399` (default `4302`, never `0.0.0.0`). Must show passing Playwright headless Microsoft Edge E2E verification from Windows directly over the LAN to `http://192.168.1.55:4302` (SSH port forwarding is disabled on `homeserver-dev`), including PostgreSQL persistence, restart recovery, and multi-user admission, authorship, and turn-ownership flows (with `ARCHON_AUTH_MODE=standin`).
- **GitHub Actions CI (Linux, Ubuntu):** `ubuntu-latest` with Node.js 24 (`.github/workflows/ci.yml`). Must show clean `npm ci && npm test` completely offline (in-memory storage, stand-in auth and adapter) with no live Copilot or GitHub network calls.
