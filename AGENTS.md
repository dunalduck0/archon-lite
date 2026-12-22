# Repository map

Archon-Lite is a self-hosted coding agent that a small team shares through one browser interface, Sessions, on an Ubuntu 26 server.

## Documents

<!-- Keep these paths as they are. The agents read and write these exact files. -->

- [Design](docs/design-docs/design.md): what the product must do and why, its components, contracts and flows. Written by `talk-feature`.
- [UI design](docs/design-docs/ui.md): the Sessions pages, theme, artifact browsing and rendering safety, with reference screenshots. Part of the design.
- [Comparison with Archon](docs/design-docs/archon-comparison.md): how Archon at `e2ca482` informs the design's decisions and what Lite keeps or changes. Part of the design.
- [Edge and SSH probe](docs/design-docs/edge-ssh-probe.md): how to run release tests against the live system, with a disposable Edge profile on Windows and SSH to Ubuntu. SSH forwarding is now disabled, so reach test servers over the LAN as Environments describes, not through an SSH tunnel.
- [Plan](docs/exec-plans/active/plan.md): the order of work and its progress. Written by `plan-feature`.
- [PR workflow](docs/pr-workflow.md): how reviews and PRs work.
- [README](README.md): repository overview and the PostgreSQL image mirror used by CI.
- [Operations](docs/operations.md): setup, secrets, sign-in, deployment, live checks, backup, restore and rollback; future operator steps belong here.

## Layout

<!-- The repository's folders and what each one holds. Only `code-feature` maintains this section: it updates it to match the folders before publishing each milestone. No other agent edits it. -->

- `src/server/`: Node HTTPS entry point and the operator-only PostgreSQL readiness adapter.
- `src/identity/`: GitHub device-flow sign-in, roster admission, browser sessions, Identity's PostgreSQL migrations, redaction and the operator `admin` command.
- `src/redaction/`: shared entry-point redaction for Identity and Sessions, with bounded text and decoded JSON APIs.
- `src/sessions/`: durable shared sessions: Sessions' PostgreSQL migrations and `migrate` command, the store that commits each task's message and queued run together, and validation, author binding and redaction on entry.
- `src/web/`: sign-in, not-admitted and signed-in pages, sign-out, the session list and session pages with their forms, local styles and HTTP routing.
- `deploy/`: rootless Docker deployment, restricted PostgreSQL roles and socket authentication, Identity settings and operator roster service, image build, backup and isolated restoration.
- `tests/web/`: HTTP, page and browser contract tests for sign-in, sign-out and sessions; shared browser helpers.
- `tests/identity/`: Identity tests against real PostgreSQL 17 with a local fake GitHub; shared helpers.
- `tests/sessions/`: Sessions tests against real PostgreSQL 17 for privileges, ordering, idempotency, atomicity, turn rights, listing and redaction; shared helpers.
- `tests/redaction/`: shared text, decoded JSON and fail-closed logging tests using the real pinned redact package.
- `tests/deployment/`: real PostgreSQL and private deployment contract tests.
- `.github/workflows/`: Linux CI runs `npm ci` then `npm run gate` with real PostgreSQL 17; also owns the PostgreSQL mirror.
- `docs/`: product design, plans, operations and PR workflow; `docs/design-docs/ui-references/` holds reference images.

## Environments

| Environment | What it is | What you can do with it |
|---|---|---|
| Windows machine | Runs the GitHub Copilot app, where the user drives agents that write Archon-Lite's code. Archon-Lite is not deployed or run here. | Edit code, run agents, commit, push and open PRs. Run one non-interactive command at a time on the Ubuntu server with `ssh homeserver-dev '<command>'`, which uses key-only sign-in and never prompts. A bare `ssh homeserver-dev` with no command is not a valid check. Open Sessions in Edge once it is deployed. Browser tests use Edge with a new disposable profile, never the everyday one. |
| GitHub Actions | The **Linux tests** job runs on every push and PR on `ubuntu-latest` with Node 24. It runs `npm ci` then `npm run gate` with real PostgreSQL 17, including integration and HTTP/browser-contract tests, and verifies private socket authentication. It does not run Archon-Lite as a service. | See whether the expected commit passes the required gate before merge. |
| Ubuntu server | The only Ubuntu 26 server, `homeserver-dev`, on the home network. It runs rootless Docker 29, and the agent's account has no sudo. PostgreSQL runs only as containers, never on the host. SSH has `DisableForwarding yes`, so there are no tunnels: test servers bind to `192.168.1.55:<port>` with self-signed TLS, and Edge on Windows reaches them over the LAN. Archon-Lite will be deployed here and run with PostgreSQL and rootless Docker dev containers, serving Sessions over HTTPS. | Deploy and run Archon-Lite, and check it end to end with commands over `ssh homeserver-dev` and in Edge from the Windows machine. |
