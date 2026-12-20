# Archon-Lite design · v0.1

## Scope and assumptions

On Windows, a developer opens Sessions in Edge, creates a session, submits a simple task, sees updates, and can stop it. They can close and reopen the browser, or restart the local app, and return to the same history; a failed SDK or stopped run is visible rather than silently retried. This first version proves a real application and, when usable, a real local Copilot SDK adapter; it is a foundation, not the full target. The [target design](../target/design-v1.0.md) and [target UI](../target/ui-v1.0.md) guide later versions, not an upfront roadmap.

### Decisions

- Start with v0.1, a local-first browser UI on Windows, plus an Ubuntu-compatible Node/Express service. Versions are a sequence, not a requirement to write an entire roadmap upfront; v0.1–v0.3 are examples, not fixed milestones. The [target index](../target/README.md) confirms that the working design evolves toward the read-only target; this is a direction, not demonstrated implementation.
- Use shared durable disk sessions, simple tasks/run updates, Stop, real links and basic UI. The developer must be able to return to history; the disk is shared by sessions in this single local application, not by accounts or hosts. Durable restart behavior is assumed pending implementation evidence.
- Use a real application and a real Copilot SDK adapter when possible. If the SDK is unusable, explicitly show fixture fallback and why; never silently substitute it for real SDK execution. The [target design](../target/design-v1.0.md) describes SDK integration as a destination; v0.1 SDK usability is unproven. No live GitHub writes; use test stand-ins only.
- The Windows Git worktree and local Edge/Playwright are the v0.1 environment; SSH to Ubuntu is available, but hosting the app there is for a later version. The [probe](edge-ssh-probe.md) demonstrated disposable headless Edge and SSH separately, not an app-to-backend flow or Ubuntu app hosting. Use ports `4500–4599` and prefix `c5-`.
- No PRs in this arena; local commits only when requested. The target stays read-only. This working design is updated in place for subsequent versions, not recreated from scratch.

### Assumptions and boundaries

- **Proposal:** v0.1 is single-operator and loopback-only: the local browser user is trusted for this version; no GitHub sign-in, admission, per-user credentials, multi-user turn control or remote access is claimed. Shared means sessions are visible to that same local workspace and persist across browser reconnects and service restarts, not across hosts.
- **Proposal:** defer the target’s GitHub, PR automation, PostgreSQL, dev containers, shared memory, multi-user identity and artifact rendering. No repository mutation is required for a simple task; the agent returns a response and progress. Repository-derived content is untrusted and cannot authorize actions. Do not log credentials or store raw SDK errors in session history.
- **Proposal:** use `4500` as the default local port, configurable within the assigned range; use a local `c5-`-prefixed durable data directory outside source control. No network listener beyond loopback; no external GitHub calls for v0.1.

## Component dependency diagram

```mermaid
flowchart TD
  BrowserUI --> Web
  Web --> Sessions
  Sessions --> Store
  Sessions --> AgentAdapter
  AgentAdapter --> CopilotSDK
  AgentAdapter --> Fixture
```

## Components and contracts

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | BrowserUI | `web/` | None (browser entry) | Home and session pages; new session, task, updates and Stop controls. Ordinary links open sessions and support browser back/new-tab. Show failures and fixture mode without losing controls. |
| C-02 | Web | `src/web/` | BrowserUI | Node/Express HTTP: list and create sessions, load a session, submit a task, stop a run, and receive committed updates. Reject invalid IDs or empty tasks; missing IDs return 404. BrowserUI uses HTTP, not internal imports. |
| C-03 | Sessions | `src/sessions/` | Web | Create/list sessions; accept a task once; retain state; return history and ordered updates; stop an active run. Persist before acknowledging; never let stale callbacks update a stopped run. Return a clear error for a missing or non-active run. |
| C-04 | Store | `src/store/` | Sessions | Durable disk operations for sessions, runs and ordered updates; restart restores history. An unwritable store fails without acknowledging a task; interrupted writes must not create partial visible history. |
| C-05 | AgentAdapter | `src/agent/` | Sessions | Start/cancel a task and return progress/result or a safe failure. Select real SDK when usable; explicit fixture fallback only if SDK is unusable. Report the selected mode and reason; fixture never impersonates the SDK. |
| C-06 | CopilotSDK | `@github/copilot-sdk` (external) | AgentAdapter | Real local SDK execution when usable; return progress/result or failure. Missing SDK, runtime or usable credentials blocks or triggers explicitly disclosed fallback; never use a host-login fallback. |
| C-07 | Fixture | `src/agent/fixture/` | AgentAdapter | Deterministic task/updates/Stop stand-in when SDK is unusable; tests may explicitly select it without making it a production fallback. It is not a fake GitHub API or an implied real model result. |

### Why these boundaries

- BrowserUI alone knows presentation; Web exposes transport and live updates, not storage or SDK details. Sessions alone owns lifecycle and history ordering. Store hides disk layout and recovery. AgentAdapter hides SDK selection, cancellation and error normalization; real SDK and fixture are distinct and labeled.
- **Proposal:** use server-rendered HTML and polling for the v0.1 live view; the target proposes server-sent events but does not require them. Polling retrieves committed updates, so reconnect can catch up. No separate job service or database is required.

## End-to-end flows

**Proposal:** the following paths make the requested experience and failure behavior concrete.

### 1. Create, run and return

1. The developer opens `/`, creates a session and follows its real `/sessions/<id>` link. Web calls Sessions; Store commits the session before it is shown.
2. The developer submits a simple text task. Sessions records the task and run in Store before acknowledging; AgentAdapter selects and reports SDK or fixture mode, then sends progress and a result through Sessions.
3. BrowserUI shows ordered task/run updates and the final result. Closing/reopening the browser does not cancel work; reopening the same link shows committed history. If the service restarts, Store restores sessions and history; interrupted execution is marked interrupted/blocked with a visible reason, not silently repeated.

### 2. Stop and failures

1. The developer presses Stop while a run is active. Sessions commits stopped state before it acknowledges, then cancels the adapter. Late results must not change stopped state or append progress. No new task is required to replace it.
2. If SDK startup or execution fails, show a safe, service-specific error; if fixture fallback is allowed, label it clearly and disclose why. A failed task is not reported as a real SDK success.
3. If disk storage fails, return an error and do not acknowledge a new task as durable. GitHub behavior is not invoked in v0.1; any later GitHub test uses stand-ins, never live writes.

## Architecture invariants

**Proposals** to make the decisions testable:

- **A-01 — Durable acknowledgment.** No task is acknowledged before disk commit. History and ordered updates survive restart. Behavior test: submit, restart and reopen; inject storage failure.
- **A-02 — Stop wins.** Stopped runs stay stopped; stale callbacks cannot commit progress or restart execution. Behavior test: stop, then deliver a late adapter event.
- **A-03 — Honest execution mode.** A fixture is always labeled and cannot be presented as a real SDK result. Structural check: only AgentAdapter imports the SDK/fixture; behavior test: failed SDK selection and explicit fixture mode.
- **A-04 — Local and independent.** v0.1 binds to loopback, imports no Archon code and needs no Azure services. No live GitHub writes. Structural checks: dependency/host configuration; behavior test: test stand-ins only.
- **A-05 — Real navigation.** Sessions use ordinary links and refresh/reconnect can recover history without resubmitting. Browser test: navigate, reopen and refresh a session in disposable Edge.

## Open questions and risks

- **SDK usability:** real local availability, runtime and usable credentials are unproven; affects whether real SDK execution can be demonstrated. The explicit fallback is authorized only if unusable; record the reason and mode.
- **Ubuntu deployment:** not in v0.1; service compatibility is required, but Ubuntu hosting and live backend correlation are unproven. The [probe](edge-ssh-probe.md) does not establish either.
- **Later scope:** GitHub sign-in, shared membership, PRs, artifacts and database-backed operation remain target guidance, not a fixed roadmap or v0.1 requirements.
