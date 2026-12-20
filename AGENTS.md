# Repository map

Archon-Lite v0.2 is a single-user Sessions app for durable text conversations with Copilot, backed by PostgreSQL.

## Documents

- [Design](docs/design-docs/design.md): what the product must do and why, its components, contracts and flows. Written by `talk-feature`.
- [Plan](docs/exec-plans/active/plan.md): the order of work and its progress.
- [PR workflow](docs/pr-workflow.md): local-only rules for this arena task.
- [README](README.md): starting point and longer-term deployment goal.
- [Target index](docs/target/README.md), [design](docs/target/design-v1.0.md) and [UI](docs/target/ui-v1.0.md): read-only v1.0 direction, not current scope.
- [Edge probe](docs/design-docs/edge-ssh-probe.md): browser evidence and limits.

## Layout

<!-- The repository's folders and what each one holds. Only `code-feature` maintains this section: it updates it to match the folders before publishing each milestone. No other agent edits it. -->

- `src/web/` — loopback HTTP, protected LAN HTTPS for browser checks, and Sessions UI.
- `src/sessions/` — submission validation, queue and conversation context.
- `src/store/` — PostgreSQL ownership, persistence and restart recovery.
- `src/model/` — text-only Copilot SDK boundary.
- `test/` — offline checks, SDK fixture, disposable PostgreSQL integration and remote Edge launchers.

## Environments

- Deployment and proof: only `homeserver-dev`, Ubuntu 26, Node.js 24, under `~/arena/c2/`. Ports 4200–4299, `c2-` resource names. Use rootless Docker for PostgreSQL on loopback 4202 with a memory limit ≤1 GB. Web on loopback for backend tests or exclusively `192.168.1.55:4201` for direct LAN HTTPS with temporary access control. No tunnels. Use fresh synthetic data. Show both flows, second-worker refusal and recovery across app and database restarts. No live GitHub writes.
- Windows development: Node.js 24 and headless Edge directly against the protected Ubuntu LAN address. Stop all owned services after proof.
- Existing Ubuntu CI: Node.js 24, `npm ci` and `npm test --if-present`, deterministic checks without Copilot credentials. Proposal: keep database-independent checks here; require real PostgreSQL proof on the approved host separately. CI alone does not prove deployment or SDK access.
