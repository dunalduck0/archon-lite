# Archon-Lite design · v0.2

## Scope and assumptions

On Windows, a developer opens Sessions in disposable Edge, creates a session, submits a simple task, sees updates, and can stop it. In v0.2 the same real Node/Express application runs on Ubuntu `homeserver-dev` and Edge reaches it over the LAN; an action must be independently observable in Ubuntu disk/backend state. Closing and reopening the browser or restarting the service preserves history; failed SDK execution and stopped runs remain visible without silent retry. The Windows-local v0.1 experience remains supported. The [target design](../target/design-v1.0.md) and [target UI](../target/ui-v1.0.md) guide later versions, not an upfront roadmap.

### Decisions

- v0.1 established the real Windows-local browser UI and Ubuntu-compatible Node/Express service; v0.2 adds real Ubuntu hosting, not a replacement. Versions are a sequence, not an upfront roadmap. The [saved v0.1 design](../versions/design-v0.1.md) preserves prior contracts; the [v0.1 plan/history](../versions/plan-v0.1.md) and [report](../versions/report.md) record implementation and verification, not v0.2 proof. The [target index](../target/README.md) is read-only guidance, not implementation evidence.
- Keep durable disk for sessions, runs and ordered history, with simple tasks/run updates, Stop and real links; no PostgreSQL in v0.2. Shared means sessions in one application instance, not accounts or replication across hosts. The [v0.1 report](../versions/report.md) records Windows and isolated Ubuntu Node 24 tests and a real disposable Edge restart/history run; v0.2 must prove the deployed Ubuntu disk independently.
- Use the same real application and real Copilot SDK adapter. The [v0.1 report](../versions/report.md) records Windows real SDK `sdk/completed` with result `hello`; that does not establish Ubuntu auth. Separately verify Ubuntu SDK runtime/auth and report actual mode, safe reason and outstanding proof; if unavailable, explicitly select Fixture for repeatable end-to-end checks and report why, never as real SDK success. No host-login fallback. No live GitHub writes except the parent’s branch push; no PRs, and use test stand-ins for GitHub behavior.
- Windows remains the only Git worktree, with disposable headless Microsoft Edge/Playwright; use only Ubuntu SSH host `homeserver-dev`, no sudo, and stop owned services when done. Transfer source to `~/arena/c5/` by read-only clone/pull or `scp`; Ubuntu is not another authoring worktree. SSH forwarding is disabled (`DisableForwarding yes`); use LAN address `192.168.1.55`, never a tunnel. Bind the Ubuntu app only to `192.168.1.55:4501`; never `0.0.0.0`. Any database in later versions binds only `127.0.0.1`; v0.2 has none. Use ports `4500–4599` and prefix `c5-` for owned resources. The [probe](edge-ssh-probe.md) demonstrated disposable Edge and SSH separately, not an application-to-backend flow.
- Add a deployment script and automated test script for v0.2; the test must correlate a run-specific nonce from an actual Windows Edge action with independently observed Ubuntu disk/backend state. No commits or publication by this agent; parent snapshots, reports, commits and pushes. The [saved decisions](../versions/decisions.md) record the arena proxy and publication boundaries.

### Assumptions and boundaries

- **Proposal:** v0.2 remains single-operator: the trusted operator uses Windows loopback or the specified LAN path, with no identity/admission or public remote access claimed. The LAN HTTP listener is not TLS and must not be treated as an Internet endpoint. Shared means visible to the same application instance and persistent across reconnects/restarts, not across hosts.
- **Proposal:** continue deferring the target’s GitHub sign-in, PR automation, PostgreSQL, dev containers, shared memory, multi-user identity and artifact rendering. No repository mutation is required for a simple task; the agent returns a response and progress. Repository-derived content is untrusted and cannot authorize actions. Do not log credentials or store raw SDK errors in session history.
- **Proposal:** retain Windows default loopback `127.0.0.1:4500`, configurable within `4500–4599` for loopback; no wildcard listener. Keep `c5-`-prefixed data outside source control. Ubuntu uses `4501`; never take over an occupied port or another process.

## Component dependency diagram

```mermaid
flowchart TD
  BrowserUI --> Web
  Web --> Sessions
  Sessions --> Store
  Sessions --> AgentAdapter
  AgentAdapter --> CopilotSDK
  AgentAdapter --> Fixture
  Deployment --> Web
  Deployment --> Store
```

## Components and contracts

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | BrowserUI | `web/` | None (browser entry) | Home and session pages; new session, task, updates and Stop controls. Ordinary links open sessions and support browser back/new-tab. Show failures and fixture mode without losing controls. Generate a request ID on Windows loopback and plain-HTTP LAN; never depend on an API restricted to secure contexts. |
| C-02 | Web | `src/web/` | BrowserUI, Deployment | Node/Express HTTP: list and create sessions, load a session, submit a task, stop a run, and receive committed updates; `/health` reports readiness. Reject invalid IDs or empty tasks; missing IDs return 404. BrowserUI uses HTTP, not internal imports. Allow Windows loopback defaults and exact Ubuntu `192.168.1.55` only; reject wildcard/other hosts and out-of-range ports. |
| C-03 | Sessions | `src/sessions/` | Web | Create/list sessions; accept a task once; retain state; return history and ordered updates; stop an active run. Persist before acknowledging; never let stale callbacks update a stopped run. Return a clear error for a missing or non-active run. |
| C-04 | Store | `src/store/` | Sessions; Deployment (SSH observation only, not an importer) | Durable disk operations for sessions, runs and ordered updates; restart restores history. An unwritable store fails without acknowledging a task; interrupted writes must not create partial visible history. |
| C-05 | AgentAdapter | `src/agent/` | Sessions | Start/cancel a task and return progress/result or a safe failure. Select real SDK when usable; explicit fixture fallback only if SDK is unusable. Report the selected mode and reason; fixture never impersonates the SDK. |
| C-06 | CopilotSDK | `@github/copilot-sdk` (external) | AgentAdapter | Real SDK execution in the host environment when usable; return progress/result or failure. Verify Ubuntu separately. Missing SDK, runtime or usable credentials blocks or triggers explicitly disclosed fallback; never use a host-login fallback. |
| C-07 | Fixture | `src/agent/fixture/` | AgentAdapter | Deterministic task/updates/Stop stand-in when SDK is unusable; tests may explicitly select it without making it a production fallback. It is not a fake GitHub API or an implied real model result. |
| C-08 | Deployment | `scripts/`, `test/`, `package.json` | None (operator/test entry) | **Proposal:** `npm run deploy:ubuntu` and `npm run test:ubuntu` orchestrate source transfer, Ubuntu readiness/deployment and Windows disposable Edge; `deploy:ubuntu` supports explicit start/stop and reports owned process state. The test independently reads Ubuntu disk/backend over SSH, matches a run-specific nonce and cleans owned processes, ports, temporary files/data and browser profile, including forced failure; never touch an unrelated process or port. |

### Why these boundaries

- BrowserUI alone knows presentation; Web exposes transport and live updates, not storage or SDK details. Sessions alone owns lifecycle and history ordering. Store hides disk layout and recovery. AgentAdapter hides SDK selection, cancellation and error normalization; real SDK and fixture are distinct and labeled.
- Deployment owns host-specific orchestration and cleanup, not application lifecycle: it starts/stops Web and observes Store only through a separate Ubuntu-side read for verification. The diagram shows that observation as a dependency, not a production import. The same `src/` and `web/` serve Windows and Ubuntu; no alternate backend.
- **Proposal:** retain the v0.1 static HTML and polling for the live view; the target proposes server-sent events but does not require them. Polling retrieves committed updates, so reconnect can catch up. No separate job service or database is required. For plain-HTTP LAN, prefer `crypto.getRandomValues` as a request-ID fallback where `crypto.randomUUID` is unavailable; retain UUID format and use no insecure random fallback. The current [browser entry](../../web/app.js) calls `crypto.randomUUID` directly; LAN browser behavior is unproven.

## End-to-end flows

**Proposal:** the following paths make the requested experience and failure behavior concrete.

### 1. Create, run and return

1. The developer opens `/`, creates a session and follows its real `/sessions/<id>` link. Web calls Sessions; Store commits the session before it is shown.
2. The developer submits a simple text task. Sessions records the task and run in Store before acknowledging; AgentAdapter selects and reports SDK or fixture mode, then sends progress and a result through Sessions. A repeated request ID returns the same run.
3. BrowserUI shows ordered task/run updates and the final result. Closing/reopening the browser does not cancel work; reopening the same link shows committed history. If the service restarts, Store restores sessions and history; interrupted execution is marked interrupted/blocked with a visible reason, not silently repeated.

### 2. Stop and failures

1. The developer presses Stop while a run is active. Sessions commits stopped state before it acknowledges, then cancels the adapter. Late results must not change stopped state or append progress. No new task is required to replace it.
2. If SDK startup or execution fails, show a safe, service-specific error; if fixture fallback is allowed, label it clearly and disclose why. A failed task is not reported as a real SDK success.
3. If disk storage fails, return an error and do not acknowledge a new task as durable. GitHub behavior is not invoked in v0.2; tests use stand-ins, never live writes.

### 3. Windows Edge to Ubuntu: nonce, recovery and cleanup

1. **Proposal:** the deployment script transfers the exact Windows source (including intended new files, manifest and lock) to a unique `c5-` deployment under `~/arena/c5/` via `scp`, excluding `.git`, dependencies, data and credentials; it never edits Ubuntu source. Alternatively a read-only clone/pull into that directory is allowed, but Windows remains the only authoring Git worktree. Reject incomplete transfer; use strict, noninteractive SSH to `homeserver-dev`, no sudo and no forwarding. Install locked dependencies on Ubuntu and start the same service with `HOST=192.168.1.55`, `PORT=4501`, and a unique `c5-` data directory outside source control. Verify readiness from Ubuntu and Windows over `http://192.168.1.55:4501/health`; fail without taking over another service if the port is occupied.
2. The automated test starts a fresh disposable headless Windows Edge profile and uses Playwright to open that LAN URL, create a session and submit a newly generated nonsecret `c5-<nonce>` task through the UI. It observes labeled progress/result and records the session/run IDs. Over a separate SSH invocation, independently inspect Ubuntu’s durable session JSON and backend state for the same nonce and IDs; a local marker or the browser’s displayed nonce alone does not qualify. The test checks `fixture` mode explicitly for repeatability and never calls that SDK proof.
3. **Proposal:** restart only the owned Ubuntu service on the same disk; reopen the same LAN session link in Edge and confirm committed history (including stopped state), with no duplicate task. Separately attempt an Ubuntu real SDK smoke and record `sdk/completed` or a safe unavailability/execution failure and reason; if auth is unavailable, use the explicit Fixture for the repeatable check and report the outstanding real-SDK proof. Never copy host-login state or credentials into logs, source or reports.
4. **Proposal:** stop the owned service and verify its PID and listener are gone; close Edge and remove its disposable profile and test data/transfer files. Clean these owned resources even on timeout/forced failure, preserve unrelated resources, and exit nonzero on failure. Manual deployment may retain disk on an ordinary stop for durability; the automated test removes only its own temporary data after verification. The current [browser test](../../test/browser.js) proves Windows-local cleanup only; LAN and Ubuntu ownership/cleanup remain unproven.

## Architecture invariants

**Proposals** to make the decisions testable:

- **A-01 — Durable acknowledgment.** No task is acknowledged before disk commit. History and ordered updates survive restart. Behavior test: submit, restart and reopen; inject storage failure.
- **A-02 — Stop wins.** Stopped runs stay stopped; stale callbacks cannot commit progress or restart execution. Behavior test: stop, then deliver a late adapter event.
- **A-03 — Honest execution mode.** A fixture is always labeled and cannot be presented as a real SDK result. Structural check: only AgentAdapter imports the SDK/fixture; behavior test: failed SDK selection and explicit fixture mode.
- **A-04 — Scoped and independent.** Windows v0.1/v0.2 binds to loopback by default; Ubuntu v0.2 binds only `192.168.1.55:4501`. Reject wildcard/other hosts and ports outside `4500–4599`. No Archon/Azure dependency or live GitHub writes; parent alone may push the branch. Structural checks: dependency/listener configuration; behavior test: test stand-ins only.
- **A-05 — Real navigation.** Sessions use ordinary links and refresh/reconnect can recover history without resubmitting. Browser test: navigate, reopen and refresh a session in disposable Edge.
- **A-06 — Independent LAN correlation.** **Proposal:** a run-specific nonce originating in Windows Edge must be independently read from Ubuntu disk/backend over SSH, tied to the same session/run and observed in the UI. Verify Windows LAN HTTP readiness and owned-service cleanup on success and forced failure. A local marker, the v0.1 probe or fixture result alone does not establish this.

## Open questions and risks

- **SDK usability:** Windows real SDK was demonstrated in the [v0.1 report](../versions/report.md); Ubuntu runtime and usable credentials are unproven and must be separately verified. The explicit Fixture is authorized if unavailable; report reason and outstanding proof.
- **Ubuntu deployment:** compatibility tests were recorded in the [v0.1 plan history](../versions/plan-v0.1.md), but real LAN hosting, nonce correlation and cleanup remain unproven. The [probe](edge-ssh-probe.md) does not establish them. Windows-local behavior and v0.1 contracts remain unchanged.
- **Later scope:** GitHub sign-in, shared membership, PRs, artifacts and database-backed operation remain target guidance, not a fixed roadmap or v0.2 requirements. PostgreSQL is deferred, not part of this version.
