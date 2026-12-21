# Live Ubuntu browser walkthrough

Accumulated capture attempts; latest recorded start: 2026-12-21T18:44:53.803Z.
Product revision: `v2.1 corrected live build 2026-12-21T18:29:17Z`.
Server: https://192.168.1.55:4343. This is a partial walkthrough, not one
uninterrupted execution of all nine scenarios.

Producer: [`test/e2e/live-scenario-screenshots.ts`](../../../../test/e2e/live-scenario-screenshots.ts). Run from the repository root with `node test/e2e/live-scenario-screenshots.ts` while the c3 live server is running. Individual page URLs identify the port actually captured; an isolated port may be used while an independent tester owns :4343.

**Scope and honesty:** These are fresh screenshots of real pages in headless Microsoft Edge with disposable profiles, not rendered fixtures. GitHub API calls verify the stored grants' account IDs before the product Identity API issues browser sessions. This reuses the grants; it does not exercise a new device-flow sign-in. Historical sessions/PRs are explicitly labeled retrospective and are not a fresh execution of their scenario. No SQL inserts, fake SDK responses, new sign-ins, or other contestants' PR mutations are used.

Screenshots show the state at capture time. A screenshot of a completed transcript cannot prove an earlier transient state, cancellation fence, isolation property, or HTTP response by itself. See `observations.json` and the linked prior raw evidence for those distinctions.

## s1-shared-session

- Sign-in page. Page: https://192.168.1.55:4343/login. **Earlier screenshot path was reused by a later capture; no historical image is claimed for this step.**
- Device-flow sign-in not repeated. **No new sign-in is allowed. Existing stored grants are verified against GitHub and reused through product Identity.createBrowserSession, not via a new browser login.**
- Alice's authenticated Home: [screenshot](s1-shared-session/02-alice-home.png). Page: https://192.168.1.55:4343/.
- Bob's authenticated Home: [screenshot](s1-shared-session/03-bob-home.png). Page: https://192.168.1.55:4343/.
- Alice creates a session through the UI: [screenshot](s1-shared-session/04-new-session.png). Page: https://192.168.1.55:4343/sessions/321f0ee0-2ccc-4408-ac75-d85c1973bda4.
- Bob opens the same new session: [screenshot](s1-shared-session/05-bob-shared-session.png). Page: https://192.168.1.55:4343/sessions/321f0ee0-2ccc-4408-ac75-d85c1973bda4.
- Unadmitted account. **SKIPPED: requires the third account's manual sign-in; anonymous denial is not substituted for this check.**
- Alice submits a real SDK run: [screenshot](s1-shared-session/06-agent-started.png). Page: https://192.168.1.55:4343/sessions/321f0ee0-2ccc-4408-ac75-d85c1973bda4.
- Alice's live SDK run is finished: [screenshot](s1-shared-session/07-alice-result.png). Page: https://192.168.1.55:4343/sessions/321f0ee0-2ccc-4408-ac75-d85c1973bda4.
- Bob views the same committed task and result: [screenshot](s1-shared-session/08-bob-same-history.png). Page: https://192.168.1.55:4343/sessions/321f0ee0-2ccc-4408-ac75-d85c1973bda4.
- Sign-in page. Page: https://192.168.1.55:4343/login. **Earlier screenshot path was reused by a later capture; no historical image is claimed for this step.**
- Device-flow sign-in not repeated. **No new sign-in is allowed. Existing stored grants are verified against GitHub and reused through product Identity.createBrowserSession, not via a new browser login.**
- Sign-in page. Page: https://192.168.1.55:4343/login. **Earlier screenshot path was reused by a later capture; no historical image is claimed for this step.**
- Device-flow sign-in not repeated. **No new sign-in is allowed. Existing stored grants are verified against GitHub and reused through product Identity.createBrowserSession, not via a new browser login.**
- Sign-in page: [screenshot](s1-shared-session/01-sign-in-page.png). Page: https://192.168.1.55:4343/login.
- Device-flow sign-in not repeated. **No new sign-in is allowed. Existing stored grants are verified against GitHub and reused through product Identity.createBrowserSession, not via a new browser login.**
- Sign-in page: [screenshot](s1-shared-session/01-sign-in-page-mxxmjyjv.png). Page: https://192.168.1.55:4343/login.
- Device-flow sign-in not repeated. **No new sign-in is allowed. Existing stored grants are verified against GitHub and reused through product Identity.createBrowserSession, not via a new browser login.**

## s2-turn-and-queue

- Alice's run is active: [screenshot](s2-turn-and-queue/01-alice-active.png). Page: https://192.168.1.55:4343/sessions/321f0ee0-2ccc-4408-ac75-d85c1973bda4.
- Bob claims the turn: [screenshot](s2-turn-and-queue/02-bob-claims-turn.png). Page: https://192.168.1.55:4343/sessions/321f0ee0-2ccc-4408-ac75-d85c1973bda4.
- Bob's task queues behind Alice: [screenshot](s2-turn-and-queue/03-bob-queued.png). Page: https://192.168.1.55:4343/sessions/321f0ee0-2ccc-4408-ac75-d85c1973bda4.

## s3-stop-and-resume

- Alice is waiting for her answer; Bob is queued: [screenshot](s3-stop-and-resume/01-awaiting-answer.png). Page: https://192.168.1.55:4343/sessions/321f0ee0-2ccc-4408-ac75-d85c1973bda4.
- Alice clicks Stop: [screenshot](s3-stop-and-resume/02-alice-stopped.png). Page: https://192.168.1.55:4343/sessions/321f0ee0-2ccc-4408-ac75-d85c1973bda4.
- Bob's queued task proceeds after Stop: [screenshot](s3-stop-and-resume/03-bob-result.png). Page: https://192.168.1.55:4343/sessions/321f0ee0-2ccc-4408-ac75-d85c1973bda4.
- Alice clicks Resume: [screenshot](s3-stop-and-resume/04-alice-resumed.png). Page: https://192.168.1.55:4343/sessions/321f0ee0-2ccc-4408-ac75-d85c1973bda4.
- Resume outcome: [screenshot](s3-stop-and-resume/05-resume-outcome.png). Page: https://192.168.1.55:4343/sessions/321f0ee0-2ccc-4408-ac75-d85c1973bda4.

## s5-shared-memory

- Alice asks the real agent to use Sessions and Memory tools: [screenshot](s5-shared-memory/01-tools-started.png). Page: https://192.168.1.55:4343/sessions/321f0ee0-2ccc-4408-ac75-d85c1973bda4.
- Live Sessions/Memory workflow result: [screenshot](s5-shared-memory/02-tool-results.png). Page: https://192.168.1.55:4343/sessions/321f0ee0-2ccc-4408-ac75-d85c1973bda4.

## s6-restart-recovery

- Alice's actual SDK stream before server process interruption: [screenshot](s6-restart-recovery/01-before-crash.png). Page: https://192.168.1.55:4343/sessions/49dcfd10-1207-4fb1-ac0b-d5a6ca914975.
- Bob submits and queues behind Alice before restart: [screenshot](s6-restart-recovery/02-queued-before-crash.png). Page: https://192.168.1.55:4343/sessions/49dcfd10-1207-4fb1-ac0b-d5a6ca914975.
- Preserved conversation and continuation after real server SIGKILL/restart: [screenshot](s6-restart-recovery/03-recovered.png). Page: https://192.168.1.55:4343/sessions/49dcfd10-1207-4fb1-ac0b-d5a6ca914975.
- Actual 75-second dev-container command is running through the live SDK: [screenshot](s6-restart-recovery/10-real-75-second-working.png). Page: https://192.168.1.55:4343/sessions/93337e3a-85ec-4f26-a3fe-68809b400f12.
- Actual long task ends finished: [screenshot](s6-restart-recovery/11-real-75-second-complete.png). Page: https://192.168.1.55:4343/sessions/93337e3a-85ec-4f26-a3fe-68809b400f12.

## capture-status

- Capture stopped. **Timed out: Bob real dev container**
- Resuming after producer-only failure. **The earlier S7 timeout used the test runner's 32-character name filter against production's 48-character naming rule. S1–S6 screenshots remain from that capture; S7–S9 are new runs.**
- Capture stopped. **Timed out: agent CI repair changed head**
- Capture stopped. **Timed out: repaired CI passes**
- Capture stopped. **Command failed: ssh -o BatchMode=yes homeserver-dev bash -s
file:///home/copilot-dev/arena/c3/live/app/[eval1]:10
  if (!res.ok) throw new Error("Stored grant rejected by GitHub: HTTP " + res.status);
                     ^

Error: Stored grant rejected by GitHub: HTTP 403
    at file:///home/copilot-dev/arena/c3/live/app/[eval1]:10:22
    at process.processTicksAndRejections (node:internal/process/task_queues:104:5)

Node.js v24.24.0
**

## s7-container-removal

- Bob's real command is running in its isolated dev container: [screenshot](s7-container-removal/01-container-running.png). Page: https://192.168.1.55:4343/sessions/fa425dac-fe94-4eb4-b808-bc675e4a8c1d.
- Real container removed; Bob stops the run, retaining the worktree: [screenshot](s7-container-removal/02-container-removed-stopped.png). Page: https://192.168.1.55:4343/sessions/fa425dac-fe94-4eb4-b808-bc675e4a8c1d.
- Bob resumes with the preserved edit in a fresh container: [screenshot](s7-container-removal/03-resumed.png). Page: https://192.168.1.55:4343/sessions/fa425dac-fe94-4eb4-b808-bc675e4a8c1d.

## s8-pr-repair

- The agent opens its own real PR; the session records the PR link. Page: https://192.168.1.55:4343/sessions/a880fce5-7395-4593-86c5-71207e23d9d2. **Earlier screenshot path was reused by a later capture; no historical image is claimed for this step.**
- New PR on GitHub before repair. Page: https://github.com/dunalduck0/archon-lite-arena/pull/28. **Earlier screenshot path was reused by a later capture; no historical image is claimed for this step.**
- The agent opens its own real PR; the session records the PR link: [screenshot](s8-pr-repair/01-pr-opened.png). Page: https://192.168.1.55:4343/sessions/1ae54c6f-061e-4513-8b5a-8fa6465f7df8.
- New PR on GitHub before repair: [screenshot](s8-pr-repair/02-github-open.png). Page: https://github.com/dunalduck0/archon-lite-arena/pull/46.
- Agent pushes a new commit after GitHub CI failure: [screenshot](s8-pr-repair/03-ci-repaired.png). Page: https://192.168.1.55:4343/sessions/1ae54c6f-061e-4513-8b5a-8fa6465f7df8.
- Agent repairs requested changes on the same PR: [screenshot](s8-pr-repair/04-review-repaired.png). Page: https://192.168.1.55:4343/sessions/1ae54c6f-061e-4513-8b5a-8fa6465f7df8.
- GitHub shows initial, CI-repair and review-repair commits: [screenshot](s8-pr-repair/05-github-repair-commits.png). Page: https://github.com/dunalduck0/archon-lite-arena/pull/46/commits.

PR #46's initial head was `2c3ac215726b9c210b63895aeae296f702e4ef8d`;
the CI repair was `32a466fd1090f9edf1b7749eebefca6808f2b00c` and requested
note repair was `aa58d04e97c0639924f00b60a82892bb69d6a42d`. Final green CI,
approval and merge were **not completed**. The explicitly requested
[CI rerun](https://github.com/dunalduck0/archon-lite-arena/actions/runs/50871316439)
retained that head and the old c5-only branch assertion, despite the later fix
on main. No further shared-repository mutation was performed.

## s9-changed-head-and-lost-response

- Changed-head race: **not freshly recaptured**; deterministic merge regression
  coverage is not substituted for a live browser step.
- Lost merge response and reconciliation: **not freshly completed** after the
  S8 blocker. Earlier retained evidence is separate from this walkthrough.
- Confirmed merged state and Home marks: **not captured** in a fresh successful
  S8/S9 sequence before the user's arena pause.

## Pause boundary

The user stopped further experimentation. S4, third-account sign-in, fresh
S8/S9 completion and new Home-mark captures remain unfinished. The quota fix
was deployed at 19:07:56Z (evidence 27); screenshots above predate that fix.
No new sign-in, revoke or redeployment is being performed to fill these gaps.

## s4-copilot-revocation

- Real revocation. **SKIPPED: the user's GitHub-side revoke is not authorized yet. Service-rejection regression coverage is not a live revoke; no stored token is deleted or overwritten.**
- Real revocation. **SKIPPED: the user's GitHub-side revoke is not authorized yet. Service-rejection regression coverage is not a live revoke; no stored token is deleted or overwritten.**
