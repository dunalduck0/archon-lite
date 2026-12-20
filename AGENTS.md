# Repository map

Archon-Lite arena c4 v0.1 is a Windows localhost browser chat backed by Copilot.

## Documents

- [Design](docs/design-docs/design.md): what the product must do and why, its components, contracts and flows. Written by `talk-feature`.
- [Plan](docs/exec-plans/active/plan.md): implementation order, verification and progress.
- [PR workflow](docs/pr-workflow.md): the arena's no-PR policy and release authority.
- [README](README.md): the arena starting point and long-term product direction.
- [Edge/SSH probe](docs/design-docs/edge-ssh-probe.md): prior disposable Edge evidence, not an app acceptance run.
- [v1.0 target index](docs/target/README.md), [target design](docs/target/design-v1.0.md) and [target UI](docs/target/ui-v1.0.md): immutable references for later versions, not c4 v0.1 requirements.
- Authoring references: [design skill](.github/skills/design/SKILL.md), [map template](.github/agent-templates/AGENTS.md), [design template](.github/agent-templates/design.md), and [default PR workflow](.github/agent-defaults/pr-workflow.md) (not used for this arena).
- Agent roles: [design](.github/agents/talk-feature.agent.md), [planning](.github/agents/plan-feature.agent.md), [implementation](.github/agents/code-feature.agent.md), [simplification](.github/agents/simplify-code.agent.md), [design review](.github/agents/review-design-docs.agent.md), [quality review](.github/agents/review-code-quality.agent.md), and [security review](.github/agents/review-code-security.agent.md).

## Layout

<!-- The repository's folders and what each one holds. Only `code-feature` maintains this section: it updates it to match the folders before publishing each milestone. No other agent edits it. -->

- `src/web/`: Browser chat page and client script.
- `src/server/`: Loopback HTTP endpoint and startup.
- `src/conversation/`: Shared transcript, turn admission, deadline, and recovery.
- `src/model/`: Model contract and restricted CLI/SDK adapter.
- `tests/`: Deterministic conversation and HTTP tests; Windows Edge, independent restriction checks, and synthetic live acceptance runners.

## Environments

- **Windows developer machine and runtime:** Develop and run the TypeScript/Node app on localhost only, on port 4400–4499 (prefer 4401). The normal path uses the installed, authenticated Copilot CLI.
- **Deterministic verification:** Inject a fake adapter for HTTP and UI fixtures; no Copilot account or service needed. On Windows, run Playwright with headless Microsoft Edge in a fresh disposable profile, never a personal profile.
- **Windows real integration:** Use only synthetic prompts to show a full reply and a contextual follow-up with the installed authenticated CLI. Separately check that the actual CLI/SDK configuration enforces no tools and fails closed. Check SDK-side retention before claiming anything beyond app-memory-only history.
- **Existing GitHub CI:** [Linux / Node.js 24](.github/workflows/ci.yml) runs the repository's package tests when present. It does not establish Windows Edge or authenticated Copilot acceptance. Ubuntu server deployment and SSH are not c4 v0.1 environments.
