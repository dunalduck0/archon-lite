# Repository map

## Documents

- [Active design](docs/design-docs/design.md): scope, component responsibilities, authority, invariants and user scenarios.
- [Decisions](docs/versions/decisions.md): recorded approvals, including [author-bound Copilot access](docs/versions/decisions.md#v19).
- [Plan](docs/exec-plans/active/plan.md): assignments, dependencies, verification and progress.
- [PR workflow](docs/pr-workflow.md): local-only rules for this arena task.
- [README](README.md): starting point and longer-term deployment goal.
- [Target index](docs/target/README.md), [design](docs/target/design-v1.0.md) and [UI](docs/target/ui-v1.0.md): immutable destination.
- [Sibling UI](docs/design-docs/ui-v1.0.md): use the immutable UI for relative design and screenshot references.
- [Edge probe](docs/design-docs/edge-ssh-probe.md): browser evidence and limits.
- [Version report](docs/versions/report.md): demonstrated outcomes and remaining gaps, not authorization to repeat live actions.

## Retained scope

- [v1.9](docs/versions/design-v1.9.md): author-bound Copilot client and one confined file.
- [v1.8](docs/versions/design-v1.8.md): failed-check repair and shared budget.
- [v1.7](docs/versions/design-v1.7.md): probe review and merge.
- [v1.6](docs/versions/design-v1.6.md): probe pull requests.
- [v1.5](docs/versions/design-v1.5.md): author-bound scratch probe.
- [v1.4](docs/versions/design-v1.4.md): device-flow sign-in.
- [v1.3](docs/versions/design-v1.3.md): live text checks.
- [v1.2](docs/versions/design-v1.2.md): continuity.
- [v1.1](docs/versions/design-v1.1.md): Sessions home.
- [v0.9 baseline](docs/versions/design-v0.9.md): retained flows, contracts and prior modes.
- [Handoff](docs/versions/plan-v0.3.md#progress-log) and [recovery](docs/versions/plan-v0.4.md#progress-log): historical session evidence.
- [Artifacts](docs/versions/plan-v0.6.md#progress-log) and [isolated checks](docs/versions/plan-v0.7.md#progress-log): historical file and container evidence.
- [Delivery](docs/versions/plan-v0.8.md#progress-log) and [admission](docs/versions/plan-v0.9.md#progress-log): simulated evidence only.
- [Isolated text](docs/versions/plan-v0.2.md#progress-log): earlier smoke evidence, not shared authentication.

## Layout

<!-- The repository's folders and what each one holds. Only `code-feature` maintains this section: it updates it to match the folders before publishing each milestone. No other agent edits it. -->

- `src/web/` — loopback HTTP, protected LAN HTTPS, GitHub device-flow page, operator startup and private fixture socket, bookmarkable Sessions home, cross-tab live acceptance recovery, queue and attempt history, shared responsive sidebar, simulated PR dropdown, checked Markdown and isolated file views.
- `src/identity/` — simulated OAuth candidates, GitHub device-flow exchange, browser access, one PostgreSQL grant per admitted user and attribution checks.
- `src/sessions/` — submission validation, queue, conversation context, confined files, private revisions, isolated checks and synthetic delivery policy.
- `src/store/` — PostgreSQL ownership, membership, browser revocation, isolation suspension, SDK and repository bindings, fenced receipts, checkpoints, independent operator simulator, reserved paths and recovery.
- `src/model/` — text-only Copilot SDK boundary, final live prompt and reply checks, interactive synthetic clients, shared fixture session identity and callbacks.
- `test/` — offline checks, device-flow protocol double, SDK fixture, disposable PostgreSQL and container integration, SSH deployment, protected backup and restore commands, rollback and capacity measurements, remote Edge launchers, native-tab history and isolated live restart proof with in-memory SDK request and reply comparisons.

## Environments

- [Active scope](docs/design-docs/design.md#1-purpose-and-scope): retain earlier tests; the bare-URL clone is not proof; one revised Alice read-only scratch clone that must show a password prompt; no anonymous fallback, new Edge proof, GitHub write, pull request, merge, repair, device code, or SDK prompt.
- [Windows development](package.json): Node 24, offline tests and headless Edge with separate profiles for retained protected proof.
- [Ubuntu CI](.github/workflows/ci.yml): Node 24, `npm ci` and `npm test --if-present`, database-independent and offline.
- [Offline boundaries](docs/design-docs/design.md#author-bound-git-checkout): tests may inject a base URL, loopback double, client factory and git spawn; no product fake options.
- [Deployment](test/remote.js): only `homeserver-dev`, Ubuntu 26, Node 24; trusted SSH, fresh `~/arena/c2/c2-UUID/`, `src`, `test` and package manifests only.
- [Isolation](test/database.js): `c2-` names, ports 4200–4299, rootless Docker ≤1 GB per container; only disposable synthetic test data on free loopback 4203–4299.
- [Live store](docs/design-docs/design.md#4-system-invariants): leave Ubuntu `c2-grants-db` running at `127.0.0.1:4202`; never export grants.
- [Web proof](test/browser.js): loopback backend or direct pinned `https://192.168.1.55:4201` with random per-run `X-C2-Key` via SSH on every LAN request; no tunnels.
- [Live boundary](docs/design-docs/design.md#author-bound-git-checkout): do not replay `https://github.com/dunalduck0/archon-lite-arena.git`; one revised Alice clone of `https://x-access-token@github.com/dunalduck0/archon-lite-arena.git` into a new empty `c2-v110-` directory on Ubuntu, with a helper-answered password prompt; record the branch and HEAD only if they match one authenticated API read; if that response is lost or the SHA differs, stop and do not clone again; no Bob clone; record 401 and stop that author.
- [Artifact and Markdown proof](docs/versions/plan-v0.6.md#milestones): Ubuntu integration and Windows Edge commands and expected outcomes.
- [Container proof](docs/versions/plan-v0.7.md#milestones): isolated non-root checks with pinned image, no network, secrets or host fallback.
- [Deployment and restore](docs/versions/plan-v1.0.md#milestones): retained protected operator modes, measured capacity, recovery and cleanup.
- [Verification](docs/exec-plans/active/plan.md#test-approach): current checks and owned cleanup on every exit; historical modes are not live permissions.
