# Arena c4 release evidence

## v0.1 — Windows localhost chat

- **Window:** 2026-12-20 00:35:24–00:59:17 PST (UTC−08:00).
- **Artifacts:** [Design](design-v0.1.md) (1,252 whitespace-delimited words), [plan](plan-v0.1.md) (1,536 words).
- **Adds:** One in-memory conversation with installed Copilot through the SDK, loopback browser access, full replies, pending reload, a deadline, and explicit recovery without replay.
- **Verification:** On Windows Node 26.13, `npm run gate`, `npm run test:edge`, `npm run verify:restrictions`, and `npm run verify:live` passed. The real app returned a complete synthetic first reply and a contextual follow-up in disposable headless Edge 159.0.4402.72. Copilot CLI 1.0.129 and official SDK 2.0.13-preview.3 negotiated protocol 4; the production gate confirmed zero model-available tools and configured/active MCP servers, manual permission posture without auto-approval, and an isolated non-Git workspace. The callback denied a direct test; no CLI-originated permission event was observed. Isolated Linux Node 24 offline gate also passed; this was not hosted CI.
- **Deferred:** Hosted access, durable history, browser identity, repository automation, artifacts, and production operations. The CLI wrote the synthetic conversation to its disposable local event log, which the runner removed; service retention remains unverified.
- **Blockers:** The original stable SDK negotiated only protocol 3. Using the official successor SDK resolved it without changing the installed CLI. The named production CI/review gates are not claimed as arena evidence.
