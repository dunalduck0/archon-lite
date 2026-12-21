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

For each **INV-8** content check, trace a synthetic secret through the named surfaces, including applicable DB rows, logs, live updates, conversations and error responses. Verify redaction, then force redactor failure and verify the content is withheld entirely. Artifact contents in the viewer remain unredacted (UI §8).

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
- **Work:** **First** prove clean source transfer and public dependency installation. From the Windows worktree root, planned `pwsh -File scripts/worktree/stage.ps1` stages only intended files over SSH, excluding secrets and local state. Reuse Compose and peer PostgreSQL fixtures. Document readiness and cleanup.
- **Done when:** Fresh Ubuntu (INV-2), planned Ubuntu `node scripts/worktree/verify.mjs` matches received files and hashes to the source manifest, including additions and absence of deleted files. Any mismatch stops before `npm ci && npm run gate`. Concurrent roots reach distinct healthy databases; forced failure cleans only its resources and rerun succeeds.

#### M-02 · Make the five module boundaries checkable

- **Depends on:** M-01.
- **Owns:** `scripts/arch-lint.ts`, `tests/arch/arch-lint.test.ts`, DB, Shared.
- **Work:** Replace obsolete component and SDK path rules with §2.1–2.3 ownership. Separate Sessions event/clock and Memory candidate access behind owner-specific entries, reserving Identity tables for Identity. Keep raw clients private, preserve independence and container guards. Extend existing lint and fixtures, not runtime prediction.
- **Done when:** Fresh Ubuntu and earlier decision (INV-1, INV-2), Ubuntu `npm run gate`: legal wiring passes; fixtures reject cycles, foreign repository imports, Web/Agent tools SQL access, SDK outside Sessions and prohibited runtime dependencies.

### Workspace

#### M-03 · Admit verified GitHub accounts

- **Depends on:** M-02.
- **Owns:** Identity, DB, Shared.
- **Work:** Extend the peer fixture to Identity. Implement GitHub-only `AuthWebPort` sign-in, membership by verified account ID and browser-specific invalidation without a model. Bind OAuth to browser and configured public origins. Reject disallowed Host, Origin or forwarded host and external `returnTo` (absolute, `//` or backslash forms).
- **Done when:** Fresh Ubuntu (INV-1, INV-7, INV-8), Ubuntu `npm run test:integration -- auth`: admitted callback authenticates; fail the check for missing Secure, HttpOnly or restrictive SameSite session cookie flags. No session for replay, unused callback from another browser/origin, missing or mismatched state cookie or PKCE verifier, unadmitted account or third account before owner approval. No external redirect or raw grant disclosure. After expansion only one racer gets place ten.

#### M-04 · Exercise real sign-in and sign-out from a browser

- **Depends on:** M-03.
- **Owns:** Web, Identity, packages, `tests/integration/storage/`, `scripts/browser/`, `.github/workflows/ci.yml`, `README.md`.
- **Work:** **First** prove pinned Chromium and HTTPS access to a disposable app with real peer DB on Ubuntu and Actions. Automate installation, migrations, readiness at sign-in, isolated origins/profiles and teardown in the gate. Wire Web → Identity per UI §4. Own shared CSRF/Origin validation and browser fixture for mutating routes, starting with sign-out. Document start/exercise/stop commands.
- **Done when:** Fresh Ubuntu, UI sign-out (INV-1, INV-2, INV-7), Ubuntu `npm run test:integration -- browser`: sign-in opens the protected landing page and changes matching backend state, denial shows only “not admitted”; forged logout fails, genuine logout ends only that browser. Kill one of two fixtures; ports, data, processes and profiles clean up, survivor and rerun work.

#### M-05 · Use one accessible shell on every page

- **Depends on:** M-04.
- **Owns:** Web, packages.
- **Work:** Apply UI §§2–4 to sign-in and member pages: responsive collapsible rail, avatar menu, System/Light/Dark from first paint, monospace and status styles, both syntax palettes. Provide reusable browser checks for later views.
- **Done when:** Fresh Ubuntu, UI two tabs (INV-1, INV-2), Ubuntu `npm run test:integration -- browser`: OS and explicit changes sync without reload or flash, persisted choice survives navigation, narrow layout and AA contrast pass; signed-out shell reveals no member data.

#### M-06 · Accept each task exactly once

- **Depends on:** M-03.
- **Owns:** Sessions, DB, Shared.
- **Work:** Bind Identity principal and repository to a durable run. Serialize creation, turn takeover and submission; commit message, ordered queued run and retry identity together. Reuse event sequence and fail-closed redaction for history, metadata and logs, first fixing the acronym-prefix masking gap tracked in [issue #31](https://github.com/dunalduck0/archon-lite/issues/31).
- **Done when:** Bob claims, Edge closes (INV-1, INV-3, INV-4, INV-8), Ubuntu `npm run test:integration -- sessions`: Alice loses the acknowledgement, Bob claims, then Alice's exact retry returns her original receipt with no new work. Changed content and a separate new submission by Alice fail. Rollback leaves neither half; unsafe content is withheld. With issue #31's synthetic fixture, opaque values under `HTTPAuthorizationHeader`, `HTTPPrivateKeyPem` and `APIAccessTokenValue` become `[REDACTED]` in stored event metadata, audit details and cached payloads, including nested objects and arrays, while field names and numeric `tokenCount` stay intact.

#### M-07 · Create, find and open a shared session

- **Depends on:** M-05, M-06.
- **Owns:** Web, Sessions, DB.
- **Work:** Connect New session and first submission to shared history and queue pages. Project UI §5 rows from accepted tasks; include creator, not mere turn claimants, as participants. Implement combined URL filters, Me, both directions for each sort and real links. PR marks join in M-22.
- **Done when:** Fresh Ubuntu, UI Participant: Me (INV-1, INV-4), Ubuntu `npm run test:integration -- browser`: same-origin creation succeeds, cross-site forgery creates nothing. Bookmarks preserve filters/order; new tabs show identical history to members without source access. Outsiders cannot list or open.

#### M-08 · Follow a conversation through reconnect

- **Depends on:** M-07.
- **Owns:** Web, Sessions, DB, packages.
- **Work:** Add claim and submit controls, committed live queue/history and cursor replay with reload fallback. Recheck admission on every update. Provide sanitized UI §§7–8 Markdown rendering for reuse in Files.
- **Done when:** Bob claims, Edge closes (INV-1, INV-4, INV-8), Ubuntu `npm run test:integration -- browser`: same-origin claims/submissions succeed, cross-site forgeries change nothing. Repeat M-06's retry and fresh submission after takeover through Web. Cursor loss recovers once; invalidated browsers get no events. Verify redaction and withholding on live/replayed SDK and tool event fixtures. Conversation Preview/Code escapes raw HTML; only `http`, `https`, `mailto` links work, and a remote Markdown image makes no request.

#### M-09 · Resolve the author's grant on demand

- **Depends on:** M-04.
- **Owns:** Identity, Web, DB, Shared.
- **Work:** Reuse protected keys and revisions for separate Copilot and repository grants. Offer service-specific restoration when needed, not at sign-in. Bind single-use OAuth state and PKCE to the browser session, member's GitHub user ID, configured origin and requested credential kind. Verify the token's GitHub account ID before storing. Suspend admissions and GitHub writes on isolation or attribution failure until fresh positive verification (§5).
- **Done when:** Alice loses Copilot (INV-3, INV-7, INV-8), Ubuntu `npm run gate`:
  - Same-origin restoration succeeds for the signed-in member. Reject cross-site forgery, replay, cross-browser or cross-origin callbacks and kind mismatches without changing credentials. If the verified account ID differs, discard the token and leave stored credentials unchanged.
  - Logout preserves grants; ordinary denial gives guidance without fallback or affecting Bob. Tampered ciphertext or swaps across users/kinds fail; restart alone cannot lift suspension. Missing or loosely protected OAuth client secret fails closed; no such secret reaches child environments or logs.

### Execution

#### M-10 · Schedule only current work

- **Depends on:** M-06.
- **Owns:** Sessions, DB.
- **Work:** Use instance/generation fencing to claim queued runs in submission order under supplied capacity (fixture values until M-18). Implement §3 run transitions, saved checkpoints, dispatch exclusion, release and restart eligibility as Sessions operations; expose queue and blocker details, not operational records.
- **Done when:** Bob claims, Stop with queue, restart (INV-1, INV-3, INV-4), Ubuntu `npm run test:integration -- sessions`: competing claims serialize per session, separate sessions advance with room, waiting frees capacity without timeout, stale generations cannot commit or dispatch.

#### M-11 · Execute a prompt independently of Edge

- **Depends on:** M-08, M-09, M-10.
- **Owns:** Sessions, Agent tools, Web, DB, Shared, packages, `tests/spikes/spike-1-sdk-oauth-resume.ts`.
- **Work:** **First** verify SDK 1.0.34 create/resume, permission and event interfaces against installed types and adapter. Start scheduling in the server. Bind explicit credentials, `useLoggedInUser: false`, distinct `CopilotClient`, homes, SDK IDs and tools per user. Retire changed clients before new work. Reuse the minimal child environment.
- **Done when:** Alice loses Copilot, Edge closes, UI sign-out (INV-3, INV-4, INV-8), Ubuntu `npm run gate`: Alice's next call fails without fallback; Bob continues through rejection/rotation. Queued and running tasks survive logout. Create and resume isolate homes, inherit no host credentials, key paths or DB settings and deny ungranted actions. Lost tool or system restrictions prevent resumption. Streamed SDK output and tool results are redacted or withheld on failure; raw errors stay private. Live proof: M-27.

#### M-12 · Stop, answer and resume through a restart

- **Depends on:** M-11.
- **Owns:** Sessions, Agent tools, Web, DB.
- **Work:** Only the run's author may answer its pending question, stop or resume it. Release model and capacity on wait. On boot restore unanswered prompts, continue eligible checkpoints under original identity or show last confirmed step, reason and next action.
- **Done when:** Stop with Bob queued, Edge closes (INV-1, INV-3, INV-4), Ubuntu `npm run gate`: Alice's same-origin answer to her pending question continues her run once. Reject answers from any other admitted member, even the turn holder, and stale or forged answers without changing the run. Reject cross-site answer, Stop and Resume requests. Alice's same-origin Stop from running/waiting/blocked fences late events, then Bob starts. Restart skips stopped work. Bob cannot stop or resume Alice's run; her same-origin Resume succeeds only when free.

### Sharing

#### M-13 · Recall and annotate decisions

- **Depends on:** M-12.
- **Owns:** Agent tools, Sessions, DB, Shared.
- **Work:** Register Sessions Search, Query, Read and Write per §3. Use bounded shared transcript projections, structured filters before limits and committed retry receipts. Check current run on invocation and fence writes against Stop.
- **Done when:** Earlier decision (INV-1, INV-3, INV-4, INV-8), Ubuntu `npm run test:integration -- sessions`: find older passages across repositories; retried note appears once with run/author and no control change. Notes and search results are redacted or withheld on failure. Forged scope and private records never pass.

#### M-14 · Share and update attributed Memory

- **Depends on:** M-13.
- **Owns:** Memory, Agent tools, DB, Shared.
- **Work:** Reuse the tool permission and retry pattern and revision transactions for Memory Search, Query, Read and Write. Carry Sessions-supplied authority through commit without Memory controlling runs or reading Sessions tables. Expose shared entries without candidate approval.
- **Done when:** Earlier decision (INV-1, INV-3, INV-4, INV-8), Ubuntu `npm run test:integration -- memory`: another member finds and reads redacted entries; author/date filters precede limit without text; retry after lost acknowledgement adds no revision. Stale updates cannot commit or authorize actions.

#### M-15 · Browse every participant's files safely

- **Depends on:** M-12.
- **Owns:** Sessions, Web, DB, packages.
- **Work:** For each recorded author/SDK-session pair of the requested session, confine listing and reads to `session-state/<sdk-session-id>/files/` inside that author's own Copilot home on the server (UI §6). Merge the trees and recheck admission and containment at open. Update Files live with hover attribution/time and real new-tab `/sessions/<id>/files/<path>` links. Reuse Markdown rendering, highlight text and show inert images.
- **Done when:** Fresh Ubuntu, UI Bob's report and traversal (INV-1, INV-4, INV-8), Ubuntu `npm run gate`:
  - A synthetic secret in the artifact body appears unchanged in the viewer but never raw in PostgreSQL, logs or conversation.
  - After rebuild and restart, bookmarks for `report.md` and `report-2.md` each return the original unredacted file. Cross-session links work; outsiders see neither tree nor bytes. Redact filenames, metadata and viewer errors in DB, logs, live updates and error responses; withhold on forced failure.
  - Files under the wrong author's home or outside `files/` never appear and return not found, including through replaced links. Directories, FIFOs, sockets and devices cannot be served or stall reads; verify bounded refusal of oversized files. Non-text non-images list without serving.
  - Direct URLs and Preview/Code escape raw HTML in Markdown and reject links outside `http`, `https`, `mailto`. Markdown images load from the session's artifact folders, while a remote image such as `https://attacker.example/collect?data=…` makes no request. No raw response can be sniffed into active content. HTML stays inert; SVG and HTML/SVG polyglots renamed `.png` or `.txt` neither execute nor load remote resources in either view or by direct URL.

#### M-16 · Preview static HTML

- **Depends on:** M-15.
- **Owns:** Web, packages.
- **Work:** Supply Preview/Code per UI §§7–8 with sandboxed iframe and restrictive CSP. Preserve explicit public and cross-session link navigation in new tabs without granting origin access.
- **Done when:** Fresh Ubuntu, UI Bob's HTML (INV-1, INV-8), Ubuntu `npm run test:integration -- browser`: direct URLs and Preview/Code never serve active HTML; navigating directly to the iframe's raw file response shows its `sandbox` and CSP headers in effect. Source stays intact; deliberate public and artifact links open intended tabs. No scripts, forms, parent access or automatic loads. Meta refresh, `<base href/target>`, `<a ping>` and `javascript:`/`data:` links cause no navigation, request or action of their own.

### Delivery

#### M-17 · Preserve scoped edits outside the container

- **Depends on:** M-12.
- **Owns:** Agent tools, Sessions, DB, Shared.
- **Work:** Bind checkout and read/edit tools to the author's recorded repository and worktree. Check current execution on every action. Use a malicious fixture repository here and at push: host Git invokes no hooks, fsmonitor, filters, submodules or non-HTTPS transports; no author token in `.git/config`, credential files or argv.
- **Done when:** Bob resumes, restart (INV-3, INV-4, INV-6, INV-8), Ubuntu `npm run test:integration -- sandbox`: Git edits survive Stop and restart with the fixture restrictions intact. Reads and edits reject `.git` and symlink escapes; stale edits, changed targets and inconsistent checkouts cannot alter another tree or reset work.

#### M-18 · Produce evidence for exactly the checked commit

- **Depends on:** M-17.
- **Owns:** Agent tools, Sessions, DB, `docker/workspace/`, `scripts/capacity/`, packages, `.github/workflows/ci.yml`.
- **Work:** **First** prove resource/network isolation and measure safe rootless Docker concurrency for scheduling. Automate digest-pinned trusted image provisioning, readiness, bounded non-root builds/tests and disposal even on cancellation. Never expose `.git` or the worktree's host gitdir writable to the container. Reuse verified inputs. Create the local commit and bind evidence to exactly what ran.
- **Done when:** Bob resumes, failed CI (INV-4, INV-5, INV-6), Ubuntu `npm run test:integration -- sandbox` and real Docker in CI:
  - Replacement retains edits; all capabilities dropped, no privilege gain, process limit enforced. No credentials, control sockets, other trees or egress to loopback, Docker gateway, private LAN or link-local addresses. Reject repository configuration and missing, mismatched or revoked prepared-input approval. Forced startup failure blocks with **zero host build/test dispatches**. Failure or drift yields no publishable evidence.
  - Builds and tests cannot write either Git metadata location. Any `.git` entry or out-of-tree symlink created or changed by the container blocks before commit. On M-17's malicious fixture, host Git status, diff and commit run no hooks, fsmonitor, clean or smudge filters, repository-local diff or signing helpers, or submodules.

#### M-19 · Push once under the original identity

- **Depends on:** M-18.
- **Owns:** Agent tools, Sessions, Identity, DB, Shared.
- **Work:** Reuse the dispatch fence, **not** the human publication-approval gate. Check suspension, author grant, scope and active run before each write; commit intent before sending and record late outcomes. Reconcile before retry, Resume or boot mutations. Keep unattended live writes off pending M-27.
- **Done when:** Bob claims, lost response (INV-3, INV-4, INV-5, INV-8), Ubuntu `npm run gate`: with no `publish_approval` seeded, ephemeral author credentials push Alice's tested SHA once despite crash and takeover. Repeat M-17's hostile Git checks at push. Comments and CI logs cannot redirect to base or another repository. Ambiguity blocks, denial explains recovery, Stop prevents another send without losing an in-flight outcome.

#### M-20 · Open and recover the intended PR

- **Depends on:** M-19.
- **Owns:** Agent tools, Sessions, DB.
- **Work:** Apply the write protocol to PR creation from confirmed push. Save run, repository, PR number, branch and SHA; recover by repository, branch and intended change, not title alone.
- **Done when:** Lost response (INV-3, INV-4, INV-5, INV-8), Ubuntu `npm run test:integration -- sessions`: crash after creation adopts one confirmed match without reopening; ambiguity blocks before mutation. Comments or CI text cannot select another repository or PR. Recorded title and PR text are redacted or withheld on failure.

#### M-21 · Observe the current head while freeing capacity

- **Depends on:** M-20.
- **Owns:** Sessions, DB, Shared, Web.
- **Work:** Adapt PR watches, observations and timers for background GitHub reads. Persist head-specific CI, reviews, threads, rules and PR metadata. Show pending work, restore waits, discard obsolete validation and provide current findings for continuation.
- **Done when:** Required review, changed head (INV-3, INV-4, INV-5, INV-8), Ubuntu `npm run gate`: another session runs during waits; restart restores them. Stale green, non-required reviewer comments and late post-Stop results cannot satisfy required checks or approvals. Deliver failed CI and review feedback after Stop: the run stays stopped, with no continuation, repair attempt (M-23) or new write. Pending and failed look distinct. CI logs, PR titles, text and reviews are redacted or withheld on failure.

#### M-22 · Show all session PRs

- **Depends on:** M-21.
- **Owns:** Web, Sessions.
- **Work:** Feed UI §§5–6 row marks and live **PRs (n)** menu from Sessions records, with worst status, all specified fields and real GitHub links. Reuse theme and admission checks.
- **Done when:** Failed CI, UI three PRs (INV-1, INV-8), Ubuntu `npm run test:integration -- browser`: empty menu hidden; one failure turns the three-entry indicator red, Open launches the right tab. Live titles are redacted or withheld on failure; no unadmitted updates.

#### M-23 · Respond to feedback without looping

- **Depends on:** M-21.
- **Owns:** Sessions, Agent tools, DB, Web.
- **Work:** Continue the original SDK session with current findings. Answer questions through the write protocol without a commit; for code changes rebuild, retest and push to the same branch. Allow up to three automatic attempts across CI and review feedback (§§3, 7); don't substitute the session autonomy counter or generalize the proposed accounting rule beyond this lifecycle.
- **Done when:** Failed CI and requested changes (INV-3, INV-4, INV-5), Ubuntu `npm run gate`: exercise the real repair path in matched runs. The same actionable CI failure or review feedback starts a repair when first delivered before Stop, but causes no continuation, repair or write when first delivered after Stop. Repeat observations don't charge again; waits, restart, Resume and pushes retain history. Third fix can await approval; fourth, unresolvable or out-of-scope change blocks visibly. CI logs and comments cannot change actor, push to base, redirect repository/PR or alter branch rules.

#### M-24 · Merge only a confirmed tested head

- **Depends on:** M-21.
- **Owns:** Agent tools, Sessions, DB, Web.
- **Work:** When external head B replaces A, Sessions sends B through fresh container checks (M-18) and GitHub validation (M-21) before reconsidering merge. Recheck CI, required approvals, blocking threads, branch rules and tested SHA at dispatch. Use M-19 recovery. Neither CI logs nor comments can change rules or target; a non-required reviewer's comment never substitutes for approval.
- **Done when:** Changed head or lost response, approved PR (INV-3, INV-4, INV-5), Ubuntu `npm run gate`: race the merge against external head B. Observe a request pinned to tested A and **no remote merge of untested B**, even with green CI. After fresh container and GitHub checks pass for eligible B, observe a request pinned to B and GitHub's confirmation that B merged without extra approval. Changed rules or blocking threads prevent merge. Lost response confirms exact merged head or blocks without duplicate.

### Operations

#### M-25 · Start one private installation over HTTPS

- **Depends on:** M-18.
- **Owns:** `deploy/`, `scripts/install/`, `src/app/`, Shared, packages, `tests/operations/install/`, `README.md`.
- **Work:** **First** verify, without sudo, that PostgreSQL runs as a digest-pinned `pgvector/pgvector` image under rootless Docker, with pgvector 0.8.2 or later (CVE-2026-3172), a named data volume, a private network that never publishes 5432 and a `pg_isready` health check. Also verify required extensions, peer roles over a shared Unix socket, protected keys, HTTPS trust and rootless service startup on Ubuntu. Automate isolated clean install, build, migrations, initial lease activation, measured capacity, readiness, restart and teardown. Keep automatic writes off.
- **Done when:** Fresh Ubuntu, restart (INV-2, INV-3, INV-4, INV-6, INV-8), Ubuntu `npm run verify:install`: HTTPS sign-in returns after restart without Archon/Azure/private feeds; DB and Docker controls stay private. Missing key, missing or loosely permissioned OAuth client secret or unsafe exposure prevents readiness. No client secret in child environments or logs. Repeat M-09's ciphertext and suspension checks after restart; teardown leaves no fixture resources.

#### M-26 · Restore without replaying writes

- **Depends on:** M-25, M-20.
- **Owns:** `deploy/`, `scripts/restore/`, DB, Sessions, Identity, packages, `tests/operations/restore/`, `README.md`.
- **Work:** Reuse lease recovery and key escrow. Automate protected backup, with `pg_dump` copied off the host, and isolated restore of DB, essential worktrees, SDK state and deployment keys. Encrypt the backup on the host to a key the owner escrows off the host as the existing passphrase-wrapped bundle, never include that key in the copy, and copy it only to an allowlisted, owner-only destination that is not the Windows agent machine. Keep that bundle owner-only, apart from its passphrase and the backup destination, and off the Windows agent machine. Check all of this before anything leaves the host. Reconcile outstanding effects before lifting recovery restrictions; document interrupted restore and rollback.
- **Done when:** Restart, lost response (INV-3, INV-4, INV-8), Ubuntu `npm run verify:restore`: restored work and queue retain authors, stopped stays stopped, confirmed PR is not repeated. Back up before M-19 records the write intent, let the write succeed remotely, then, in the isolated restore, restore that backup using only its off-host copy and the separately escrowed key, with the local copy and host keys absent. Recovery reconciles the effect before resuming writes or keeps writes blocked if attribution is uncertain, with zero resends in either case. Wrong keys, inconsistent tree or ambiguous intent prevent unsafe continuation. The backup fails before anything is transferred if the encryption key is missing, the copy is unencrypted or loosely permissioned, the destination is outside the allowlist or is the Windows agent machine, plaintext is left over, or the escrowed key is raw, loosely permissioned, or stored with its passphrase, the backup or on the Windows agent machine. The approved destination receives only ciphertext.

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
- 2026-12-19 PLAN UPDATED IN PLACE — Applied the accepted review batch for 6307e67: staging, admission, retries, disclosure, rendering, isolation and delivery evidence.
- 2026-12-19 PLAN UPDATED IN PLACE — Applied the authorized follow-up for 60db79d: D1–D4 and S1–S2.
- 2026-12-19 PLAN UPDATED IN PLACE — Applied D1 and D2 for d40351e: M-23 repair behavior across Stop and M-26 recovery from a backup predating write intent.
- 2026-12-21 PLAN UPDATED IN PLACE — Applied the user's D1 decision for 4e7a4df: M-25 provisions PostgreSQL as a pinned pgvector container under rootless Docker without sudo; M-26 backs up with `pg_dump` off the host and restores from that copy.
- 2026-12-21 PLAN UPDATED IN PLACE — Applied round-8 S1 and D4 for 6e82b31: M-26 encrypts the off-host backup to the escrowed key and allowlists its destination; M-16 checks the raw HTML response's headers.
- 2026-12-21 PLAN UPDATED IN PLACE — Applied round-9 D4 and D5 for eeb583e: the backup key is escrowed off the host, the restore drill uses only the off-host copy and that key, and failed checks stop the transfer.
- 2026-12-21 PLAN UPDATED IN PLACE — Applied round-10 S1 for 27ab086: the escrowed key is the passphrase-wrapped bundle, owner-only and kept apart from its passphrase, the backup and the Windows agent machine; the drill runs in the isolated restore.
- 2026-12-21 PLAN UPDATED IN PLACE — Applied the native review finding for 722949a: M-06 fixes the acronym-prefix masking gap in issue #31 and checks the three affected fields in stored metadata, audit details and cached payloads.
- 2026-12-21 PLAN UPDATED IN PLACE — Applied the native review finding for a8f5cf0: UI §8 blocks remote Markdown images; M-08 and M-15 check that they make no request.
