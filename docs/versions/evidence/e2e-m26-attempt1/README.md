# Live Ubuntu browser walkthrough

Capture started: 2026-12-21T21:06:11.520Z. Product revision: `80cce026d43db6b1170f1d5eff42274a4c4fb0a1`. Server: https://192.168.1.55:4343.

Producer: [`test/e2e/live-scenario-screenshots.ts`](../../../../test/e2e/live-scenario-screenshots.ts). Run from the repository root with `node test/e2e/live-scenario-screenshots.ts` while the c3 live server is running. Individual page URLs identify the port actually captured; an isolated port may be used while an independent tester owns :4343.

**Scope and honesty:** These are fresh screenshots of real pages in headless Microsoft Edge with disposable profiles, not rendered fixtures. GitHub API calls verify the stored grants' account IDs before the product Identity API issues browser sessions. This reuses the grants; it does not exercise a new device-flow sign-in. Historical sessions/PRs are explicitly labeled retrospective and are not a fresh execution of their scenario. No SQL inserts, fake SDK responses, new sign-ins, or other contestants' PR mutations are used.

Screenshots show the state at capture time. A screenshot of a completed transcript cannot prove an earlier transient state, cancellation fence, isolation property, or HTTP response by itself. See `observations.json` and the linked prior raw evidence for those distinctions.

## s1-shared-session

- Sign-in page: [screenshot](s1-shared-session/01-sign-in-page.png). Page: https://192.168.1.55:4343/login.
- Device-flow sign-in not repeated. **No new sign-in is allowed. Existing stored grants are verified against GitHub and reused through product Identity.createBrowserSession, not via a new browser login.**

## s4-copilot-revocation

- Real revocation. **SKIPPED: the user's GitHub-side revoke is not authorized yet. Service-rejection regression coverage is not a live revoke; no stored token is deleted or overwritten.**

## s8-pr-repair

- The agent opens its own real PR; the session records the PR link: [screenshot](s8-pr-repair/01-pr-opened.png). Page: https://192.168.1.55:4343/sessions/15089b49-d19b-48f9-845e-a7ef10debbb9.
- New PR on GitHub before repair: [screenshot](s8-pr-repair/02-github-open.png). Page: https://github.com/dunalduck0/archon-lite-arena-c3/pull/7.
- The initial published SHA has an actual failed GitHub Actions check: [screenshot](s8-pr-repair/02a-real-ci-failure.png). Page: https://192.168.1.55:4343/sessions/15089b49-d19b-48f9-845e-a7ef10debbb9.
- Agent pushes a new commit after GitHub CI failure: [screenshot](s8-pr-repair/03-ci-repaired.png). Page: https://192.168.1.55:4343/sessions/15089b49-d19b-48f9-845e-a7ef10debbb9.

## capture-status

- Capture stopped. **S8 run blocked: Pushed the fix (head 2502fdf, local test passed). The thread replies are unconfirmed: the first reply returned an incomplete-observation error, the second was rejected because of that unconfirmed write, and the PR status read also fails. I can't tell whether the first reply posted, so I'm not retrying it.
Next action: Check PR #7 threads PRRT_kwDOWcQkas7HOXMm and PRRT_kwDOWcQkas7HOXNg to see whether my replies posted. Then resume the run to post any missing replies (the 60s test is kept intentionally) and resolve the addressed threads.**
