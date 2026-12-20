# Repository map

Archon-Lite is a compact, local-first coding-agent harness with a browser UI; v0.6 designs session artifacts on top of v0.5 shared PostgreSQL Memory/session tools and v0.4 GitHub sign-in, admission and shared workspace identity, preserving explicit Windows standalone disk behavior.

## Documents

<!-- Link every document in the repository here, with one line on what it holds. Agents find documents through these links. Keep the three paths below as they are. -->

- [Design](docs/design-docs/design.md): what the product must do and why, its components, contracts and flows. Written by `talk-feature`.
- [Plan](docs/exec-plans/active/plan.md): the order of work and its progress. Written by `plan-feature`.
- [PR workflow](docs/pr-workflow.md): how reviews and PRs work.
- [README](README.md): repository starting point and versioning context.
- [Target index](docs/target/README.md): read-only destination and references for all versions.
- [Target design](docs/target/design-v1.0.md): read-only long-term behavior, component contracts and invariants; v0.6 does not adopt its unredacted artifact behavior.
- [Target UI](docs/target/ui-v1.0.md): read-only browser design and rendering safety; v0.6 adds minimal session artifacts, not the target file tree or HTML rendering.
- [Edge/SSH probe](docs/design-docs/edge-ssh-probe.md): evidence for Windows Edge and Ubuntu SSH; not an application test.
- [Saved v0.1 design](docs/versions/design-v0.1.md), [v0.1 plan and history](docs/versions/plan-v0.1.md), [arena report](docs/versions/report.md) and [proxy decisions](docs/versions/decisions.md): prior contracts, implementation evidence and arena boundaries.
- [Saved v0.2 design](docs/versions/design-v0.2.md) and [v0.2 plan and history](docs/versions/plan-v0.2.md): prior Ubuntu disk contracts and demonstrated LAN/restart/cleanup evidence.
- [Saved v0.3 design](docs/versions/design-v0.3.md) and [v0.3 plan and history](docs/versions/plan-v0.3.md): real PostgreSQL, independent Edge/SQL correlation, restart, deduplication and cleanup evidence.
- [Saved v0.4 design](docs/versions/design-v0.4.md) and [v0.4 plan and history](docs/versions/plan-v0.4.md): shared identity, FIFO, author controls and independent Edge/SQL evidence.
- [Saved v0.5 design](docs/versions/design-v0.5.md) and [v0.5 plan and history](docs/versions/plan-v0.5.md): shared Memory, session tools and prior completion evidence; current v0.6 design evolves in place.
- [Map template](.github/agent-templates/AGENTS.md), [design template](.github/agent-templates/design.md) and [default PR workflow](.github/agent-defaults/pr-workflow.md): starting templates and baseline.
- [Design skill](.github/skills/design/SKILL.md): feature design and planning handoff.
- [Agent instructions](.github/agents/talk-feature.agent.md), [planning instructions](.github/agents/plan-feature.agent.md), [implementation instructions](.github/agents/code-feature.agent.md), [design reviewer](.github/agents/review-design-docs.agent.md), [quality reviewer](.github/agents/review-code-quality.agent.md), [security reviewer](.github/agents/review-code-security.agent.md) and [simplification instructions](.github/agents/simplify-code.agent.md): agent roles.
- [CI workflow](.github/workflows/ci.yml): Linux Node 24 checks when a package exists.
- [UI reference license](docs/target/ui-references/librechat/LICENSE): license for the visual references linked by the target UI.

## Layout

<!-- The repository's folders and what each one holds. Only `code-feature` maintains this section: it updates it to match the folders before publishing each milestone. No other agent edits it. -->

- `web/`: browser entry, ordinary session links and inert rendering; `web/assets/` holds styles and the safe artifact renderer.
- `src/web/`: Express HTTP routes, listener configuration and service entry point.
- `src/identity/`: GitHub OAuth boundary, admission, opaque browser sessions and roster.
- `src/sessions/`: lifecycle, durable acknowledgment, shared turns/FIFO, ordered history and author-only controls.
- `src/store/`: Store selection and atomic disk storage; `src/store/postgres/` holds transactional PostgreSQL storage and recovery.
- `src/memory/`: shared PostgreSQL-only entries, search/query/read and idempotent attributed writes.
- `src/artifacts/`: explicit session-scoped typed artifacts, redaction and immutable replay metadata; Store provides disk and PostgreSQL persistence.
- `src/agent/`: real Copilot SDK adapter, per-author shared clients and explicit mode selection; `src/agent/fixture/` is the deterministic stand-in and `src/agent/tools/` holds scoped session handlers.
- `scripts/`: Windows-to-Ubuntu strict SSH/scp deployment and the transferred Ubuntu process/ownership helper.
- `test/`: offline Node tests, shared identity/turn checks, real-process helpers and disposable Edge integration for Windows and Ubuntu.
- `docs/`: working design, active execution plan, read-only target and arena reports.
- `.github/`: CI and agent instructions/templates; `node_modules/` is generated and ignored.

## Environments

| Environment | What runs here and what it must show |
|---|---|
| Windows developer machine (standalone preserved; Edge client) | Arena contestant `c5`; branch `arena/c5-mai` from `origin/arena/base`. Windows is the only authoring Git worktree. Run the real Node/Express service locally at `127.0.0.1:4500` by default (loopback, ports `4500–4599`); preserve explicit standalone disk mode and `npm test`, `npm run typecheck`, `npm run test:browser` and `npm run smoke:sdk`. Use disposable headless Microsoft Edge through Playwright for Windows-local checks and shared LAN interaction with `http://192.168.1.55:4501`. Show sessions, ordered updates, Stop/Resume and durable history; independently correlate an Edge nonce, identities and IDs with Ubuntu PostgreSQL/backend over SSH. v0.5 exercised home search/list and Memory/notes; v0.6 must exercise session artifact list/read and inert rendering, plus standalone disk retry/restart. Use explicit GitHub OAuth and SDK stand-ins; live OAuth/HTTPS and Ubuntu SDK authentication are outstanding. Prefix owned resources `c5-`; clean owned browser profiles/processes. |
| Ubuntu `homeserver-dev` over SSH (shared hosting and verification) | From Windows use strict host verification and noninteractive SSH/scp only to `homeserver-dev`; no sudo or forwarding (`ClearAllForwardings=yes` for Windows OpenSSH 9.5; host forwarding is disabled). Transfer source to `~/arena/c5/` via read-only clone/pull or `scp`; Windows remains the only authoring Git worktree. Run the same real Node/Express app at `192.168.1.55:4501`, never `0.0.0.0`; use ports `4500–4599` and prefix `c5-`. Use real PostgreSQL 17 in rootless Docker 29, no sudo; PostgreSQL container/database/volume names use `c5-postgres` prefix, private `127.0.0.1:4502`, maximum 1 GB container memory, and a persistent owned volume. Ubuntu deploy/test defaults to PostgreSQL and shared identity; no disk fallback. Verify readiness, independent SSH SQL/backend correlation of Edge nonce/IDs/author, ordered history, admission/turns, Stop/Resume and restart durability. v0.5 Memory/note attribution/retry/filter checks remain; v0.6 must correlate artifact actor/run, typed content, retry and restart in PostgreSQL/Edge. Clean owned app/container/volume/listeners/staging and Edge data on completion or failure; preserve unrelated resources. [v0.3 history](docs/versions/plan-v0.3.md) demonstrated PostgreSQL hosting/cleanup; [v0.4](docs/versions/plan-v0.4.md) demonstrated identity. Ubuntu bundled SDK runtime starts without usable credentials; use explicit Fixture for repeatable database/UI checks, never transfer credentials or use host login. |
| GitHub Actions / CI | Existing Ubuntu/Node 24 workflow runs `npm ci` and `npm test --if-present` when `package.json` exists; the manifest exists and the offline Node suite is wired to it. The [v0.1 plan history](docs/versions/plan-v0.1.md) records equivalent isolated Ubuntu Node 24 tests; v0.3 [report](docs/versions/report.md) records CI on `1edf9c9`. v0.4 CI succeeded at `50621888032`; v0.5 SHA `5736c5657205918f83e32ac6ae4da3910e747e44` was reported committed/pushed with CI queued and 31 tests plus real Edge/Ubuntu PostgreSQL/Memory/notes passed; queued CI is not a green result. Real PostgreSQL integration must be demonstrated separately on Ubuntu; CI must not silently skip a required database check or claim disk tests as PostgreSQL proof. No live GitHub writes except the parent’s branch push; no PRs or local commits by this agent. Parent snapshots, reports, commits and pushes. Use stand-ins for GitHub OAuth and external SDK; OAuth operator setup/live proof and HTTPS remain outstanding. |
