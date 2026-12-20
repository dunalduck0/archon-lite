# Repository map

Archon-Lite arena c4 v0.9 builds on published v0.8 (`6930220`). Alice and Bob use a clearly labelled GitHub OAuth-shaped local fixture to enter shared Sessions on Ubuntu LAN HTTPS backed by private PostgreSQL. In fixture auth mode only, Session detail can show read-only synthetic delivery/PR status. Neither fixture connects to GitHub. The previous arena sign-in and Alice live model path remain available only in a separate explicitly selected mode. Other workspace features and Windows localhost chat stay unchanged.

## Documents

- [Design](docs/design-docs/design.md): what the product must do and why, its components, contracts and flows. Written by `talk-feature`.
- [Plan](docs/exec-plans/active/plan.md): roadmap, execution policy and release history.
- [Hosted chat plan](docs/exec-plans/active/hosted-chat.md): v0.2 ownership, acceptance and progress.
- [PostgreSQL cutover plan](docs/exec-plans/active/postgres.md): v0.3 storage, import and restart acceptance.
- [Sessions plan](docs/exec-plans/active/sessions.md): v0.4 workspace cutover, shared turns and joint acceptance.
- [Queue plan](docs/exec-plans/active/queue.md): v0.5 durable dispatch, author controls, safe restart and joint acceptance.
- [Notes plan](docs/exec-plans/active/notes.md): v0.6 shared revisions, additive upgrade and two-profile acceptance.
- [Artifacts plan](docs/exec-plans/active/artifacts.md): v0.7 immutable session text, released workspace upgrade and paired acceptance.
- [Fixture sign-in plan](docs/exec-plans/active/identity.md): v0.8 browser admission, mode isolation and paired acceptance.
- [Synthetic status plan](docs/exec-plans/active/delivery.md): v0.9 Session-scoped reads, output projection and paired acceptance.
- [PR workflow](docs/pr-workflow.md): the arena's no-PR policy and release authority.
- [README](README.md): the arena starting point and long-term product direction.
- [Edge/SSH probe](docs/design-docs/edge-ssh-probe.md): prior disposable Edge evidence, not an app acceptance run.
- [v1.0 target index](docs/target/README.md), [target design](docs/target/design-v1.0.md) and [target UI](docs/target/ui-v1.0.md): immutable references, not c4 v0.9 requirements.
- Released v0.1: [design snapshot](docs/versions/design-v0.1.md), [plan snapshot](docs/versions/plan-v0.1.md), [release evidence](docs/versions/report.md) and [proxy decisions](docs/versions/decisions.md).
- Released v0.2 (`ede0cae`): [design snapshot](docs/versions/design-v0.2.md), [plan snapshot](docs/versions/plan-v0.2.md) and [release evidence](docs/versions/report.md#v02--ubuntu-https-and-disk-history).
- Released v0.3 (`91f1b86`): [design snapshot](docs/versions/design-v0.3.md), [plan snapshot](docs/versions/plan-v0.3.md) and [release evidence](docs/versions/report.md#v03--private-postgresql).
- Released v0.4 (`9499bfa`): [design snapshot](docs/versions/design-v0.4.md), [plan snapshot](docs/versions/plan-v0.4.md) and [release evidence](docs/versions/report.md#v04--shared-sessions-and-author-bound-chat).
- Released v0.5 (`edd16a4`): [design snapshot](docs/versions/design-v0.5.md), [plan snapshot](docs/versions/plan-v0.5.md) and [release evidence](docs/versions/report.md#v05--durable-queue-and-author-controls).
- Released v0.6 (`fe899a7`): [design snapshot](docs/versions/design-v0.6.md), [plan snapshot](docs/versions/plan-v0.6.md) and [release evidence](docs/versions/report.md#v06--shared-attributed-notes).
- Released v0.7 (`f633937`): [design snapshot](docs/versions/design-v0.7.md), [plan snapshot](docs/versions/plan-v0.7.md) and [release evidence](docs/versions/report.md#v07--immutable-session-text-artifacts).
- Released v0.8 (`6930220`): [design snapshot](docs/versions/design-v0.8.md), [plan snapshot](docs/versions/plan-v0.8.md) and [release evidence](docs/versions/report.md#v08--browser-bound-fixture-sign-in).
- Authoring references: [design skill](.github/skills/design/SKILL.md), [map template](.github/agent-templates/AGENTS.md), [design template](.github/agent-templates/design.md), and [default PR workflow](.github/agent-defaults/pr-workflow.md) (not used for this arena).
- Agent roles: [design](.github/agents/talk-feature.agent.md), [planning](.github/agents/plan-feature.agent.md), [implementation](.github/agents/code-feature.agent.md), [simplification](.github/agents/simplify-code.agent.md), [design review](.github/agents/review-design-docs.agent.md), [quality review](.github/agents/review-code-quality.agent.md), and [security review](.github/agents/review-code-security.agent.md).

## Layout

<!-- The repository's folders and what each one holds. Only `code-feature` maintains this section: it updates it to match the folders before publishing each milestone. No other agent edits it. -->

- `src/web/`: Loopback chat, hosted sign-in and Sessions pages; home includes shared notes, and detail includes immutable text artifacts and fixture-only synthetic status.
- `src/server/`: Loopback HTTP and hosted HTTPS endpoints, explicit hosted modes, fixture browser admission, synthetic status validation and private startup.
- `src/conversation/`: Turn admission, deadlines, fenced hosted dispatch, durable queue and retirement recovery, PostgreSQL stores for chat, note revisions and artifacts, and offline migration.
- `src/model/`: Model contract and restricted CLI/SDK adapter.
- `tests/`: Deterministic conversation, HTTP, fixture-identity and synthetic status tests; Windows Edge and restriction checks; Ubuntu PostgreSQL queue, dispatch faults, additive migration, note history, artifacts and paired restart supervision.

## Environments

- **Windows developer machine and local runtime:** Keep the v0.1 HTTP loopback path on ports 4400–4499 (prefer 4401), with the installed authenticated CLI and an in-memory transcript. Verify local behavior remains unchanged; real checks use synthetic prompts and keep restriction evidence separate from reply evidence.
- **Ubuntu hosted runtime and PostgreSQL integration:** Keep deployment and app/CLI scratch and state under `~/arena/c4`; no sudo. Use the installed `postgres:17-alpine` image in rootless Docker with only c4-prefixed container, database and private persistent volume, a memory cap of at most 1 GB and host bind `127.0.0.1:4435` (choose a free port in 4400–4499 if occupied). Keep database credentials private and preserve intended data during cleanup. Exercise the explicit additive v0.4 migration, writer contention/loss, uncertain commits and queue recovery across app/container restarts against actual PostgreSQL, not SQLite. Only Alice's model binding may use the [arena exception](docs/design-docs/design.md#decisions) for explicit in-place use of `copilot-dev`'s existing login through its provider; never move the token, bind Bob to that login or fall back. Qualify project-local CLI 1.0.129 independently. Serve only `https://192.168.1.55:4434` directly without forwarding.
- **Deterministic verification and Windows Edge:** Use distinct synthetic Alice/Bob providers and controlled timing for queue/control races, with actual Ubuntu PostgreSQL for integration. Verify unauthenticated and nonmember denial. Use synthetic data in two fresh isolated disposable headless Edge profiles, never personal profiles. In the live hosted run verify Alice's real contextual chat, Bob's shared read/claim and no-binding refusal, and app/database restart with no replay. Drive timing-sensitive browser controls with the controlled fake, separate from live evidence. Connect directly with only the test certificate's SPKI pinned; do not bypass certificate validation broadly. No repository or GitHub writes.
- **Existing GitHub CI:** [Linux / Node.js 24](.github/workflows/ci.yml) runs the repository's package tests. It does not establish actual Ubuntu PostgreSQL, Edge, LAN HTTPS, authenticated Copilot or hosted deployment acceptance.
- **v0.6 hosted acceptance:** Use real Ubuntu Node/PostgreSQL under the same hardware, port and credential limits above. Exercise the additive migration from released v0.5 without changing queue or retirement state. In two controlled disposable Edge profiles, use synthetic notes for lost create acknowledgment and explicit reconciliation, stale edit conflicts, bounds, literal filter/read, full attributed history, Bob's denied update and stale sessions across restart. Verify generic refusal of synthetic realistic-shaped provider keys, PEM private-key headers and URI credentials; never use a live token as note data. Rerun live v0.5 on the same candidate, separately from controlled notes evidence.
- **v0.7 hosted acceptance:** In the same real Ubuntu Node/PostgreSQL environment, verify the explicit v0.6 upgrade preserves note bytes and queue/retirement fences. In two controlled disposable pinned Edge profiles, verify session scope, original attribution, immutable saves, explicit reconciliation, safe literal preview and protected access across app/database restart with synthetic data only. On the matching candidate digest, separately rerun released hosted live behavior and Windows localhost regression; controlled artifact results are not live Copilot evidence.
- **v0.8 hosted acceptance:** Use real Ubuntu Node/PostgreSQL on the released v0.7 schema and the same direct pinned LAN HTTPS. In two fresh disposable Windows Edge profiles, prove fixture sign-in and failure paths, session rotation/logout and restart invalidation with workspace persistence. No GitHub app, site, provider credentials or live model binding in that run. On the same candidate digest, explicitly select previous arena mode for the separate live v0.7 regression. Keep Windows localhost and existing CI scope unchanged.
- **v0.9 hosted acceptance:** In the same real Ubuntu Node/PostgreSQL and pinned LAN HTTPS setup, rerun the released controlled two-profile Windows Edge fixture checks and add synthetic status, isolation, denial and restart checks. On the same candidate digest, separately rerun the existing live arena-mode regression and verify no status UI or endpoint in that mode. Keep Windows localhost and existing CI scope unchanged.
