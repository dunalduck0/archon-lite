# Repository map

Archon-Lite: a self-hosted web app where engineers drive the GitHub Copilot agent from Edge; it grows version by version toward the v1.0 target in docs/target/.

## Documents

- [Design](docs/design-docs/design.md): what the product must do and why, its components, contracts and flows. Written by `talk-feature`.
- [Plan](docs/exec-plans/active/plan.md): the order of work and its progress. Written by `plan-feature`.
- [PR workflow](docs/pr-workflow.md): how reviews and PRs work.
- [README](README.md): one-paragraph introduction to the repository.
- [v1.0 target](docs/target/README.md): what the read-only target folder holds. Never edit anything in `docs/target/`.
- [v1.0 target design](docs/target/design-v1.0.md): the destination design (components, run lifecycle, PRs, invariants) every version grows toward.
- [v1.0 target UI](docs/target/ui-v1.0.md): the destination Sessions interface, theme and rendering safety, with LibreChat screenshots as visual reference.
- [Edge and SSH probe](docs/design-docs/edge-ssh-probe.md): evidence that Playwright can drive headless Edge with a disposable profile on Windows and read from Ubuntu over SSH.
- [Versions](docs/versions/): per-version snapshots, the decisions log and `report.md` (including outstanding live proof). Created as versions are completed.

## Layout

<!-- The repository's folders and what each one holds. Only `code-feature` maintains this section: it updates it to match the folders before publishing each milestone. No other agent edits it. -->

- `src/main.ts`: Main (C-01): reads `ARCHON_PORT`, starts the loopback server, wires the components and stops on Ctrl+C.
- `src/web/`: Web (C-02): request checks, pages, forms and the live event streams; `static/` holds the stylesheet and `app.js`, the page script for live updates and in-page sending.
- `src/sessions/`: Sessions (C-03): in-memory session records, turns, fixed failure notices and change subscriptions.
- `src/agent/`: the agent interface (`agent.ts`, C-04) and the SDK adapter (`copilot.ts`), the only importer of `@github/copilot-sdk`.
- `test/offline/`: `npm test` suites: adapter, sessions, web, event streams, main and structural checks; offline, no Copilot or browser.
- `test/support/`: shared test helpers: scripted SDK and agent stand-ins, the loopback server fixture, an event-stream client, structural checker and wait helpers.
- `test/e2e/`: `npm run test:e2e`, Playwright tests in headless Edge with a disposable profile against the real server and stand-in agent (Windows).
- `test/live/`: `npm run smoke:live`, the single real-SDK smoke run on Windows.
- `docs/`: design, plans, decisions and workflow documents.
- `.github/`: CI workflow and agent definitions.

## Environments

Experiment rule: this contestant may only use ports 4100–4199 in every environment.

### 1. Windows developer machine

- **What it is:** Windows with Node.js 26, Microsoft Edge 159 and the Copilot CLI logged in as the engineer. The only environment that runs the real Copilot SDK in v0.1.
- **What runs here:** the server (`npm start`, http://127.0.0.1:4100), the unit and integration tests (`npm test`), the Playwright end-to-end tests in headless Edge, and one live smoke run with the real SDK.
- **Browser tests:** Playwright with `channel: 'msedge'`, headless, with a new disposable user-data directory for every run. Never use the everyday Edge profile; stop if a disposable profile cannot be confirmed. The tests start the real server with the SDK stand-in.
- **Must show:** the server starts and prints its URL; the Edge end-to-end tests pass against the real server with the stand-in agent; the live smoke run gets a real reply from Copilot.

### 2. GitHub Actions CI

- **What it is:** [`.github/workflows/ci.yml`](.github/workflows/ci.yml) on `ubuntu-latest` with Node.js 24, run on every push.
- **What runs here:** `npm ci` then `npm test`, offline from Copilot and GitHub: the SDK stand-in replaces the real agent, and no browser or Copilot login is needed.
- **Must show:** `npm test` green.

### 3. Ubuntu server `homeserver-dev`

- **What it is:** an Ubuntu server reached over SSH, with no sudo, rootless Docker and Node.js 24.
- **What runs here:** nothing in v0.1. It hosts the backend from v0.2 on, with Edge on Windows reaching it through an SSH tunnel.
- **Must show:** nothing until v0.2.
