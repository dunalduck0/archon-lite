# First self-hosted release

Status: awaiting approval

**Goal:** Two admitted engineers can share Sessions in Edge, leave work running and return to a verified merge or an actionable explanation. Scope: [design](../../design-docs/design.md) §§1–7 and [UI design](../../design-docs/ui.md) §§1–9; leave design §8 and UI §11 out.

## Execution policy

After explicit approval take one ready milestone per turn, in plan order. Serialize edits to shared paths on the integrated result; only the listed prerequisites gate behavior. Use the [PR workflow](../../pr-workflow.md) for delivery. The product's automated PR lifecycle is **not** that workflow.

### Ownership and evidence

These shorthands expand **Owns**, including corresponding unit and integration fixtures. Paths absent today are planned. Limit changes within a directory to the assigned outcome.

- **Web** = `src/web/`; **Identity** = `src/auth/`; **Sessions** = `src/sessions/`; **Memory** = `src/memory/`; **Agent tools** = `src/sandbox/`. Each includes `tests/{unit,integration}/` under the same leaf name and its wiring in `src/app/` (one server). Web includes `tests/integration/browser/`. Follow §2.1 caller arrows; register callbacks through the SDK, not a Sessions → Agent tools import.
- **DB** = `src/storage/`, `db/migrations/`, `tests/integration/storage/`. Assign domain repositories privately to the named table owner under §2.3. Reuse peer bootstrap, lease, migration checksums and catalog checks; extend rather than rewrite applied SQL. Keep existing peer, drift, rollback and history proofs passing. **Shared** = `src/shared/`, `tests/unit/shared/`; **packages** = `package.json`, `package-lock.json`.
- **Verified by inspection:** `openStorage` exposes lease-backed events, candidate transactions and PR clocks, not the required queue, shared Memory or PR worker. `AuthWebPort` is an interface. Reuse `redactSensitive`, key protection and `GitHubApiClient`; don't expose CLI login, require embeddings, filter retained content by reader repository access or require candidate/publication approval. Existing sandbox tests prove prepared inputs, not execution. The SDK spike is excluded from Vitest.
- **Verified over SSH:** Ubuntu 26.04, Node 24, npm 11, Git, tar, rootless Docker with cgroups v2, Compose and cached pinned PG16 image. Neither `psql` nor Chromium was on PATH. The [Edge probe](../../design-docs/edge-ssh-probe.md) did not reach this app. **Unverified** capabilities are marked **First** at their proof owner; stop there on failure. No live access or safe capacity inferred.

### Verification gate

**Ubuntu** below means the isolated source root on the [Ubuntu server](../../../AGENTS.md#environments), one non-interactive command via `ssh homeserver-dev` at a time. Use `npm ci` and `npm run gate` there for each item and require the same gate in CI. Focus commands below are additional when not covered. New npm scripts and test filters are planned at first mention. Fail on missing checks. Keep only sanitized stage, outcome and diagnostic; no secrets, private identifiers or real transcripts.

## Test approach

Use existing offline lint and structural fixtures for ownership, import direction and cycles; unit checks for pure policy, ordering, redaction and rendering decisions. Run real modules against peer PostgreSQL for identity, transactions, recovery, tools and PR effects; real Git, filesystem and Docker for checkout and execution. Use scripted Chromium against the application for navigation, admission, live updates and rendering safety. Stand-ins only for GitHub (including OAuth and Git remote), Copilot SDK client, clock, external resource endpoints and the existing registry fixture. Reserve real accounts, Edge, reboot and a disposable GitHub PR for one staged live run owned by the workspace owner.

## Roadmap

Build the shared workspace before autonomous execution. Branch from resumable runs into shared data and delivery; prove recovery before enabling unattended writes. Arrows are prerequisites, not review order.

```mermaid
flowchart TD
  subgraph Foundation
    M01["M-01 Isolated gate"] --> M02["M-02 Module boundaries"]
  end
  subgraph Workspace
    M03["M-03 Admission"] --> M04["M-04 Browser login"]
    M04 --> M05["M-05 Theme"]
    M03 --> M06["M-06 Task acceptance"]
    M05 --> M07["M-07 Home"]
    M06 --> M07
    M07 --> M08["M-08 Live conversation"]
    M04 --> M09["M-09 Author grants"]
  end
  subgraph Execution
    M10["M-10 Scheduling"] --> M11["M-11 SDK execution"]
    M11 --> M12["M-12 Interrupt and recover"]
  end
  subgraph Sharing
    M13["M-13 Session tools"] --> M14["M-14 Memory"]
    M15["M-15 Files"] --> M16["M-16 HTML"]
  end
  subgraph Delivery
    M17["M-17 Edits"] --> M18["M-18 Container checks"]
    M18 --> M19["M-19 Push"]
    M19 --> M20["M-20 Open PR"]
    M20 --> M21["M-21 Observe"]
    M21 --> M22["M-22 PR menu"]
    M21 --> M23["M-23 Repair"]
    M21 --> M24["M-24 Merge"]
  end
  subgraph Operations
    M25["M-25 HTTPS installation"] --> M26["M-26 Restore"]
    M26 --> M27["M-27 Live isolation"]
    M27 --> M28["M-28 Live delivery"]
  end
  M02 --> M03
  M06 --> M10
  M08 --> M11
  M09 --> M11
  M12 --> M13
  M12 --> M15
  M12 --> M17
  M18 --> M25
  M20 --> M26
  M14 --> M27
  M16 --> M27
  M22 --> M28
  M23 --> M28
  M24 --> M28
```

## Milestones

Scenario cues below refer to [§6](../../design-docs/design.md#6-user-scenarios) and [UI §9](../../design-docs/ui.md#9-user-scenarios); each proves just its stated part. Invariant references apply to Work and Done when together.

### Foundation

#### M-01 · Reproduce the Linux gate from an isolated worktree

- **Depends on:** none.
- **Owns:** `scripts/worktree/`, `tests/integration/worktree/`, `tests/integration/global-setup.ts`, `README.md`.
- **Work:** **First** prove clean source transfer and public dependency installation. Automate manifest-checked staging over SSH including intended new files and deletions, excluding secrets and local state. Reuse Compose isolation and disconnected PostgreSQL fixtures for Identity, Sessions and Memory. Document invocation, readiness and cleanup.
- **Done when:** Fresh Ubuntu (INV-2), Ubuntu planned `node scripts/worktree/verify.mjs` exercises staging and `npm ci && npm run gate`: concurrent roots reach distinct healthy databases; incomplete input fails before execution, forced failure removes only its resources and a fresh run succeeds.

#### M-02 · Make the five module boundaries checkable

- **Depends on:** M-01.
- **Owns:** `scripts/arch-lint.ts`, `tests/arch/arch-lint.test.ts`, DB, Shared.
- **Work:** Replace obsolete component and SDK path rules with §2.1–2.3 ownership. Separate Sessions event/clock and Memory candidate access behind owner-specific entries, reserving Identity tables for Identity. Keep raw clients private, preserve independence and container guards. Extend existing lint and fixtures, not runtime prediction.
- **Done when:** Fresh Ubuntu and earlier decision (INV-1, INV-2), Ubuntu `npm run gate`: legal wiring passes; fixtures reject cycles, foreign repository imports, Web/Agent tools SQL access, SDK outside Sessions and prohibited runtime dependencies.

### Workspace

#### M-03 · Admit verified GitHub accounts

- **Depends on:** M-02.
- **Owns:** Identity, DB, Shared.
- **Work:** Extend the storage-only peer fixture to run Identity. Implement GitHub-only `AuthWebPort` behavior over OAuth state and browser sessions. Bind callback to browser and origin, verify account ID, enforce roster atomically starting with two until owner-approved expansion. Supply membership and browser-specific invalidation without a model.
- **Done when:** Fresh Ubuntu (INV-1, INV-7, INV-8), Ubuntu `npm run test:integration -- auth`: valid callback authenticates; replay, unadmitted and unauthorized expansion fail, racing for tenth admits one. No raw grants in rows or logs.

#### M-04 · Exercise real sign-in and sign-out from a browser

- **Depends on:** M-03.
- **Owns:** Web, Identity, packages, `tests/integration/storage/`, `scripts/browser/`, `.github/workflows/ci.yml`, `README.md`.
- **Work:** **First** prove pinned Chromium and HTTPS access to a disposable app with real peer DB on Ubuntu and Actions. Automate installation, migrations, readiness at sign-in, isolated origins/profiles and teardown in the integration gate. Wire Web → Identity per UI §4 including protected landing page and CSRF-protected sign-out. Document reusable start/exercise/stop commands.
- **Done when:** Fresh Ubuntu, UI sign-out (INV-1, INV-2, INV-7), Ubuntu `npm run test:integration -- browser`: sign-in changes matching backend state, denial shows only “not admitted”; forged logout fails, genuine logout ends only that browser. Kill one of two fixtures; ports, data, processes and profiles clean up, survivor and rerun work.

#### M-05 · Use one accessible shell on every page

- **Depends on:** M-04.
- **Owns:** Web, packages.
- **Work:** Apply UI §§2–4 to sign-in and member pages: responsive collapsible rail, avatar menu, System/Light/Dark from first paint, monospace and status styles, both syntax palettes. Provide reusable browser checks for later views.
- **Done when:** Fresh Ubuntu, UI two tabs (INV-1, INV-2), Ubuntu `npm run test:integration -- browser`: OS and explicit changes sync without reload or flash, persisted choice survives navigation, narrow layout and AA contrast pass; signed-out shell reveals no member data.

#### M-06 · Accept each task exactly once

- **Depends on:** M-03.
- **Owns:** Sessions, DB, Shared.
- **Work:** Bind Identity principal and repository to a durable run. Serialize creation, turn takeover and submission; commit message, ordered queued run and retry identity together. Reuse event sequence and fail-closed redaction for history, metadata and logs.
- **Done when:** Bob claims, Edge closes (INV-1, INV-3, INV-4, INV-8), Ubuntu `npm run test:integration -- sessions`: lost acknowledgement returns original run; changed input or displaced holder denied. Rollback leaves neither half, unsafe content withheld and takeover preserves accepted authors.

#### M-07 · Create, find and open a shared session

- **Depends on:** M-05, M-06.
- **Owns:** Web, Sessions, DB.
- **Work:** Connect New session and first submission to shared history and queue pages. Project UI §5 rows from accepted tasks; include creator, not mere turn claimants, as participants. Implement combined URL filters, Me, both directions for each sort and real links. PR marks join in M-22.
- **Done when:** Fresh Ubuntu, UI Participant: Me (INV-1, INV-4), Ubuntu `npm run test:integration -- browser`: a bookmarked filtered view reopens in order, new-tab links show identical history to another member without source access, and outsiders cannot list or open.

#### M-08 · Follow a conversation through reconnect

- **Depends on:** M-07.
- **Owns:** Web, Sessions, DB, packages.
- **Work:** Add claim and submit controls, committed live queue/history and cursor replay with reload fallback. Recheck admission on every update. Sanitize redacted conversation Markdown per UI §§7–8, including Preview/Code, escaped raw HTML and only `http`, `https`, `mailto` links.
- **Done when:** Bob claims, Edge closes (INV-1, INV-4, INV-8), Ubuntu `npm run test:integration -- browser`: disconnected member catches up once even after cursor loss; invalidated browser gets no events, stale form cannot submit, untrusted markup cannot act.

#### M-09 · Resolve the author's grant on demand

- **Depends on:** M-04.
- **Owns:** Identity, Web, DB, Shared.
- **Work:** Reuse protected keys and credential revisions to obtain, protect, replace and resolve separate Copilot and repository grants for Sessions. Provide service-specific restoration at point of need, not sign-in. Supply isolation failure suspension for admissions and GitHub writes (§5).
- **Done when:** Alice loses Copilot (INV-3, INV-7, INV-8), Ubuntu `npm run test:integration -- auth`: after reopen, logout does not revoke grants; missing or rejected access gives safe service-specific guidance, no fallback. Attribution mismatch suspends both paths, ordinary denial leaves Bob independent.

### Execution

#### M-10 · Schedule only current work

- **Depends on:** M-06.
- **Owns:** Sessions, DB.
- **Work:** Use instance/generation fencing to claim queued runs in submission order under supplied capacity (fixture values until M-18). Implement §3 run transitions, saved checkpoints, dispatch exclusion, release and restart eligibility as Sessions operations; expose queue and blocker details, not operational records.
- **Done when:** Bob claims, Stop with queue, restart (INV-1, INV-3, INV-4), Ubuntu `npm run test:integration -- sessions`: competing claims serialize per session, separate sessions advance with room, waiting frees capacity without timeout, stale generations cannot commit or dispatch.

#### M-11 · Execute a prompt independently of Edge

- **Depends on:** M-08, M-09, M-10.
- **Owns:** Sessions, Agent tools, Web, DB, Shared, packages, `tests/spikes/spike-1-sdk-oauth-resume.ts`.
- **Work:** **First** verify SDK 1.0.34 create/resume, explicit authentication, tool restriction and event interfaces against installed types and adapter exercise. Start the scheduler in the server. Bind distinct `CopilotClient` instances, SDK IDs and tools per user with `useLoggedInUser: false`; retire before new work on grant change. Register only permitted capabilities on both paths. Stream saved progress and safe terminal results.
- **Done when:** Alice loses Copilot, Edge closes, UI sign-out (INV-3, INV-4, INV-8), Ubuntu `npm run gate`: separate client continues through rejection/rotation, running and queued work survive logout, raw SDK errors stay private. No implicit host tools. Live provider proof: M-27.

#### M-12 · Stop, answer and resume through a restart

- **Depends on:** M-11.
- **Owns:** Sessions, Agent tools, Web, DB.
- **Work:** Connect pending questions, answers and submitter controls to cancellation and durable transitions. Release model and capacity on wait. On boot restore unanswered prompts, continue eligible checkpoints under original identity or show last confirmed step, reason and next action.
- **Done when:** Stop with Bob queued, Edge closes (INV-1, INV-3, INV-4), Ubuntu `npm run gate`: answer continues once; Stop from running/waiting/blocked fences late events, then Bob starts. Restart never starts stopped work; Bob's controls and interrupting Resume fail, idle author Resume succeeds.

### Sharing

#### M-13 · Recall and annotate decisions

- **Depends on:** M-12.
- **Owns:** Agent tools, Sessions, DB, Shared.
- **Work:** Register Sessions Search, Query, Read and Write per §3. Use bounded shared transcript projections, structured filters before limits and committed retry receipts. Check current run on invocation and fence writes against Stop.
- **Done when:** Earlier decision (INV-1, INV-3, INV-4, INV-8), Ubuntu `npm run test:integration -- sessions`: find older matching passages across repositories; retried note appears once with run/author and no control change. Forged scope and private records never pass.

#### M-14 · Share and update attributed Memory

- **Depends on:** M-13.
- **Owns:** Memory, Agent tools, DB, Shared.
- **Work:** Reuse the tool permission and retry pattern and revision transactions for Memory Search, Query, Read and Write. Carry Sessions-supplied authority through commit without Memory controlling runs or reading Sessions tables. Expose shared entries without candidate approval.
- **Done when:** Earlier decision (INV-1, INV-3, INV-4, INV-8), Ubuntu `npm run test:integration -- memory`: another member finds and reads redacted entries; author/date filters precede limit without text; retry after lost acknowledgement adds no revision. Stale updates cannot commit or authorize actions.

#### M-15 · Browse every participant's files safely

- **Depends on:** M-12.
- **Owns:** Sessions, Web, DB, packages.
- **Work:** Merge the session's SDK `files/` trees (UI §6), assign stable collision names such as `report-2.md`, update Files live with hover attribution/time. Bind reads to contained files at open, recheck admission and use real new-tab `/sessions/<id>/files/<path>` links. Reuse Markdown rendering, highlight text, show inert images; keep HTML inert until M-16. Keep unredacted artifacts out of DB/logs.
- **Done when:** Fresh Ubuntu, UI Bob's report and traversal (INV-1, INV-4, INV-8), Ubuntu `npm run gate`: both reports survive as distinct links, cross-session access works, non-text non-images list without serving. Path escape including replaced links returns not found; outsiders get neither tree nor bytes.

#### M-16 · Preview static HTML

- **Depends on:** M-15.
- **Owns:** Web, packages.
- **Work:** Supply Preview/Code per UI §§7–8 with sandboxed iframe and restrictive CSP. Preserve explicit public and cross-session link navigation in new tabs without granting origin access.
- **Done when:** Fresh Ubuntu, UI Bob's HTML (INV-1, INV-8), Ubuntu `npm run test:integration -- browser`: source stays as written, deliberate clicks open the intended tabs; scripts, forms, automatic network loads and parent access fail, rendering triggers no action.

### Delivery

#### M-17 · Preserve scoped edits outside the container

- **Depends on:** M-12.
- **Owns:** Agent tools, Sessions, DB, Shared.
- **Work:** Bind author-authorized Git checkout and read/edit tools to the run's recorded repository and worktree. Restore against saved progress; check scope and current execution on every action. Keep repository configuration from executing on the host.
- **Done when:** Bob resumes, restart (INV-3, INV-4, INV-6), Ubuntu `npm run test:integration -- sandbox`: real Git edits survive Stop and restart; changed target, escaped path, stale edit or inconsistent checkout cannot mutate another tree or silently reset work.

#### M-18 · Produce evidence for exactly the checked commit

- **Depends on:** M-17.
- **Owns:** Agent tools, Sessions, DB, `docker/workspace/`, `scripts/capacity/`, packages, `.github/workflows/ci.yml`.
- **Work:** **First** demonstrate enforced resource/network isolation and measure safe concurrency on rootless Docker. Feed measurements into scheduling. Automate trusted fixed-image provisioning, readiness, bounded non-root builds/tests and disposal even on cancellation. Reuse verified inputs where compatible without routine approval. Create the local commit, bind evidence to exactly what ran and invalidate it on changes.
- **Done when:** Bob resumes, failed CI (INV-4, INV-5, INV-6), Ubuntu `npm run test:integration -- sandbox`: removed container replaced with edits intact, limits enforced, no credentials/sockets/other trees/private services. Reject repository configuration; failed startup blocks, failed checks or drift produce no publishable result. Exercise real Docker in CI too.

#### M-19 · Push once under the original identity

- **Depends on:** M-18.
- **Owns:** Agent tools, Sessions, Identity, DB, Shared.
- **Work:** Reuse dispatch fencing and operation records for tested-commit push. Check suspension, grant, scope and active run before each write; commit intent before sending, record even late outcomes. Reconcile unknown effects before mutation on retry, Resume and boot. Keep unattended live writes disabled pending M-27.
- **Done when:** Bob claims, lost response (INV-3, INV-4, INV-5, INV-8), Ubuntu `npm run gate`: remote sees Alice's tested SHA once despite crash and takeover. Ambiguity blocks, denied grant explains recovery, Stop prevents another send without losing an in-flight outcome.

#### M-20 · Open and recover the intended PR

- **Depends on:** M-19.
- **Owns:** Agent tools, Sessions, DB.
- **Work:** Apply the write protocol to PR creation from confirmed push. Save run, repository, PR number, branch and SHA; recover by repository, branch and intended change, not title alone.
- **Done when:** Lost response (INV-3, INV-4, INV-5), Ubuntu `npm run test:integration -- sessions`: crash after creation adopts one confirmed match without reopening; ambiguous matches block with next action, no mutation before reconciliation.

#### M-21 · Observe the current head while freeing capacity

- **Depends on:** M-20.
- **Owns:** Sessions, DB, Shared, Web.
- **Work:** Adapt PR watches, observations and timers for background GitHub reads. Persist head-specific CI, reviews, threads, rules and PR metadata. Show pending work, restore waits, discard obsolete validation and provide current findings for continuation.
- **Done when:** Required review, changed head (INV-3, INV-4, INV-5, INV-8), Ubuntu `npm run gate`: another session runs during waits, restart restores them, old green and late post-Stop notifications cannot advance work. Pending and failed results remain distinguishable.

#### M-22 · Show all session PRs

- **Depends on:** M-21.
- **Owns:** Web, Sessions.
- **Work:** Feed UI §§5–6 row marks and live **PRs (n)** menu from Sessions records, with worst status, all specified fields and real GitHub links. Reuse theme and admission checks.
- **Done when:** Failed CI, UI three PRs (INV-1, INV-8), Ubuntu `npm run test:integration -- browser`: empty menu hidden; one failure turns the three-entry indicator red, updates propagate and Open launches the correct new tab. No unadmitted updates.

#### M-23 · Respond to feedback without looping

- **Depends on:** M-21.
- **Owns:** Sessions, Agent tools, DB, Web.
- **Work:** Continue the original SDK session with current findings. Answer questions through the write protocol without a commit; for code changes rebuild, retest and push to the same branch. Allow up to three automatic attempts across CI and review feedback (§§3, 7); don't substitute the session autonomy counter or generalize the proposed accounting rule beyond this lifecycle.
- **Done when:** Failed CI and requested changes (INV-3, INV-4, INV-5), Ubuntu `npm run gate`: repeat observations don't charge again; waits, restart, Resume and pushes retain history. Third fix can await approval; fourth, unresolvable or out-of-scope change blocks visibly. Feedback cannot change authority.

#### M-24 · Merge only a confirmed tested head

- **Depends on:** M-21.
- **Owns:** Agent tools, Sessions, DB, Web.
- **Work:** Recheck required checks, reviews, blocking threads, branch rules and tested SHA at dispatch. Use M-19 intent/outcome recovery and request merge with that SHA. Return changed heads for fresh validation, including local checks; report only confirmed outcomes.
- **Done when:** Changed head or lost response, approved PR (INV-3, INV-4, INV-5), Ubuntu `npm run gate`: eligible head merges without extra approval; head race, rule change or blocking thread prevents false success. Lost response confirms the exact merged head or blocks without duplicate.

### Operations

#### M-25 · Start one private installation over HTTPS

- **Depends on:** M-18.
- **Owns:** `deploy/`, `scripts/install/`, `src/app/`, Shared, packages, `tests/operations/install/`, `README.md`.
- **Work:** **First** verify provisioning of native PostgreSQL with required extensions, peer roles, protected keys, HTTPS trust and rootless service startup on Ubuntu. Automate isolated clean install, build, migrations, initial lease activation, measured capacity, readiness, restart and teardown. Keep automatic writes off.
- **Done when:** Fresh Ubuntu, restart (INV-2, INV-4, INV-6, INV-8), Ubuntu `npm run verify:install`: HTTPS sign-in returns after service restart without Archon/Azure/private feeds, DB and Docker controls stay private. Missing key or unsafe exposure fails closed and leaves no fixture resources.

#### M-26 · Restore without replaying writes

- **Depends on:** M-25, M-20.
- **Owns:** `deploy/`, `scripts/restore/`, DB, Sessions, Identity, packages, `tests/operations/restore/`, `README.md`.
- **Work:** Reuse lease recovery and key escrow. Automate protected backup and isolated restore of DB, essential worktrees, SDK state and deployment keys. Reconcile outstanding effects before lifting recovery restrictions; document interrupted restore and rollback.
- **Done when:** Restart, lost response (INV-3, INV-4, INV-8), Ubuntu `npm run verify:restore`: restored work and queue retain authors, stopped stays stopped, confirmed PR is not repeated. Wrong keys, inconsistent tree or ambiguous intent prevent unsafe continuation.

#### M-27 · Establish live isolation before unattended writes

- **Depends on:** M-26, M-14, M-16.
- **Owns:** `deploy/`, `scripts/live/`, `src/app/`, Identity, Sessions, packages, `README.md`.
- **Work:** **First** verify workspace owner's authorization for two test accounts, shared content, trusted Edge access and a controlled restart/reboot window. Automate the live preflight on the isolated installation: real GitHub identity, distinct grants, pinned SDK create/resume, tool binding, actual artifact roots and attribution. Keep isolation proof tied to installation and fail closed on mismatch.
- **Done when:** Fresh Ubuntu, Alice loses Copilot, restart (INV-1, INV-2, INV-3, INV-4, INV-7, INV-8), Ubuntu `npm run live:isolation` and owner in Edge: two members see shared results after reboot, denied access never switches actors. Demonstrate suspension on failed proof with synthetic inputs; only positive real proof permits unattended writes.

#### M-28 · Deliver one real change through required review

- **Depends on:** M-27, M-22, M-23, M-24.
- **Owns:** `scripts/live/`, `deploy/`, packages, `README.md`.
- **Work:** **First** verify owner-authorized disposable repository, distinct writer permissions, required CI/reviewer and merge authority. Revalidate isolation on the integrated installation. Automate a bounded live change, failure, repair and merge using Sessions; leave the actual review decision to the owner. Record sanitized outcomes, interruptions, reviews and blockers before setting targets.
- **Done when:** Bob claims, failed CI and review (INV-3, INV-4, INV-5, INV-6), Ubuntu `npm run live:delivery` and owner in Edge: the menu tracks the same PR through handoff and restart, only the original author updates it, no merge while red or awaiting review, GitHub confirms tested head. Reconcile effects and clean up run-owned resources even on interruption.

## Progress log

- 2026-12-19 Initial plan from the saved design and UI design. No implementation milestones completed.
