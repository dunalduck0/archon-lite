# Repository map

## Documents

- [Active v1.5 design](docs/design-docs/design.md): author-bound scratch probe using the stored grant. Retain [v1.4 device-flow sign-in](docs/versions/design-v1.4.md), [v1.3 live text checks](docs/versions/design-v1.3.md), [v1.2 continuity](docs/versions/design-v1.2.md), [v1.1](docs/versions/design-v1.1.md), immutable targets and all earlier tests.
- [v0.9 baseline](docs/versions/design-v0.9.md): retain flows 1–10, C-01–C-05, A-01–A-07 and prior modes subject to the measured capacity change below.
- [Plan](docs/exec-plans/active/plan.md): the order of work and its progress.
- [PR workflow](docs/pr-workflow.md): local-only rules for this arena task.
- [README](README.md): starting point and longer-term deployment goal.
- [Target index](docs/target/README.md), [design](docs/target/design-v1.0.md) and [UI](docs/target/ui-v1.0.md): immutable v1.0 destination. [Sibling UI](docs/design-docs/ui-v1.0.md) accompanies the active design; use the immutable UI for its relative design and screenshot references.
- [Edge probe](docs/design-docs/edge-ssh-probe.md): browser evidence and limits.

## v1.5 scope

One author-bound GitHub client. It uses only that author's stored grant. Alice writes only `dunalduck0/archon-lite-arena`. Bob writes only `dunalduck2/archon-lite-arena-bob`. Alice cannot write Bob's repository. Do not use `meiyang_microsoft/archon-lite-arena-bob`. The operation reads the default branch, creates `c2/v15-probe`, and commits one file. No pull request, review, CI, merge, live SDK tool call, `ask_user`, or secret commit. Do not issue a device code. Reuse a stored grant. Ask again only on GitHub HTTP 401 or a named scenario. None is named here. Tests may inject a base URL and use a loopback double inside tests. That double must prove both bindings and Alice's denial now. It is not a product stand-in and not a product option. Do not copy tokens between machines. Do not use `COPILOT_GH_ACCOUNT_*` or `useLoggedInUser`. That single attempt already ran and must not be repeated. It is not full conformance.

## v1.4 scope

Overrides the earlier ban on external GitHub sign-in for device flow only. Public client `Ov23lir7EqEd0valI9UY`, scope `read:user repo`, no client secret and no refresh. Identity owns the flow and the one PostgreSQL grant per admitted user. Web shows the user code and never sees the token. Sessions asks Identity for the author grant and fails closed when it is missing. Start with logins `dunalduck0` (owner, scratch `dunalduck0/archon-lite-arena`) and `dunalduck2` (scratch `dunalduck2/archon-lite-arena-bob`). Do not use `meiyang_microsoft/archon-lite-arena-bob`. No scratch-repo writes, live SDK tool calls, PRs, reviews, `ask_user`, secret commits or live Alice/Bob grant claim. Do not start a real device flow until the coordinator says the user is present. After a grant exists, reuse it; ask again only on GitHub 401 or a named scenario that needs a fresh sign-in. Offline protocol tests may use an injected base URL and a test-only double; that double is not a product stand-in and not an authorized live fake. Required Edge proof is the sign-in page, unauthenticated denial and a device-code screen against that double.

## v1.3 scope

C-01–C-04: check full live text before snippets, persistence, display and reuse. Withhold unsafe content without override. Harmless generated canaries only; no secrets, credentials, OAuth, GitHub, Git, `ask_user`, PRs, reviews, new stand-ins or target/archive edits.

## v1.2 scope

C-01–C-04: preserve one accepted run per submission through lost acknowledgements, Stop, FIFO handoff and explicit Resume. Retain prior modes, not permission to use shared credentials. No new stand-ins, external OAuth/GitHub or Git actions.

## v1.1 scope

C-01 adds the main Sessions list below New session, URL sort and filters, compact responsive navigation, member-menu theme, accessible status styles, native links and accurate UTC times. Keep the v1.0 map below as regression context only. No new stand-ins or credential handling; no OAuth, GitHub or real Git operations. Never count simulations as live or claim conformance.

## v1.0 arena contract map

The destination describes the product, not permission to use live services. Explicit test stand-ins only for OAuth, shared-mode credentials and per-author SDKs, Git operations, repositories and all GitHub actions including PR links, CI and reviews. No real repositories, Git operations or GitHub API. Keep real single-user live text smoke separate, without tools. Retain Lite independence from Archon and Azure (INV-2).

| Retained contract | v1.0 responsibility and evidence |
|---|---|
| C-01 Web, flows 1–4, 7, 9 | INV-1/8, A-05/06: protected pages and updates, safe origins, linked home, filters, themes, queues, controls and simulated PR dropdown. Stable merged file paths, confined raw artifacts, inert previews and checked Markdown. [v0.6](docs/versions/plan-v0.6.md#progress-log) demonstrated file and rendering behavior. |
| C-02 Sessions, flows 2–5, 8–9 | INV-1/3–6, A-02/04/07: holder submits, author answers/stops/resumes, idempotent acceptance, FIFO, durable waits and blockers. Agent tools enforce scope; retain synthetic revisions, actual isolated checks, intent reconciliation, three shared repairs and tested-head merge. [v0.3](docs/versions/plan-v0.3.md#progress-log), [v0.4](docs/versions/plan-v0.4.md#progress-log), [v0.7](docs/versions/plan-v0.7.md#progress-log) and [v0.8](docs/versions/plan-v0.8.md#progress-log) demonstrated handoff, recovery, checks and simulated delivery respectively. |
| C-03 Store, flows 2–10 | INV-3/4/8, A-02–05: private PostgreSQL persistence for Identity, Sessions and Memory, not direct Web or tool access. Retain exclusive ownership, loss shutdown, fences, atomic effects and keyed receipts. Memory owns attributed shared entries, not controls. [v0.5](docs/versions/report.md) demonstrated bounded search/query/read/write and fail-closed redaction. |
| C-04 Model, flows 3–8 | INV-3/8, A-01/04: sole SDK importer, separate author clients, successful context, 16 KiB input ceiling, cancellation, permission denial and fenced fixture callbacks only. [v0.2](docs/versions/plan-v0.2.md#progress-log) demonstrated isolated text, not shared authentication. |
| C-05 Identity, flows 1, 10 | INV-3/7, A-03: two IDs, owner approval to ten, browser revocation, scoped author grants without fallback, client retirement and durable isolation suspension. [v0.9](docs/versions/plan-v0.9.md#progress-log) demonstrated synthetic enforcement and separate live regression. |

## Layout

<!-- The repository's folders and what each one holds. Only `code-feature` maintains this section: it updates it to match the folders before publishing each milestone. No other agent edits it. -->

- `src/web/` — loopback HTTP, protected LAN HTTPS, GitHub device-flow page, operator startup and private fixture socket, bookmarkable Sessions home, cross-tab live acceptance recovery, queue and attempt history, shared responsive sidebar, simulated PR dropdown, checked Markdown and isolated file views.
- `src/identity/` — simulated OAuth candidates, GitHub device-flow exchange, browser access, one PostgreSQL grant per admitted user and attribution checks.
- `src/sessions/` — submission validation, queue, conversation context, confined files, private revisions, isolated checks and synthetic delivery policy.
- `src/store/` — PostgreSQL ownership, membership, browser revocation, isolation suspension, SDK and repository bindings, fenced receipts, checkpoints, independent operator simulator, reserved paths and recovery.
- `src/model/` — text-only Copilot SDK boundary, final live prompt and reply checks, interactive synthetic clients, shared fixture session identity and callbacks.
- `test/` — offline checks, device-flow protocol double, SDK fixture, disposable PostgreSQL and container integration, SSH deployment, protected backup and restore commands, rollback and capacity measurements, remote Edge launchers, native-tab history and isolated live restart proof with in-memory SDK request and reply comparisons.

## Environments

**v1.5 retains v1.4 and adds no new Edge proof.** Windows Node 24 and Ubuntu CI may inject a base URL for the same GitHub API paths against a test-only loopback double. That double must prove both author bindings and Alice's denial of Bob's repository. Product startup calls `https://api.github.com` and has no fake-GitHub option. Do not issue a device code. That single attempt already ran and must not be repeated. It is not full conformance. PostgreSQL stays on `127.0.0.1:4202`. Ports 4200–4299 and `c2-` names. No SSH tunnels.

**v1.4 retains v1.3 and overrides the earlier ban on external GitHub sign-in only as follows.** Windows Node 24 development and Ubuntu CI run offline device-flow protocol tests. Those tests may inject a base URL and speak the same protocol to a test double. That double is test-only: not a product stand-in and not an authorized live fake. Do not start a real device flow or issue a real user code until the coordinator says the user is present. Do not claim live grants for Alice (`dunalduck0`) or Bob (`dunalduck2`). This version does not perform scratch-repo writes, live SDK tool calls, PRs, reviews, `ask_user` or secret commits. No SSH tunnels.

Required Edge proof, over pinned `https://192.168.1.55:4201` with the per-run `X-C2-Key` header, on the Ubuntu deployment: the sign-in page, unauthenticated denial and a device-code screen against the test double. PostgreSQL stays on `127.0.0.1:4202`. Ports 4200–4299 and `c2-` names. Future binding, not exercised here: Alice's scratch repository is `dunalduck0/archon-lite-arena`; Bob's is `dunalduck2/archon-lite-arena-bob`. Do not use `meiyang_microsoft/archon-lite-arena-bob`. Alice has no write access to Bob's repository. Bob's Copilot is Free tier; keep his live prompts few.

**v1.3 is retained.** Windows Node 24 development and Edge at wide and compact widths: show the actual composer, list, navigation, URL state, links and themes. Its live proof remains Edge over the existing pinned, header-protected HTTPS endpoint to `homeserver-dev` (Ubuntu 26, Node 24), private PostgreSQL and the isolated single-user text-only SDK without tools. Correlate accepted text, history and UTC activity after reopening with PostgreSQL. Keep Ubuntu CI offline and earlier tests separate; prior simulations prove no live integration.

For v1.3, Edge must show safe snippets, reopened history, retry and withholding. On Ubuntu correlate actual SDK input and output with private PostgreSQL and logs using in-memory comparisons only. Record sanitized outcomes, never payloads. Offline CI checks the real content policy, including malformed text, not live behavior.

In the same isolated run, Windows Edge must show lost-response recovery, full browser close/reopen, queue order, Stop, Resume and recall. On Ubuntu restart Lite and separately restart its owned PostgreSQL with the same data, restoring exclusive ownership before work. Correlate real UI actions with private committed records and sanitized SDK dispatch evidence across each boundary. No substitute services or shared credentials. Offline CI checks retry and lifecycle rules only.

- Deployment and proof: only `homeserver-dev`, Ubuntu 26, Node.js 24. Stage `src`, `test` and package manifests via trusted SSH under fresh `~/arena/c2/c2-UUID/`. Ports 4200–4299, `c2-` names. Rootless Docker PostgreSQL on loopback 4202, ≤1 GB memory, fresh synthetic data. Web on loopback for backend tests or direct LAN HTTPS only at `192.168.1.55:4201`. Pin the temporary certificate and require a random per-run `X-C2-Key` header delivered via SSH on every LAN request. No tunnels or live GitHub writes.
- Ubuntu proof: retain both explicit shared stand-ins, admission, claims, author-bound retries, missing credentials without fallback and second-worker refusal. Explicitly enable the shared SDK test fixture for questions. Show per-session FIFO, two concurrent Sessions, freed slots, fenced stale callbacks and durable waits, stops and blockers across app and database restarts. Confirm browser submissions and controls independently in PostgreSQL. Keep the v0.2 single-user real SDK smoke separate.
- Windows development: Node.js 24 and headless Edge directly against protected Ubuntu HTTPS. Use separate profiles to show sign-in/out, shared history and handoff, author-only Stop/Resume and answers after reconnect, visible queues and blockers, URL filters, sorting, themes and narrow/wide layouts. Stop all owned services after proof.
- Existing Ubuntu CI: Node.js 24, `npm ci` and `npm test --if-present`, deterministic database-independent checks without live credentials. CI alone does not prove deployment or SDK access.
- [Artifact and Markdown proof](docs/versions/plan-v0.6.md#milestones): Ubuntu integration and Windows Edge commands and expected outcomes.
- v0.6 proof: on Ubuntu use explicit synthetic per-author SDK folders to show admission, file confinement and stable merged names through restart. In both Windows Edge profiles show live tree updates, new tabs, inert previews and checked conversation Markdown. Keep offline naming and rendering checks in Ubuntu CI.
- v0.7: only on `homeserver-dev` under the staged run root, use `c2-` names and ≤1 GB memory per container. Use synthetic snapshots only: no repository creation, `git init`, Git writes, live GitHub or PR actions. Run snapshot builds/tests only in disposable non-root containers on rootless Docker with a trusted local digest-pinned Node image, no network or secrets, bounded CPU, processes, storage, output and time. Never fall back to the host. Show actual pass/fail, isolation, retained edits, Stop fencing, restart recovery and owned-container cleanup. Windows Edge shows binding and verified outcome after reconnect; Ubuntu CI checks policy offline, not runtime isolation.
- v0.8 retains prior modes and isolation. No real Git operations, repository creation or GitHub API. On `homeserver-dev` show durable stand-in reconciliation after lost responses and restarts, fenced waits, actual container retests, shared repair limit and head-conditional merge. Both Windows Edge profiles show the live PR dropdown, authors, blockers and outcomes after handoff and reconnect against PostgreSQL records. Ubuntu CI checks deterministic lifecycle policy offline.
- v0.9 preserves prior environments and modes. Explicit OAuth, Copilot and repository grant stand-ins only; no real account credentials except the isolated single-user live text smoke. On `homeserver-dev` demonstrate durable owner expansion from two IDs, concurrent last-place admission capped at ten, revocation, author-specific denial, client retirement and suspension across restart on isolation failure. Windows Edge profiles and tabs show independent sign-out, protected updates, shared home, sidebar, avatars, theme sync and controls despite grant loss. Ubuntu CI checks Identity boundaries and policy offline.
- v1.0 arena gates: retain all gates above. On `homeserver-dev` provide an operator-started interactive deployment independent of test launchers. Both Windows Edge profiles must reach all shared features together over the pinned, header-protected HTTPS endpoint. Keep PostgreSQL and container controls private.
- Restore a consistent protected backup of PostgreSQL, deployment keys, retained revisions, SDK files and bindings into fresh isolated storage. Verify integrity, ownership and attribution; reconcile against independent current simulated effects before enabling writes. Block missing, inconsistent or ambiguous state without replay or fallback.
- Measure host resource use and throughput under concurrent work and waits. Justify concurrency from measurements instead of a fixed two-run product limit; retain two-Session proof, command bounds and no run expiry during waits.
- Record sanitized terminal outcomes for every design §6 and UI §9 scenario, including interruptions, pending reviews, blockers and next actions. Correlate Edge observations with PostgreSQL, container and simulated service evidence. Retain offline CI, separate live smoke and cleanup on success or failure; prior proofs do not establish these deltas.
