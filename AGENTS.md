# Archon-Lite Repository Map

Archon-Lite is a self-hosted coding agent that a small team shares through one browser interface, Sessions, on an Ubuntu 26 server.

## Design and planning handoff

The owning session dispatches the authors in sequence, not through nested calls or Stop hooks. For "design and plan", run `talk-feature`; after it writes or changes `DESIGN`, stop for explicit user approval. A "no" continues design discussion. A "yes" returns control to the owning session; it hashes the saved design inputs, supplies `design-approved:sha256:<digest>` in the planner kickoff, and starts `plan-feature`. `talk-feature` never dispatches the planner. Planning alone starts with `plan-feature` only on an explicitly approved design.

1. If the planner reports `Design blocker:`, send the issue, original scope, settled decisions, evidence and actual design-write authority to `talk-feature`. Relay only questions that block planning. The user's answer counts as approval of the confirmed in-scope design delta: save it, mark the blocker resolved and hand back to the owning session to resume `plan-feature` without asking for approval again.
2. An explicit request to design and plan carries design-write authority through this loop for user-confirmed, in-scope design changes, unless the user holds design edits. The designer first decides whether each answer changes durable design intent, records only that delta without a second prompt, and returns planning, verification, delivery or implementation details to their owner. Planning alone, proposals and generic agreement grant no design-write authority; request permission for any needed change.
3. Resume `plan-feature` once the user approves the design, or once the saved design settles a blocker and that answer's approval is recorded. A proposed default or a design decision held only in conversation is not a resolution. Pass the clarification, disposition, design references and prior work. Reuse the same author contexts when available; otherwise pass a concise handoff. Retry once per underlying issue. If unresolved or repeated, surface the blocker and what is still needed instead of cycling.
4. Preserve required checks, reviews and delivery holds. Stop on tool, environment or review failures; never infer plan approval, implementation or merge authority from a handoff.

## Document Map

- [Design](docs/design-docs/design.md) (`DESIGN`): product decisions, assumptions, mechanisms, component contracts, flows and invariants.
- [UI design](docs/design-docs/ui.md): Sessions pages, theme, artifact browsing and rendering safety, with reference screenshots; part of `DESIGN`.
- [Comparison with Archon](docs/design-docs/archon-comparison.md): how Archon at `e2ca482` informs the design's decisions and what Lite keeps or changes; part of `DESIGN`.
- [Edge and SSH probe](docs/design-docs/edge-ssh-probe.md): live release-test procedure for the disposable Windows Edge profile and the Ubuntu server.
- [Execution plan](docs/exec-plans/active/plan.md) (`PLAN`): roadmap, current release, sequencing, approval, enforcement and progress evidence.
- [Review and PR lifecycle](docs/review-pr-lifecycle.md) (`LIFECYCLE`): the whole review and PR sequence, from draft PR to merge.
- [README](README.md): repository overview and the PostgreSQL image mirror used by CI.
- [Operations](docs/operations.md): setup, secrets, sign-in, deployment, live checks, backup, restore and rollback; future operator steps belong here.

The `DESIGN` and `LIFECYCLE` paths are fixed on purpose: custom agents and hooks reference them by exactly these paths. Agents must not rename, move or split these files, add alternative policy files or redirect these links. For `PLAN`, only the `plan.md` entry point and the `docs/exec-plans/active/` folder are fixed; it may link `plan-<slug>.md` files in that folder. Changing a path requires an explicit owner decision and matching updates to every agent definitions block and the hooks.

The design approval revision is the SHA-256 digest of the sorted `docs/design-docs/*.md` inputs. For each input in relative-path order, hash its UTF-8 path bytes, a NUL byte, the file bytes and a final NUL byte. This binds linked UI and evidence documents to the approval as well as `design.md`.

## Agents

- [talk-feature](.github/agents/talk-feature.agent.md) records design decisions.
- [plan-feature](.github/agents/plan-feature.agent.md) updates `PLAN`, acceptance evidence and the test approach.
- [code-feature](.github/agents/code-feature.agent.md) implements approved assignments; [simplify-code](.github/agents/simplify-code.agent.md) checks the change for unnecessary complexity.
- [review-design-docs](.github/agents/review-design-docs.agent.md), [review-code-quality](.github/agents/review-code-quality.agent.md) and [review-code-security](.github/agents/review-code-security.agent.md) review written and implementation changes.

## Layout

<!-- Only code-feature updates this section to match the repository folders before publishing each milestone. -->

- `src/server/`: Node HTTPS entry point and the operator-only PostgreSQL readiness adapter.
- `src/identity/`: GitHub device-flow sign-in, roster admission, browser sessions, Identity's PostgreSQL migrations, redaction and the operator `admin` command.
- `src/redaction/`: shared entry-point redaction for Identity and Sessions, with bounded text and decoded JSON APIs.
- `src/web/`: sign-in, not-admitted and signed-in pages, sign-out, local styles and HTTP routing.
- `deploy/`: rootless Docker deployment, restricted PostgreSQL roles and socket authentication, Identity settings and operator roster service, image build, backup and isolated restoration.
- `tests/web/`: HTTP, page and browser sign-in/sign-out contract tests.
- `tests/identity/`: Identity tests against real PostgreSQL 17 with a local fake GitHub; shared helpers.
- `tests/redaction/`: shared text, decoded JSON and fail-closed logging tests using the real pinned redact package.
- `tests/deployment/`: real PostgreSQL and private deployment contract tests.
- `.github/workflows/`: Linux CI runs `npm ci` then `npm run gate` with real PostgreSQL 17; also owns the PostgreSQL mirror.
- `docs/`: product design, plans, operations and PR workflow; `docs/design-docs/ui-references/` holds reference images.

## Environments

| Environment | What it is | What you can do with it |
|---|---|---|
| Windows machine | Runs the GitHub Copilot app, where the user drives agents that write Archon-Lite's code. Archon-Lite is not deployed or run here. | Edit code, run agents, commit, push and open PRs. Run one non-interactive command at a time on the Ubuntu server with `ssh homeserver-dev '<command>'`, which uses key-only sign-in and never prompts. A bare `ssh homeserver-dev` with no command is not a valid check. Open Sessions in Edge once it is deployed. Browser tests use Edge with a new disposable profile, never the everyday one. |
| GitHub Actions | The **Linux Verification Gate (Offline + Docker/Postgres Integration)** job runs on every push and PR. It verifies repository policy hooks, the append-only plan history, `npm ci`, `npm run gate`, private socket authentication and deployment checks against real PostgreSQL 17. The PostgreSQL mirror job owns the digest-pinned GHCR image and falls back to the same official digest when the mirror is unavailable. Scripted browser checks come later. It does not run Archon-Lite as a service. | See whether a commit passes the required gate before merge. |
| Ubuntu server | The only Ubuntu 26 server, `homeserver-dev`, on the home network. It runs rootless Docker 29, and the agent's account has no sudo. PostgreSQL runs only as containers, never on the host. SSH has `DisableForwarding yes`, so there are no tunnels: test servers bind to `192.168.1.55:<port>` with self-signed TLS, and Edge on Windows reaches them over the LAN. Archon-Lite will be deployed here and run with PostgreSQL and rootless Docker dev containers, serving Sessions over HTTPS. | Deploy and run Archon-Lite, and check it end to end with commands over `ssh homeserver-dev` and in Edge from the Windows machine. |
