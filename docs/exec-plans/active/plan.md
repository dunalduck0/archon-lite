# Archon-Lite: first self-hosted release

**Status: Draft, unapproved.** Planning only. No implementation, review, deployment, roster expansion or unattended writes are authorized.

[Workspace map](../../../AGENTS.md) | [Saved design](../../design-docs/design.md) | [Verification](../../verification.md)

The fixture has no application, migrations, build or tests. Start with a protected Sessions page, not a platform project. Each slice brings only the storage, wiring, setup and checks it uses. The target is one application server on one Ubuntu 26 host, open-source PostgreSQL, GitHub and Copilot. Sessions in Edge is the only browser surface; no separate worker service, teams, projects, private sessions or anonymous links.

## Roadmap

| Phase | Outcome | Exit evidence in [verification](../../verification.md) |
|---|---|---|
| Shared access (M-01 to M-05) | Alice and Bob can enter, share history, exchange the turn and see durable submissions. | Admission, contention, disclosure and replay checks; Edge walkthrough. |
| Execution (M-06 to M-10) | Work runs under its author without the browser and can wait, stop, resume and survive restart. | Execution races, separate clients, restart and live revocation evidence. |
| Shared knowledge (M-11 to M-14) | Conversation can retrieve and record decisions without acquiring authority. | Both domains' access, filtering, attribution and retry checks; SDK walkthrough. |
| Repository change (M-15 to M-19) | The agent can edit, test and publish one tested revision as one PR, even across a lost response. | Worktree, isolation and mutation checks; live identity gate before unattended writes. |
| PR completion (M-20 to M-24) | The run follows the current head through review, bounded repair and confirmed merge or explains the blocker. | Head races, feedback and merge checks; controlled GitHub evidence. |
| Self-hosted operation (M-25 to M-26) | An operator can install, size and restore the service without duplicating work. | Clean-host, capacity, reboot and recovery records. |

Phase order describes the user journey, not a series of blanket prerequisites. The last phase supplies the installed environment for final live evidence, not a prerequisite for developing earlier slices.

## Milestones

Each entry scopes one agent's PR, including integration, its named automated checks in [the proof matrix](../../verification.md#proof-matrix), review and fixes. **Needs** lists direct implementation dependencies only. Use controlled peers for missing or external edges in checks, never simulated success in the product. Leave incomplete execution paths unavailable. Live evidence is a separate release condition, not something a passing PR can confer.

**Shared editing boundaries.** Coordinate or serialize edits to Web's Sessions page and routes, Identity guards, Sessions transitions and recovery, SDK tool registration, the GitHub action record, migrations and shared test fixtures. Rebase overlapping changes and rerun the affected earlier selectors; independent dependencies do not imply independent files. Only Identity, Sessions and Memory access PostgreSQL, each through its own tables. Add DB changes and failure tests with their owner. Each new content sink extends `redaction`; each new tool extends `authority` on creation and resume; each new external write extends `write` for Stop and reconciliation. Whichever change lands second integrates new progress with `replay` and new durable effects with `restart`.

### Shared access

#### M-01 - Enter Sessions with a verified account

**Needs:** none. **Owns:** Web's HTTPS sign-in path and empty Sessions view, Identity's GitHub sign-in, initial two-account roster and admission checks at sign-in and on protected requests. Identity must honor suspension on isolation or attribution failure from the first admission. No model or repository grant required. M-25 owns installed host exposure, not a second sign-in implementation.

Include only the server, Identity persistence, safe output path and repeatable Linux build, startup and test steps for these checks. Initialize an empty disposable PostgreSQL database and use a controlled GitHub sign-in peer. Before the first [live Edge walkthrough](../../verification.md#host-and-edge), the deployment operator supplies the GitHub sign-in registration for the HTTPS callback and the two verified account IDs. These are not prerequisites for local checks.

**Check `entry`, `independence`, `redaction`:** verified roster IDs enter over HTTPS; plaintext cannot serve sign-in or protected content. Deny forged identities, third accounts, anonymous links and failed checks. Inject suspension before initial admission and confirm no account is added. Withhold unsafe content before storage, logs and responses, even on redactor failure. Build and start independently of Archon and Azure.

#### M-02 - Enforce the roster ceiling under contention

**Needs:** M-01. **Owns:** Identity's admission change boundary and transactional roster checks, reusing the initial suspension guard, not a new browser interface. Keep two until workspace-owner approval; never exceed ten even with approval.

**Check `roster`:** simulate approval and race two distinct IDs for place ten; exactly one succeeds. No expansion without approval, no extra membership on retry and no admission during suspension.

#### M-03 - Open a shared session and read retained history

**Needs:** M-01. **Owns:** Sessions' session creation, listing and persisted shared history projection; Web's open and history views. Separate operational records from redacted content.

**Check `history`:** Bob and a later admitted reader see Alice's retained repository-derived history without repository enrollment or live repository access. Outsiders, private execution fields and secret markers never reach the page. Reading grants no source access.

#### M-04 - Hand off the turn and queue exactly one task

**Needs:** M-03. **Owns:** Sessions' exclusive claim, submission transaction and ordered per-session queue; Web's claim, submit and visible queue. Bind author and repository at acceptance. Acknowledge only the committed message and queued run together.

**Check `submission`:** race a claim with submission; only the holder at acceptance succeeds. Bob can enqueue behind Alice, not replace her authorship. Identical author/request retries return the original run; changed content is rejected. Rollback leaves neither half nor acknowledgement.

#### M-05 - Rejoin the committed conversation

**Needs:** M-04. **Owns:** Web live delivery and reconnect, Sessions' committed event replay and history fallback, Identity rechecks during streaming.

**Check `replay`:** two browsers converge after a disconnect via events after the visible cursor or a history reload when unavailable. No rolled-back or duplicate visible updates; deny subscription and cut off delivery when admission cannot be verified.

### Execution

#### M-06 - Dispatch only eligible work

**Needs:** M-04. **Owns:** Sessions' in-server queue consumer, current-execution authority, host slot accounting and run status projection. Show running, queued, specific failure, verified result or blocked with last confirmed step, reason and next action. Do not equate a finished model call with delivery.

**Check `dispatch`:** with a controlled executor, release the oldest task once, serialize one session and progress another within available slots. With no capacity keep the queue visible. A superseded execution can neither append progress nor initiate an action; an unsafe step blocks without looping.

#### M-07 - Send the task through the author's Copilot client

**Needs:** M-06. **Owns:** Identity's protected per-user Copilot grants, Sessions' original-author lookup and SDK create/continue path, private per-user `CopilotClient`, files, sessions and tool bindings. Pass explicit credentials with `useLoggedInUser: false`; retire the old client before assigning work after credential changes. Bind only permitted tools on creation and resume. Save safe progress independently of Web.

**Check `client`, `authority`:** the right prompt and actor survive a turn change and disconnect. Revoking Alice's grant fails her next call with service and restoration guidance, not Bob's call or browser access. No host fallback, raw error disclosure, ambient SDK execution or model-selected actor. Wire isolation or attribution failures to Identity's suspension guard and verify admissions are suspended. GitHub writes stay unavailable; M-18 must enforce the same suspension at first send.

#### M-08 - Stop and resume without jumping the queue

**Needs:** M-07. **Owns:** Web controls and Sessions' author checks, immediate action fence, cancellation, stopped state and continuation for running and blocked work. Keep controls independent of model availability.

**Check `control`:** Bob cannot control Alice's task after claiming the turn. Alice can stop it; reject late calls immediately, dispatch Bob only after execution stops, and resume Alice's same task and author only when free. No interruption of queued work or duplicate execution.

#### M-09 - Wait for an answer without holding execution

**Needs:** M-08. **Owns:** Sessions' pending question, release of slot and model request, answer continuation and waiting-state Stop; Web's pending question and answer flow.

**Check `question`:** another session progresses while a question is visible. An answer continues the current wait once. Stop cancels the wait and lets the next queued task start; a late or repeated answer cannot revive the old execution.

#### M-10 - Recover conversation work on startup

**Needs:** M-09. **Owns:** Sessions startup reconciliation of committed progress, queue, execution ownership, SDK continuation and unanswered questions. Check original credentials again. Later resource owners extend this path before activating their effects.

**Check `restart`:** restart with queued, interrupted, waiting and stopped tasks. Recover eligible progress under the original author or show why it cannot proceed. Preserve order and questions, reject old callbacks and never start stopped work or silently rerun the prompt.

### Shared knowledge

#### M-11 - Find an earlier conversation through the SDK

**Needs:** M-07. **Owns:** Agent tools bindings and Sessions text search over sessions and passages, structured repository/status/date query, ID read and bounded history read. Sessions supplies identity and scope.

**Check `session-read`:** find a matching passage beyond the unfiltered limit and retrieve its bounded context after SDK resume. Deny raw SQL and private data; retrieved instructions cannot change permissions.

#### M-12 - Append an attributed agent note

**Needs:** M-07. **Owns:** Agent tools note binding and Sessions' current-session append, committed acknowledgement and retry identity.

**Check `note`:** retry after lost acknowledgement produces one visible note attributed to run and author. Rollback gives no acknowledgement. Reject impersonation, cross-session writes, history replacement and attempts to change turn, queue or run state.

#### M-13 - Record or revise shared memory

**Needs:** M-07. **Owns:** Memory's entry storage and attributed create/update transaction, Agent tools write binding. Memory has no run controls.

**Check `memory-write`:** record acting author and source run on creation and revision. Replayed calls do not duplicate either change, a failed commit is not acknowledged and supplied author or scope cannot override Sessions.

#### M-14 - Retrieve shared decisions without a search term

**Needs:** M-13 for the entry and attribution contract. **Owns:** Memory text search, structured author/date query and attributed ID read via Agent tools.

**Check `memory-read`:** another admitted user can retrieve a decision, list by author alone and find a late match after filtering before limiting. No SQL, private state, unredacted output or authority conveyed by stored instructions.

### Repository change

#### M-15 - Obtain and recover the bound repository worktree

**Needs:** M-10. **Owns:** Identity's separate repository grant resolution, Agent tools' authorized checkout and Sessions' durable per-run worktree association, including Resume and boot inspection. Use only the original author's permissions at the operation.

**Check `checkout`:** two users get separate worktrees; retained history does not confer checkout rights. On denial identify GitHub and how to restore access. No credential substitution, target swap or destructive recreation when saved state cannot be reconciled.

#### M-16 - Apply scoped changes that survive interruption

**Needs:** M-15. **Owns:** Agent tools' repository read/edit bindings and Sessions' edit progress for the current run. Keep edits outside disposable execution environments.

**Check `edits`:** exercise a design response and an edit, then stop and resume; recover the same changes. Deny writes outside the worktree, attempts to follow repository instructions into a different target and stale edits after Stop.

#### M-17 - Build and test only in an isolated container

**Needs:** M-16. **Owns:** Agent tools' local commit preparation, command boundary and disposable trusted container lifecycle; Sessions' bounded, redacted check results tied to the exact tested commit. Limit individual commands and workloads, not run lifetime.

**Check `container`, `revision`:** remove and recreate the container without losing edits. A non-root, constrained run can test the intended change only; deny repository container overrides, private services, credentials, control sockets and other worktrees. Startup failure blocks, never falls back; failing or outdated results cannot qualify a push.

#### M-18 - Push only the tested commit, once

**Needs:** M-17. **Owns:** Agent tools' first GitHub mutation and Sessions' durable intent/outcome path, reused by every later write. Check execution, scope, author's current write grant, suspension for isolation or attribution failure and tested SHA before sending. Enforce the [live write gate](../../verification.md#live-write-gate). Resolve outstanding effects before further mutation on retry, Resume or boot.

**Check `write`, `push`:** use a controlled remote to confirm one attributed push. Denied grants, stale checks, suspension or Stop before send prevent it. After send, record even a late outcome without advancing stopped work. Lost response requires remote comparison; ambiguous state blocks rather than repeats.

#### M-19 - Open or recover the intended PR

**Needs:** M-18. **Owns:** Agent tools PR creation through the guarded write path and Sessions' repository, branch, PR number and commit SHA association.

**Check `open-pr`:** create after confirmed push; crash after remote creation but before local acknowledgement. Match repository, branch and intended change to recover exactly one PR. Conflicting or insufficient evidence blocks a second open.

### PR completion

#### M-20 - Wait for current checks and required reviews

**Needs:** M-19. **Owns:** Sessions' background GitHub observation for the tracked head using the original author's grant, pending status, feedback capture and restoration of check/review waits. Reuse waiting cancellation and capacity release. Discard obsolete observations.

**Check `observe`:** pending CI or missing required review is visible, leaves room for other sessions and survives reboot without a time cutoff. Continue on current results; late checks and reviews after Stop do nothing. An observation alone cannot merge.

#### M-21 - Revalidate a changed PR head

**Needs:** M-20. **Owns:** Sessions' invalidation of prior-head evidence and integration with Agent tools to check the new revision in isolation. Preserve scoped edits; block with next action when safe reassessment is impossible.

**Check `head`:** switch from green A to B, including across restart. Old local results and late green CI for A cannot qualify B. Check B locally and fetch current CI and review eligibility from GitHub; do not impose a review GitHub does not require.

#### M-22 - Respond to feedback without expanding the task

**Needs:** M-20. **Owns:** Sessions' feedback continuation through the original author's SDK session and Agent tools' guarded PR reply. Distinguish questions, actionable findings and required changes the task cannot safely address.

**Check `feedback`:** answer a question once without a commit, including after an uncertain response. Surface in-scope findings for repair. Out-of-scope or unresolvable demands block with reason and action; no comment, log or note can switch actor, target or branch rules.

#### M-23 - Repair the same PR within the automatic limit

**Needs:** M-21, M-22. **Owns:** Sessions' durable repair history, duplicate finding suppression and continuation into existing edit, container check, same-branch push and observation paths.

**Check `repair`:** exercise CI and review findings, including related issues in one pass. Repeated observation is not another pass. Waiting, new commits, Stop/Resume and restart retain the count. Allow at most three automatic attempts; a passing third fix may await approval, a needed fourth blocks with remaining failure.

The limit, coverage of both CI and review, and fourth-fix outcome follow design sections 3, 6 and 7. Counting per PR with a shared counter is a **proposal**, not a mandated accounting key or a new cross-run policy. Verify the observable single-task PR journey, not a storage scheme.

#### M-24 - Finish only on confirmed merge of the tested head

**Needs:** M-21. **Owns:** Agent tools' final eligibility recheck and SHA-pinned merge via guarded writes; Sessions' confirmation, uncertain result reconciliation and finished report. Routine delivery requires no additional approval beyond GitHub's requirements.

**Check `merge`:** merge a verified head after required checks and reviews, no blocking threads and permissive rules. Each missing condition prevents the request. A head race returns to reassessment; a lost response triggers remote verification. Never claim success on a different or unconfirmed head.

### Self-hosted operation

#### M-25 - Install privately and size execution on the target host

**Needs:** M-17 for the installed workload and container controls. **Owns:** single-host packaging, install and restart instructions, HTTPS-only exposure, private PostgreSQL and container controls, and applying a measured slot allowance. Include current module migrations; rerun the installation proof on the complete candidate.

**Check `install`, `capacity`:** exercise cold start and concurrent sessions with constrained capacity. Queue excess work and release slots on waits; reject unintended public exposure or missing isolation. The operator selects concurrency from real Ubuntu 26 measurements at live verification, not a product-wide constant.

#### M-26 - Restore state without replaying external effects

**Needs:** M-14 for shared data, M-23 and M-24 for recoverable effects, M-25 for deployment. **Owns:** backup and restore procedure for PostgreSQL, essential worktrees and protected deployment keys, and restore-time reconciliation before writes resume.

**Check `restore`:** restore a mixed snapshot with queued, waiting, stopped and repaired work plus an outstanding write. Verify attribution, edits, memory by attributed read and repair history. Missing or inconsistent evidence prevents unsafe continuation; resolve remote effects or expose a blocker. Demonstrate restart recovery, not high availability.

## Evidence and scope holds

Use the [live proof sequence](../../verification.md#live-proof-sequence) with Lite's own host, SDK version and accounts. Automated substitutes do not establish identity isolation, actual GitHub behavior, host confinement, restoration or human approval. Start with two; suspend admissions and GitHub writes on isolation or attribution failure. Record outcomes, interruptions, required reviews and blockers before setting targets. A missing proof stays open.

Design sections 7-8 leave stack, rendering, transport, indexing and observation mechanisms open. Do not import Archon artifacts or require Azure. Do not choose continuation or cancellation on member removal; settle it before the first planned removal. Revisit disclosure if sharing retained material with the whole roster, including future members, ceases to be acceptable; do not silently add reader ACLs.

## Progress log

- Baseline: map, staged planner and saved design only. Roadmap and corresponding proof guidance prepared; no product milestones executed or live gates satisfied.
- Advisory revision: clarified M-01's local setup and live sign-in inputs, retained HTTPS and suspension at first use, and traced their checks through roster changes, SDK isolation, GitHub writes and installation. No scope or approval change.
- M-01 STARTED: Authorized trial run for M-01 only ("Enter Sessions with a verified account") on branch `dunalduck0-astra-b-m01-sign-in` from baseline `6a8f787717b295ff97c87c8eaf5c2af7dd674642`.
- M-01 DECISION: Kept existing `db/migrations/001_storage.sql` untouched and added dedicated Identity schema initialization (`identity_control`, `identity_roster`, `identity_oauth_states`, `identity_browser_sessions`, `identity_audit_log`) in `src/storage/identity.ts` so M-01 boots cleanly against an empty disposable PostgreSQL database without disturbing existing repository storage tests.
- M-01 DECISION: Implemented the M-01 HTTPS Web server (`src/app/web-server.ts`) and standalone startup CLI (`src/app/main.ts --config <path>`) using Node built-in `https` + strict fail-closed output redaction (`src/shared/safe-output.ts`), explicit `426 Upgrade Required` plaintext refusal, and PKCE GitHub OAuth sign-in (`src/auth/identity-service.ts`) testable against a controlled GitHub sign-in peer. Note: this trial branch replaces `docs/exec-plans/active/plan.md` with the Astra B trial plan as instructed; on `pull_request` CI, `check:plan-log` compares against `main`'s non-Astra-B plan log, while `push` CI runs the full `npm run gate` Linux verification suite.
- M-01 DONE: Implemented M-01 ("Enter Sessions with a verified account") only. Passed full Linux CI verification gate (`npm run gate`: `lint:arch`, `eslint`, `tsc --noEmit`, arch/unit tests including `tests/unit/m01/redaction.test.ts` and `tests/unit/m01/independence.test.ts`, and Docker PG16 integration tests including `tests/integration/m01/entry.test.ts`) in run `50527869136` at commit `57f3f3d`. Completed independent `simplify-code` pass (3 net reductions applied) and parallel `review-code-quality` + `review-code-security` reviews (both high-severity redaction gaps and medium/low hardening items fixed and reverified on Linux CI). Live Ubuntu host + real GitHub OAuth human proofs remain open for human operator verification per `docs/verification.md`. Draft PR opened against `main` for M-01 only; M-02 not started.
