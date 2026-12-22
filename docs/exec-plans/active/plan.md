# Archon-Lite plan

**Goal:** From Edge, ask a coding agent to change a repository, leave it working through review and merge, and return to a shared record of the result. **Design:** [product](../../design-docs/design.md) · [UI](../../design-docs/ui.md).

## Roadmap

Each release keeps earlier live interactions passing. R1–R8 need only one Archon-Lite member. R2 delivers conversation, not collaboration. R9 adds a second member after all single-user scenarios work. Preserve author identity, per-user credentials and the shared audience from the start.

**D1–D10** and **U1–U5** number the rows of [design §6](../../design-docs/design.md#6-user-scenarios) and [UI §9](../../design-docs/ui.md#9-user-scenarios) in order. Bold IDs mark the first full live pass; other IDs mark partial coverage. Tool names are capability labels, not required SDK signatures.

| Release | User can (design scenarios) | Adds over the previous release | Outside services | User provides | Risks | State |
|---|---|---|---|---|---|---|
| 1 · Deploy and sign in | Open the Ubuntu app in Windows Edge, sign in with GitHub, refresh and sign out; deny non-members (D1). No sessions. | Web, Identity, private PostgreSQL 17, HTTPS deployment and CI gate. | GitHub, Ubuntu, rootless Docker, PostgreSQL | Host, certificate, GitHub authorization app and one account | LAN trust and callback configuration | current |
| 2 · Conversational agent | Create, sort, filter by Creator or Participant: Me and reopen sessions in new tabs. Chat, queue tasks and return later. Two tabs follow OS theme; sign-out leaves work running (**U1, U5**; D1, D2, D4, D6). | Sessions, durable author-bound tasks and history, protected live updates, safe Markdown, themes. Per-user Copilot client, no host fallback; register available tools on SDK creation and resume. | Copilot SDK, GitHub, PostgreSQL | Copilot access | Lost progress or wrong credentials | planned |
| 3 · Reliable tasks | Answer questions, Stop while waiting, let queued work advance and Resume when free. Recover after disconnect, restart or reboot (**D6**; D2, D3). | Restore waits and queue order; keep stopped runs stopped and reject stale callbacks. | Existing host, Copilot, PostgreSQL | Controlled restart and reboot window | Duplicate execution or lost work | planned |
| 4 · Coding agent | Resume after container removal with edits intact; failed startup blocks execution (**D7**). | Agent tools: Git checkout, worktree edits, build and test. Persistent worktrees; builds and tests only in isolated, disposable dev containers. | GitHub, rootless Docker | Test repository, read access and trusted image | Isolation and measured host capacity | planned |
| 5 · Session tools | Ask the agent to find an earlier decision by keywords, filters alone or both, page through its history and record a note once. Open earlier sessions and their files (**D5**; D10). | Sessions search and write. Apply filters first, then rank keyword matches by BM25; filters alone return newest first. Index redacted text in PostgreSQL. Search by session ID pages history and lists files; search by path pages file content, including non-text artifacts. Never redact artifacts; record which file was opened, not its content (INV-8). Attribute notes to the current run and author in the current session. Retries create no duplicate or new run. | Copilot, PostgreSQL with proposed `pg_textsearch` | Session history and sample artifacts | Retrieval quality, extension availability, SDK support for non-text results, wrong scope or duplicate notes | planned |
| 6 · Browse artifacts | Open Markdown, static HTML, code and images in new tabs. Requests outside artifact folders return not found (**U3**; U2). | Live Files tree over SDK folders, stable names and relative links, safe Preview/Code; no scripts or automatic remote loads. | SDK artifact storage | Existing account and sample files | Unsafe rendering or file access | planned |
| 7 · Publish PRs | Publish tested changes and open each PR from Sessions. Three PRs with one failing CI show a red status dot (**U4**; D2, D9). | Git commit, push and open-PR tools. Check author and scope, record intent and outcome, reconcile uncertain writes before retry. Live PR list and status. | GitHub, CI | Writable test repo and author's grant | Duplicate or misattributed writes | planned |
| 8 · Automated delivery | Follow CI and reviews, wait without occupying capacity, repair the same PR and merge only its tested head. Block a fourth repair (**D8, D9**; D2). | Sessions monitors checks and reviews. Tools reply on PRs, retest and push fixes, and merge by SHA after rechecking GitHub rules. Three repairs per PR across CI and reviews; revalidate changed heads and reconcile lost merge responses. | GitHub, CI | Branch rules and independent GitHub reviewer, not a second Lite member | Stale checks, repeated repairs or wrong merge | planned |
| 9 · Multiple users and shared sessions | Bob opens Alice's reports, claims the turn and queues work. Alice stops her waiting run; Bob's starts. Her PR keeps her identity after restart. Losing her Copilot access leaves Bob working. Bob builds on Alice's logging redaction to redact session data; the agent opens her history and files, summarizes her method, what she delivered and what carries over, and leaves her session unchanged (**D1–D4, D10, U2**). | Second member, shared history, updates and artifact tree, turn handoff, author-only Stop/Resume, cross-user credential isolation and roster enforcement. Reuse R5 search across members without repository credentials. Use only the acting author's credentials for Copilot and GitHub. | GitHub, Copilot, PostgreSQL | Second account, Copilot access, repo permissions and Alice's earlier work | Cross-account actions, disclosure or modification of earlier work | planned |

**Memory deferred:** [Design §3](../../design-docs/design.md#agent-tools) and [§8](../../design-docs/design.md#8-deferred-decisions) fix four agent capabilities: Sessions search and write, Memory search and write. R5 delivers the Sessions pair. Schedule the Memory pair after the user's research defines what entries contain, how they are written and listed, and a live acceptance scenario. Memory does not block R5.

Before R7 enables unattended writes, verify credential isolation in automated tests and confirm the actual author on GitHub live. Suspend admissions and GitHub writes if isolation or attribution fails. R4, R8 and R9 are near five milestones each; reassess their size when they become current.

## Releases

### Release 1 (current)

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

## Test approach

**Fakes:** In R1, every automated test run by `npm run gate` in GitHub Actions **Linux tests** may fake GitHub responses and nothing else. Any test that needs a database uses real PostgreSQL 17. Release tests use only real services and accounts.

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
