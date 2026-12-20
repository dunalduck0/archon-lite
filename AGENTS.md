# Repository map

Archon-Lite arena c4 v0.3 keeps Windows localhost Copilot chat and single-operator Ubuntu LAN HTTPS, and moves hosted transcript storage from disk snapshots to private PostgreSQL.

## Documents

- [Design](docs/design-docs/design.md): what the product must do and why, its components, contracts and flows. Written by `talk-feature`.
- [Plan](docs/exec-plans/active/plan.md): roadmap, execution policy and release history.
- [Hosted chat plan](docs/exec-plans/active/hosted-chat.md): v0.2 ownership, acceptance and progress.
- [PostgreSQL cutover plan](docs/exec-plans/active/postgres.md): v0.3 storage, import and restart acceptance.
- [PR workflow](docs/pr-workflow.md): the arena's no-PR policy and release authority.
- [README](README.md): the arena starting point and long-term product direction.
- [Edge/SSH probe](docs/design-docs/edge-ssh-probe.md): prior disposable Edge evidence, not an app acceptance run.
- [v1.0 target index](docs/target/README.md), [target design](docs/target/design-v1.0.md) and [target UI](docs/target/ui-v1.0.md): immutable references, not c4 v0.3 requirements.
- Released v0.1: [design snapshot](docs/versions/design-v0.1.md), [plan snapshot](docs/versions/plan-v0.1.md), [release evidence](docs/versions/report.md) and [proxy decisions](docs/versions/decisions.md).
- Released v0.2 (`ede0cae`): [design snapshot](docs/versions/design-v0.2.md), [plan snapshot](docs/versions/plan-v0.2.md) and [release evidence](docs/versions/report.md#v02--ubuntu-https-and-disk-history).
- Authoring references: [design skill](.github/skills/design/SKILL.md), [map template](.github/agent-templates/AGENTS.md), [design template](.github/agent-templates/design.md), and [default PR workflow](.github/agent-defaults/pr-workflow.md) (not used for this arena).
- Agent roles: [design](.github/agents/talk-feature.agent.md), [planning](.github/agents/plan-feature.agent.md), [implementation](.github/agents/code-feature.agent.md), [simplification](.github/agents/simplify-code.agent.md), [design review](.github/agents/review-design-docs.agent.md), [quality review](.github/agents/review-code-quality.agent.md), and [security review](.github/agents/review-code-security.agent.md).

## Layout

<!-- The repository's folders and what each one holds. Only `code-feature` maintains this section: it updates it to match the folders before publishing each milestone. No other agent edits it. -->

- `src/web/`: Browser chat page and client script.
- `src/server/`: Loopback HTTP and hosted HTTPS endpoints, private hosted configuration and startup.
- `src/conversation/`: Turn admission, deadlines, recovery, PostgreSQL snapshot store and offline v0.2 import.
- `src/model/`: Model contract and restricted CLI/SDK adapter.
- `tests/`: Deterministic conversation and HTTP tests; Windows Edge and restriction checks; Ubuntu PostgreSQL faults, migration, persistence and live restart supervision.

## Environments

- **Windows developer machine and local runtime:** Keep the v0.1 HTTP loopback path on ports 4400–4499 (prefer 4401), with the installed authenticated CLI and an in-memory transcript. Verify local behavior remains unchanged; real checks use synthetic prompts and keep restriction evidence separate from reply evidence.
- **Ubuntu hosted runtime and PostgreSQL integration:** Keep deployment and app/CLI scratch and state under `~/arena/c4`; no sudo. Use the installed `postgres:17-alpine` image in rootless Docker with only c4-prefixed container, database and private persistent volume, a memory cap of at most 1 GB and host bind `127.0.0.1:4435` (choose a free port in 4400–4499 if occupied). Keep database credentials private and preserve intended data during cleanup. Exercise writer contention, DB unavailability, migration and app/container restarts against actual PostgreSQL. Only the [arena exception](docs/design-docs/design.md#decisions) permits explicit in-place use of `copilot-dev`'s existing login through its provider; never move the token or fall back. Qualify project-local CLI 1.0.129 independently. Serve only `https://192.168.1.55:4434` directly without forwarding.
- **Deterministic verification and Windows Edge:** Fake adapter fixtures need no Copilot account or service and do not replace actual hosted storage in Ubuntu integration checks. Use synthetic data in a fresh disposable headless Edge profile, never a personal profile. In one hosted run verify a real reply, contextual follow-up and Ubuntu app restart against PostgreSQL. Connect directly with only the test certificate's SPKI pinned; do not bypass certificate validation broadly.
- **Existing GitHub CI:** [Linux / Node.js 24](.github/workflows/ci.yml) runs the repository's package tests. It does not establish actual Ubuntu PostgreSQL, Edge, LAN HTTPS, authenticated Copilot or hosted deployment acceptance.
