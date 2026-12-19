# Archon-Lite first self-hosted release — execution plan

**Status: Draft — unapproved.** Planning only. No milestone is approved, started or implemented.

- Design (source of truth): [design.md](../../design-docs/design.md)
- Verification guidance: [verification.md](../../verification.md)
- Workspace map: [AGENTS.md](../../../AGENTS.md)

## Baseline

Greenfield. The workspace contains only the design, the map and agent definitions. There is no application code, schema, test entry point or deployment. All work below is remaining work.

## Planning constraints carried from the design

- **Components and ownership** follow design §2.2: Web, Identity, Sessions, Memory, Agent tools in one application server. Only Identity, Sessions and Memory access PostgreSQL, each through its own tables (§2.3).
- **Invariants INV-1 … INV-8** (§4) apply to every milestone, including retries, handoffs and recovery.
- **Proposals are not requirements.** TypeScript on Node.js, server-rendered HTML, server-sent events, PostgreSQL full-text search and PR polling are proposed only (§7). This plan leaves those choices open.
- **Deferred decisions stay deferred** (§8): no member-removal behavior and no additional access model for repository-derived content are planned. If a removal is needed before the design settles it, stop and route it to design.
- **No browser admin surface.** Sessions is the only browser interface (§1), so roster administration is an operator-side mechanism outside the browser; its form is open.
- **Evidence gates** (§5) are preserved as phase gates: per-user identity and credential isolation must be verified before unattended GitHub writes; admissions and GitHub writes are suspended if isolation or attribution fails; outcomes, interruptions, required reviews and blockers are recorded before targets are set; admission beyond two accounts requires the workspace owner's approval (INV-7).

## Roadmap

Outcome-based phases for the whole release. Only Phase 1 is detailed into milestones; later phases stay at roadmap level and are detailed after Phase 1 is approved and its evidence is reviewed.

| Phase | Outcome | Main components | Design coverage | Exit evidence |
|---|---|---|---|---|
| 1. Shared sessions with per-user execution | Two admitted members sign in with GitHub, share sessions and history, take turns, and durably queue conversational tasks that run under each author's own Copilot client. Tasks survive browser close, support Stop, Resume and author answers, and recover after restart. No repository or GitHub writes yet. | Web, Identity, Sessions | §2.3 Web→Identity→GitHub, Web→Sessions, Sessions→Identity, Sessions→Copilot SDK; §3 Who can see and act, Run states, duplicate submission, reconnect, Stop/Resume, crash, queue after Stop; INV-1, INV-2, INV-3, INV-4, INV-6 (no host tool execution), INV-7, INV-8; §6 scenarios 1 (sharing), 2 (queueing, stop rights), 3, 4, 6 (without GitHub writes) | Automated suites plus live two-account proof in Edge, including Copilot-access loss and process restart. |
| 2. Agent data tools | Inside a run, the agent can search, query, read and write Sessions and shared Memory with run-bound attribution, redaction, idempotent writes and filter-before-limit results. | Agent tools, Sessions, Memory, Web | §2.3 Copilot SDK→Agent tools, Agent tools→Sessions/Memory, tool registration on create and resume; §3 Agent tools table and rules; INV-1, INV-3, INV-8; §6 scenario 5 | Automated tool-contract suites; live agent conversation exercising all eight operations and a retried write. |
| 3. Worktrees and isolated builds | Each run has a preserved worktree for its target repository and runs builds and tests only in a disposable, non-root, fixed-image dev container with bounded resources and restricted networking. Startup failure blocks; repository-supplied container configurations are rejected. | Agent tools, Sessions | §2.3 Agent tools→Dev container; §5 Isolation, Untrusted material; INV-6; Resume preserves worktree; §6 scenario 7 | Automated isolation checks (no host sockets, credentials or other worktrees; no host fallback); live resume after container removal on the target host. |
| 4. Attributed GitHub delivery through merge | Entry gate: per-user identity and credential isolation verified and recorded; a control to suspend admissions and GitHub writes exists and is tested. Outcome: the agent pushes the tested commit and opens a PR as the task author, records intent and outcome of every write through Sessions, observes CI and reviews for the current head while releasing capacity, repairs within the budget, and merges only the tested head SHA when GitHub permits. Uncertain writes are reconciled before any retry or the run blocks. | Agent tools, Sessions, Identity, Web | §2.3 Agent tools→GitHub, Sessions→GitHub; §3 Pull request lifecycle, repair budget, crash failure example; §5 Credentials, Untrusted material; INV-3, INV-4, INV-5; §6 scenarios 2 (PR updates), 6 (GitHub reconciliation), 8, 9 | Automated tests against a GitHub double for head changes, lost responses and repair counting; live proof on a test repository with branch rules, CI and a required reviewer, including restart mid-delivery. |
| 5. Self-hosted operational readiness | The release runs on a fresh Ubuntu 26 host with HTTPS only, private PostgreSQL and container controls, tested backup and restore (database, essential worktrees, protected deployment keys) with GitHub reconciliation before writes resume, and concurrency set from measured host capacity. Unattended writes and admission expansion are enabled only through their evidence and approval gates. | All | §1 deployment; §5 Capacity and recovery, Operations, evidence gates; INV-2, INV-7; §6 scenario 1 (fresh Ubuntu without Azure or Archon) | Fresh-install and restore rehearsal records; capacity measurement; recorded outcomes, interruptions, required reviews and blockers; owner approval before more than two admissions. |

Phase order is a dependency order: Phase 2 needs Phase 1's run identity; Phase 3 needs runs and tool execution; Phase 4 needs Phases 2–3 (Sessions recording, worktree, container builds) and the isolation evidence gate; Phase 5 needs Phase 4's reconciliation for restore testing.

## Milestones

Phase 1 only. Each milestone is one agent, one PR, with its own checks. Commands are planned; `<test>` is the single test entry point established in M-01 (tooling choice open). Rule-level cases are in [verification.md](../../verification.md).

### M-01 — Admitted GitHub sign-in

- **Outcome:** A browser user signs in with GitHub. Only accounts whose verified GitHub account ID is on the roster pass sign-in and every protected request. The protected destination is the minimal **Sessions** entry page that M-02 extends (no history or streaming yet), not a separate demonstration page. The roster cap starts at two, is raised only by an explicit operator action subject to the owner-approval gate (INV-7), can never exceed ten, and holds when admissions race for the last place. Secrets are redacted before logs or responses, failing closed (INV-8).
- **Prerequisites:** None. Includes only the setup this behavior needs: the application server skeleton, PostgreSQL access for Identity's own tables, the `<test>` entry point runnable from a clean checkout with dependencies restored from public sources only, a real PostgreSQL instance for the admission race test, the INV-2 independence check, and the redaction gate for logs and responses. Live-proof prerequisite (human): a GitHub sign-in app registered for the test host, plus the two test accounts.
- **Ownership:** Web (sign-in flow, protected-request gate, Sessions entry page shell); Identity (GitHub sign-in, roster, per-user credential storage, operator-side roster administration); the redaction gate for logs and responses (reused by M-02 and later work); Identity tables; suites `admission`, `independence`, `redaction`.
- **Success cases:** A roster account signs in and reaches the Sessions entry page. Admissions succeed up to the configured cap. The sign-in grant is stored per user and never appears in responses or logs. Build and tests pass from a clean checkout with no Azure credentials, services or private feeds and no Archon code.
- **Failure cases:** A verified non-roster account is denied and sees no data. A matching login name with a different account ID is denied. A browser session whose account is not admitted is refused on its next protected request (test fixture only; no member-removal feature, §8). Two concurrent admissions for the last place yield exactly one success. A cap above ten is refused. A seeded token in a sign-in error path is redacted in logs and responses; a forced redaction failure withholds that content with no override. Introducing an Azure or Archon dependency fails the independence check.
- **Automated proof:** `planned: <test> admission`, `planned: <test> independence`, `planned: <test> redaction`.
- **Live/human proof:** Real GitHub sign-in in Edge: Alice (admitted) reaches the Sessions entry page; Bob is denied before admission, then admitted as the second account (addition only, no removal) for M-02's two-account proof.
- **Left open:** Framework, session mechanism, roster administration form, credential-at-rest protection mechanism, redaction detection approach, dependency pinning approach.

### M-02 — Shared sessions and durable task acceptance

- **Outcome:** Admitted members open **Sessions**, create and open shared sessions, and see the same redacted history. One member holds the turn per session. A task is acknowledged only after its message and queued run are both committed; the run is bound to its author and target repository. Queued tasks are visible in submission order.
- **Prerequisites:** M-01 (admitted identity, Sessions entry page, redaction gate).
- **Ownership:** Sessions (sessions, turn, history, queued runs, committed event record, request-ID idempotency); Web (extends the Sessions entry page with session list, history, claim and submit); applies M-01's redaction gate to stored and displayed session content (INV-8); Sessions tables; suite `sessions-accept`, extending `redaction`.
- **Success cases:** Alice and Bob see the same session list and history. Bob claims the turn; Alice can no longer submit, but her accepted run's author and control record are unchanged. Bob's task queues behind active work. Repeating the same author's request ID with the same content returns the original run.
- **Failure cases:** A non-holder's submission is rejected. Reusing a request ID with different content is rejected. A failure injected between message and run commit produces no acknowledgement and no partial record. A seeded secret is redacted in storage, logs and display; a forced redaction failure withholds the content with no override. A non-admitted request is refused.
- **Automated proof:** `planned: <test> sessions-accept`, `planned: <test> redaction`.
- **Live/human proof:** Two accounts in Edge see the same session and queued task.
- **Left open:** Request-ID source, repository identifier format.

### M-03 — Live updates and reconnect replay

- **Outcome:** Open browsers receive committed session updates live. Reconnecting replays committed updates after the last visible event, or reloads history if the replay cursor is unavailable. Admission is enforced while streaming.
- **Prerequisites:** M-02 (committed event record).
- **Ownership:** Web (live channel, reconnect); Sessions (read of committed events by cursor); suite `live-updates`.
- **Success cases:** Bob sees Alice's submission and queue changes without reloading. Reconnect with a valid cursor yields only missed events, in order, without duplicates.
- **Failure cases:** A non-member cannot subscribe. A stream whose account is no longer admitted is closed before the next event (fixture). Uncommitted or rolled-back changes are never streamed. An unavailable cursor triggers a history reload, not a partial replay.
- **Automated proof:** `planned: <test> live-updates`.
- **Live/human proof:** Edge reconnect after network interruption shows no gaps or duplicates.
- **Overlap:** Can run in parallel with M-04 onward. Both read or append Sessions' committed event record from M-02, and M-05 and M-06 also add Web controls to the same Sessions pages; if the event record's shape must change, or the page edits conflict, serialize with the concurrent milestone.
- **Left open:** Transport (server-sent events are proposed only), cursor format.

### M-04 — Per-user Copilot execution

- **Outcome:** A queued run starts when its session is free and host capacity allows, then sends the prompt through its author's own Copilot client and commits progress for replay and recovery. Execution continues after the browser closes.
- **Prerequisites:** M-02 (queued runs bound to author). M-03 is not required; when present, progress streams through it.
- **Ownership:** Sessions (scheduler, run states Queued/Running/Finished, SDK sessions, progress); Identity (resolve the original author's credentials); per-user `CopilotClient` lifecycle; suite `per-user-execution`.
- **Success cases:** Each user has a separate client, SDK sessions, private files and bindings, created with explicit credentials and `useLoggedInUser: false`. When the turn holder differs from the author, the author's credentials are used. Different sessions run concurrently; one active run per session; runs beyond the configurable host limit show as queued. Closing the browser does not interrupt the run. Browser controls remain available when the model is unavailable.
- **Failure cases:** Missing author credentials fail the run without fallback. A Copilot authorization rejection finishes only that author's run with a redacted, Copilot-specific error and how to restore access; another user's run continues. A credential change retires the old client before new work is assigned. A logged-in host account is never used. Raw SDK errors do not enter shared history. No SDK built-in host tools (file, shell) are exposed; tool execution belongs to Agent tools, which arrive in Phase 2.
- **Automated proof:** `planned: <test> per-user-execution` (with an SDK double plus a contract check against the pinned SDK version).
- **Live/human proof:** Two real accounts run tasks concurrently; one account's Copilot access is removed; the other continues; host login is present but unused.
- **Left open:** Scheduling mechanism, concurrency setting format (value chosen from measured capacity in Phase 5), SDK version.

### M-05 — Waiting for the author's answer

- **Outcome:** When the agent needs an answer, the run becomes Waiting, shows the pending question, and releases its execution capacity and model request. The run's author answers and the run continues under the same author.
- **Prerequisites:** M-04.
- **Ownership:** Sessions (Waiting state, answer intake, continuation); Web (pending question and answer control); suite `waiting`.
- **Success cases:** A waiting run frees capacity so another session's queued run can start. The author's answer resumes the run through the author's client.
- **Failure cases:** An answer from a member other than the run's author is rejected (derived from §6 scenario 3, "waiting for her answer", and INV-3). A duplicate answer is applied once. An answer to a run that is not waiting is rejected.
- **Automated proof:** `planned: <test> waiting`.
- **Live/human proof:** Alice answers a question after reopening Edge.
- **Left open:** Question presentation, how the model request is released and re-established.

### M-06 — Stop, Resume and queue progression

- **Outcome:** A run's submitter can Stop it while Running, Waiting or Blocked. Stop immediately prevents new actions, cancels execution and pending waits, and lets the next queued task start in submission order. Only the author can Resume, only when the session is free; Resume preserves the task and author and never preempts queued work.
- **Prerequisites:** M-05 (pending waits to cancel).
- **Ownership:** Sessions (Stop, Resume, execution fencing, queue advance); Web (Stop and Resume controls); suite `stop-resume`.
- **Success cases:** Alice stops her waiting run; Bob's queued task starts; later Alice resumes when the session is free and the run keeps its task and author.
- **Failure cases:** Stop or Resume by anyone other than the submitter, including the turn holder, is rejected. A late answer or late SDK callback from the stopped execution cannot commit progress or start an action. Resume while the session has active or queued work is refused. Stop from Blocked works (state forced by fixture; Blocked causes arrive in later phases).
- **Automated proof:** `planned: <test> stop-resume`.
- **Live/human proof:** §6 scenario 3 in Edge with two accounts.
- **Left open:** Fencing mechanism for stale executions.

### M-07 — Restart recovery

- **Outcome:** After a process restart or host reboot, Sessions inspects committed progress and recovers eligible runs under their original authors: queued tasks keep their order, running runs resume or block with an explanation, and unanswered questions are restored. Stopped runs stay stopped and stale callbacks cannot write.
- **Prerequisites:** M-06 (stopped state and fencing).
- **Ownership:** Sessions (startup recovery, state reconciliation); Identity (credential resolution at recovery); suite `recovery`.
- **Success cases:** A run interrupted mid-execution continues under its author's client. A waiting run shows its question again. Queued tasks start in original order.
- **Failure cases:** A stopped run is not restarted. A callback from a pre-restart execution is rejected. A run that cannot be resumed safely becomes Blocked with its last confirmed step, reason and next action, and is not silently repeated. Missing author credentials at recovery fail the run without fallback.
- **Automated proof:** `planned: <test> recovery` (restart simulated against a real PostgreSQL instance).
- **Live/human proof:** Close Edge, restart the service and reboot the host during a task (§6 scenario 6 without GitHub writes).
- **Left open:** Recovery ordering and eligibility checks beyond those required.

### Dependency and overlap summary

```
M-01 → M-02 → M-04 → M-05 → M-06 → M-07
              └→ M-03 (parallel with M-04…M-07; shares the Sessions event record and Sessions pages)
```

M-04 through M-07 edit the same Sessions run-state code and are sequential. Phase 1 is complete when every row in the "First phase" table of [verification.md](../../verification.md) passes and the live two-account proof is recorded.

## Open items for later phases

These do not block Phase 1 and must be settled in the saved design, not in this plan, before the affected phase is detailed.

- **Repair-budget counting unit (Phase 4).** The design settles three automatic attempts applied to both CI and review feedback, no reset on waiting, restart or new commit, and blocking when a fourth is needed (§3, §6, §7). Counting attempts **per PR** is labeled "proposed" in §3 and is not treated as a requirement here.
- **Workspace owner approval record (Phase 5).** INV-7 requires owner approval to exceed two admissions; the plan treats it as a human gate. How approval is recorded is open.
- **Scope of "suspend admissions" (Phase 4 entry gate).** §5 requires suspending admissions and GitHub writes if isolation or attribution fails, but does not say whether suspension only blocks new roster additions or also refuses already-admitted members. The trigger evidence first exists in M-04, so the control stays at the Phase 4 entry gate; the owner settles its scope in the design before that phase is detailed.
- **Member removal (§8).** Out of scope; no removal behavior is planned.

## Progress log

- 2026-12-19 — Draft created from the saved design: five-phase roadmap; Phase 1 detailed as M-01 to M-07. Unapproved; no implementation started.
- 2026-12-19 M-01 STARTED — dunalduck0-opus-c-sign-in (baseline SHA 6a8f787717b295ff97c87c8eaf5c2af7dd674642)
- DECISION: M-01 uses Node.js built-in `node:http` for the Web server skeleton, opaque SHA-256-hashed PostgreSQL browser sessions (`identity_browser_sessions`) re-checked against `identity_roster_members` on every protected request, AES-256-GCM per-user credential encryption bound with AAD to `github_account_id`, a singleton `identity_roster_config` row locked with `SELECT ... FOR UPDATE` to serialize last-slot admission races, `scripts/roster.ts` as the operator-side roster CLI (without removal), and `npm test -- <suite>` (`scripts/run-suite.ts`) as the single `<test>` entry point.
- DECISION: Updated `scripts/arch-lint.ts` to register `web`, `identity`, and `redaction` components (with `pg` allowed in `identity` per Opus C design §2.3) and scoped `.github/workflows/ci.yml`'s `check:plan-log` step to matching plan H1 headings because this trial branch replaces `docs/exec-plans/active/plan.md` with the Opus C plan.
- 2026-12-19 — Revised after one advisory on M-01. Accepted: the protected destination is the Sessions entry page that M-02 extends; live denial proof uses Bob before he is admitted; clean-checkout restore and a real PostgreSQL race test belong to M-01; the human sign-in app setup is listed for live proof; the redaction gate moves to M-01, where credentials are first handled, and M-02 reuses it. Declined: a dev container for the project's own tests (INV-6 covers the agent's builds and tests); HTTPS before Phase 5; and an admission-suspension control in M-01 (its trigger evidence starts in M-04, and its scope is now an open item). Still unapproved.
- 2026-12-19 M-01 DONE — verified on Linux CI (PR #60, head 929c6f3): `npm run gate` green (check:independence, lint:arch, eslint, typecheck, unit, arch, and Docker PostgreSQL integration tests covering admission, numeric-ID gating, cap concurrency race, owner-approval cap expansion, hard max 10, no member removal, and fail-closed INV-8 redaction). `simplify-code` applied; `review-code-quality` and `review-code-security` Round 2 both PASS. Live two-account GitHub OAuth smoke remains a separate human check per verification.md. PR #60 left in draft per trial instructions.
