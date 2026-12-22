# Archon-Lite plan

**Goal:** From Edge, ask a coding agent to change a repository, leave it working through review and merge, and return to a shared record of the result. **Design:** [product](../../design-docs/design.md) · [UI](../../design-docs/ui.md).

## Roadmap

Each release keeps earlier live interactions passing. R1–R8 need only one Archon-Lite member. R2 delivers conversation, not collaboration. R9 adds a second member after all single-user scenarios work. Preserve author identity, per-user credentials and the shared audience from the start.

**D1–D10** and **U1–U5** number the rows of [design §6](../../design-docs/design.md#6-user-scenarios) and [UI §9](../../design-docs/ui.md#9-user-scenarios) in order. Bold IDs mark the first full live pass; other IDs mark partial coverage. Tool names are capability labels, not required SDK signatures.

| Release | User can (design scenarios) | Adds over the previous release | Outside services | User provides | Risks | State |
|---|---|---|---|---|---|---|
| 1 · Deploy and sign in | Open the Ubuntu app in Windows Edge, sign in with GitHub, refresh and sign out; deny non-members (D1). No sessions. | Web, Identity, private PostgreSQL 17, HTTPS deployment and CI gate. | GitHub, Ubuntu, rootless Docker, PostgreSQL | Host, certificate, GitHub authorization app and one account | LAN trust and callback configuration | done |
| 2 · Conversational agent | Create, sort, filter by Creator or Participant: Me and reopen sessions in new tabs. Chat, queue tasks and return later. Two tabs follow OS theme; sign-out leaves work running (**U5**; U1, D1, D2, D4, D6). | Sessions, durable author-bound tasks, history, protected live updates, safe Markdown, themes. Per-user Copilot client, no host fallback. Restricted database role, operator guide, redact and device-code copying. | Copilot SDK, GitHub, PostgreSQL, redact dependency | Copilot access and target repository identifier | Upstream delivery, lost progress, wrong credentials, concurrent sign-in race (#84) | current |
| 3 · Reliable tasks | Answer questions, Stop while waiting, let queued work advance and Resume when free. Recover after disconnect, restart or reboot (**D6**; D2, D3). | Restore waits and queue order; keep stopped runs stopped and reject stale callbacks. | Existing host, Copilot, PostgreSQL | Controlled restart and reboot window | Duplicate execution or lost work | planned |
| 4 · Coding agent | Resume after container removal with edits intact; failed startup blocks execution (**D7**). | Agent tools: Git checkout, worktree edits, build and test. Persistent worktrees; builds and tests only in isolated, disposable dev containers. | GitHub, rootless Docker | Test repository, read access and trusted image | Isolation and measured host capacity | planned |
| 5 · Session tools | Ask the agent to find an earlier decision by keywords, filters alone or both, page through its history and record a note once. Open earlier sessions and their files (**D5**; D10). | Sessions search and write. Apply filters first, then rank keyword matches by BM25; filters alone return newest first. Index redacted text in PostgreSQL. Search by session ID pages history and lists files; search by path pages file content, including non-text artifacts. Never redact artifacts; record which file was opened, not its content (INV-8). Attribute notes to the current run and author in the current session. Retries create no duplicate or new run. | Copilot, PostgreSQL with proposed `pg_textsearch` | Session history and sample artifacts | Retrieval quality, extension availability, SDK support for non-text results, wrong scope or duplicate notes | planned |
| 6 · Browse artifacts | Open Markdown, static HTML, code and images in new tabs. Requests outside artifact folders return not found (**U3**; U2). | Live Files tree over SDK folders, stable names and relative links, safe Preview/Code; no scripts or automatic remote loads. | SDK artifact storage | Existing account and sample files | Unsafe rendering or file access | planned |
| 7 · Publish PRs | Publish tested changes and open each PR from Sessions. Three PRs with one failing CI show a red status dot (**U4**; D2, D9). | Git commit, push and open-PR tools. Check author and scope, record intent and outcome, reconcile uncertain writes before retry. Live PR list and status. | GitHub, CI | Writable test repo and author's grant | Duplicate or misattributed writes | planned |
| 8 · Automated delivery | Follow CI and reviews, wait without occupying capacity, repair the same PR and merge only its tested head. Block a fourth repair (**D8, D9**; D2). | Sessions monitors checks and reviews. Tools reply on PRs, retest and push fixes, and merge by SHA after rechecking GitHub rules. Three repairs per PR across CI and reviews; revalidate changed heads and reconcile lost merge responses. | GitHub, CI | Branch rules and independent GitHub reviewer, not a second Lite member | Stale checks, repeated repairs or wrong merge | planned |
| 9 · Multiple users and shared sessions | Alice applies Participant: Me to a list with matching and nonmatching sessions; only matches remain. Bob opens Alice's reports, claims the turn and queues work. Alice stops her waiting run; Bob's starts. Her PR keeps her identity after restart. Losing her Copilot access leaves Bob working. Bob builds on Alice's logging redaction to redact session data; the agent opens her history and files, summarizes her method, what she delivered and what carries over, and leaves her session unchanged (**D1–D4, D10, U1, U2**). | Second member, shared history, updates and artifact tree, turn handoff, author-only Stop/Resume, cross-user credential isolation and roster enforcement. Reuse R5 search across members without repository credentials. Use only the acting author's credentials for Copilot and GitHub. | GitHub, Copilot, PostgreSQL | Second account, Copilot access, repo permissions and Alice's earlier work | Cross-account actions, disclosure or modification of earlier work | planned |

**Memory deferred:** [Design §3](../../design-docs/design.md#agent-tools) and [§8](../../design-docs/design.md#8-deferred-decisions) fix four agent capabilities: Sessions search and write, Memory search and write. R5 delivers the Sessions pair. Schedule the Memory pair after the user's research defines what entries contain, how they are written and listed, and a live acceptance scenario. Memory does not block R5.

Before R7 enables unattended writes, verify credential isolation in automated tests and confirm the actual author on GitHub live. Suspend admissions and GitHub writes if isolation or attribution fails. R4, R8 and R9 are near five milestones each; reassess their size when they become current.

## Releases

<details><summary>Release 1 (done)</summary>

One deployed backend, a frontend in Windows Edge and one admitted GitHub account. No Sessions, conversations, Copilot, agent tools, repository operations or theme controls.

**Initial baseline:** No app, tests or package manifest. GitHub Actions [Linux tests](../../../.github/workflows/ci.yml) initially skipped testing without `package.json`. M-01 supplies `npm run gate` and real PostgreSQL 17 integration tests; delivery status is in the Progress log.

#### M-01 — Open the deployed application in Edge

- **Owns:** `package.json`, `package-lock.json`, `tsconfig.json`, `src/server/`, `src/web/`, `deploy/`, `tests/deployment/`, `tests/web/`, `.github/workflows/ci.yml`, `README.md`.
- **Work:** Deploy one Node.js 24/TypeScript application server and private, persistent PostgreSQL 17 on `homeserver-dev` using rootless Docker. Web serves the signed-out page following [UI §§2–4](../../design-docs/ui.md#2-visual-reference). Expose only HTTPS; keep database access for the owning modules, not Web. Follow INV-2 and INV-8. Extend the existing CI job to use PostgreSQL 17. Document configuration, deployment, restart, backup and restoration of the database and protected deployment keys.
  - Check the proposed `pg_textsearch` installation requirements against the chosen PostgreSQL 17 image and host architecture for R5. Do not install the extension or implement search in R1.
- **Done when:** D1's deployment works in disposable Windows Edge over LAN HTTPS. PostgreSQL and container controls stay private. Restart succeeds and an isolated restore of the backup is verified. `npm ci` then `npm run gate` pass in GitHub Actions **Linux tests**, including real PostgreSQL 17 integration tests. `README.md` replaces the PostgreSQL 16 mirror instructions with the chosen PostgreSQL 17 image, CI mirror setup and `pg_textsearch` compatibility finding.

#### M-02 — Sign in and sign out with GitHub

- **Owns:** `src/identity/` including migrations, authentication pages and routes in `src/web/`, Identity configuration in `deploy/`, `tests/identity/`, authentication tests in `tests/web/`, and authentication/operator instructions in `README.md`.
- **Work:** Reuse M-01's Web server, deployment, database and gate. Follow Web → Identity → GitHub and Identity → PostgreSQL (INV-2, INV-7, INV-8). Admit by verified GitHub account ID at sign-in and recheck protected requests. Configure one member, not a hard-coded identity; preserve the initial two-account limit and ten-account ceiling. Keep sign-in distinct from Copilot and repository grants. Protect credentials and redact sensitive content before storage or logging; withhold it on redaction failure.
  - Offer GitHub sign-in only. Show only “not admitted” on rejection, and the member's avatar, login and **Sign out** on success. Keep sign-in across refresh. Sign out on this browser only; another site cannot trigger it.
- **Done when:** D1's admission checks and all R1 interactions below pass. `npm ci` then `npm run gate` pass in GitHub Actions **Linux tests**, covering sign-in, denial, refresh, protected requests, sign-out including cross-site rejection, concurrent roster limits and redaction.

#### Release test

The agent uses the real deployed app in **Windows Edge** with fresh disposable profiles at `https://192.168.1.55:<port>` on **Ubuntu 26**. Use non-interactive SSH for deployment and operator checks, never a tunnel. Use real GitHub, HTTPS, rootless Docker and PostgreSQL. No fakes or test-code entry points.

| When | Prerequisite | Owner or evidence |
|---|---|---|
| One-time | Ubuntu host, rootless Docker, key-only SSH and Edge | [Environment map](../../../AGENTS.md#environments); [prior check](../../design-docs/edge-ssh-probe.md) demonstrated SSH and disposable Edge control, not the deployed app. |
| One-time | GitHub authorization app, matching callback URL, self-signed LAN certificate and browser trust | Workspace owner provides or authorizes setup. |
| One-time | One real GitHub account and verified account ID | User provides the account and handles interactive sign-in and MFA. |
| Fresh worktree | Install locked dependencies and run the gate | Implementing agent verifies `npm ci` then `npm run gate` in **Linux tests** after M-01. |
| Operator only | Manage secrets and configure admission | Workspace owner. |
| Live run | Deploy candidate, initialize private PostgreSQL 17 and verify LAN URL using documented steps | Implementing agent on `homeserver-dev`. |

**1. Deployment and denied admission.** Start with a fresh deployment, empty roster and clean Edge profile. Test denial before admitting the same account; no second account is needed.

| Action | Must see |
|---|---|
| Open the HTTPS URL. | **Sign in with GitHub** is the only provider. |
| Request the protected signed-in page directly. | No protected content is accessible. |
| Complete real GitHub sign-in with the user's account. | GitHub verifies the account; Lite shows only “not admitted”. |
| Refresh and revisit the protected page. | Access remains denied. |

**2. Successful sign-in and refresh.** The operator admits the verified account ID. Start in a new disposable Edge profile.

| Action | Must see |
|---|---|
| Open the app and select **Sign in with GitHub**. | The real GitHub authorization flow opens. |
| Complete GitHub authentication. | The correct GitHub identity and **Sign out** appear. |
| Refresh and open the app in another tab. | Both tabs show the same identity without another login. |
| Request the protected page in a separate clean profile. | That profile receives no protected content. |

**3. Sign out and restart.** Return to the signed-in profile with both tabs open.

| Action | Must see |
|---|---|
| Select **Sign out** in the first tab. | The sign-in page replaces the signed-in page. |
| Refresh the second tab and revisit the protected URL. | Neither grants access. |
| Restart the app and PostgreSQL by the documented operator procedure, then reopen the URL. | HTTPS returns; the browser remains signed out. |
| Sign in again through GitHub. | The original admitted identity is recognized; admission persisted. |

**Release acceptance:** Both milestones and all three interactions must pass. The CI gate is green, PostgreSQL remains private, and application logs and browser-visible errors contain no credentials.

</details>

### Release 2 (current)

One admitted member can talk to Copilot, queue tasks, leave and return. Keep six PRs together: setup alone delivers no new scenario, and U5 needs real work continuing after sign-out. Stop, Resume, waits and restart recovery remain R3; repository execution remains R4.

**All six R1 issues accounted for:** #85 and #80 → M-03; #87 → M-04; #83 → M-05. Two stay open in the backlog:

- #84 (concurrent sign-in can undo sign-out): backlog by user decision, no reason given.
- #89 (workflow deferral rule): the user sees no reliable way to measure “valid” versus “invalid”. An invalid finding should be denied, not deferred.

**Gate for each milestone:** from the repository root, `npm ci` then `npm run gate` must pass in GitHub Actions [Linux tests](../../../.github/workflows/ci.yml) with Node 24 and real PostgreSQL 17. Add new test folders to the gate when introduced. Live checks use the environment below.

#### M-03 — Run with restricted database privileges

- **Owns:** `deploy/`, `src/server/database.ts`, database configuration and migrations in `src/identity/`, `tests/deployment/`, `tests/identity/`, `.github/workflows/ci.yml`, `README.md`, `docs/operations.md`, `AGENTS.md`, `.github/agents/plan-feature.agent.md`, `.github/agent-templates/AGENTS.md`.
- **Work:** #85 and #80. Upgrade M-01/M-02 without losing admission data. Separate runtime access from privileged setup and migrations; local authentication must not let the app reconnect as superuser. Keep PostgreSQL private (Identity → PostgreSQL; INV-2, INV-7, INV-8). Move setup, secrets, sign-in, deployment, live checks, backup, restore and rollback to `docs/operations.md`. Link it from README and the map; direct future operator steps there. Correct key locations, secret recipients and CI mirror digest bootstrapping. The README already places Sessions in R2.
  - Correct the GitHub Actions entry in `AGENTS.md` under Environments. Verify against the workflow that **Linux tests** runs `npm ci` then `npm run gate` with PostgreSQL 17.
- **Done when:** Gate passes, including denied privileged operations. Using only the deployed application's access, verify that runtime login succeeds, privileged operations are denied and a separate privileged login is refused. Fresh installation and upgrade both preserve R1 behavior (D1); verify backup, isolated restoration and rollback with the restricted roles on Ubuntu.

#### M-04 — Copy the device code and share theme across tabs

- **Owns:** `src/web/`, `tests/web/`, `docs/operations.md`, `package.json` and `package-lock.json` for browser-test dependencies if needed.
- **Work:** #87. Reuse M-02's GitHub device flow. Copy automatically, retry on **Open GitHub** if needed, and keep manual copying available. Polling must not repeatedly overwrite the clipboard. Preserve page security. Offer System (default), Light and Dark even before sign-in; remember the choice per browser and sync tabs without a wrong-theme flash (Web → Identity; UI §§2–4; INV-2, INV-8).
- **Done when:** Gate passes with sign-in and sign-out intact. Disposable Edge demonstrates paste-only GitHub sign-in, denied-clipboard fallback, persistent theme and OS changes in two tabs without reload (U5).

#### M-05 — Adopt redact before storing conversations

**Blocking prerequisite (#83):** Three requests were sent to [redact](https://github.com/dunalduck0/redact): (1) an installable, versioned dependency with explicit reuse terms ([redact#10](https://github.com/dunalduck0/redact/issues/10)), (2) caller-supplied exact-secret matching ([redact#9](https://github.com/dunalduck0/redact/issues/9)), (3) configurable input limits ([redact#8](https://github.com/dunalduck0/redact/issues/8)). **Wait for the redact maintainer to deliver all three. No local stopgap.** Before unblocking M-05, the implementing agent must verify that a clean locked install of the published version passes the existing gate's public npm registry and SHA-512 integrity checks.

Upstream #2, #4, #5 and #6 are closed. [PR #7](https://github.com/dunalduck0/redact/pull/7) (`127c846`) fixed compound names and `PGPASSWORD`; escaped and unterminated quote examples were verified. Test these results rather than rebuilding detection.

- **Owns:** `src/identity/redaction.ts`, logging call sites in `src/identity/` and `src/server/`, `src/redaction/`, `tests/identity/`, `tests/redaction/`, `package.json`, `package-lock.json`, `deploy/Dockerfile`, `docs/operations.md`.
- **Work:** Replace local detection with the locked library's text and decoded JSON APIs. Share one entry point for Identity and Sessions; supply known secrets and the existing 16,384-character limit. Lite withholds content on failure, including from logs. Redact once on entry before storage, logging or display; never redact artifacts (INV-2, INV-8).
- **Done when:** Gate and deployment image build pass. R1 credential cases, compound keys, PostgreSQL passwords, escaped quotes, trailing backslashes and escaped newlines are masked; `tokenCount` is preserved. Invalid or oversized content is withheld. This protects D1 history and live updates before M-06.

#### M-06 — Create, find and reopen durable sessions

- **Owns:** `src/sessions/`, `src/web/`, `src/server/index.ts`, `tests/sessions/`, `tests/web/`, `package.json` test scripts.
- **Work:** Reuse M-03's restricted access, M-04's Web shell and M-05's redaction. Sessions owns its tables. Check admission and turn rights; bind each task to its authenticated author and target repository. Commit message and queued run together before acknowledgement. Preserve submission order; return the same run on identical author/request retries and reject changed content. Show shared history, real session links, activity, creator, participants and state. Keep sort and combined Creator/Participant filters including **Me** in the URL (Web → Sessions → PostgreSQL; UI §§3, 5; INV-1, INV-3, INV-4, INV-8).
- **Done when:** Gate covers duplicate and conflicting submissions, permissions and filter exclusions. In Edge, queued tasks survive refresh, sorts and filters survive navigation, sessions reopen in new tabs and signed-out requests reveal nothing (U1, D1, D2).

#### M-07 — Converse through the author's Copilot client

- **Owns:** `src/sessions/`, author credentials in `src/identity/`, `src/server/index.ts`, conversation routes in `src/web/`, `deploy/`, `package.json`, `package-lock.json`, `tests/sessions/`, `tests/identity/`, `tests/web/`, `docs/operations.md`.
- **Work:** Run M-06's queue in order per session, allowing independent sessions within measured capacity. Identity resolves the original author's separate Copilot grant. Use explicit per-user clients (`useLoggedInUser: false`); retire old clients on credential change. R2 permits conversation only: no agent tools, including SDK-provided tools, on creation or resume. Save redacted progress and outcomes. Report authorization failures with service and next action, never raw SDK errors (Sessions → Identity and Copilot SDK; INV-1, INV-2, INV-3, INV-4, INV-8).
- **Gate checks:**
  - With two synthetic authors and distinct grants, verify queued runs use separate clients bound to their stored authors. Changing or removing one grant must not affect the other author. New work never uses a retired or host grant.
  - On SDK session creation and resume, verify that conversation works and a request for repository execution invokes no tool.
  - Use controlled Copilot progress and replies with the real redaction library. Verify that synthetic secrets are masked and unredactable output is withheld from stored history and logs. M-08 extends the same checks to live updates.
- **Later-release checks:** While integrating, record SDK resumption, cancellation, isolated user homes and artifact folder behavior for R3–R6. Do not implement those releases.
- **Done when:** Gate passes. Real Copilot remembers context, runs queued tasks in order and continues after Edge closes. Missing access fails the affected work without fallback or loss of browser controls (D2, D4, D6).

#### M-08 — Follow work live and return after sign-out

- **Owns:** `src/web/`, events and history in `src/sessions/`, `tests/web/`, `tests/sessions/`, `package.json`, `package-lock.json`.
- **Work:** Show M-07 progress, state, queue, authors and activity in M-04's themes using only M-05's redacted content. Recheck admission while streaming. Replay committed updates after reconnect or reload history if the cursor is unavailable. Render conversation Markdown safely: raw HTML as text, allowed links only, no scripts or automatic remote images. End browser access on sign-out without cancelling work (Web → Identity and Sessions; UI §§5–8; INV-1, INV-3, INV-4, INV-8). #84 stays in the backlog.
- **Gate checks:** Apply M-07's output redaction checks to live updates. Interrupt an open tab's stream while updates commit; verify it catches up exactly once by replay with a valid cursor or history reload without one. With a fixed Markdown sample, verify that `http`, `https` and `mailto` links remain usable and links with other schemes are not actionable.
- **Done when:** Gate passes. Two Edge tabs follow progress without reload, reconnect loses or duplicates no messages, unsafe Markdown stays inert, and sign-out ends protected access while work continues. U5 passes live; U1 has partial live coverage until R9.

#### Release test

The agent operates the deployed candidate in **Windows Edge** at `https://192.168.1.55:<port>` on `homeserver-dev`. Use a fresh disposable profile per deployment, LAN HTTPS and non-interactive SSH for operator checks. Use real GitHub, Copilot, rootless Docker and PostgreSQL 17. No fakes or test-only interfaces.

| When | Prerequisite | Owner or evidence |
|---|---|---|
| Existing | Ubuntu 26, SSH, Docker, PostgreSQL 17, trusted TLS, Edge and GitHub device flow | [Map](../../../AGENTS.md#environments) and R1 progress log. |
| One-time | All three redact requests delivered ([redact#10](https://github.com/dunalduck0/redact/issues/10), [redact#9](https://github.com/dunalduck0/redact/issues/9), [redact#8](https://github.com/dunalduck0/redact/issues/8)) | Working session tracks them; redact maintainer delivers. |
| One-time | One GitHub member, separate Copilot access and a target repository identifier; no repository writes | User provides access and handles GitHub approvals and MFA. |
| Fresh worktree | Locked install and gate | Implementing agent checks **Linux tests** as above. |
| Operator only | Credentials, admission, upgrade, protected backup and restore, temporary Copilot grant unavailability and restoration | Workspace owner controls and authorizes these steps. |
| Live run | Deploy isolated candidate and operate Edge using `docs/operations.md` (planned M-03) | Implementing agent; user assists with OS theme changes and authorization. |

**1. R1 regression, clipboard and database (#80, #85, #87).** Begin with an isolated fresh deployment, empty roster and clean profile.

| Action | Must see |
|---|---|
| Open Lite and request protected content directly. | GitHub is the only provider; no protected content. |
| Complete sign-in before admission, refresh and revisit the protected page. | Only **Not admitted** on rejection; access remains denied, covering R1's unobserved refresh. |
| Admit the verified ID. In a fresh profile select **Sign in with GitHub**, **Open GitHub**, then paste. | The correct code pastes without manual selection or copying. Approval shows the right identity. |
| Repeat in a clean profile with clipboard writes denied. | Manual copying still completes sign-in. |
| Refresh, open a second tab and check a separate unsigned profile. | Both tabs retain the same identity; the unsigned profile gets no access. |
| Sign out, refresh the other tab, restart app and database, then revisit Lite. | Neither tab grants access; HTTPS returns with the browser still signed out. |
| Sign in again. Using only the deployed application's access, check normal login, privileged operations and a separate privileged login to PostgreSQL. | Admission persisted. Runtime login succeeds, privileged operations are denied and the privileged login is refused. |
| Back up and restore in isolation using the operator guide. | PostgreSQL remains private and the restored admission record is correct. |

**2. Find and reopen sessions (partial U1).** Start signed in with Copilot available. M-06 tests filter exclusions automatically; R9 verifies them live with a second member.

| Action | Must see |
|---|---|
| Create two distinguishable sessions and submit a task in each. | Both rows show creator, participant, state and activity. |
| Add work to the older session. | It moves to the top by last activity. |
| Sort by creation date and title in both directions. | Rows follow the selected field and direction. |
| Apply **Participant: Me** and **Creator: Me**, separately and together. | Matching rows appear; the URL retains the filters and sort. |
| Bookmark and reopen the URL; right-click a session to open in a new tab. | The view persists and the new tab shows the right conversation. |
| Open that session in an unsigned profile. | No history or live updates. Automated tests cover nonmatching members without a second live member. |

**3. Converse, queue and reconnect.** Start in an existing session with working Copilot access.

| Action | Must see |
|---|---|
| Ask Copilot to remember a distinctive nonsecret phrase. | A real reply appears live and persists after refresh. |
| Ask for the phrase in a later message. | The reply recalls it. |
| Start a longer task and immediately submit two distinct follow-ups. | The active task and ordered queue are visible. |
| Submit a task in another session. | It progresses independently when capacity permits. |
| Interrupt the open tab's stream while work continues. After updates commit, reconnect without manually refreshing. | The tab catches up with every missed update exactly once. |
| Close Edge during work, reopen it and return to the first session. | Work continued; committed progress appears once and follow-ups finish in order. |
| Have the operator make the author's Copilot grant unavailable and submit a task. | Copilot authorization fails with a remedy. Controls still work; no fallback runs the task. |
| Restore the grant and submit a new task. | Real Copilot work succeeds again. |

**4. Theme and sign-out during work (U5).** Start signed in with two tabs on System theme and no overlapping sign-in (#84).

| Action | Must see |
|---|---|
| Change Windows to dark and then light. | Both tabs follow without reload. |
| Choose an explicit theme in one tab and refresh both. | Both keep the choice with no wrong-theme flash. |
| Start a long Copilot task and queue another. | Running and queued states appear live in both tabs. |
| Sign out in the second tab during execution. | The first stops receiving protected updates and cannot retrieve history. |
| Reopen the session URL while signed out. | Access is denied. |
| Sign back in and reopen the session. | The conversation remains; both accepted tasks continued without cancellation or duplication. |

**5. Redaction and rendering (#83).** Start signed in with a clean conversation and synthetic examples only.

| Action | Must see |
|---|---|
| Submit synthetic `PGPASSWORD`, `session_token`, quoted and configured exact-secret examples alongside harmless text. | Values are masked live and after reopening; harmless text remains readable. |
| Request Markdown with sample code, raw HTML, a remote image and links using `http`, `https`, `mailto` and `file` schemes. | Code is readable, HTML inert and no remote image request occurs. The first three link types remain usable; the `file` link is not actionable. |
| Submit content exceeding the redaction limit. | Unsafe content is withheld, not published. |
| Inspect candidate logs and stored conversation records through the operator procedures. | No synthetic secret values, withheld content or credential-bearing SDK errors. |

**Release acceptance:** All six milestones, the CI gate and all five predefined interactions must pass.

## Test approach

**Fakes:** In R1, every automated test run by `npm run gate` in GitHub Actions **Linux tests** may fake GitHub responses and nothing else. Any test that needs a database uses real PostgreSQL 17. Release tests use only real services and accounts.

In R2 automated tests may fake GitHub and Copilot responses for deterministic failure coverage. Keep PostgreSQL 17 and the redaction library real. Never use fakes in release tests.

## Progress log

- 2026-12-21 — Initial roadmap and R1 milestones recorded for approval. No implementation or live acceptance yet.
- 2026-12-21 — PLAN UPDATED IN PLACE — User approved the plan with the revised R5 row. R5 remains blocked pending design updates to §§3 and 7 via `talk-feature`.
- 2026-12-21 — PLAN UPDATED IN PLACE — Revised design §§3 and 7 unblock R5. Sessions search and write cover D5 and support D10 in R9. Search uses filters and BM25 only; hybrid search and embeddings were removed from the design. Memory awaits research. M-01 provisions PostgreSQL 17 and checks `pg_textsearch` compatibility for later.
- 2026-12-21 — M-01 STARTED — dunalduck0-r1-m01
- 2026-12-21 — M-01 DONE — CI: Linux tests https://github.com/dunalduck0/archon-lite/actions/runs/50966010896/job/157339775349 — live: disposable Windows Edge default trust without a certificate pin opened the signed-out page over TLS 1.3; private PostgreSQL 17 readiness, app/database restart, and isolated backup restore with known-record and negative checks passed — notes: reviewed implementation 6c57f3b7d38aec2cfa73466146574c0ac8ecb41c; docs head 80455fbcf7606cdb2568237c5d78932c603a2aa9; PR #79; Node terminates TLS and database readiness is operator-only
- 2026-12-21 — M-01 BLOCKED — native high findings remain after two native fix passes: restore-check SQL must be read-only and documented PG_VOLUME persistence must select the intended database; live acceptance passed but delivery is not complete
- 2026-12-21 — M-01 BLOCKER: native review repair limit reached — workspace owner must authorize the next action; see PR #79 native reviews 6452734922 and 6452860180
- 2026-12-21 — M-01 UNBLOCKED — workspace owner authorized the remaining native-thread dispositions; the prior repair-limit blocker no longer applies. Live acceptance passed; see PR #79 for the native-thread decisions.
- 2026-12-21 — M-02 STARTED — dunalduck0-m-02-github-sign-in
- 2026-12-22 — M-02 DONE — CI: Linux tests https://github.com/dunalduck0/archon-lite/actions/runs/51002030587/job/157457273119 on reviewed head; merged main Linux tests https://github.com/dunalduck0/archon-lite/actions/runs/51004863333/job/157466658527 — live: on https://192.168.1.55:4543 with disposable Windows Edge 159 profiles and real GitHub device flow, the admitted member signed in; refresh and a second tab kept the identity; a clean profile saw no protected content; sign-out in one tab denied both tabs; after an app and PostgreSQL restart the browser stayed signed out and re-sign-in recognized the same admitted identity; a second, unadmitted GitHub account was refused with only Not admitted; PostgreSQL publishes no port; a scan of the app logs from this run found no credential patterns — notes: reviewed implementation 60795ec5cc83f05d154d48e374926488b8bdaf68 (local round 5), merged as 80bea930fa69eeac9675db717a8feac7c5ec9c69 in PR #82; DECISION: GitHub device flow with the shared public OAuth app; KNOWN OPEN DEFECTS against M-02 requirements, deferred by the user: #83 INV-8 gap where `redact()` leaves compound `KEY=` credentials such as `PGPASSWORD=` and `session_token=` and values with escaped or unclosed quotes unredacted, #84 sign-out can be undone by a concurrent sign-in (60795ec reverted the fixes for #83 and #84), #85 the app connects to PostgreSQL as the superuser
- 2026-12-22 — Release 1 test passed with a user-accepted deviation — environment: homeserver-dev (Ubuntu 26, rootless Docker, PostgreSQL 17), disposable Windows Edge profiles, real GitHub — interactions 2 and 3 ran as defined at https://192.168.1.55:4543. DEVIATION in interaction 1: denial was observed on the :4543 deployment with a non-empty roster (only the member admitted), using the user's second, unadmitted GitHub account (ID 371530974), which saw only Not admitted and was logged as not admitted. Refresh and revisit after that denial were not observed. It was not run on a fresh deployment with an empty roster before admitting the same account. A fresh, empty-roster rerun at https://192.168.1.55:4544 confirmed that GitHub is the only provider and that a direct protected request returns no protected content. The user declined the GitHub approval for that rerun's sign-in, so it stopped before sign-in, and the deployment and its volume were removed. Browser-visible credential scan for token, `access_token`, `device_code` and password patterns was clean on the signed-out, protected and device pages of the :4544 rerun. It was also clean on the error pages of :4543, each opened in a disposable Edge profile: Not admitted, Sign-in did not complete with no sign-in cookie and with a bogus one, Not found and Method not allowed. The Service unavailable page could not be triggered without breaking the deployment and was not scanned; it is fixed text in `src/web/server.ts`.
- 2026-12-22 — PLAN UPDATED IN PLACE — Folded completed R1 without changing its recorded deviation. R2 is current: M-03–M-08 and five live interactions for the conversational agent. Scheduled #80, #85, #87 and #83; kept #84 and #89 in the backlog. M-05 must wait for all three upstream redact requests, with no local stopgap. R3–R9 unchanged.
- 2026-12-22 — PLAN UPDATED IN PLACE — PR #92 review: tightened database, gate documentation, redact packaging, Copilot isolation and output, reconnect and Markdown checks. R2 still delivers filtering; its one-member live U1 check is partial. R9 verifies exclusion live.
- 2026-12-22 — M-03 STARTED — dunalduck0-m03-restricted-database-privileges
- 2026-12-22 — M-04 STARTED — dunalduck0-m-04-device-code-copy-and-themes
- 2026-12-22 — M-05 STARTED — dunalduck0-m-05-adopt-redact
- 2026-12-22 — M-05 DECISION — Shared decoded JSON defaults to 64 levels to bound nesting while allowing ordinary conversation trees; callers may lower, but not raise, this limit or the existing 16,384 UTF-16 character limit. The pinned MIT GitHub asset is the sole public-registry exception; other dependencies remain on public npm.
- 2026-12-22 — M-05 DECISION — The user explicitly authorized the M-03-owned `tests/deployment/deployment.test.mjs` overlap so M-05 can allow only the exact pinned redact asset and preserve the public npm and SHA-512 assertions for everything else.
- 2026-12-22 — M-05 DECISION — The blocking prerequisite's public-registry wording now permits only the exact GitHub release tarball; all other tarballs still use public npm and every tarball requires SHA-512. M-03 merged the `npmjs` workflow/Docker/README correction; M-05 retained the exact-asset assertion and documented the exception in `docs/operations.md`.
- 2026-12-22 — M-05 DONE — CI: Linux tests https://github.com/dunalduck0/archon-lite/actions/runs/51149243334 on reviewed head e13ac04765c1e92b8e1208085467bd389d0c5c95; deployment image built successfully on homeserver-dev with Docker 29 from that head — live: not applicable; standalone M-05 requires gate and image only — notes: PR #100; native review 6467149212; user authorized deferral after the native fix quota, tracked in #111–#115; upstream fixes are tracked in dunalduck0/redact#12; M-03-owned native medium findings are tracked separately in #116–#117.
- 2026-12-22 — M-06 STARTED — dunalduck0-feat-m06-durable-sessions
- 2026-12-22 — M-06 DECISION — Sessions provides its own migration command, `node dist/sessions/migrate.js`, run as the migration role. M-06 does not own `deploy/` or `docs/operations.md`, so M-07 must add that command to the deployment's migration step and operations guide before the shared Release 2 live check.
- 2026-12-22 — M-06 DECISION — Request IDs are per-author UUIDs that the page generates. A retry is identical when a SHA-256 fingerprint of its redacted content matches, so no unredacted content or its hash is stored. In R2 the creator holds the turn; handoff arrives in R9. Participants are the creator plus every task author. A session is Queued while any run is queued, otherwise Idle. The list shows at most 500 sessions.
