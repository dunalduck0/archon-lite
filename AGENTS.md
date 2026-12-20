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

- `src/main.ts`: Main (C-01): reads `ARCHON_HOST` (default `127.0.0.1`, never `0.0.0.0`), `ARCHON_PORT` and `ARCHON_DATA_DIR` (default `./data`), prepares `<dataDir>/copilot` (the SDK home) and the empty `<dataDir>/workspace`, loads the saved sessions from `<dataDir>/sessions`, opens Access for any address other than 127.0.0.1, starts the server on the configured address, wires the components, and on Ctrl+C saves running sessions before it stops.
- `src/web/`: Web (C-02): Host and Origin checks, `/healthz`, the access-key form and `archon_access` cookie, pages, forms and the live event streams; `static/` holds the stylesheet and `app.js`, the page script for live updates and in-page sending.
- `src/sessions/`: Sessions (C-03): session records, turns, fixed failure and restart notices, change subscriptions, and saving and recovery through the session store interface.
- `src/access/`: Access (C-06): the access key (`<dataDir>/access-key`), constant-time key checks with the server-wide attempt limit, and hashed 30-day sign-in tokens in `<dataDir>/access-tokens.json`; imports nothing else in `src/`.
- `src/store/`: the session store (C-05): the interface (`store.ts`) and the file store (`file-store.ts`), one JSON file per session replaced whole; the only code that touches session files.
- `src/agent/`: the agent interface (`agent.ts`, C-04: conversations with an ID that can be resumed) and the SDK adapter (`copilot.ts`), the only importer of `@github/copilot-sdk`; it fails a turn as `unavailable` after 90 s without new reply text (idle timeout) or 10 minutes in all.
- `test/offline/`: `npm test` suites: adapter, sessions, persistence, session store, access, web (including access-protected web), event streams, main, deploy (C-07 over a stand-in host), the remote check (Flow 4 over a stand-in service and browser) and structural checks; offline, no Copilot or browser.
- `test/support/`: shared test helpers: the scripted SDK (under the real adapter) and the agent-interface stand-in, disposable test data folders (`isolation.ts`), the server fixture (loopback by default or a given host, readiness through `/healthz`, with restart), an in-memory session store, session-file writers and records for store tests, a child server for abrupt-termination tests, an event-stream client, structural checker and wait helpers.
- `test/e2e/`: `npm run test:e2e`, Playwright tests in headless Edge with a disposable profile against the real server and adapter over the scripted SDK (Windows); `access.test.ts` signs in on a LAN address of this machine; `edge.ts` (the disposable Edge launcher) is also used by `npm run test:remote`.
- `test/live/`: `npm run smoke:live`, the real-SDK smoke: a fresh conversation resumed by a second client, chat-only and instruction checks.
- `scripts/`: Node scripts run from Windows, independent of `src/` (C-07 Deploy): `ubuntu.ts` holds the arena and service constants (`~/arena/c1`, unit `c1-archon`, 192.168.1.55:4110), the SSH transport and the `/healthz` and port probes; `release.ts` orders the deploy and `remote` steps over a host interface (retention, lock, failure summaries, sanitized log lines); `release-ops.ts` holds the real steps (Git, bash over SSH, systemd user unit); `deploy.ts` and `remote.ts` are the `npm run deploy` and `npm run remote -- status|stop|logs|restart` entry points; `remote-check.ts` orders the Flow 4 remote check over a service and browser interface and `test-remote.ts` is its `npm run test:remote` entry point (key over SSH in memory, headless Edge through `test/e2e/edge.ts`, the only script that imports outside `scripts/`); `smoke-ubuntu.ts` runs the live smoke on `homeserver-dev`, staged in a temporary `~/arena/c1/c1-smoke-*` folder or, with `--deployed`, in the deployed `~/arena/c1/app`.
- `data/`: git-ignored default `ARCHON_DATA_DIR` created by `npm start` (the SDK home, the agent's empty workspace, the saved sessions and, off loopback, the access key and tokens).
- `docs/`: design, plans, decisions and workflow documents.
- `.github/`: CI workflow and agent definitions.

## Environments

Experiment rule: this contestant may only use ports 4100–4199 in every environment.

### 1. Windows developer machine

- **What it is:** Windows with Node.js 26, Microsoft Edge 159, OpenSSH (`ssh homeserver-dev` works non-interactively) and the Copilot CLI logged in as the engineer. The engineer's browser and the place every deploy and remote check starts from.
- **What runs here:** the local server (`npm start`, http://127.0.0.1:4100, loopback, no access key, sessions in the git-ignored `./data`), the unit and integration tests (`npm test`), the Playwright end-to-end tests in headless Edge (`npm run test:e2e`), the live smoke (`npm run smoke:live`), and from v0.2 the deploy (`npm run deploy`), service control (`npm run remote -- status|stop|logs|restart`) and the remote checks against Ubuntu (`npm run test:remote`).
- **Browser tests:** Playwright with `channel: 'msedge'`, headless, with a new disposable user-data directory for every run. Never use the everyday Edge profile; stop if a disposable profile cannot be confirmed. `test:e2e` starts the real server with the SDK stand-in and a temporary data folder. `test:remote` drives the deployed Ubuntu server with the real SDK; it reads the access key over SSH at test time and never stores or prints it.
- **Must show:** the server starts and prints its URL; the Edge end-to-end tests pass against the real server with the stand-in agent; the live smoke gets a real reply from Copilot with tools off; `npm run deploy` finishes with a healthy server; `npm run test:remote` passes (key page, real reply, history kept across a service restart, follow-up remembers earlier context).

### 2. GitHub Actions CI

- **What it is:** [`.github/workflows/ci.yml`](.github/workflows/ci.yml) on `ubuntu-latest` with Node.js 24, run on every push.
- **What runs here:** `npm ci` then `npm test`, offline from Copilot and GitHub: the SDK stand-in replaces the real agent, and no browser or Copilot login is needed.
- **Must show:** `npm test` green.

### 3. Ubuntu server `homeserver-dev`

- **What it is:** the home server, reached from Windows as the SSH alias `homeserver-dev` (user `copilot-dev`, non-interactive `ssh -o BatchMode=yes`). Ubuntu 26.04, Node.js 24.24, no sudo, rootless Docker, and a systemd user manager running with linger enabled. SSH port forwarding is disabled on purpose, so there are no tunnels. LAN address 192.168.1.55. The Copilot SDK runs as copilot-dev's gh login.
- **Rules:** everything this contestant writes lives under `~/arena/c1/`: `app/` (symlink to the current release), `releases/`, `data/` (sessions, access key, SDK state), `npm-cache/` and `logs/` if needed. Nothing is written anywhere else on the machine, including `~/.config/systemd`. Ports 4100–4199 only; process and unit names start with `c1-`.
- **What runs here (from v0.2):** the server as the transient systemd user unit `c1-archon`, bound to http://192.168.1.55:4110 with `ARCHON_DATA_DIR=~/arena/c1/data`, deployed from Windows with `npm run deploy`. Logs: `journalctl --user -u c1-archon`. The live smoke `npm run smoke:live`, run over SSH in `~/arena/c1/app`. The unit does not come back after a host reboot; deploy or `npm run remote -- restart` starts it again.
- **Must show:** `GET http://192.168.1.55:4110/healthz` returns 200 after a deploy; `npm run test:remote` from Windows passes; `npm run smoke:live` gets a real reply with tools off and sign-in working under the chosen Copilot home.
