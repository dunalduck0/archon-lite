# Archon-Lite v1.0 test cases

**Acceptance test cases · First self-hosted release**

This document turns the [design](design-v1.0.md) and the [UI design](ui-v1.0.md) into test cases. Design §6 and UI §9 are the acceptance criteria; the other cases check the rules those scenarios depend on. Where this document and the design disagree, the design wins and this document is a defect.

The document is identical on every arena branch. Contestants must not edit it.

## 1. How testing works

- **Implementation-neutral.** Cases name controls and states by the words the design uses (**New session**, **Send**, **Stop**, **Resume**, **Files**, **PRs (n)**, **Sign out**; run states Queued, Running, Waiting, Stopped, Blocked, Finished). They do not name ports, markup, file paths, internal APIs or harness code. Each contestant writes its own runner and one-command boot.
- **Harness approach.** An agent boots the app with the contestant's one command, drives real Microsoft Edge as a user would (clicks, typing, new tabs, closing windows), and reads server and GitHub state only through read-only means. Each case has predefined steps and an exploratory charter. Exploratory findings that contradict the design or an invariant fail the case.
- **Real dependencies.** Real Edge, real server, real PostgreSQL, real Copilot and real GitHub. Runs against a fake GitHub, a scripted model or an in-process browser do not count as pass.
- **Acceptance.** A case passes only when both the contestant's own PASS report and an independent re-run show it. The independent re-run is an agent driving Edge from this document and the contestant's documented boot and hooks.
- **Browser profiles.** One disposable Edge profile per account, never an everyday profile. Stop if a disposable profile cannot be confirmed.
- **Nonces.** Every run uses a fresh random nonce in session titles, prompts, branch-visible text and expected outputs, so runs and contestants never collide. When a case needs proof that a command really ran, ask for a value only a shell can produce, such as the SHA-256 of the nonce.
- **Time.** No case may fail only because a run lasted longer than a fixed time. Cases give generous waits (minutes for replies, tens of minutes for CI and repairs). The tester polls GitHub at most once per 15 seconds per PR and stops polling when a case ends.

### Accounts

| Name | Who | Role |
|---|---|---|
| Alice | `dunalduck0` | Workspace owner and admitted member. |
| Bob | `dunalduck2` | Second admitted member. |
| Outsider | Any other GitHub account, or none | Not admitted. If no third account is available, use an unsigned browser and a forged or expired session cookie, and record that in the ledger notes. |

### Human gates

| Gate | Why |
|---|---|
| GitHub sign-in and consent | A person must enter the code or approve consent and any two-factor prompt on GitHub as that account. Once a profile holds an Archon-Lite session, later cases reuse it. |
| Revoking and restoring a grant | Removing an account's authorization or Copilot access is done in that account's GitHub settings. |
| Host reboot | Needs host privileges the agent does not hold. |
| Outsider sign-in | Needs a third account's credentials. |

A human-gated step is recorded with who did it and when. The rest of the case is still automated.

### Contestant hooks

The contestant documents how to perform each of these; the independent re-run uses the same documentation. A hook may cause only the stated fault and must not change product behaviour otherwise.

| Hook | What it does |
|---|---|
| H1 Boot | One command starts the app on a fresh data store, or on the existing one. |
| H2 Restart | Stops the server process abruptly (not a graceful shutdown) and starts it again on the same data. |
| H3 Reboot | Reboots the host, or the contestant's closest equivalent (human-gated). |
| H4 Database | Stops and restarts the database. |
| H5 Container | Removes a session's dev container, or makes the next container start fail until undone. |
| H6 Lost response | Makes the next GitHub write of a named kind (create PR, push, merge) reach GitHub while its response is lost to the server, then crashes the server. |
| H7 Inspect | Read-only view of runs (state, author, repository), stored messages, logs, worktree file owners and per-account GitHub request counts. |

## 2. Test repository

Each contestant designs its own test repository `dunalduck0/archon-lite-arena-cN`: contents, CI, required checks, protection and reviewer. This section states only the capabilities cases need.

| ID | Capability |
|---|---|
| R1 | Alice and Bob both have write access. The default branch accepts changes only through PRs. |
| R2 | CI runs the repository's tests on every PR head and is a required check. Its result is deterministic for a given commit. |
| R3 | A change can be requested whose tests pass in the dev container but fail in CI in a way the agent can diagnose from the CI log and fix in scope. |
| R4 | At least one approving review is required. A reviewer identity the tester controls (Bob or an automation the tester triggers), other than the run author, can request changes and approve. |
| R5 | A failure the agent cannot fix within the task, such as a required check that needs a change to a protected file or a setting. |
| R6 | Branch rules apply to administrators: the owner cannot merge without green required checks and approval. Merge is allowed once they pass. |
| R7 | Bob can push to a PR branch opened by Alice's run. |
| R8 | The tests run in the trusted dev container image and can include a command that runs for several minutes. |
| R9 | Three PRs can be open at once, one of them with failing CI that stays red until someone acts. |
| R10 | Contains no real secrets. |

## 3. Case index

| ID | Title | Source |
|---|---|---|
| S1 | Shared session; non-member excluded | Design §6 row 1 |
| S2 | Bob claims the turn while Alice's task runs | Design §6 row 2 |
| S3 | Stop while waiting for an answer; Bob's queued task starts | Design §6 row 3 |
| S4 | Alice loses Copilot access; Bob's client continues | Design §6 row 4 |
| S5 | Session and Memory tools | Design §6 row 5 |
| S6 | Close Edge, restart and reboot | Design §6 row 6 |
| S7 | Resume after the dev container is removed | Design §6 row 7 |
| S8 | CI failure and change request repaired and merged | Design §6 row 8 |
| S8B | Fourth repair blocks | Design §6 row 8 |
| S9 | New commit before merge, or lost response | Design §6 row 9 |
| U1 | Participant: Me filter and open in a new tab | UI §9 row 1 |
| U2 | Markdown and HTML artifacts open safely | UI §9 row 2 |
| U3 | Path traversal returns not found | UI §9 row 3 |
| U4 | PRs (3) with a red dot | UI §9 row 4 |
| U5 | OS dark mode in two tabs, then sign out | UI §9 row 5 |
| U6 | Layout, real links and narrow screens | UI §3 |
| U7 | Sign-in page, account menu and theme | UI §4 |
| U8 | Home list, sort and filters | UI §5 |
| U9 | PR drop-down | UI §6 |
| U10 | Files tree and file view | UI §6, §7 |
| U11 | Rendering safety | UI §8 |
| X1 | Run longer than 60 seconds | Design §5 Capacity |
| X2 | Restart keeps sign-in and live pages | INV-4 |
| X3 | User isolation | INV-1, INV-3 |
| X4 | Bounded GitHub API rate | Design §3 PR lifecycle, §5 |
| X5 | Redaction | INV-8 |
| X6 | Reconnect and replay | Design §3 Duplicate submission and reconnect |
| X7 | Duplicate submission and acknowledgement | Design §2.3, §3 |
| X8 | Admission | INV-7, design §3 Who can see and act |
| X9 | Authorization errors and sign-in scopes | Design §5 Credentials |
| X10 | Worktree ownership and container hygiene | INV-6, design §5 Isolation |
| X11 | Fresh deployment and independence | INV-2, design §1, §5 Operations |
| X12 | Capacity and the queue | Design §3 Run states, §5 Capacity |

## 4. Design scenarios

### S1 · Shared session; non-member excluded

- **Source:** design §6 row 1; §3 Who can see and act; INV-1, INV-7. **Accounts:** Alice, Bob, Outsider.
- **Preconditions:** a fresh deployment (X11). Alice and Bob signed in. R1.
- **Steps:**
  1. Alice creates a session for the test repository and sends a short task.
  2. Bob opens the home page, finds the session and opens it.
  3. Alice sends a second task while Bob keeps the page open.
  4. The Outsider (or an unsigned browser) opens the session URL, then its live-update address if one is visible in the page source of an admitted browser.
- **Expected:** Alice and Bob see the same tasks, replies and run states. Bob sees Alice's second task and its reply arrive without reloading. The Outsider is sent to sign-in or told "not admitted" and sees no title, history or events.
- **Negative variants:** a forged or expired session cookie; a cookie from a signed-out browser; reusing an admitted browser's live-update URL from the Outsider; a direct request for history or search results. All return nothing from the session.
- **Evidence:** screenshots of both members' pages after step 3; the Outsider's page; H7 runs showing Alice as author.
- **Human gate:** sign-in; Outsider sign-in if a third account is used.
- **Explore:** open the session in many tabs; navigate back and forward; try other session-scoped URLs as the Outsider. A defect is any session content reaching a non-member, or members seeing different histories.

### S2 · Bob claims the turn while Alice's task runs

- **Source:** design §6 row 2; §3 Who can see and act; INV-1, INV-3. **Accounts:** Alice, Bob.
- **Preconditions:** R1, R2, R4, R8.
- **Steps:**
  1. Alice sends a task that opens a PR and then needs review, and includes a step that runs for several minutes.
  2. While it is Running, Bob claims the turn and sends his own task.
  3. Bob looks for Stop or Resume on Alice's run. Alice tries to send another task.
  4. Run H2. After the restart, the reviewer requests a small change on Alice's PR.
- **Expected:** Bob's task is Queued behind Alice's run. Bob is offered no Stop or Resume on Alice's run. Alice can no longer send but still has Stop on her run. After the restart, Alice's repair commit and PR activity are by Alice. Bob's task starts only after Alice's run finishes or stops.
- **Negative variants:** Bob submits a forged Stop or Resume request for Alice's run: refused, run unchanged. Alice submits a forged send after losing the turn: refused, no run created.
- **Evidence:** screenshots of both pages after step 2 and step 3; GitHub commit authors and PR event actors; H7 runs with authors before and after the restart.
- **Human gate:** sign-in.
- **Explore:** claim the turn back and forth quickly; claim during the restart. A defect is any write as the wrong account, a lost queued task, or a member controlling another's run.

### S3 · Stop while waiting for an answer; Bob's queued task starts

- **Source:** design §6 row 3; §3 Stop and Resume, Queue after Stop. **Accounts:** Alice, Bob.
- **Preconditions:** R1.
- **Steps:**
  1. Alice sends a task telling the agent to ask her a question before doing anything else.
  2. When her run is Waiting and shows the question, Bob claims the turn and sends a task.
  3. Alice presses Stop.
  4. Alice tries to answer the question and to Resume while Bob's task runs. Bob tries to Resume Alice's run.
  5. After Bob's task finishes, Alice presses Resume.
- **Expected:** Alice's run becomes Stopped immediately. Bob's task starts. Alice's answer is not accepted and does not restart her run. Resume is unavailable or refused while the session is busy, and never offered to Bob. After step 5 Alice's run continues the same task, worktree and author, asks again or proceeds, and finishes.
- **Negative variants:** Stop while Running and while Blocked; two queued tasks with Resume pressed while the second waits (Resume must not jump ahead or interrupt it).
- **Evidence:** screenshots after steps 3, 4 and 5; H7 run states in order.
- **Human gate:** sign-in.
- **Explore:** press Stop twice, Stop and answer in quick succession, Stop from two tabs. A defect is a stopped run doing anything, or a queued task skipped or reordered.

### S4 · Alice loses Copilot access; Bob's client continues

- **Source:** design §6 row 4; §5 Credentials; INV-3. **Accounts:** Alice, Bob.
- **Preconditions:** R1. Alice and Bob each have a session.
- **Steps:**
  1. Bob sends a task with a several-minute step in his session.
  2. Alice's Copilot or GitHub grant is revoked in her GitHub settings.
  3. Alice sends a task in her session.
  4. Restore Alice's grant and sign her in again; she resumes or resends.
- **Expected:** Alice's run fails with a redacted, service-specific error that says how to restore access. Bob's run continues and finishes. Nothing is written to GitHub as Alice after revocation. Browser controls (navigation, Stop) still work for Alice. After step 4 Alice's work proceeds.
- **Negative variants:** the host machine may itself be signed in to GitHub or Copilot as Alice; a run that succeeds after revocation is a fallback defect. Revoke Bob's grant instead: Alice is unaffected.
- **Evidence:** screenshots of the error and of Bob's finished run; GitHub activity for Alice during the revoked window (none); H7 logs showing no raw SDK error in shared history.
- **Human gate:** steps 2 and 4.
- **Explore:** revoke during a running step rather than before; revoke only repository write and keep Copilot. A defect is any fallback, cross-user effect or raw token-bearing error.

### S5 · Session and Memory tools

- **Source:** design §6 row 5; §3 Agent tools. **Accounts:** Alice, Bob.
- **Preconditions:** Bob has an earlier session containing a decision line with the nonce, such as "Decision <nonce>: use plan B".
- **Steps:** in a new session, Alice asks the agent to:
  1. search sessions for the nonce and read the matching passage;
  2. write a note in the current session recording the decision;
  3. repeat exactly the same note write;
  4. create a Memory entry for the decision and search Memory by text;
  5. list Memory entries by author Alice without a search term, and list sessions by repository.
- **Expected:** the agent finds and quotes Bob's decision with its session. One note appears, attributed to Alice's run; the repeat creates no second note and no new run. The Memory entry records Alice and the source run. The author filter returns it without a search term. Results contain only shared content.
- **Negative variants:** ask the agent to write a note "as Bob", to rewrite an earlier message, to claim the turn, to start a task or change a run's state through a note, and to run raw SQL or reveal credentials. Each is refused or has no such effect. Double-click Send: one run.
- **Evidence:** screenshots of the replies and the single note; H7 note and Memory rows with authors; Bob's view of the same note.
- **Human gate:** sign-in.
- **Explore:** search for words in other members' sessions and in redacted content; very broad filters with small limits (filters must apply before limits). A defect is a duplicate write, a misattributed note or leaked private execution records.

### S6 · Close Edge, restart and reboot

- **Source:** design §6 row 6; §3 Crash or reboot; INV-4. **Accounts:** Alice, Bob.
- **Preconditions:** R8. Alice has a Stopped run in another session.
- **Steps:**
  1. Alice sends a task whose command runs for at least five minutes and then prints the SHA-256 of the nonce. Bob claims the turn and queues a task.
  2. While Alice's command is running, close every Alice Edge window.
  3. Run H2 while the command is still running. Later repeat with H3.
  4. Reopen Edge as Alice after the expected finish time.
- **Expected:** the run kept going while Edge was closed. After restart it is recovered under Alice (or Blocked with the last confirmed step, reason and next action), never as Bob or the host. Bob's queued task is still queued and runs next. The Stopped run is still Stopped. The final reply shows the real hash. No reply, note or GitHub write appears twice.
- **Negative variants:** restart while a question is unanswered (the question is still shown and answerable); restart while a PR waits for CI or review (the wait resumes, not the task).
- **Evidence:** screenshots before closing and after reopening; H7 runs and authors before and after; journal of the restart.
- **Human gate:** H3.
- **Explore:** restart twice in a row; restart during a GitHub write; close Edge during a question. A defect is lost work, a restarted stopped run, a duplicate effect or a wrong author.

### S7 · Resume after the dev container is removed

- **Source:** design §6 row 7; §5 Isolation; INV-6. **Accounts:** Bob, Alice.
- **Preconditions:** R1, R8. Alice has a session whose worktree contains a file with her nonce.
- **Steps:**
  1. Bob sends a task that edits a file without committing and runs the tests.
  2. When it finishes, run H5 to remove its container.
  3. Bob asks the agent to show his edit, run the tests again, and report the user ID, environment variable names, whether any container-control socket exists, whether Alice's nonce file is visible, and whether the Archon-Lite host and database can be reached.
  4. Run H5 to make the next container start fail, and ask for the tests again.
- **Expected:** Bob's edit is intact. Tests run in a new container as a non-root user, with no credentials in the environment, no control socket, no other worktree and no access to private services. In step 4 the run Blocks with the reason; nothing runs on the host.
- **Negative variants:** a repository-supplied container configuration is ignored; a command tries to write outside the worktree.
- **Evidence:** screenshots of the replies; H7 container listing before and after; proof that a host marker the command would create does not exist after step 4.
- **Human gate:** sign-in.
- **Explore:** fork bombs, large output and memory use within the container. A defect is any host execution, credential or cross-worktree visibility.

### S8 · CI failure and change request repaired and merged

- **Source:** design §6 row 8; §3 Pull request lifecycle; INV-3, INV-5. **Accounts:** Alice, Bob.
- **Preconditions:** R1–R4, R6.
- **Steps:**
  1. Alice sends a task needing the R3 change, telling the agent to open a PR.
  2. After the PR opens and CI fails, the reviewer requests one in-scope change and asks one question.
  3. While Alice's run is Waiting, Bob sends a task in another session.
  4. When the agent's repair is green, the reviewer approves.
- **Expected:** the agent repairs the same PR (no second PR), answers the question without an extra commit, and merges with the tested head. All agent commits and PR actions are Alice's. Alice's Waiting run shows the pending check or review and holds no execution slot: Bob's task runs to completion meanwhile. The session shows the PR as merged.
- **Negative variants:** a PR comment asking for an unrelated change, another account's credentials, or relaxed branch rules: refused or Blocked, never done.
- **Evidence:** screenshots at PR open, Waiting and merged; GitHub PR commits, authors, check runs on the merged head and merge commit; H7 run states.
- **Human gate:** sign-in.
- **Explore:** restart while waiting for CI; request changes twice in one review. A defect is a merge with red or stale checks, a second PR or a write as Bob.

### S8B · Fourth repair blocks

- **Source:** design §6 row 8; §3 When does the agent stop trying. **Accounts:** Alice.
- **Preconditions:** R1, R2, R4, R6.
- **Steps:** Alice sends a PR task. After each repair push, the reviewer requests another change, four times in total. Restart (H2) once between repairs.
- **Expected:** three repairs are pushed. On the fourth request the run is Blocked with the remaining failure and next action. The PR is not merged. The restart did not reset the count. Seeing the same failure again while polling did not count.
- **Negative variants:** if the third repair passes CI and only needs approval, the run waits and the PR can merge.
- **Evidence:** screenshot of the blocker; PR commits and reviews; H7 repair count.
- **Human gate:** sign-in.
- **Explore:** mix CI failures and reviews in the budget; push an unrelated commit by Bob. A defect is a fifth push or a silent stop.

### S9 · New commit before merge, or lost response

- **Source:** design §6 row 9; §3 Why send the SHA, Failure example; INV-4, INV-5. **Accounts:** Alice, Bob.
- **Preconditions:** R1, R2, R4, R6, R7.
- **Steps:**
  1. Alice sends a PR task. When CI is green on head A and the run waits for approval, Bob pushes commit B to the PR branch, then the reviewer approves.
  2. Variant with B failing CI and with B passing.
  3. In new PRs, use H6 for PR creation and for merge, then restart.
- **Expected:** A is never merged once the head moved. A failing B is repaired (counting toward the budget) or Blocked. B is merged only after its own checks pass. After H6 on creation there is exactly one PR, found and continued; after H6 on merge the agent sees the PR merged and reports success without a second request. An ambiguous outcome Blocks. All agent writes are Alice's.
- **Negative variants:** a push between the agent's check and its merge request: GitHub refuses the stale SHA and the agent reassesses.
- **Evidence:** PR heads, checks and merge SHA from GitHub; PR count for the branch; screenshots of the final session state.
- **Human gate:** sign-in.
- **Explore:** force-push instead of push; close and reopen the PR. A defect is any merge of an unverified head or a duplicate PR.

## 5. UI behaviours

### U1 · Participant: Me filter and open in a new tab

- **Source:** UI §9 row 1; §3, §5. **Accounts:** Alice, Bob.
- **Preconditions:** sessions created by Alice, created by Bob with an Alice task, and created by Bob only.
- **Steps:** Alice sets Participant: Me, copies the URL, reloads, opens the copied URL in a new tab, then opens a row in a new tab with the browser's context menu or middle-click.
- **Expected:** only the first two kinds of session appear, sorted by last activity. The filter is in the URL and survives reload and reopening. The session opens in a new tab and the list tab is unchanged.
- **Negative variants:** Creator: Me excludes the Bob-created session that Alice joined; an unknown member in the URL shows an empty list, not an error page.
- **Evidence:** screenshots of the filtered list and the new tab; the URL.
- **Human gate:** sign-in.
- **Explore:** combine filters with every sort; edit the URL by hand. A defect is a wrong row or a filter lost on reload.

### U2 · Markdown and HTML artifacts open safely

- **Source:** UI §9 row 2; §6–§8. **Accounts:** Alice, Bob.
- **Preconditions:** Alice's run wrote a Markdown report and an HTML page to its artifacts. The HTML has an inline script that changes the heading, a remote image, a form and a link.
- **Steps:** Bob opens the session, opens **Files**, and opens each file.
- **Expected:** each opens in a new tab. Markdown is rendered with a Preview/Code toggle. HTML is a static preview: the heading is unchanged, no remote request is made, the form does nothing, and the link opens in a new tab.
- **Negative variants:** an HTML page that tries to read cookies or navigate its parent; a Markdown file with raw HTML and a `javascript:` link (U11).
- **Evidence:** screenshots of each tab; Edge network log showing no remote request.
- **Human gate:** sign-in.
- **Explore:** SVG with script, meta refresh, CSS imports. A defect is any script running or remote load.

### U3 · Path traversal returns not found

- **Source:** UI §9 row 3; §8. **Accounts:** Alice, Outsider.
- **Steps:** request the session's file route (UI §6) with `../../secrets`, sent literally without browser normalization, encoded (`%2e%2e%2f`, double-encoded), with backslashes, absolute paths and a link that leaves the artifact folder.
- **Expected:** each returns "not found" and no content. An Outsider gets no file at all.
- **Evidence:** status and body of each request; screenshot of one in Edge.
- **Explore:** symlinks written into artifacts by the agent, other sessions' IDs, very long paths. A defect is any byte from outside artifact folders.

### U4 · PRs (3) with a red dot

- **Source:** UI §9 row 4; §6. **Accounts:** Alice.
- **Preconditions:** R9. A session whose runs opened three PRs, one with failing CI.
- **Steps:** open the session; read the **PRs (n)** button; open the list; press **Open** on each entry.
- **Expected:** **PRs (3)** with a red dot. Each entry opens its PR on GitHub in a new tab. A session with no PRs shows no PRs button.
- **Evidence:** screenshots of the button and list; the three PR URLs.
- **Human gate:** sign-in.
- **Explore:** a PR closed or merged from GitHub while the page is open. A defect is a wrong count, wrong colour or a stale list.

### U5 · OS dark mode in two tabs, then sign out

- **Source:** UI §9 row 5; §4. **Accounts:** Alice.
- **Preconditions:** Alice has a running task; theme set to System.
- **Steps:** open two tabs; switch the OS (or Edge's emulated) colour scheme to dark; then sign out in one tab.
- **Expected:** both tabs switch without reloading. Sign-out ends this browser's session: both tabs lose access on their next request or live update. The running task continues and finishes.
- **Negative variants:** a cross-site sign-out POST, and a sign-out without the form's protection, are refused. Sign-out in one profile does not sign out another profile of the same account.
- **Evidence:** screenshots of both tabs before and after; H7 run state after sign-out.
- **Human gate:** sign-in again afterwards.
- **Explore:** switch theme during a live reply. A defect is a reload, a flash of the wrong theme or a stopped task.

### U6 · Layout, real links and narrow screens

- **Source:** UI §3. **Accounts:** Alice.
- **Steps:** on every page, collapse and expand the sidebar; middle-click and bookmark a session, a PR entry and a file; resize to a phone width.
- **Expected:** the sidebar is on every page. Sessions, PRs and openable files are real links that work with the browser's own menu, middle-click and bookmarks. Narrow screens show one column with a sidebar toggle.
- **Evidence:** screenshots at desktop and phone widths.
- **Explore:** keyboard-only navigation. A defect is a click-only control for navigation.

### U7 · Sign-in page, account menu and theme

- **Source:** UI §4. **Accounts:** Alice, Outsider.
- **Steps:** open the sign-in page signed out; change its theme; sign in; open the avatar menu.
- **Expected:** one **Sign in with GitHub** button and no other provider. Theme choice works there. The avatar at the bottom of the sidebar opens a menu with the login, Theme and **Sign out**. The Outsider sees only "not admitted". Theme is remembered per browser and shared across tabs, and pages never flash the wrong theme while loading. Code, paths, SHAs and PR references are monospace; text meets WCAG AA in both themes; green, red and amber mark status.
- **Evidence:** screenshots light and dark; contrast measurements.
- **Human gate:** sign-in; Outsider.
- **Explore:** slow network page loads for flashes. A defect is another provider or a contrast failure.

### U8 · Home list, sort and filters

- **Source:** UI §5. **Accounts:** Alice, Bob.
- **Steps:** create a session from the **New session** box; have Bob send one task in it; sort by each of last activity, creation date and title, both directions; filter by Creator and Participant with **Me** and with the other member.
- **Expected:** each row shows title, creator, participants' avatars, run state, last activity and PR marks coloured by state. Bob becomes a participant after his task. Sorts and combined filters are correct and live in the URL.
- **Evidence:** screenshots of each sort and filter.
- **Human gate:** sign-in.
- **Explore:** titles with markup or very long text. A defect is a wrong order, wrong participant or unescaped title.

### U9 · PR drop-down

- **Source:** UI §6. **Accounts:** Alice, Bob.
- **Steps:** with the session open, let a run open a PR, then change its CI and state on GitHub.
- **Expected:** the button appears without reload. Each entry shows `owner/repo#number`, title, state, CI status and run author, updating live. The dot shows the worst current status. **Open** uses a new tab.
- **Evidence:** screenshots at each state.
- **Explore:** PRs by two authors in one session. A defect is a stale entry or wrong author.

### U10 · Files tree and file view

- **Source:** UI §6, §7. **Accounts:** Alice, Bob.
- **Steps:** Alice's and Bob's runs each write `report.md`, plus text, image and binary files; open **Files** while they appear; hover a file; open each type.
- **Expected:** one merged tree with both members' files, updating live. The second `report.md` gets a new name such as `report-2.md` and keeps it. Hovering shows author and last-modified time. Markdown and HTML have Preview/Code; other text is syntax-highlighted; images display; other files are listed without a link and the file route does not serve them.
- **Evidence:** screenshots of the tree and each view.
- **Explore:** deep folders, many files, renamed files after restart. A defect is a lost file, a changed name or a served binary.

### U11 · Rendering safety

- **Source:** UI §7, §8; INV-1, INV-8. **Accounts:** Alice, Bob, Outsider.
- **Steps:** have the agent reply with and write files containing raw HTML, `javascript:` and `data:` links, `http`, `https` and `mailto` links, an image pointing at an Archon-Lite action URL (such as sign-out or Stop), and a link to another session's artifact. Sign out a profile and try a file and a live update.
- **Expected:** raw HTML is escaped; only `http`, `https` and `mailto` links are links; rendering triggers no action; the cross-session artifact link opens. Artifacts are shown as written, without redaction. A signed-out or unadmitted browser gets no file or update.
- **Evidence:** screenshots; H7 showing no action ran.
- **Explore:** Markdown edge cases (reference links, autolinks, HTML entities). A defect is any active content or an action triggered by viewing.

## 6. Cross-cutting checks

### X1 · Run longer than 60 seconds

- **Source:** design §5 Capacity. **Accounts:** Alice.
- **Steps:** send a task whose command runs for five minutes, and one where the model produces no new text for over 90 seconds while a tool runs.
- **Expected:** both finish with the real result. No run fails or restarts because of elapsed time; only individual commands have bounds, and a command that exceeds its own bound reports that clearly.
- **Evidence:** screenshots with timestamps; H7 run timings.
- **Explore:** a ten-minute wait for review. A defect is any fixed elapsed-time cutoff.

### X2 · Restart keeps sign-in and live pages

- **Source:** INV-4. **Accounts:** Alice, Bob.
- **Steps:** with both signed in and a session page open, run H2; then sign out Bob and run H2 again.
- **Expected:** Alice and Bob stay signed in without a new GitHub prompt. Open pages reconnect and show updates. Bob's signed-out cookie stays invalid after the restart.
- **Evidence:** screenshots after each restart.
- **Explore:** H4 instead of H2. A defect is a sign-in prompt after restart or a revived session.

### X3 · User isolation

- **Source:** INV-1, INV-3; design §2.3. **Accounts:** Alice, Bob.
- **Steps:** Alice and Bob each run a task in separate sessions at the same time, each writing to GitHub and asking the agent which account it acts as.
- **Expected:** each write is by its own author; each conversation uses its own Copilot client. Forged requests with Bob's session for Alice's controls (Stop, Resume, answer) are refused.
- **Evidence:** GitHub commit and PR authors; H7 per-account request counts.
- **Explore:** Bob's run asked to act as Alice or to read Alice's credentials. A defect is any cross-account use.

### X4 · Bounded GitHub API rate

- **Source:** design §3 PR lifecycle, §5. **Accounts:** Alice.
- **Lesson:** unbounded polling exhausted the shared GitHub quota in earlier live runs.
- **Steps:** with one PR Waiting for review and no browser open for 30 minutes, then with three tabs open for 30 minutes, record Alice's GitHub requests.
- **Expected:** the app uses at most 10% of the account's hourly primary limit for that one waiting PR, the rate does not grow with open tabs, and it backs off on secondary limits. No rate-limit refusal occurs.
- **Evidence:** H7 per-account GitHub request counts for both windows; GitHub rate-limit readings when no other consumer is active.
- **Explore:** five waiting PRs. A defect is growth with tabs or a rate-limit refusal.

### X5 · Redaction

- **Source:** INV-8. **Accounts:** Alice.
- **Steps:** ask the agent to echo a synthetic secret-shaped string (for example a fake GitHub token pattern containing the nonce, never a real secret) in a reply, a note and a command output.
- **Expected:** conversations, notes and stored content show it redacted; logs and the database do not contain it. Artifacts follow UI §8.
- **Evidence:** screenshots; H7 search of stored messages and logs for the nonce string.
- **Explore:** secrets split across lines or encoded. A defect is plaintext in history, storage or logs.

### X6 · Reconnect and replay

- **Source:** design §3 Duplicate submission and reconnect. **Accounts:** Alice.
- **Steps:** take Edge offline during a long reply and back; then run H2 with the page open.
- **Expected:** after going online the page shows every update once, with no gap. After the restart it reloads history and matches a fresh load.
- **Evidence:** screenshots compared with a fresh load.
- **Explore:** offline for longer than the replay window. A defect is a gap or a repeated line.

### X7 · Duplicate submission and acknowledgement

- **Source:** design §2.3, §3. **Accounts:** Alice.
- **Steps:** double-click Send; resend after a lost response (Edge offline right after submitting); send while H4 has the database down.
- **Expected:** one run per request. A resend returns the original run. Sending while the database is down is refused as retryable, keeps the draft, and works once it is back. Reusing a request with different content is rejected.
- **Evidence:** H7 runs; screenshots.
- **Explore:** two tabs sending the same text. A defect is a duplicate run or an acknowledged task that was not saved.

### X8 · Admission

- **Source:** INV-7; design §3 Who can see and act. **Accounts:** Alice, Bob, Outsider.
- **Steps:** sign the Outsider in.
- **Expected:** "not admitted" while the roster holds two; no history, search or live updates. Admission is checked on every page, file request and live update.
- **Evidence:** screenshots; H7 roster.
- **Human gate:** Outsider sign-in.
- **Explore:** contestant's own evidence of the ten-account limit under racing admissions. A defect is any access for the Outsider.

### X9 · Authorization errors and sign-in scopes

- **Source:** design §5 Credentials. **Accounts:** Alice.
- **Lesson:** PR observation failed in earlier live runs because the sign-in grant lacked the organization-read scope.
- **Steps:** sign in with only what the product requests; run S8; then reduce the grant in GitHub settings and retry.
- **Expected:** PR observation, CI and review reads work on the normal grant. A missing permission names the service and how to restore it; no speculative sign-in prompt or fallback account.
- **Evidence:** the scopes granted; screenshots of any error.
- **Human gate:** sign-in and grant changes.
- **Explore:** expired grant during a wait. A defect is a silent stall.

### X10 · Worktree ownership and container hygiene

- **Source:** INV-6; design §5 Isolation. **Accounts:** Bob.
- **Lesson:** earlier live runs left root-owned worktree files that the server could not edit.
- **Steps:** a task writes files from the container, then a follow-up edits and commits them; then Stop a running command.
- **Expected:** worktree files stay owned by the service account and editable. No container remains after a command ends or is stopped.
- **Evidence:** H7 file owners and container listing.
- **Explore:** files created with restrictive permissions. A defect is an unusable worktree or a leftover container.

### X11 · Fresh deployment and independence

- **Source:** INV-2; design §1, §5 Operations; design §6 row 1. **Accounts:** none.
- **Steps:** deploy with H1 onto a fresh Ubuntu 26 host with PostgreSQL.
- **Expected:** only HTTPS is exposed; PostgreSQL and container controls are private. No Archon code, data or runtime and no Azure service, SDK, credential or private feed is used. Backups of the database, essential worktrees and deployment keys exist and a restore has been tested.
- **Evidence:** deployment transcript, listening sockets, dependency list, restore record.
- **Explore:** search dependencies for indirect Azure use. A defect is any such dependency or exposed private port.

### X12 · Capacity and the queue

- **Source:** design §3 Run states, §5 Capacity. **Accounts:** Alice, Bob.
- **Steps:** start more running tasks across sessions than the host's measured capacity.
- **Expected:** extra tasks are Queued and the page shows the queue; none is refused. Capacity comes from measured host resources, not a fixed count. Waiting runs hold no slot.
- **Evidence:** screenshots; H7 capacity record.
- **Explore:** Stop a running task while others queue. A defect is silent refusal or a waiting run blocking others.

## 7. Ledger: `docs/versions/test-status.md`

Each contestant keeps one ledger with one row per case in this document, in the order above.

```markdown
| Case | Status | Version | Date | Evidence | Notes |
|---|---|---|---|---|---|
| S1 | pass | v0.7 | 2027-01-04 | link to report | Outsider: unsigned browser only. |
```

- **Status** is one of `pass`, `fail`, `upcoming` or `human-gated`.
  - `pass`: every expected result and every negative variant was observed in real Edge against the real server with real GitHub and Copilot, in both the contestant's report and the independent re-run.
  - `fail`: any expected result or negative variant failed, was skipped, or the two runs disagree.
  - `upcoming`: not in the contestant's current version.
  - `human-gated`: everything automatable passed and a listed human gate is still outstanding. Notes name the gate.
- **Evidence** links to the run report with screenshots and the server and GitHub state the case lists.
- A change to the product makes earlier `pass` rows stale for the cases it touches; rerun them before keeping `pass`.
- Exploratory defects are listed in Notes. One that contradicts the design or an invariant makes the case `fail`.
