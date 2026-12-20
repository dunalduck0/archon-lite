# Repository map

Archon-Lite v0.1 is a single-user Sessions app for durable text conversations with Copilot.

## Documents

- [Design](docs/design-docs/design.md): what the product must do and why, its components, contracts and flows. Written by `talk-feature`.
- [Plan](docs/exec-plans/active/plan.md): the order of work and its progress.
- [PR workflow](docs/pr-workflow.md): local-only rules for this arena task.
- [README](README.md): starting point and longer-term deployment goal.
- [Target index](docs/target/README.md), [design](docs/target/design-v1.0.md) and [UI](docs/target/ui-v1.0.md): read-only v1.0 direction, not current scope.
- [Edge probe](docs/design-docs/edge-ssh-probe.md): browser evidence and limits.

## Layout

<!-- The repository's folders and what each one holds. Only `code-feature` maintains this section: it updates it to match the folders before publishing each milestone. No other agent edits it. -->

- `src/web/` — loopback HTTP entry point and Sessions browser UI.
- `src/sessions/` — submission validation, queue and conversation context.
- `src/store/` — SQLite persistence and restart recovery.
- `src/model/` — text-only Copilot SDK boundary.
- `test/` — offline checks, SDK fixture and disposable Edge launchers.

## Environments

- Windows development and runtime: Node.js 24, Edge at `http://127.0.0.1:4201` only. Show the full session flow and restart persistence with isolated deterministic data, then separately demonstrate real text and follow-up with locally authenticated Copilot.
- Existing Ubuntu CI: Node.js 24; once packaged, `npm ci` and `npm test --if-present`. Use deterministic tests without Copilot credentials. CI does not demonstrate Edge or live SDK behavior. No server deployment in v0.1.
