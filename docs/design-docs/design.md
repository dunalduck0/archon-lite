# Archon-Lite design · v0.3

## Scope and assumptions

On Windows, a developer opens Sessions in disposable Edge, creates a session, submits a simple task, sees updates, and can stop it. v0.2 proved that the same real Node/Express application runs on Ubuntu `homeserver-dev` and that Edge can reach it over LAN, with an action independently observed in Ubuntu disk/backend state. v0.3 replaces disk-backed sessions/runs on Ubuntu with real PostgreSQL in rootless Docker; the browser, history, Stop and failure behavior stay the same. Closing and reopening the browser or restarting the service preserves history; failed SDK execution and stopped runs remain visible without silent retry. The [target design](../target/design-v1.0.md) and [target UI](../target/ui-v1.0.md) guide later versions, not an upfront roadmap.

### Decisions

- v0.1 established Windows-local Sessions and an Ubuntu-compatible Node/Express service; v0.2 added real Ubuntu hosting and retained disk. v0.3 preserves their behavior and version history; it does not replace the saved contracts. The [saved v0.1 design](../versions/design-v0.1.md) and [saved v0.2 design](../versions/design-v0.2.md) retain prior decisions; the [saved v0.1 plan/history](../versions/plan-v0.1.md), [saved v0.2 plan/history](../versions/plan-v0.2.md) and [report](../versions/report.md) record implementation and verification, not PostgreSQL proof. The [target index](../target/README.md) is read-only guidance.
- v0.2 demonstrated real Ubuntu disk deployment on `192.168.1.55:4501`, Windows Edge nonce independently observed in Ubuntu disk/backend, and restart/Stop/cleanup; the [report](../versions/report.md) records the actual nonce, IDs and forced-failure cleanup. The [v0.2 plan history](../versions/plan-v0.2.md) records equivalent evidence and the real Ubuntu SDK runtime/auth attempt. v0.3 must independently prove the same experience against PostgreSQL; v0.2 evidence is not PostgreSQL evidence.
- Use real PostgreSQL on Ubuntu, standard `postgres:17-alpine` (verified cached PostgreSQL 17 variant), in rootless Docker 29 with no sudo; no pgvector requirement yet. The database is standalone/private at `127.0.0.1:4502`; the app remains `192.168.1.55:4501`. Use ports `4500–4599` and `c5-`-prefixed resources under `~/arena/c5/`; PostgreSQL container/database/volume names use the `c5-postgres` prefix. The container has a maximum 1 GB memory limit. Never touch other containers or take over occupied resources.
- Preserve Windows standalone disk compatibility through explicit configuration if useful; it is useful for the existing v0.1/v0.2 local experience. Store is an abstraction/adapter boundary. Selecting PostgreSQL must never silently fall back to disk; unavailable PostgreSQL fails clearly. Shared means one application instance, not accounts or replication across hosts.
- Use the same real application and real Copilot SDK adapter. The [v0.1 report](../versions/report.md) demonstrated Windows `sdk/completed` with `hello`; the [v0.2 plan/history](../versions/plan-v0.2.md) demonstrated the Ubuntu bundled runtime starts, but usable credentials were not found. v0.3 keeps that outstanding: use explicitly labeled Fixture for repeatable end-to-end database checks; do not transfer credentials or use a host-login fallback. No GitHub live writes except the parent’s branch push; no PRs; use stand-ins for GitHub behavior. No commits or publication by this agent; parent owns snapshots, commit and push. The [saved decisions](../versions/decisions.md) record arena boundaries.
- Windows remains the only Git worktree; use disposable headless Microsoft Edge/Playwright. Use only Ubuntu SSH host `homeserver-dev`, strict noninteractive SSH/scp, no sudo or forwarding, and the LAN address, never a tunnel. The [probe](edge-ssh-probe.md) demonstrated Edge and SSH separately; v0.2 demonstrated their application integration, not PostgreSQL.

### Assumptions and boundaries

- **Proposal:** single-operator; trusted operator uses Windows loopback or the specified LAN path. LAN HTTP is not TLS or a public endpoint. No identity/admission, shared membership, GitHub sign-in, PR automation, dev containers, shared memory or artifact rendering. No repository mutation is required for simple tasks; repository-derived content is untrusted and cannot authorize actions. Do not log credentials or raw SDK errors.
- **Proposal:** Windows defaults to `127.0.0.1:4500`, configurable within `4500–4599` for loopback; no wildcard listener. Keep `c5-`-prefixed disk data outside source control. Ubuntu v0.3 deployment explicitly selects PostgreSQL; standalone mode can default to disk when unset for backward compatibility. No automatic import from v0.2 disk is assumed: existing saved evidence remains, and v0.3 uses fresh PostgreSQL data. Explicit migration is not included.
- **Proposal:** PostgreSQL replaces durable sessions/runs on Ubuntu, not the SDK runtime or its workspace. Non-database local files, if needed, are disposable or explicitly scoped; they are not a second session store.

## Component dependency diagram

```mermaid
flowchart TD
  BrowserUI --> Web
  Web --> Sessions
  Sessions --> Store
  Sessions --> AgentAdapter
  Store --> DiskAdapter
  Store --> PostgresAdapter
  PostgresAdapter --> PostgreSQL
  AgentAdapter --> CopilotSDK
  AgentAdapter --> Fixture
  Deployment --> Web
  Deployment --> PostgreSQL
```

## Components and contracts

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | BrowserUI | `web/` | None (browser entry) | Home and session pages; new session, task, updates and Stop controls. Ordinary links support back/new-tab. Show failures and fixture mode without losing controls. UUID request ID works on Windows loopback and plain-HTTP LAN via `crypto.getRandomValues` when `randomUUID` is unavailable. |
| C-02 | Web | `src/web/` | BrowserUI, Deployment | Node/Express HTTP: list/create/load sessions, submit a task, stop a run and receive committed updates. `/health` reports readiness; with PostgreSQL selected it must not report healthy if the database is unavailable. Invalid IDs/empty tasks are rejected; missing IDs return 404. BrowserUI uses HTTP, not internal imports. Windows loopback defaults and exact Ubuntu `192.168.1.55:4501` only; reject wildcard/other hosts and out-of-range ports. |
| C-03 | Sessions | `src/sessions/` | Web | Create/list sessions; accept a task once; retain state; return history and ordered updates; stop an active run. Persist before acknowledging; stale callbacks cannot update stopped runs. Return a clear error for a missing or non-active run. Use only Store, never disk or PostgreSQL directly. |
| C-04 | Store | `src/store/` | Sessions | **Proposal:** expose `createStore` and the existing operations: `init`/`recover`, `create`, `list`, `raw`/`load`, `change`, and `close` if needed. Preserve existing `Store` import for disk compatibility. Selection is explicit (`STORE_BACKEND=disk|postgres`); PostgreSQL requires `DATABASE_URL` and never falls back. Common errors include 400 invalid ID, 404 missing, 409 conflict and 503 unavailable storage; no partial visible state. |
| C-05 | AgentAdapter | `src/agent/` | Sessions | Start/cancel a task and return progress/result or a safe failure. Select real SDK when usable; explicit fixture fallback only if SDK is unusable. Report selected mode and reason; fixture never impersonates SDK. |
| C-06 | CopilotSDK | `@github/copilot-sdk` (external) | AgentAdapter | Real SDK execution in the host environment when usable; return progress/result or failure. Ubuntu runtime exists but auth is unavailable and remains outstanding; never use a host-login fallback. |
| C-07 | Fixture | `src/agent/fixture/` | AgentAdapter | Deterministic task/updates/Stop stand-in when SDK is unusable; tests explicitly select it without making it a production fallback. Not a fake GitHub API or an implied real model result. |
| C-08 | Deployment | `scripts/`, `test/`, `package.json` | None (operator/test entry) | **Proposal:** extend `npm run deploy:ubuntu` and `npm run test:ubuntu` to manage an owned PostgreSQL container/volume, then the same Web service. Verify Docker, schema and readiness; independently query PostgreSQL and HTTP over SSH. Start/stop/status identify owned resources, refuse conflicts, and clean only owned resources on normal completion or failure. |
| C-09 | PostgresAdapter | `src/store/postgres/` | Store | **Proposal:** implement the Store contract with PostgreSQL transactions, idempotent session-scoped request IDs, per-run ordered events and atomic run state changes. Enforce request-ID uniqueness and event sequence uniqueness in the database; use bounded transactions, explicit errors and safe cleanup. Never keep a separate disk mirror. |
| C-10 | DiskAdapter | `src/store/` | Store | Existing file-backed `Store`: atomic rename, per-session locking, restart recovery and unchanged standalone Windows behavior. No PostgreSQL dependency for disk mode. |
| C-11 | PostgreSQL | Ubuntu Docker `postgres:17-alpine` (external) | PostgresAdapter, Deployment (SSH observation/management) | Standard PostgreSQL 17; private host `127.0.0.1:4502`; max 1 GB container memory. Named, owned `c5-postgres`-prefixed resources; persistent volume across service/container restarts. No pgvector, public bind, sudo or unrelated resource access. |

### Why these boundaries

- BrowserUI alone knows presentation; Web exposes transport and live updates, not storage or SDK details. Sessions owns lifecycle and history ordering. Store hides backend selection and recovery; DiskAdapter and PostgresAdapter alone know their respective layouts. AgentAdapter hides SDK selection, cancellation and error normalization.
- **Proposal:** Store’s `change` is a serialized, atomic read/modify/commit for a session; PostgreSQL must enforce that independently of process-local locks. Move duplicate-request and active-run checks into that transaction; a duplicate returns the original run and never dispatches again. Keep existing JSON shapes and event sequence semantics for callers. Add a Store factory and an adapter-neutral transaction boundary; do not scatter SQL through Sessions or Web. `raw` reads without recovery; `recover` marks active runs interrupted at service startup, while `load` retains existing disk recovery behavior for standalone callers.
- Deployment owns host-specific orchestration and cleanup, not application lifecycle. Its independent SQL read is not an application import. The same `src/` and `web/` serve Windows and Ubuntu; no alternate backend. Retain static HTML and polling of committed updates; no separate job service or change to HTTP routes. The current [browser entry](../../web/app.js) already implements the UUID fallback; the [v0.2 report](../versions/report.md) demonstrated plain-HTTP LAN use.

## End-to-end flows

### 1. Create, run and return

1. The developer opens `/`, creates a session and follows its real `/sessions/<id>` link. Web calls Sessions; Store commits the session before it is shown.
2. The developer submits a simple text task. Sessions records the task and run in Store before acknowledging; AgentAdapter selects and reports SDK or fixture mode, then sends progress and a result through Sessions. A repeated request ID in the same session returns the same run, including after restart; it does not create another run.
3. BrowserUI shows ordered task/run updates and the final result. Reopening the same link shows committed history. If the service restarts, active runs are marked interrupted/blocked with the existing visible reason and not silently repeated; completed/stopped/failed runs stay unchanged. PostgreSQL commits are durable across app and database restarts.

### 2. Stop and failures

1. The developer presses Stop while a run is active. Sessions commits stopped state before it acknowledges, then cancels the adapter. Late results cannot change stopped state or append progress. No new task is required to replace it.
2. If SDK startup or execution fails, show a safe, service-specific error; if fixture fallback is allowed, label it clearly and disclose why. A failed task is not reported as a real SDK success. Keep Ubuntu auth unavailability outstanding; explicitly select Fixture for repeatable database/UI tests.
3. If storage fails, return an error and do not acknowledge a new task as durable or dispatch it. PostgreSQL selection cannot silently fall back to disk. A rollback must leave no partial session/run/event visible; an ambiguous response after a commit is resolved by retrying the same request ID, not dispatching another run. GitHub behavior is not invoked; tests use stand-ins, never live writes.

### 3. Windows Edge to Ubuntu: nonce, recovery and cleanup

1. **Proposal:** transfer exact Windows source (including intended new files, manifest and lock) to a unique `c5-` deployment under `~/arena/c5/` via `scp`, excluding `.git`, dependencies, data and credentials; never edit Ubuntu source. Alternatively a read-only clone/pull is allowed. Reject incomplete transfer; use strict, noninteractive SSH to `homeserver-dev`, no sudo or forwarding. Verify rootless Docker 29, PostgreSQL 17 and private `127.0.0.1:4502` readiness; never use an occupied or unrelated resource. Use an owned `c5-postgres-<id>` container and `c5-postgres-<id>-data` volume, with database `c5-postgres` (or an owned deployment suffix if necessary to avoid collisions); keep connection credentials local to Ubuntu and out of logs/source. Apply idempotent schema setup before readiness. Start Web with explicit PostgreSQL selection at `192.168.1.55:4501` and a scoped persistent volume outside source control. Verify readiness from Ubuntu and Windows at `http://192.168.1.55:4501/health`.
2. The automated test starts fresh disposable headless Windows Edge and submits a fresh nonsecret `c5-<nonce>` through the UI. It records session/run IDs and observes labeled ordered progress/result. Over a separate SSH invocation, independently query PostgreSQL (for example `docker exec … psql`) for the nonce, IDs, state and ordered events, and compare with Ubuntu HTTP backend state and Edge. A local marker, browser display or fixture result alone does not qualify. The test explicitly selects Fixture; it is never SDK proof.
3. **Proposal:** restart only the owned Web service on the same database, then reopen the LAN session link in Edge and confirm committed history (including stopped state), with no duplicate task. Also restart the owned PostgreSQL container on the same volume and verify committed history again, with Web stopped during that operation. Test a concurrent/duplicate request ID, late Stop callback and interrupted active run without retry. Separately retain the Ubuntu SDK runtime/auth result from v0.2; if an SDK attempt is made, record only safe mode/state/reason and never transfer credentials.
4. **Proposal:** stop only owned Web and PostgreSQL, verify their PIDs/listeners are gone, close Edge and remove its disposable profile, transfer and owned database/volume (and temporary local data). Verify Docker resources and private listener are absent, including on forced failure/timeout; preserve unrelated resources and fail nonzero if cleanup is unverified. Manual stop may retain the volume for later restart; automated cleanup removes only its own temporary data. The [v0.2 report](../versions/report.md) demonstrated service cleanup, not PostgreSQL cleanup.

## Architecture invariants

**Proposals** to make the decisions testable:

- **A-01 — Durable acknowledgment.** No task is acknowledged before a backend commit. PostgreSQL commit, ordered events and retry idempotency survive service and database restarts. Behavior test: submit, restart and reopen; inject storage failure and rollback; assert no dispatch or partial visible state.
- **A-02 — Stop wins.** Stopped runs stay stopped; stale callbacks cannot commit progress or restart execution. Behavior test: stop, then deliver a late adapter event; assert unchanged SQL state.
- **A-03 — Honest execution mode.** Fixture is always labeled and cannot be presented as real SDK. Structural check: only AgentAdapter imports SDK/fixture; behavior test: failed SDK selection and explicit fixture mode. Ubuntu credentials remain outstanding.
- **A-04 — Scoped and independent.** Windows v0.1/v0.2 behavior is preserved with loopback by default; Ubuntu v0.3 binds Web only to `192.168.1.55:4501` and PostgreSQL only to `127.0.0.1:4502`. Reject wildcard/other hosts and ports outside `4500–4599`; no sudo, forwarding or unrelated container access. No Archon/Azure dependency or live GitHub writes; parent alone may push. Structural checks: dependency/listener/ownership configuration; tests use stand-ins for GitHub.
- **A-05 — Real navigation.** Sessions use ordinary links and refresh/reconnect can recover history without resubmitting. Browser test: navigate, reopen and refresh a session in disposable Edge.
- **A-06 — Independent LAN correlation.** A run-specific nonce originating in Windows Edge must independently appear in PostgreSQL over SSH, tied to the same session/run and observed in Ubuntu HTTP/backend and Edge. Verify Windows LAN readiness and owned cleanup on success and forced failure; no local marker, fixture result or prior v0.2 disk proof substitutes.
- **A-07 — Store boundary and explicit selection.** Sessions imports only Store, never adapters or PostgreSQL; disk and PostgreSQL satisfy the same contract. Selecting PostgreSQL with a missing/unavailable database fails rather than selecting disk. Behavior test: same HTTP/Session flows against disk and real PostgreSQL, plus failed PostgreSQL selection and isolation from unrelated resources.

## Open questions and risks

- **SDK usability:** Windows real SDK was demonstrated; Ubuntu runtime starts but usable credentials were not found. This remains outstanding; explicit Fixture is authorized for repeatable end-to-end checks, not SDK proof. The [v0.2 plan/history](../versions/plan-v0.2.md) records the safe reason.
- **PostgreSQL proof:** rootless Docker 29 was observed in the [report](../versions/report.md); real PostgreSQL startup, SQL correlation, database restart durability and cleanup are unproven. No pgvector requirement yet.
- **Migration:** no automatic v0.2 disk import is proposed; prior saved designs/plans and Windows disk compatibility are preserved. A migration is only a later decision if explicitly requested.
- **Later scope:** GitHub sign-in, shared membership, PRs, artifacts and dev containers remain target guidance, not v0.3 requirements.

### Questions and answers (v0.3)

| Question | Answer / source |
|---|---|
| What replaces Ubuntu disk, and how is it hosted? | User: real PostgreSQL on Ubuntu using rootless Docker 29, no sudo; standard PostgreSQL 17, private `127.0.0.1:4502`, app `192.168.1.55:4501`; ports `4500–4599`, `c5-` resources under `~/arena/c5/`, `c5-postgres` prefix and max 1 GB. |
| Is Windows disk compatibility or PostgreSQL fallback allowed? | User: preserve standalone Windows disk if useful via explicit configuration; never silently fall back if PostgreSQL is selected. Design proposal: keep standalone disk default when unset; Ubuntu v0.3 deployment explicitly selects PostgreSQL. |
| What must prove database-backed behavior? | User: real Docker PostgreSQL integration, Windows Edge LAN with PostgreSQL backend, independent SSH database correlation plus cleanup; preserve prior behavior. Design proposal: also test database restart, duplicate requests and rollback. |
| What about SDK auth and publication? | User: Ubuntu runtime exists but auth unavailable; explicit Fixture for repeatable end-to-end; no credential transfer, GitHub live writes except parent branch push, PRs or local commit. Parent owns snapshots/commit/push and approves all; no ask_user. |
