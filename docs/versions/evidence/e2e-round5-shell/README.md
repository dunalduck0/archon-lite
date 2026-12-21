# Live Ubuntu browser walkthrough

Capture started: 2026-12-21T23:08:28.272Z. Product revision: `cbe8266b37ffca198169564f88a8adc30dce005d`. Server: https://192.168.1.55:4343.

Producer: [`test/e2e/live-scenario-screenshots.ts`](../../../../test/e2e/live-scenario-screenshots.ts). Run from the repository root with `node test/e2e/live-scenario-screenshots.ts` while the c3 live server is running. Individual page URLs identify the port actually captured; an isolated port may be used while an independent tester owns :4343.

**Scope and honesty:** These are fresh screenshots of real pages in headless Microsoft Edge with disposable profiles, not rendered fixtures. GitHub API calls verify the stored grants' account IDs before the product Identity API issues browser sessions. This reuses the grants; it does not exercise a new device-flow sign-in. Historical sessions/PRs are explicitly labeled retrospective and are not a fresh execution of their scenario. No SQL inserts, fake SDK responses, new sign-ins, or other contestants' PR mutations are used.

Screenshots show the state at capture time. A screenshot of a completed transcript cannot prove an earlier transient state, cancellation fence, isolation property, or HTTP response by itself. See `observations.json` and the linked prior raw evidence for those distinctions.

## s1-shared-session

- Sign-in page: [screenshot](s1-shared-session/01-sign-in-page.png). Page: https://192.168.1.55:4343/login.
- Device-flow sign-in not repeated. **No new sign-in is allowed. Existing stored grants are verified against GitHub and reused through product Identity.createBrowserSession, not via a new browser login.**

## s4-copilot-revocation

- Real revocation. **SKIPPED: the user's GitHub-side revoke is not authorized yet. Service-rejection regression coverage is not a live revoke; no stored token is deleted or overwritten.**

## s7-shell

- Bob's exact pipeline ends finished: [screenshot](s7-shell/01-bob-pipeline.png). Page: https://192.168.1.55:4343/sessions/af39a1ec-c5d7-47f9-b6cc-708a5f421b33.
- Bob's compound isolation probe ends finished: [screenshot](s7-shell/02-bob-isolation.png). Page: https://192.168.1.55:4343/sessions/af39a1ec-c5d7-47f9-b6cc-708a5f421b33.
- Alice's literal node --test ends finished: [screenshot](s7-shell/03-alice-node-test.png). Page: https://192.168.1.55:4343/sessions/344aa653-70a9-4cfe-b8e3-0c9096f9d043.
