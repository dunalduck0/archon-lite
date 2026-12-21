# Archon-Lite arena c4

**Goal:** Qualify [controlled PR-open recovery](../../design-docs/design.md#31-recover-a-controlled-runs-unconfirmed-pr-open) in isolation. Requester-only observation stays separate; product pending dispatch remains disabled.

## Execution policy

Approval covers design and planning only. After explicit implementation approval, `code-feature` can proceed in one isolated worktree without Alice recovery, [queue live acceptance](oauth-validation.md#milestones) or [metadata observation](repository-metadata.md#separate-morning-live-check). Serialize overlapping edits and hosted runs; keep candidates and evidence separate. No outreach, consent, product PRs, Git publication or live checks. Only an eventual controlled checkpoint by the contestant, not a release. Released assignments are historical. Scenario and invariant references mean End-to-end flows and Architecture invariants.

Use exact-candidate arena evidence, not production named CI or review gates. Hosted CI is not a prerequisite. [Default package CI](../../../.github/workflows/ci.yml) covers pushes and pull requests (Linux Node 24, `npm ci`, `npm test --if-present`). Leave `docs/target/` and `docs/versions/` untouched.

## Test approach

Use the [disposable recovery checks](pr-recovery.md#test-approach) under [Environments](../../../AGENTS.md#environments). The [ordinary paired regression gap](joined-runner.md#progress-log) remains open and separate from both targeted and joined evidence.

## Roadmap

Independent of the version roadmap: [arena c4 fixture and OAuth cutover](arena-c4-fixture.md#roadmap). Its operator gates confer no product release or dispatch authority.

```mermaid
flowchart TD
  subgraph Windows["Windows localhost chat · released"]
    M01["M-01 Restricted chat and recovery"]
  end
  subgraph Hosted["Ubuntu LAN and disk history · released"]
    M02["M-02 Authenticated restart-safe chat"]
  end
  subgraph Storage["Private PostgreSQL · released"]
    M03["M-03 Import and recover hosted chat"]
  end
  subgraph Shared["Shared workspace · released"]
    M04["M-04 Sessions and author-bound chat"]
  end
  subgraph Queue["Durable hosted work · released"]
    M05["M-05 Queued prose and author controls"]
  end
  subgraph Notes["Shared workspace notes · released"]
    M06["M-06 Attributed notes in Sessions"]
  end
  subgraph Artifacts["Session artifacts · released"]
    M07["M-07 Immutable session text"]
  end
  subgraph Identity["Fixture admission · released"]
    M08["M-08 Browser-bound fixture sign-in"]
  end
  subgraph Delivery["Fixture status · released"]
    M09["M-09 Read synthetic Session status"]
  end
  subgraph Simulation["Fixture confirmation · released"]
    M10["M-10 Confirm and reconcile simulated delivery"]
  end
  subgraph Validation["Operator validation · released"]
    M11["M-11 Fixed Node smoke/build/test"]
  end
  subgraph Worktree["Round 2 · public scratch · released"]
    M12["M-12 Test a retained edit across isolated containers"]
  end
  subgraph OAuth["Round 2 · read-only Sessions · released"]
    M13["M-13 GitHub admission and browser recovery"]
  end
  subgraph Access["Round 2 · author access · released"]
    M14["M-14 Test Copilot access for this author"]
  end
  subgraph QueuedValidation["Round 2 · durable OAuth validation"]
    M15["M-15 Queue fixed validation and check status"]
  end
  subgraph Metadata["Round 2 · private repository metadata"]
    M16["M-16 Check repository metadata"]
  end
  subgraph Search["Round 2 · controlled Session search"]
    M17["M-17 Search retained Sessions"]
  end
  subgraph Claim["Round 2 · controlled Session Claim"]
    M18["M-18 Claim an OAuth Session"]
  end
  subgraph Pending["Round 2 · controlled pending requests"]
    M19["M-19 Record a pending OAuth Session request"]
  end
  subgraph Controls["Round 2 · controlled undispatched requests"]
    M20["M-20 Stop or Resume an undispatched OAuth request"]
  end
  subgraph Fence["Round 2 · controlled fixed execution"]
    M21["M-21 Fence the fixed one-shot and fixed queue"]
  end
  subgraph Memory["Round 2 · controlled workspace reads"]
    M22["M-22 Read OAuth Workspace Memory"]
  end
  subgraph Saves["Round 2 · controlled human saves"]
    M23["M-23 Create or revise an OAuth Workspace Memory note"]
  end
  subgraph Query["Round 2 · controlled Memory query"]
    M24["M-24 Query OAuth Workspace Memory"]
  end
  subgraph SessionQuery["Round 2 · controlled Sessions query"]
    M25["M-25 Query retained OAuth Sessions"]
  end
  subgraph OAuthArtifacts["Round 2 · controlled Session artifacts"]
    M26["M-26 List and preview OAuth Session artifacts"]
  end
  subgraph Runner["Round 2 · offline runner qualification"]
    M27["M-27 Qualify one app send and volatile runtime"]
  end
  subgraph Dispatch["Round 2 · controlled original-author execution"]
    M28["M-28 Execute a newly eligible OAuth Session request"]
  end
  subgraph Shell["Round 2 · hosted OAuth presentation"]
    M29["M-29 Choose a theme and navigate Sessions"]
  end
  subgraph Observation["Round 2 · private OAuth observation"]
    M30["M-30 Observe pull request delivery"]
  end
  subgraph Joined["Round 2 · controlled offline composition"]
    M31["M-31 Join the hosted worker to the isolated runner"]
  end
  subgraph HeadChecks["Round 2 · private PR head evidence"]
    M32["M-32 Observe partial check runs for the verified head"]
  end
  subgraph Recovery["Round 2 · disposable PR association"]
    M33["M-33 Recover an unconfirmed stand-in open"]
  end
  M01 --> M02
  M02 --> M03
  M03 --> M04
  M04 --> M05
  M05 --> M06
  M06 --> M07
  M07 --> M08
  M08 --> M09
  M09 --> M10
  M10 --> M11
  M11 --> M12
  M12 --> M13
  M13 --> M14
  M14 --> M15
  M14 --> M16
  M16 --> M17
```

## Milestones

- M-01 — [Restricted chat and recovery](../../versions/plan-v0.1.md#milestones), complete, no prerequisites. [Release evidence](../../versions/report.md#v01--windows-localhost-chat).
- M-02 — [Authenticated restart-safe chat](hosted-chat.md#milestones), complete for the arena. The same candidate passed real Ubuntu qualification and restart in disposable Edge.
- M-03 — [Import and recover hosted chat](postgres.md#milestones), complete for the arena. The same candidate passed real PostgreSQL migration and fault tests and the live Edge/app/database restart.
- M-04 — [Sessions and author-bound chat](sessions.md#milestones), complete for the arena as one jointly verified candidate.
- M-05 — [Queued prose and author controls](queue.md#milestones), complete for the arena; integrated controlled and live Edge checkpoints passed.
- M-06 — [Attributed notes in Sessions](notes.md#milestones), complete; depends only on [M-05](queue.md#milestones).
- M-07 — [Immutable session text](artifacts.md#milestones), complete; depends only on [M-06](notes.md#milestones).
- M-08 — [Browser-bound fixture sign-in](identity.md#milestones), complete; depends only on [M-07](artifacts.md#milestones).
- M-09 — [Read synthetic Session status](delivery.md#milestones), complete; depends only on [M-08](identity.md#milestones).
- M-10 — [Confirm and reconcile simulated delivery](simulation.md#milestones), complete; depends only on [M-09](delivery.md#milestones).
- M-11 — [Fixed Node smoke/build/test](node-validation.md#milestones), complete; depends only on [M-10](simulation.md#milestones).
- M-12 — [Test a retained edit across isolated containers](worktree-validation.md#milestones), done for the arena; depends only on [M-11](node-validation.md#milestones).
- M-13 — [GitHub admission and browser recovery](oauth.md#milestones), live acceptance passed; depends only on [M-12](worktree-validation.md#milestones).
- M-14 — [Test Copilot access for this author](copilot-access.md#milestones), complete; depends only on [M-13](oauth.md#milestones).
- M-15 — [Queue fixed validation and check status](oauth-validation.md#milestones), controlled checkpoint only; T-25 partial, T-24 deferred. Depends only on [M-14](copilot-access.md#milestones).
- M-16 — [Check repository metadata](repository-metadata.md#milestones), controlled only. Depends on [M-14](copilot-access.md#milestones) with the frozen v0.15 input, not M-15 completion.
- M-17 — [Search retained Sessions](session-search.md#milestones), [controlled only](session-search.md#progress-log). Depends only on the [M-16 controlled checkpoint](repository-metadata.md#progress-log).
- M-18 — [Claim an OAuth Session](session-claim.md#milestones), [controlled evidence only](session-claim.md#progress-log), independent review unresolved. No milestone prerequisites.
- M-19 — [Record a pending OAuth Session request](pending-requests.md#milestones), [controlled evidence only](pending-requests.md#progress-log), review unresolved. No milestone prerequisites.
- M-20 — [Stop or Resume an undispatched OAuth request](request-controls.md#milestones), [controlled evidence only](request-controls.md#progress-log), review unresolved. No milestone prerequisites.
- M-21 — [Fence the fixed one-shot and fixed queue](fixed-fence.md#milestones), [controlled evidence only](fixed-fence.md#progress-log), review and named CI unresolved. No milestone prerequisites.
- M-22 — [Read OAuth Workspace Memory](workspace-memory.md#milestones), [controlled evidence only](workspace-memory.md#progress-log), review and named CI unresolved. No milestone prerequisites.
- M-23 — [Create or revise an OAuth Workspace Memory note](memory-saves.md#milestones), [controlled evidence only](memory-saves.md#progress-log), simplification review blocked. No milestone prerequisites.
- M-24 — [Query OAuth Workspace Memory](memory-query.md#milestones), [controlled evidence only](memory-query.md#progress-log). No milestone prerequisites.
- M-25 — [Query retained OAuth Sessions](session-query.md#milestones), [controlled evidence only](session-query.md#progress-log). No milestone prerequisites.
- M-26 — [List and preview OAuth Session artifacts](oauth-artifacts.md#milestones), [controlled evidence only](oauth-artifacts.md#progress-log). No milestone prerequisites.
- M-27 — [Qualify one app send and volatile runtime](runner.md#milestones), [offline evidence only](runner.md#progress-log). No milestone prerequisites.
- M-28 — [Controlled dispatch evidence and outstanding author runtime blocker](pending-dispatch.md#progress-log). Partial; activation remains off.
- M-29 — [Controlled shell evidence](oauth-shell.md#progress-log); simplification review blocked. No milestone prerequisites.
- M-30 — [Controlled observation evidence](pr-observation.md#progress-log); simplification review blocked. No milestone prerequisites.
- M-31 — [Controlled hosted-to-offline runner evidence](joined-runner.md#progress-log). Production activation and joined fault-matrix cases remain open. No milestone prerequisites.
- M-32 — [Controlled exact-head check-run evidence](pr-check-runs.md#progress-log). Formal review and CI evidence outstanding; no milestone prerequisites.
- M-33 — [Controlled reconciliation evidence](pr-recovery.md#progress-log). No production integration; formal review and CI evidence outstanding. No milestone prerequisites.
- [T-35–T-42](arena-c4-fixture.md#milestones) — Separately assigned fixture setup, product prerequisites, worktree repin and paired acceptance; no v0.34 dependency or scope change.

## Progress log

- 2026-12-20 — Initial plan. Recovery decisions verified in saved flow 3. M-01 pending approval; no runtime or release evidence yet.
- 2026-12-20 M-01 STARTED — dunalduck0-arena-c4-sol; base `b7860bf01dcdb013ff3ee3d7ff8e7ee08058c7af` (no app, manifest or gate on base).
- 2026-12-20 — Windows Node 26.13.0/npm 11.20.0: `npm ci` passed; loopback bind on 4401 and standalone disposable headless Edge 159.0.4402.72 passed. The Edge probe did not exercise an app.
- 2026-12-20 — Independent unauthenticated stdio `ping` reported CLI 1.0.129 protocol 4. Pinned stable SDK 1.0.34 accepts protocol 3 only. `npm run verify:restrictions` reproduced SDK rejection before session creation; an isolated missing-CLI check also failed closed. No model prompt was sent. Effective tools, permission callbacks, repository context isolation in a live session, and retention were not verified. No full gate or Linux CI evidence.
- BLOCKER: M-01 requires a compatible approved CLI/SDK pair before implementation can proceed. The installed CLI and the stable SDK available from the configured registry cannot negotiate a protocol. Do not bypass the SDK version guard or substitute a fake for real acceptance.
- 2026-12-20 M-01 resumed by explicit proxy authorization on the same branch and base. The `@github` preview and unstable candidates both rejected CLI 1.0.129; worktree-local CLI 1.0.126-3 and 1.0.120 also reported protocol 4 to the stable SDK. No machine install was changed.
- DECISION: Pin official successor `@microsoft/copilot-sdk` 2.0.13-preview.3 with installed CLI 1.0.129. Both negotiated protocol 4 without bypasses, so implementation continued. The earlier version-pair blocker no longer reproduces on this pair.
- DECISION: Cap JSON request bodies at 64 KiB and bound pending refresh to 70 seconds plus the last fetch. The browser never retries POST. The production adapter stays unavailable if retirement cannot be confirmed.
- 2026-12-20 — C-01–C-04, A-02–A-04: pending/ordered state and framing tests failed for the intended reasons before implementation. `npm ci` and `npm run gate` passed on Windows Node 26.13.0 and isolated WSL Linux Node 24.24.0; the Linux run was not CI. The normal start entry emitted only its loopback URL, served an empty snapshot and closed through its SIGINT handler. `npm run test:edge` passed on headless Edge 159.0.4402.72, including concurrent-fixture interruption and cleanup.
- 2026-12-20 — C-04, A-01, A-04: production `npm run verify:restrictions` confirmed exact protocol, zero model-available tools, zero active/configured MCP servers, manual permission mode without auto-approval, and an isolated non-Git workspace. Missing CLI and an unqualified CLI version failed closed; an isolated unauthenticated runtime was rejected by the production authentication check. The configured permission callback denied a direct synthetic request. No CLI-originated permission event was observed in the zero-tool runtime.
- 2026-12-20 — C-01–C-04, A-04: one authorized `npm run verify:live` run showed a complete synthetic first reply and a contextual follow-up separately. The runtime event log in disposable state contained synthetic conversation content; cleanup removed the disposable state. Service retention was not verified. Final code includes later shutdown hardening; the final integrated live rerun remains with the parent.
- BLOCKER: M-01 does not have runtime evidence of a CLI-originated permission request reaching the denial callback without enabling tools. Direct callback and live permission posture evidence do not establish that behavior.
- BLOCKER: The exact-head Linux CI gate is unavailable under the no-push arena workflow and the named gate job is not configured. Local WSL verification is not a substitute.
- BLOCKER: simplification review blocked — the implementation author model family could not be verified from runtime evidence. No independent review round was run.
- 2026-12-20 M-01 DONE for the arena — the contestant reran the exact integrated Windows gate, Edge, restriction verification and authenticated synthetic browser conversation. The actual CLI's empty tool/MCP catalog and non-repository context establish the prose-only boundary; the deny-all callback was tested directly, with no claim of a CLI-originated event. The arena does not require the named production CI job or optional independent reviews. Standalone Linux Node 24 offline evidence remains separate from hosted CI.
- 2026-12-20 — PLAN UPDATED IN PLACE. Released scope retained; [v0.2 work and evidence](hosted-chat.md) assigned to M-02.
- 2026-12-20 — PLAN UPDATED IN PLACE. M-02 remains in progress under the proxy-approved [arena resolution](hosted-chat.md#progress-log); live acceptance is outstanding.
- 2026-12-20 — PLAN UPDATED IN PLACE. [M-02 released](../../versions/report.md#v02--ubuntu-https-and-disk-history) at `ede0cae`; prior pending statements are historical. Added M-03 for v0.3. No PostgreSQL acceptance yet.
- 2026-12-20 — PLAN UPDATED IN PLACE. [M-03 released](../../versions/report.md#v03--private-postgresql) at `91f1b86`. Added M-04; no v0.4 verification claimed.
- 2026-12-20 — PLAN UPDATED IN PLACE. [M-04 released](../../versions/report.md#v04--shared-sessions-and-author-bound-chat) at `9499bfa`. Added M-05; implementation and verification not started.
- 2026-12-20 — PLAN UPDATED IN PLACE. [M-05 released](../../versions/report.md#v05--durable-queue-and-author-controls) at `edd16a4`. Added M-06; no v0.6 implementation or acceptance claimed.
- 2026-12-20 — M-06 passed controlled notes and live chat acceptance on the same Windows and Ubuntu candidate.
- 2026-12-20 — PLAN UPDATED IN PLACE. M-06 DONE at `fe899a7` ([release evidence](../../versions/report.md#v06--shared-attributed-notes)). Added M-07; no v0.7 implementation or acceptance claimed.
- 2026-12-20 — PLAN UPDATED IN PLACE. M-07 DONE at `f633937` ([release evidence](../../versions/report.md#v07--immutable-session-text-artifacts)). Added M-08; v0.8 not implemented or verified.
- 2026-12-20 — PLAN UPDATED IN PLACE. M-08 DONE at `6930220` ([release evidence](../../versions/report.md#v08--browser-bound-fixture-sign-in)). Added M-09; v0.9 not implemented or verified.
- 2026-12-20 — PLAN UPDATED IN PLACE. M-09 DONE at `c2684ec` ([release evidence](../../versions/report.md#v09--read-only-delivery-status-fixture)). Added M-10; v0.10 not implemented or verified.
- 2026-12-20 — PLAN UPDATED IN PLACE. M-10 DONE at `1a1289d` ([release evidence](../../versions/report.md#v010--explicit-delivery-simulation)). M-11 planned; Ubuntu limits, image and candidate proof pending.
- 2026-12-20 — PLAN UPDATED IN PLACE. M-11 DONE at `3e3ac18` ([release evidence](../../versions/report.md#v011--fixed-rootless-node-validation)). Added M-12; no v0.12 runtime evidence yet.
- 2026-12-20 — M-12 DONE for the arena ([release evidence](../../versions/report.md#v012--retained-worktree-validation)). The operator run proves real worktree retention and scoped execution, not per-user production execution.
- 2026-12-20 — PLAN UPDATED IN PLACE. Published `ceb4cda` is the baseline. Added M-13; controlled and per-user live evidence pending separately.
- 2026-12-20 — M-13 verified both live GitHub users and encrypted grant persistence in [the OAuth evidence log](oauth.md#progress-log). Neither grant has been qualified for Copilot access or repository writes.
- 2026-12-20 — PLAN UPDATED IN PLACE. Added M-14 from `8679aa7`; runtime qualification, controlled checks and both live results pending.
- 2026-12-20 — PLAN UPDATED IN PLACE. M-14 DONE at `572d146` per [report](../../versions/report.md#v014--live-per-author-copilot-access) and [exact acceptance](../../versions/plan-v0.14.md#progress-log). M-15 planned; no queue evidence or surviving browser authority established.
- 2026-12-20 — PLAN UPDATED IN PLACE. [M-15 corrective assignment and live hold](oauth-validation.md#milestones) synchronized; milestone dependencies unchanged.
- 2026-12-21 — PLAN UPDATED IN PLACE. Added M-16 from controlled `51bd0f6`; no change to the recovery hold or live gates.
- 2026-12-21 — PLAN UPDATED IN PLACE. Added M-17 from controlled `6604219`. No search proof or change to prior live holds.
- 2026-12-21 — PLAN UPDATED IN PLACE. Recorded controlled search evidence and planned independent M-18 from `f8ab5fd`. No Claim implementation or acceptance yet.
- 2026-12-21 — PLAN UPDATED IN PLACE. Linked controlled Claim evidence and added independent M-19. No change to prior review or live status; no implementation approval.
- 2026-12-21 — PLAN UPDATED IN PLACE. Indexed M-19 controlled evidence and independent M-20. Design and planning only; earlier review and live gaps remain open.
- 2026-12-21 — PLAN UPDATED IN PLACE. Indexed M-20 controlled evidence and independent M-21. No implementation approval or change to prior review or live holds.
- 2026-12-21 — PLAN UPDATED IN PLACE. Indexed M-21 controlled evidence and independent M-22. Prior holds unchanged; no execution authorized.
- 2026-12-21 — PLAN UPDATED IN PLACE. Indexed M-22 controlled evidence and independent M-23. Earlier holds unchanged; approval covers design and planning only.
- 2026-12-21 — PLAN UPDATED IN PLACE. Indexed M-23 controlled evidence and independent M-24. Design and map approved; no implementation approval or change to earlier holds.
- 2026-12-21 — PLAN UPDATED IN PLACE. Indexed controlled M-24 evidence and independent M-25. Proxy approved the saved flow 25 scope, not implementation or broader target parity. Earlier holds unchanged.
- 2026-12-21 — PLAN UPDATED IN PLACE. Indexed controlled M-25 evidence and independent M-26. Proxy approved the complete saved v0.26 design and map. No implementation approval or change to earlier holds.
- 2026-12-21 — PLAN UPDATED IN PLACE. Indexed controlled M-26 evidence and independent M-27 after proxy design approval. No implementation approval or change to earlier holds.
- 2026-12-21 — PLAN UPDATED IN PLACE. M-27 [preflight revision](runner.md#progress-log) indexed; no qualification or dispatch approval.
- 2026-12-21 — PLAN UPDATED IN PLACE. Indexed M-27 offline results and independent M-28 after saved v0.28 design approval. Implementation and live activation not approved.
- 2026-12-21 — PLAN UPDATED IN PLACE. Indexed partial M-28 evidence and independent M-29 after proxy approval of flow 29 including its proposal. No implementation approval or change to earlier holds.
- 2026-12-21 — PLAN UPDATED IN PLACE. Indexed controlled M-29 evidence and independent M-30 after proxy approval of flow 30 including its proposal. Prior holds unchanged.
- 2026-12-21 — PLAN UPDATED IN PLACE. Indexed controlled M-30 evidence and independent M-31 after proxy approval of v0.31 including bounded fixed framing and prepare-before-prompt. No implementation approval or change to prior holds.
- 2026-12-21 — PLAN UPDATED IN PLACE. Indexed independent M-32 from `2f90d96`. Targeted controlled proof only; no closure of ordinary regression, review or activation holds.
- 2026-12-21 — PLAN UPDATED IN PLACE. Indexed independent M-33 from `90c4351`. Design only; prior holds unchanged.
- 2026-12-21 — PLAN UPDATED IN PLACE. Linked separate arena c4 cutover from `1d871a0`; no live, implementation or publication evidence.
