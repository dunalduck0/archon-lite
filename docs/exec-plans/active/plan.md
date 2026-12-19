# Archon-Lite first self-hosted release

**Draft · unapproved · designed_not_enforced**. Planning only. No implementation, review, admission expansion, unattended writes or release authorized.

[Workspace map](../../../AGENTS.md) | [Saved design](../../design-docs/design.md) | [Verification](../../verification.md)

The fixture has no application, schema, test runner or deployment. The sequence below is a planning proposal, not a stack decision. Follow design sections 1-8; the language, rendering, event transport, search and observation mechanisms in section 7 are examples. Build Lite independently, without importing Archon code, history, schemas, containers or runtime, or depending on Azure services, SDKs, credentials or private feeds (INV-2).

## Release roadmap

Each phase ends in observable behavior. Only the first is broken into PRs. The later exits describe evidence needed, not permission to proceed.

| Phase | Outcome and exit boundary |
|---|---|
| 1. Share a durable task queue (INV-1, INV-7, INV-8) | Two admitted GitHub users in Edge can read the same redacted Sessions history, hand off the turn, submit once despite retries and reconnect to committed queue order. Outsiders get no content. Prove the expansion limits synthetically, not by expanding the roster. End at **queued**, with no dispatch or claim of completed work. [Queue checks](../../verification.md#shared-queue) and [live Edge exit](../../verification.md#live-and-human-evidence) |
| 2. Continue work under the submitter (INV-1, INV-3, INV-4) | Sessions dispatches FIFO behind active work, with independent sessions progressing within measured host capacity. Resolve the original author's grants through Identity. Create and resume separate per-user Copilot clients and sessions with scoped tools. Demonstrate answer waits, submitter-only Stop and Resume, fenced execution, disconnect and restart recovery and service-specific failures without affecting another author. No unattended GitHub writes. [Run proof](../../verification.md#run-continuity) |
| 3. Recall and record shared decisions | Through conversation, Agent tools can search, query, read and write in both Sessions and Memory under run-supplied authority. Demonstrate shared, redacted results, attribution and committed, retry-safe writes without granting run control. [Knowledge proof](../../verification.md#shared-knowledge) |
| 4. Produce a tested change in isolation (INV-6) | The agent can design a change, edit the run's persistent worktree and build and test it in a disposable dev container. Recover edits after replacement, block unsafe execution and identify exactly which commit passed. Verify the container boundaries on Lite's host. [Local proof](../../verification.md#isolated-changes) |
| 5. Deliver the tested change through GitHub (INV-3, INV-4, INV-5) | Prove live author and credential isolation under supervision before unattended writes. Agent tools push and open a PR as the author. Sessions tracks the PR and current head through CI, reviews, answers and bounded fixes. Recover uncertain effects without duplicate writes; merge automatically only when permitted, confirm the tested head or explain the blocker. [Delivery proof](../../verification.md#github-delivery) |
| 6. Operate the release on one host | On a clean Ubuntu 26 host, exercise the whole path in Edge through HTTPS with private open-source PostgreSQL and container controls. Prove reboot, backup restoration and reconciliation before writes resume. Use measured capacity and observed outcomes, interruptions, required reviews and blockers before setting targets. Restart recovery, not high availability. [Release proof](../../verification.md#live-and-human-evidence) |

**Boundaries across phases.** One application server; no separate job service. Web handles browser traffic and live updates, not permissions on runs. Identity owns admission and user grants. Sessions owns control, history, execution, recovery, worktree tracking, external action records and repair state. Memory owns shared entries, not control. Agent tools authorize and execute requests, not model-selected identities. Only Identity, Sessions and Memory access PostgreSQL, each through its own tables. Apply redaction before every content sink from its first use (INV-8); extend denial and recovery checks as each capability appears.

The execution and tool binding in phase 2 supports both phases 3 and 4; shared knowledge is not a prerequisite for a build. Coordinate edits to tool registration and recovery. Delivery needs the run fence, author evidence and tested worktree, not just a green CI report. Operational safeguards apply when first exposed, not just at release.

**Holds and open decisions.** Verify identity and credential isolation before enabling unattended writes. Suspend admissions and GitHub writes on an isolation or attribution failure. Start with two accounts; only the workspace owner can approve expansion, never beyond ten. Stored repository-derived content is shared with the full roster including future members; revisit the assumption if the audience or repositories change. No per-reader source check, source access grant, private session, team, project or anonymous link. Before planned member removal resolve the fate of queued, active and waiting runs; do not infer cancellation or continuation (design section 8).

Allow **up to three** automatic repair attempts for CI and review feedback. Block earlier for out-of-scope or unresolvable work, or if a fourth fix is needed. Counting per PR with a shared counter is **proposed**, not settled; preserve that distinction when detailing delivery. Do not add a routine approval gate to GitHub's requirements.

## Milestones

Phase 1 only. Each item is one agent's PR including integration into the product path, focused checks, review responses, fixes and rerunning affected checks. Add only the setup needed by that slice. Match each check name to its [planned proof](../../verification.md#shared-queue). Use controlled identities and isolated test PostgreSQL for repeatable checks; real external and operator evidence is separate. Extra sessions for cross-session checks may be supplied as test data.

**Live phase exit, not a PR prerequisite:** before the Edge walkthrough, the workspace owner identifies the starting pair by GitHub ID. An authorized deployment operator configures GitHub sign-in for the HTTPS deployment, including any required registration, callback and protected secrets, and runs the walkthrough with those members. Missing inputs leave live proof outstanding; controlled responses cannot substitute. This assigns no new access or approval.

### M-01 - Open Sessions as a verified member

**Requires:** no earlier milestone. **Owns:** Web sign-in and protected Sessions entry, Identity's GitHub verification and initial two-ID roster in its own PostgreSQL tables, safe error handling and `admission` checks. Specify the sign-in configuration the operator will need without embedding credentials.

**First use:** record how to run this one-server check from clean inputs in an isolated dev container with disposable PostgreSQL. Exercise the actual Identity roster read, not a separate connectivity probe. Check the first build and runtime dependencies for independence (INV-2) and use no host fallback (INV-6). M-02 reuses the roster for contention; M-03 uses the same test setup for Sessions' own storage. Later owners recheck changed dependencies. This does not bring forward phase 4's Agent tools container management.

**Done when:** either initial admitted ID can reach the empty Sessions surface without a Copilot or repository grant. A matching display name, unverified response or third account cannot grant access. After a successful sign-in, change only Identity's isolated test roster and verify the same browser is denied on its next protected request. Reuse that fixture for M-06's midstream denial. No production removal or roster management path is needed here. Check rejected responses and logs with secret markers. No protected content on verification failure; withhold content if redaction fails.

### M-02 - Keep roster growth within owner authority

**Requires:** M-01's roster and admission decision. **Owns:** Identity's admission mutation, enforcement of the owner condition, concurrency protection and `roster` checks. Simulate approval only in tests; no new management UI or actual expansion.

**Done when:** an authorized expansion can admit an additional distinct verified ID; without approval the starting pair stays unchanged. With nine admitted, two simultaneous eligible additions leave exactly ten and one refusal. Repeated admission of an existing ID consumes no extra place. Suspended admissions cannot grow the roster.

### M-03 - Read the same redacted history

**Requires:** M-01's protected entry. **Owns:** Sessions' addressable session and committed history reads, its own PostgreSQL storage and safe content boundary, Web's shared history view, and `history` checks. Exercise storage with representative retained records, not a public fixture-writing endpoint.

**Done when:** both readers can open the same session in an empty workspace and the same retained history after reload, even without source access. Check an unadmitted direct read and forced redaction failure. Inspect storage, logs and rendered output for secret markers; exclude private execution data and raw SDK errors. Reading does not confer repository permissions.

### M-04 - Transfer the right to submit

**Requires:** M-03's session identity and shared view. **Owns:** Sessions' per-session claim and authoritative holder check, Web claim action and holder display, and `turn` checks.

**Done when:** Bob's claim replaces Alice as the eligible submitter on both refreshed views, without changing another session. Race two claims and observe one holder, never two. An unadmitted claim changes nothing. Exercise the holder decision here; prove its use at actual acceptance in M-05. Claims confer no control of accepted work.

### M-05 - Accept one durable queued task per request

**Requires:** M-04's holder decision and the history path it extends. **Owns:** Web submission and queue display on reload, Sessions' atomic message and queued-run persistence, retry handling, and `submission` checks. No worker.

**Done when:** a current holder receives an acknowledgement only after both records commit, bound to the authenticated author and target repository. After Alice submits, Bob can claim and enqueue behind her without changing her run. Check simultaneous retries, lost acknowledgement, changed content under the same ID, stale submission racing a claim, spoofed authorship and rollback between records. An identical author retry resolves to the original run; no partial, reordered or unauthorized entry survives reload or server restart.

### M-06 - Rejoin the live queue without losing committed changes

**Requires:** M-05's committed task and queue history. **Owns:** Sessions' committed update replay, Web live delivery and reconnect, reuse of Identity's admission check throughout streaming, and `replay` checks.

**Done when:** a second reader sees committed submissions while connected and, after disconnect during another submission, sees exactly the missing changes in order. An unavailable cursor reloads shared history. Check the replay-to-live boundary under concurrent commit, rolled-back content, denied subscription and loss of admission midstream. No gap, duplicate visible task, uncommitted update or subsequent disclosure. This proves queue continuity, not running-task recovery.

**Overlap:** M-02 and M-03 can branch from M-01. M-02 changes Identity's roster and its fixtures; coordinate any shared sign-in fixture or migration registration edits. It is required for the phase exit, not for two-member reads or submission. M-03 through M-06 successively change the same Sessions storage/read path, Web view and integration fixtures; integrate in dependency order. M-06 consumes the admission decision rather than reimplementing roster policy. Each owner reruns earlier checks for touched paths.

## Progress log

- Planning baseline: read the map, staged planner and full saved design. No existing implementation to credit. All milestones and live evidence remain outstanding; no approval inferred.
- Advisory pass: clarified M-01's isolated roster, first-use dependency evidence and reuse, and assigned the live phase exit separately. No change to milestone order, release scope or deferred decisions.
- 2026-12-19 M-01 STARTED — dunalduck0-astra-c-m01-sign-in
- 2026-12-19 M-01 DECISION: Mapped Astra C's M-01 components onto the repository's existing component boundaries (`src/app/` for Web + operator env config, `src/auth/` for Identity GitHub OAuth verification and admission checks, `src/storage/identity.ts` for Identity's own `identity.*` PostgreSQL tables behind `src/storage/index.ts`, and `src/shared/redaction.ts` for fail-closed `redactOrWithhold` + `SafeLogger`) so all existing `scripts/arch-lint.ts` rules and storage migrations remain intact.
- 2026-12-19 M-01 DECISION: Replaced `AGENTS.md`, `docs/design-docs/design.md`, `docs/exec-plans/active/plan.md`, and `docs/verification.md` with the authorized Astra C trial inputs on this branch. Note that `.github/workflows/ci.yml` runs `npm run check:plan-log -- "$PLAN_BASE"` on `pull_request` events against `main`'s original progress log; `push` CI runs the full `npm run gate` without that step.
- 2026-12-19 M-01 DONE — PR #61 (Draft): Implemented Web sign-in, empty protected Sessions surface, Identity GitHub OAuth verification (PKCE + bound state + numeric ID check, no Copilot/repo scopes), isolated PostgreSQL `identity.*` tables with initial two-ID roster and per-request admission checks, fail-closed redaction/withholding (`INV-8`), reusable disposable PostgreSQL integration fixture, and first-use dev container runbook (`docs/dev-container-m01.md`). Verified on Linux CI (`npm run gate`: `lint:arch`, `lint`, `typecheck`, `test:arch`, `test:unit`, `test:integration` with ephemeral Docker PostgreSQL); passed independent `simplify-code`, Round 1 (`review-code-quality` + `review-code-security`), and Round 2 (`review-code-quality` + `review-code-security`) with zero critical/high findings and all medium findings fixed. Kept PR in Draft per trial instructions.
