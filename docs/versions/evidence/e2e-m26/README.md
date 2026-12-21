# Live Ubuntu browser walkthrough

Capture started: 2026-12-21T21:27:18.036Z. Product revision: `98c4018b7129e1f403bd850232c5eccc9b263ae1`. Server: https://192.168.1.55:4343.

Producer: [`test/e2e/live-scenario-screenshots.ts`](../../../../test/e2e/live-scenario-screenshots.ts). Run from the repository root with `node test/e2e/live-scenario-screenshots.ts` while the c3 live server is running. Individual page URLs identify the port actually captured; an isolated port may be used while an independent tester owns :4343.

**Scope and honesty:** These are fresh screenshots of real pages in headless Microsoft Edge with disposable profiles, not rendered fixtures. GitHub API calls verify the stored grants' account IDs before the product Identity API issues browser sessions. This reuses the grants; it does not exercise a new device-flow sign-in. Historical sessions/PRs are explicitly labeled retrospective and are not a fresh execution of their scenario. No SQL inserts, fake SDK responses, new sign-ins, or other contestants' PR mutations are used.

Screenshots show the state at capture time. A screenshot of a completed transcript cannot prove an earlier transient state, cancellation fence, isolation property, or HTTP response by itself. See `observations.json` and the linked prior raw evidence for those distinctions.

## s1-shared-session

- Sign-in page: [screenshot](s1-shared-session/01-sign-in-page.png). Page: https://192.168.1.55:4343/login.
- Device-flow sign-in not repeated. **No new sign-in is allowed. Existing stored grants are verified against GitHub and reused through product Identity.createBrowserSession, not via a new browser login.**

## s4-copilot-revocation

- Real revocation. **SKIPPED: the user's GitHub-side revoke is not authorized yet. Service-rejection regression coverage is not a live revoke; no stored token is deleted or overwritten.**

## s8-pr-repair

- The agent opens its own real PR; the session records the PR link: [screenshot](s8-pr-repair/01-pr-opened.png). Page: https://192.168.1.55:4343/sessions/43853c5c-2a34-4a06-b267-b98d42a69e57.
- New PR on GitHub before repair: [screenshot](s8-pr-repair/02-github-open.png). Page: https://github.com/dunalduck0/archon-lite-arena-c3/pull/9.
- The initial published SHA has an actual failed GitHub Actions check: [screenshot](s8-pr-repair/02a-real-ci-failure.png). Page: https://192.168.1.55:4343/sessions/43853c5c-2a34-4a06-b267-b98d42a69e57.
- Agent pushes a new commit after GitHub CI failure: [screenshot](s8-pr-repair/03-ci-repaired.png). Page: https://192.168.1.55:4343/sessions/43853c5c-2a34-4a06-b267-b98d42a69e57.
- Agent repairs requested changes on the same PR: [screenshot](s8-pr-repair/04-review-repaired.png). Page: https://192.168.1.55:4343/sessions/43853c5c-2a34-4a06-b267-b98d42a69e57.
- GitHub shows initial, CI-repair and review-repair commits: [screenshot](s8-pr-repair/05-github-repair-commits.png). Page: https://github.com/dunalduck0/archon-lite-arena-c3/pull/9/commits.
- Passing repaired head waits for required review without occupying a model slot: [screenshot](s8-pr-repair/06-waiting-for-approval.png). Page: https://192.168.1.55:4343/sessions/43853c5c-2a34-4a06-b267-b98d42a69e57.
- Agent-addressed inline conversations. **3 conversations are resolved; Bob's requested thread contains an Alice reply. The proof driver only read their state and did not resolve any conversation.**
- Bob genuinely approves the repaired current SHA on GitHub: [screenshot](s8-pr-repair/07-approval.png). Page: https://github.com/dunalduck0/archon-lite-arena-c3/pull/9.
- The real agent merges the repaired, approved PR: [screenshot](s8-pr-repair/08-github-merged.png). Page: https://github.com/dunalduck0/archon-lite-arena-c3/pull/9.
- Session PR menu updates to merged green: [screenshot](s8-pr-repair/09-merged-green.png). Page: https://192.168.1.55:4343/sessions/43853c5c-2a34-4a06-b267-b98d42a69e57.

## s9-uncertain-merge

- Not exercised by this S8 capture. **The production service has no forced-response-loss preload. A successful ordinary merge is not proof of uncertain-outcome reconciliation; previous S9 captures remain historical evidence only.**
