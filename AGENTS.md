# Repository map

Archon-Lite is a compact, local-first coding-agent harness with a browser UI; v0.7 evolves a durable per-run PR intent ledger and linked/pending session status into a production GitHub adapter limited to two scratch repos, with tests-only fakes and live proof for every requirement, preserving v0.6 session artifacts, v0.5 shared PostgreSQL Memory/session tools and v0.4 identity, with explicit Windows standalone disk behavior.

## Documents

<!-- Link every document in the repository here, with one line on what it holds. Agents find documents through these links. Keep the three paths below as they are. -->

- [Design](docs/design-docs/design.md): what the product must do and why, its components, contracts and flows. Written by `talk-feature`.
- [Plan](docs/exec-plans/active/plan.md): the order of work and its progress. Written by `plan-feature`.
- [PR workflow](docs/pr-workflow.md): how reviews and PRs work; unchanged arena publication exception, distinct from product scratch PR evidence.
- [README](README.md): repository starting point and versioning context.
- [Target index](docs/target/README.md): read-only destination and references for all versions.
- [Target design](docs/target/design-v1.0.md): read-only long-term behavior, component contracts and invariants; v0.7 adds scratch-only live PR creation, not automatic repair/merge, dev containers or unredacted artifacts; v1 requires independent reviewer confirmation of the entire target design/UI, conformance rows later.
- [Target UI](docs/target/ui-v1.0.md): read-only browser design and rendering safety; v0.7 adds minimal linked PR/pending status, not the full target PR menu, file tree or HTML rendering.
- [Edge/SSH probe](docs/design-docs/edge-ssh-probe.md): evidence for Windows Edge and Ubuntu SSH; not an application test.
- [Saved v0.1 design](docs/versions/design-v0.1.md), [v0.1 plan and history](docs/versions/plan-v0.1.md), [arena report](docs/versions/report.md) and [proxy decisions](docs/versions/decisions.md): prior contracts, implementation evidence and arena boundaries.
- [Saved v0.2 design](docs/versions/design-v0.2.md) and [v0.2 plan and history](docs/versions/plan-v0.2.md): prior Ubuntu disk contracts and demonstrated LAN/restart/cleanup evidence.
- [Saved v0.3 design](docs/versions/design-v0.3.md) and [v0.3 plan and history](docs/versions/plan-v0.3.md): real PostgreSQL, independent Edge/SQL correlation, restart, deduplication and cleanup evidence.
- [Saved v0.4 design](docs/versions/design-v0.4.md) and [v0.4 plan and history](docs/versions/plan-v0.4.md): shared identity, FIFO, author controls and independent Edge/SQL evidence.
- [Saved v0.5 design](docs/versions/design-v0.5.md) and [v0.5 plan and history](docs/versions/plan-v0.5.md): shared Memory, session tools and prior completion evidence.
- [Saved v0.6 design](docs/versions/design-v0.6.md) and [v0.6 plan and history](docs/versions/plan-v0.6.md): real shared Edge/SQL artifacts, safe Markdown/JSON and restart evidence.
- [Saved v0.7 design](docs/versions/design-v0.7.md) and [v0.7 plan and history](docs/versions/plan-v0.7.md): durable scratch PR intent, DEVICE grants and exact-SHA observation.
- [Map template](.github/agent-templates/AGENTS.md), [design template](.github/agent-templates/design.md) and [default PR workflow](.github/agent-defaults/pr-workflow.md): starting templates and baseline.
- [Design skill](.github/skills/design/SKILL.md): feature design and planning handoff.
- [Agent instructions](.github/agents/talk-feature.agent.md), [planning instructions](.github/agents/plan-feature.agent.md), [implementation instructions](.github/agents/code-feature.agent.md), [design reviewer](.github/agents/review-design-docs.agent.md), [quality reviewer](.github/agents/review-code-quality.agent.md), [security reviewer](.github/agents/review-code-security.agent.md) and [simplification instructions](.github/agents/simplify-code.agent.md): agent roles.
- [CI workflow](.github/workflows/ci.yml): Linux Node 24 checks when a package exists.
- [UI reference license](docs/target/ui-references/librechat/LICENSE): license for the visual references linked by the target UI.

## Layout

<!-- The repository's folders and what each one holds. Only `code-feature` maintains this section: it updates it to match the folders before publishing each milestone. No other agent edits it. -->

- `web/`: browser entry, ordinary session links and inert rendering; `web/assets/` holds styles and the safe artifact renderer.
- `src/web/`: Express HTTP routes, listener configuration and service entry point.
- `src/identity/`: GitHub OAuth DEVICE boundary, encrypted per-author grants, admission, opaque browser sessions and roster.
- `src/sessions/`: lifecycle, durable acknowledgment, shared turns/FIFO, ordered history and author-only controls.
- `src/store/`: Store selection and atomic disk storage; `src/store/postgres/` holds transactional PostgreSQL storage and recovery.
- `src/memory/`: shared PostgreSQL-only entries, search/query/read and idempotent attributed writes.
- `src/artifacts/`: explicit session-scoped typed artifacts, redaction and immutable replay metadata; Store provides disk and PostgreSQL persistence.
- `src/pull-requests/`: real scratch GitHub adapter plus test-injected simulator, PR intent reconciliation, exclusive associations and exact-SHA CI observation; the standalone disk ledger is separate from ordinary session projections.
- `src/agent/`: real Copilot SDK adapter, per-author shared clients and explicit mode selection; `src/agent/fixture/` is the deterministic stand-in and `src/agent/tools/` holds scoped session handlers.
- `scripts/`: Windows-to-Ubuntu strict SSH/scp deployment, the transferred Ubuntu process/ownership helper and live sign-in/PR verification operator helper.
- `test/`: offline Node tests, shared identity/turn checks, real-process helpers and disposable Edge integration for Windows and Ubuntu.
- `docs/`: working design, active execution plan, read-only target and arena reports.
- `.github/`: CI and agent instructions/templates; `node_modules/` is generated and ignored.

## Environments

| Environment | What runs here and what it must show |
|---|---|
| Windows developer machine (standalone preserved; Edge client) | Arena contestant `c5`; branch `arena/c5-mai` from `origin/arena/base`. Windows is the only authoring Git worktree. Run the real Node/Express service locally at `127.0.0.1:4500` by default (loopback, ports `4500–4599`); preserve explicit standalone disk mode and `npm test`, `npm run typecheck`, `npm run test:browser` and `npm run smoke:sdk`. Use disposable headless Microsoft Edge through Playwright for Windows-local checks and shared LAN interaction with `http://192.168.1.55:4501`. Independently correlate an Edge nonce, identities and IDs with Ubuntu PostgreSQL/backend over SSH. Prefix owned resources `c5-`; clean owned browser profiles/processes. |
| Ubuntu `homeserver-dev` over SSH (shared hosting and verification) | From Windows use strict host verification and noninteractive SSH/scp only to `homeserver-dev`; no sudo or forwarding (`ClearAllForwardings=yes` for Windows OpenSSH 9.5; host forwarding is disabled). Transfer source to `~/arena/c5/` via read-only clone/pull or `scp`; Windows remains the only authoring Git worktree. Run the same real Node/Express app at `192.168.1.55:4501`, never `0.0.0.0`; use ports `4500–4599` and prefix `c5-`. Use real PostgreSQL 17 in rootless Docker 29, no sudo; PostgreSQL container/database/volume names use `c5-postgres` prefix, private `127.0.0.1:4502`, maximum 1 GB container memory, and a persistent owned volume. Ubuntu deploy/test defaults to PostgreSQL and shared identity; no disk fallback. Verify readiness, independent SSH SQL/backend correlation of Edge nonce/IDs/author, ordered history, admission/turns, Stop/Resume and restart durability. v0.6 demonstrated artifact actor/run, typed content, retry and restart in PostgreSQL/Edge; retain Memory/note checks. v0.7 must correlate durable intent/PR association and exact SHA, retry/reconciliation and linked/pending UI across restarts using real scratch operations as well as existing fakes. Clean owned app/container/volume/listeners/staging and Edge data on completion or failure; preserve unrelated resources. [v0.3 history](docs/versions/plan-v0.3.md) demonstrated PostgreSQL hosting/cleanup; [v0.4](docs/versions/plan-v0.4.md) demonstrated identity. Ubuntu bundled SDK runtime starts without usable credentials; explicit Fixture is allowed for repeatable tests, not live proof; never transfer credentials or use host login. |
| GitHub Actions / CI | Existing Ubuntu/Node 24 workflow runs `npm ci` and `npm test --if-present` when `package.json` exists; the manifest exists and the offline Node suite is wired to it. The [v0.1 plan history](docs/versions/plan-v0.1.md) records equivalent isolated Ubuntu Node 24 tests; v0.3 [report](docs/versions/report.md) records CI on `1edf9c9`. v0.4 CI succeeded at `50621888032`; v0.5 CI succeeded at `50637779790` (SHA `5736c5657205918f83e32ac6ae4da3910e747e44`), with 31 tests plus real Edge/Ubuntu PostgreSQL/Memory/notes. v0.6 committed at `8507d3bd1888bf254c7a83b0303154a80a654019`, CI `50650326361` succeeded, 47 tests passed and real shared Edge/SQL artifacts plus safe Markdown/JSON were verified. Real PostgreSQL integration must be demonstrated separately on Ubuntu; CI must not silently skip a required database check or claim disk tests as PostgreSQL proof. No agent PRs or local commits; parent alone writes the GitHub main arena branch and owns snapshots, reports, commits and pushes. Product GitHub operations are allowed only in the scratch repos below. Unit fakes may remain; GitHubPR must be real in production. |
| GitHub scratch repos (live product proof) | Alice `dunalduck0/archon-lite-arena` (public, PR to `main`, passing test, one review, up-to-date); Bob `dunalduck2/archon-lite-arena-bob` (personal account, PR to `main`). Never use the managed Bob account or repository. Use existing `c5/...` heads and product DEVICE grants only (shared client ID `Ov23lir7EqEd0valI9UY`); never Windows `COPILOT_GH_ACCOUNT` variables or copied tokens. No browser PR writes, automatic repair/merge or agent publication PRs. |
