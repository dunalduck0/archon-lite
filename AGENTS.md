# Repository map

## Documents

- [Design](docs/design-docs/design.md): what the product must do and why, its components, contracts and flows. Written by `talk-feature`.
- [v0.9 Identity](docs/design-docs/design.md#10-protect-author-access): two initial IDs, owner expansion to ten, revocable browser access and separate synthetic grants. See flow 1 for navigation and themes.
- [v0.8 synthetic PRs](docs/design-docs/design.md#9-deliver-a-synthetic-pr): explicit durable test stand-in only, from verified revisions through simulated merge.
- [v0.7 repository tasks](docs/design-docs/design.md#8-verify-a-repository-change): synthetic snapshots and isolated build/test only.
- [v0.6 artifacts and Markdown](docs/design-docs/design.md#7-shared-artifacts-and-markdown): adopts target UI §§6–8 for files and conversation rendering only. No PR lifecycle.
- [Plan](docs/exec-plans/active/plan.md): the order of work and its progress.
- [PR workflow](docs/pr-workflow.md): local-only rules for this arena task.
- [README](README.md): starting point and longer-term deployment goal.
- [Target index](docs/target/README.md), [design](docs/target/design-v1.0.md) and [UI](docs/target/ui-v1.0.md): read-only v1.0 direction, not current scope.
- [Edge probe](docs/design-docs/edge-ssh-probe.md): browser evidence and limits.

## Layout

<!-- The repository's folders and what each one holds. Only `code-feature` maintains this section: it updates it to match the folders before publishing each milestone. No other agent edits it. -->

- `src/web/` — loopback HTTP, protected LAN HTTPS, Sessions UI, simulated PR dropdown, checked Markdown and isolated file views.
- `src/identity/` — simulated OAuth candidates, browser access, scoped synthetic grants and attribution checks.
- `src/sessions/` — submission validation, queue, conversation context, confined files, private revisions, isolated checks and synthetic delivery policy.
- `src/store/` — PostgreSQL ownership, membership, browser revocation, isolation suspension, SDK and repository bindings, fenced receipts, checkpoints, simulated PR effects, reserved paths and recovery.
- `src/model/` — text-only Copilot SDK boundary and shared fixture session identity and callbacks.
- `test/` — offline checks, SDK fixture, disposable PostgreSQL and container integration, and remote Edge launchers.

## Environments

- Deployment and proof: only `homeserver-dev`, Ubuntu 26, Node.js 24. Stage `src`, `test` and package manifests via trusted SSH under fresh `~/arena/c2/c2-UUID/`. Ports 4200–4299, `c2-` names. Rootless Docker PostgreSQL on loopback 4202, ≤1 GB memory, fresh synthetic data. Web on loopback for backend tests or direct LAN HTTPS only at `192.168.1.55:4201`. Pin the temporary certificate and require a random per-run `X-C2-Key` header delivered via SSH on every LAN request. No tunnels or live GitHub writes.
- Ubuntu proof: retain both explicit shared stand-ins, admission, claims, author-bound retries, missing credentials without fallback and second-worker refusal. Explicitly enable the shared SDK test fixture for questions. Show per-session FIFO, two concurrent Sessions, freed slots, fenced stale callbacks and durable waits, stops and blockers across app and database restarts. Confirm browser submissions and controls independently in PostgreSQL. Keep the v0.2 single-user real SDK smoke separate.
- Windows development: Node.js 24 and headless Edge directly against protected Ubuntu HTTPS. Use separate profiles to show sign-in/out, shared history and handoff, author-only Stop/Resume and answers after reconnect, visible queues and blockers, URL filters, sorting, themes and narrow/wide layouts. Stop all owned services after proof.
- Existing Ubuntu CI: Node.js 24, `npm ci` and `npm test --if-present`, deterministic database-independent checks without live credentials. CI alone does not prove deployment or SDK access.
- [Artifact and Markdown proof](docs/versions/plan-v0.6.md#milestones): Ubuntu integration and Windows Edge commands and expected outcomes.
- v0.6 proof: on Ubuntu use explicit synthetic per-author SDK folders to show admission, file confinement and stable merged names through restart. In both Windows Edge profiles show live tree updates, new tabs, inert previews and checked conversation Markdown. Keep offline naming and rendering checks in Ubuntu CI.
- v0.7: only on `homeserver-dev` under the staged run root, use `c2-` names and ≤1 GB memory per container. Use synthetic snapshots only: no repository creation, `git init`, Git writes, live GitHub or PR actions. Run snapshot builds/tests only in disposable non-root containers on rootless Docker with a trusted local digest-pinned Node image, no network or secrets, bounded CPU, processes, storage, output and time. Never fall back to the host. Show actual pass/fail, isolation, retained edits, Stop fencing, restart recovery and owned-container cleanup. Windows Edge shows binding and verified outcome after reconnect; Ubuntu CI checks policy offline, not runtime isolation.
- v0.8 retains prior modes and isolation. No real Git operations, repository creation or GitHub API. On `homeserver-dev` show durable stand-in reconciliation after lost responses and restarts, fenced waits, actual container retests, shared repair limit and head-conditional merge. Both Windows Edge profiles show the live PR dropdown, authors, blockers and outcomes after handoff and reconnect against PostgreSQL records. Ubuntu CI checks deterministic lifecycle policy offline.
- v0.9 preserves prior environments and modes. Explicit OAuth, Copilot and repository grant stand-ins only; no real account credentials except the isolated single-user live text smoke. On `homeserver-dev` demonstrate durable owner expansion from two IDs, concurrent last-place admission capped at ten, revocation, author-specific denial, client retirement and suspension across restart on isolation failure. Windows Edge profiles and tabs show independent sign-out, protected updates, shared home, sidebar, avatars, theme sync and controls despite grant loss. Ubuntu CI checks Identity boundaries and policy offline.
