# Repository map

Archon-Lite is a compact, local-first coding-agent harness with a browser UI; v0.1 runs on Windows and grows toward a self-hosted Ubuntu Sessions service.

## Documents

<!-- Link every document in the repository here, with one line on what it holds. Agents find documents through these links. Keep the three paths below as they are. -->

- [Design](docs/design-docs/design.md): what the product must do and why, its components, contracts and flows. Written by `talk-feature`.
- [Plan](docs/exec-plans/active/plan.md): the order of work and its progress. Written by `plan-feature`.
- [PR workflow](docs/pr-workflow.md): how reviews and PRs work.
- [README](README.md): repository starting point and versioning context.
- [Target index](docs/target/README.md): read-only destination and references for all versions.
- [Target design](docs/target/design-v1.0.md): long-term behavior, component contracts and invariants; not v0.1 scope.
- [Target UI](docs/target/ui-v1.0.md): browser design and rendering safety; not all required in v0.1.
- [Edge/SSH probe](docs/design-docs/edge-ssh-probe.md): evidence for Windows Edge and Ubuntu SSH; not an application test.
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
- `test/`: offline Node tests, real-process helpers and disposable Edge integration.
- `docs/`: working design, active execution plan, read-only target and arena reports.
- `.github/`: CI and agent instructions/templates; `node_modules/` is generated and ignored.

## Environments

| Environment | What runs here and what it must show |
|---|---|
| Windows developer machine (v0.1) | Arena contestant `c5`; branch `arena/c5-mai` from `origin/arena/base`. The Windows Git worktree is the only one. Run the real Node/Express service locally; use a disposable headless Microsoft Edge profile through Playwright to exercise the real browser-to-service flow. Use loopback and ports `4500–4599`; prefix arena resources `c5-`. Show session creation, task submission, live updates, Stop and durable history after restart. |
| Ubuntu over SSH (available; later version for app hosting) | Use noninteractive, read-only SSH from Windows with strict host verification. The Node/Express service must remain Ubuntu-compatible; v0.1 does not require deploying or running it there. The [probe](docs/design-docs/edge-ssh-probe.md) demonstrates SSH and disposable Edge separately, not the application or patch transfer. |
| GitHub Actions / CI | Existing Ubuntu/Node 24 workflow runs `npm ci` and `npm test --if-present` when `package.json` exists; currently no package exists so it skips tests. v0.1 should expose its automated tests through that command. No live GitHub writes; use test stand-ins for GitHub behavior. No PRs in this arena; local commits only, when requested. |
