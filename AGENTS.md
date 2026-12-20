# Repository map

Archon-Lite is a compact, local-first coding-agent harness with a browser UI; v0.2 retains Windows-local behavior and runs the same real service on Ubuntu over LAN, growing toward a self-hosted Sessions service.

## Documents

<!-- Link every document in the repository here, with one line on what it holds. Agents find documents through these links. Keep the three paths below as they are. -->

- [Design](docs/design-docs/design.md): what the product must do and why, its components, contracts and flows. Written by `talk-feature`.
- [Plan](docs/exec-plans/active/plan.md): the order of work and its progress. Written by `plan-feature`.
- [PR workflow](docs/pr-workflow.md): how reviews and PRs work.
- [README](README.md): repository starting point and versioning context.
- [Target index](docs/target/README.md): read-only destination and references for all versions.
- [Target design](docs/target/design-v1.0.md): long-term behavior, component contracts and invariants; not v0.2 scope.
- [Target UI](docs/target/ui-v1.0.md): browser design and rendering safety; not all required in v0.2.
- [Edge/SSH probe](docs/design-docs/edge-ssh-probe.md): evidence for Windows Edge and Ubuntu SSH; not an application test.
- [Saved v0.1 design](docs/versions/design-v0.1.md), [v0.1 plan and history](docs/versions/plan-v0.1.md), [arena report](docs/versions/report.md) and [proxy decisions](docs/versions/decisions.md): prior contracts, implementation evidence and arena boundaries.
- [Map template](.github/agent-templates/AGENTS.md), [design template](.github/agent-templates/design.md) and [default PR workflow](.github/agent-defaults/pr-workflow.md): starting templates and baseline.
- [Design skill](.github/skills/design/SKILL.md): feature design and planning handoff.
- [Agent instructions](.github/agents/talk-feature.agent.md), [planning instructions](.github/agents/plan-feature.agent.md), [implementation instructions](.github/agents/code-feature.agent.md), [design reviewer](.github/agents/review-design-docs.agent.md), [quality reviewer](.github/agents/review-code-quality.agent.md), [security reviewer](.github/agents/review-code-security.agent.md) and [simplification instructions](.github/agents/simplify-code.agent.md): agent roles.
- [CI workflow](.github/workflows/ci.yml): Linux Node 24 checks when a package exists.
- [UI reference license](docs/target/ui-references/librechat/LICENSE): license for the visual references linked by the target UI.

## Layout

<!-- The repository's folders and what each one holds. Only `code-feature` maintains this section: it updates it to match the folders before publishing each milestone. No other agent edits it. -->

- `web/`: browser entry, ordinary session links and inert rendering; `web/assets/` holds styles.
- `src/web/`: Express HTTP routes, listener configuration and service entry point.
- `src/sessions/`: lifecycle, durable acknowledgment, ordered history and Stop.
- `src/store/`: atomic file-backed session/run storage and restart recovery.
- `src/agent/`: real Copilot SDK adapter and explicit mode selection; `src/agent/fixture/` is the deterministic stand-in.
- `scripts/`: Windows-to-Ubuntu strict SSH/scp deployment and the transferred Ubuntu process/ownership helper.
- `test/`: offline Node tests, real-process helpers and disposable Edge integration for Windows and Ubuntu.
- `docs/`: working design, active execution plan, read-only target and arena reports.
- `.github/`: CI and agent instructions/templates; `node_modules/` is generated and ignored.

## Environments

| Environment | What runs here and what it must show |
|---|---|
| Windows developer machine (v0.1 preserved; v0.2 Edge client) | Arena contestant `c5`; branch `arena/c5-mai` from `origin/arena/base`. The Windows Git worktree is the only authoring worktree. Run the real Node/Express service locally at `127.0.0.1:4500` by default (loopback, ports `4500–4599`); retain `npm test`, `npm run typecheck`, `npm run test:browser` and `npm run smoke:sdk`. Use actual disposable headless Microsoft Edge through Playwright for Windows-local checks and v0.2 LAN interaction with `http://192.168.1.55:4501`. Show session creation, task submission, ordered updates, Stop and durable history after restart; for v0.2 also independently correlate an Edge action with Ubuntu disk/backend state. Prefix owned resources `c5-`; clean owned browser profiles and processes. |
| Ubuntu `homeserver-dev` over SSH (v0.2 hosting and verification) | From Windows use strict host verification and noninteractive SSH only to `homeserver-dev`; no sudo, no tunnels (`DisableForwarding yes`). Transfer source to `~/arena/c5/` via read-only clone/pull or `scp`; Windows remains the only authoring Git worktree. Run the same real Node/Express app at `192.168.1.55:4501`, never `0.0.0.0`; use ports `4500–4599`, prefix `c5-`, and durable disk outside source control. Verify Ubuntu readiness and independently inspect disk/backend over SSH for the nonce originating in Windows Edge. Separately verify Ubuntu real SDK runtime/auth; if unavailable, explicitly select Fixture for repeatable end-to-end checks and report why and outstanding proof. Stop/clean owned services and temporary data on completion or failure, preserving unrelated resources. Any future database binds only `127.0.0.1`; PostgreSQL is not in v0.2. The [probe](docs/design-docs/edge-ssh-probe.md) demonstrated Edge and SSH separately, not application hosting. |
| GitHub Actions / CI | Existing Ubuntu/Node 24 workflow runs `npm ci` and `npm test --if-present` when `package.json` exists; the manifest exists and the offline Node suite is wired to it. The [v0.1 plan history](docs/versions/plan-v0.1.md) records equivalent isolated Ubuntu Node 24 tests; remote CI on a published implementation SHA is separate evidence. No live GitHub writes except the parent’s branch push; no PRs or local commits by this agent. Parent snapshots, reports, commits and pushes. Use stand-ins for GitHub behavior. |
