# Repository map

Archon-Lite arena c4 v0.2 extends Windows localhost Copilot chat with single-operator Ubuntu LAN HTTPS and a disk-backed transcript.

## Documents

- [Design](docs/design-docs/design.md): what the product must do and why, its components, contracts and flows. Written by `talk-feature`.
- [Plan](docs/exec-plans/active/plan.md): roadmap, execution policy and release history.
- [Hosted chat plan](docs/exec-plans/active/hosted-chat.md): v0.2 ownership, acceptance and progress.
- [PR workflow](docs/pr-workflow.md): the arena's no-PR policy and release authority.
- [README](README.md): the arena starting point and long-term product direction.
- [Edge/SSH probe](docs/design-docs/edge-ssh-probe.md): prior disposable Edge evidence, not an app acceptance run.
- [v1.0 target index](docs/target/README.md), [target design](docs/target/design-v1.0.md) and [target UI](docs/target/ui-v1.0.md): immutable references, not c4 v0.2 requirements.
- Released v0.1: [design snapshot](docs/versions/design-v0.1.md), [plan snapshot](docs/versions/plan-v0.1.md), [release evidence](docs/versions/report.md) and [proxy decisions](docs/versions/decisions.md).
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

- **Windows developer machine and local runtime:** Keep the v0.1 HTTP loopback path on ports 4400–4499 (prefer 4401), with the installed authenticated CLI and an in-memory transcript. Verify local behavior remains unchanged; real checks use synthetic prompts and keep restriction evidence separate from reply evidence.
- **Ubuntu hosted runtime:** Keep deployment and all app/CLI scratch and state under `~/arena/c4`, without sudo. Only the [arena exception](docs/design-docs/design.md#decisions) permits explicit in-place use of `copilot-dev`'s existing login through its provider; never move the token or fall back. Qualify project-local CLI 1.0.129 independently. Serve only `https://192.168.1.55:4434` directly without forwarding. Verify a real reply, contextual follow-up and Ubuntu server restart in one disposable Edge run; clean up owned resources.
- **Deterministic verification and Windows Edge:** Fake adapter fixtures need no Copilot account or service. Use synthetic data in a fresh disposable headless Edge profile, never a personal profile. For the hosted check, connect directly to Ubuntu with only the test certificate's SPKI pinned; do not bypass certificate validation broadly.
- **Existing GitHub CI:** [Linux / Node.js 24](.github/workflows/ci.yml) runs the repository's package tests. It does not establish Edge, LAN HTTPS, authenticated Copilot or Ubuntu deployment acceptance.
