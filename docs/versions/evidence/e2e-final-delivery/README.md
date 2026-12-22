# Live Ubuntu browser walkthrough

Capture started: 2026-12-22T10:43:07.677Z. Product revision: `43e27faea9efb24ef9a7f0e53f4c1b30e8a6c1f2`. Server: https://192.168.1.55:4343.

Producer: [`test/e2e/live-scenario-screenshots.ts`](../../../../test/e2e/live-scenario-screenshots.ts). Run from the repository root with `node test/e2e/live-scenario-screenshots.ts` while the c3 live server is running. Individual page URLs identify the port actually captured; an isolated port may be used while an independent tester owns :4343.

This capture specifically used the following PowerShell environment, not the
producer's historical default walkthrough. Do not rerun it while an
independent tester owns the frozen build.

```powershell
$env:C3_CAPTURE_TRUSTED_REVIEWER="1"
$env:C3_CAPTURE_REVISION="43e27faea9efb24ef9a7f0e53f4c1b30e8a6c1f2"
node test\e2e\live-scenario-screenshots.ts
```

Result: [dunalduck0/archon-lite-arena-c3#47](https://github.com/dunalduck0/archon-lite-arena-c3/pull/47)
merged after one agent-owned review-note repair and exact-head bot approval.
The driver did not post a review, repair files or merge. Initial CI was green;
the separate failing-CI and three-repair proofs remain in the acceptance index.
Bob's final pipeline also passed. S4 remains explicitly deferred and UNTESTED.

**Scope and honesty:** These are fresh screenshots of real pages in headless Microsoft Edge with disposable profiles, not rendered fixtures. GitHub API calls verify the stored grants' account IDs before the product Identity API issues browser sessions. This reuses the grants; it does not exercise a new device-flow sign-in. Historical sessions/PRs are explicitly labeled retrospective and are not a fresh execution of their scenario. No SQL inserts, fake SDK responses, new sign-ins, or other contestants' PR mutations are used.

Screenshots show the state at capture time. A screenshot of a completed transcript cannot prove an earlier transient state, cancellation fence, isolation property, or HTTP response by itself. See `observations.json` and the linked prior raw evidence for those distinctions.

## s1-shared-session

- Sign-in page: [screenshot](s1-shared-session/01-sign-in-page.png). Page: https://192.168.1.55:4343/login.
- Device-flow sign-in not repeated. **No new sign-in is allowed. Existing stored grants are verified against GitHub and reused through product Identity.createBrowserSession, not via a new browser login.**

## s4-copilot-revocation

- Real revocation. **SKIPPED: the user's GitHub-side revoke is not authorized yet. Service-rejection regression coverage is not a live revoke; no stored token is deleted or overwritten.**

## trusted-reviewer

- Agent opens its own PR before the trusted reviewer decision: [screenshot](trusted-reviewer/01-pr-opened.png). Page: https://192.168.1.55:4343/sessions/4a4f77f0-e803-48c4-bd5b-ade2a5e64ed5.
- Trusted default-branch reviewer requests the missing acceptance note: [screenshot](trusted-reviewer/02-requested-changes.png). Page: https://192.168.1.55:4343/sessions/4a4f77f0-e803-48c4-bd5b-ade2a5e64ed5.
- Agent's same-PR trusted-reviewer delivery ends finished: [screenshot](trusted-reviewer/03-final.png). Page: https://192.168.1.55:4343/sessions/4a4f77f0-e803-48c4-bd5b-ade2a5e64ed5.
- Fresh merged PR mark appears on Home: [screenshot](trusted-reviewer/04-home-mark.png). Page: https://192.168.1.55:4343/.
- Bob's exact pipeline still works after final deployment: [screenshot](trusted-reviewer/05-bob-shell.png). Page: https://192.168.1.55:4343/sessions/1dc6e421-8c7b-4058-a52b-b33186965459.
