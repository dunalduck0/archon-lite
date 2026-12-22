# Live Ubuntu browser walkthrough

Capture started: 2026-12-22T19:38:16.274Z; observation resumed at 19:43:36.002Z. Product revision: `f1c1c2faf939184265ed9b18d7a38de373aa03db`. Server: https://192.168.1.55:4343.

Producer: [`test/e2e/live-scenario-screenshots.ts`](../../../../test/e2e/live-scenario-screenshots.ts). Run from the repository root with `node test/e2e/live-scenario-screenshots.ts` while the c3 live server is running. Individual page URLs identify the port actually captured; an isolated port may be used while an independent tester owns :4343.

**Scope and honesty:** These are fresh screenshots of real pages in headless Microsoft Edge with disposable profiles, not rendered fixtures. GitHub API calls verify the stored grants' account IDs before the product Identity API issues browser sessions. This reuses the grants; it does not exercise a new device-flow sign-in. Historical sessions/PRs are explicitly labeled retrospective and are not a fresh execution of their scenario. No SQL inserts, fake SDK responses, new sign-ins, or other contestants' PR mutations are used.

Screenshots show the state at capture time. A screenshot of a completed transcript cannot prove an earlier transient state, cancellation fence, isolation property, or HTTP response by itself. See `observations.json` and the linked prior raw evidence for those distinctions.

**Restart-authorship mode:** Set `C3_CAPTURE_RESTART_AUTHORSHIP=1` and `C3_CAPTURE_REVISION` to the tested full source SHA, then run the producer. It prepares a real checkpoint and waits for the operator's single deployment; it never restarts the server itself. Resume an interrupted producer against the same saved sessions/build with `C3_CAPTURE_RESTART_AUTHORSHIP_RESUME=1`; this does not create another checkpoint or deploy. The original producer selected an intent before its PR number was assigned; the already-recorded confirmed pre-restart snapshot identifies PR54. The corrected observer finished against that same PR without operator repair, review, merge or another restart. The failure below remains part of the evidence.

## s1-shared-session

- Sign-in page: [screenshot](s1-shared-session/01-sign-in-page.png). Page: https://192.168.1.55:4343/login.
- Device-flow sign-in not repeated. **No new sign-in is allowed. Existing stored grants are verified against GitHub and reused through product Identity.createBrowserSession, not via a new browser login.**
- Sign-in page: [screenshot](s1-shared-session/01-sign-in-page-mxz43ayq.png). Page: https://192.168.1.55:4343/login.
- Device-flow sign-in not repeated. **No new sign-in is allowed. Existing stored grants are verified against GitHub and reused through product Identity.createBrowserSession, not via a new browser login.**

## s4-copilot-revocation

- Real revocation. **SKIPPED: the user's GitHub-side revoke is not authorized yet. Service-rejection regression coverage is not a live revoke; no stored token is deleted or overwritten.**
- Real revocation. **SKIPPED: the user's GitHub-side revoke is not authorized yet. Service-rejection regression coverage is not a live revoke; no stored token is deleted or overwritten.**

## s3-stop-resume

- Alice stops her question and Bob's queued task completes: [screenshot](s3-stop-resume/01-stopped.png). Page: https://192.168.1.55:4343/sessions/99abc3b9-a273-42d8-b921-bebd4626347f.
- The stopped run resumes only on Alice's request and finishes after her answer: [screenshot](s3-stop-resume/02-resumed-after-restart.png). Page: https://192.168.1.55:4343/sessions/99abc3b9-a273-42d8-b921-bebd4626347f.

## s2-restart-authorship

- Alice is running in a real container; Bob claims, queues and receives HTTP 403 for Stop: [screenshot](s2-restart-authorship/01-queued.png). Page: https://192.168.1.55:4343/sessions/2d4326b5-1652-4506-8e53-0f004b065890.
- The same pre-restart cookie opens the recovered Alice task with a fresh attempt: [screenshot](s2-restart-authorship/02-recovered.png). Page: https://192.168.1.55:4343/sessions/2d4326b5-1652-4506-8e53-0f004b065890.
- Producer resumes observation of the same recovered task without another deployment: [screenshot](s2-restart-authorship/02-recovered-mxz43ayq.png). Page: https://192.168.1.55:4343/sessions/2d4326b5-1652-4506-8e53-0f004b065890.
- Alice's original PR merges with Alice-authored pre/post-restart commits; Bob's queued task completes: [screenshot](s2-restart-authorship/03-merged.png). Page: https://192.168.1.55:4343/sessions/2d4326b5-1652-4506-8e53-0f004b065890.

## capture-status

- Capture stopped. **Command failed: gh pr view null -R dunalduck0/archon-lite-arena-c3 --json state,headRefOid,mergeCommit,author,commits,files
no pull requests found for branch "null"
**
