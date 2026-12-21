# Live Ubuntu browser walkthrough

Capture started: 2026-12-21T22:31:06.962Z. Product revision: `802ee4bbf45a9369c449bd1cc76f418d80bd110f`. Server: https://192.168.1.55:4343.

Producer: [`test/e2e/live-scenario-screenshots.ts`](../../../../test/e2e/live-scenario-screenshots.ts). Run from the repository root with `node test/e2e/live-scenario-screenshots.ts` while the c3 live server is running. Individual page URLs identify the port actually captured; an isolated port may be used while an independent tester owns :4343.

**Scope and honesty:** These are fresh screenshots of real pages in headless Microsoft Edge with disposable profiles, not rendered fixtures. GitHub API calls verify the stored grants' account IDs before the product Identity API issues browser sessions. This reuses the grants; it does not exercise a new device-flow sign-in. Historical sessions/PRs are explicitly labeled retrospective and are not a fresh execution of their scenario. No SQL inserts, fake SDK responses, new sign-ins, or other contestants' PR mutations are used.

Screenshots show the state at capture time. A screenshot of a completed transcript cannot prove an earlier transient state, cancellation fence, isolation property, or HTTP response by itself. See `observations.json` and the linked prior raw evidence for those distinctions.

## s1-shared-session

- Sign-in page: [screenshot](s1-shared-session/01-sign-in-page.png). Page: https://192.168.1.55:4343/login.
- Device-flow sign-in not repeated. **No new sign-in is allowed. Existing stored grants are verified against GitHub and reused through product Identity.createBrowserSession, not via a new browser login.**

## s4-copilot-revocation

- Real revocation. **SKIPPED: the user's GitHub-side revoke is not authorized yet. Service-rejection regression coverage is not a live revoke; no stored token is deleted or overwritten.**

## s8b-three-repairs

- Review repair 1 is published without replacing remote history: [screenshot](s8b-three-repairs/01-repair.png). Page: https://192.168.1.55:4343/sessions/eb8ade94-16c1-4687-be55-26334b1bccc8.
- Review repair 2 is published without replacing remote history: [screenshot](s8b-three-repairs/02-repair.png). Page: https://192.168.1.55:4343/sessions/eb8ade94-16c1-4687-be55-26334b1bccc8.
- Review repair 3 is published without replacing remote history: [screenshot](s8b-three-repairs/03-repair.png). Page: https://192.168.1.55:4343/sessions/eb8ade94-16c1-4687-be55-26334b1bccc8.
- Three repairs complete; the fourth request, not the third, exhausts the shared budget: [screenshot](s8b-three-repairs/04-blocked-on-fourth.png). Page: https://192.168.1.55:4343/sessions/eb8ade94-16c1-4687-be55-26334b1bccc8.
