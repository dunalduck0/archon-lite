# Decisions log (c1)

Every question `talk-feature` and `plan-feature` asked, and every approval gate, answered by the main session as the user's proxy. Answers are guided by the v1.0 target in `docs/target/` and the c1 roadmap.

## v0.1 — local web chat on Windows

Up-front brief (given to `talk-feature` before it asked): `npm start` on Windows serving http://127.0.0.1:4100; New session box and session list; streaming replies; in-memory state only; one turn at a time per session ("busy" otherwise); chat-only agent with every SDK permission denied; loopback only and no sign-in; escaped text, OS theme; TypeScript on Node with type stripping, `node:http`, SSE; components Web and Sessions with a narrow SDK adapter; three environments (Windows dev, GitHub Actions CI, Ubuntu unused until v0.2); the repository's own no-PR workflow.

| # | Question (talk-feature) | Answer |
|---|---|---|
| 1 | "Failed" state vs "returns to idle" — how do both hold? | Accept proposal: the list shows "failed" while the last turn failed; the session accepts new messages like idle. |
| 2 | Binding to 127.0.0.1 doesn't stop other websites (cross-site posts, DNS rebinding). Reject foreign `Host` and cross-site posts? | Yes: reject foreign `Host` and cross-origin posts. |
| 3 | Denying permission requests may not stop built-in read tools. Start sessions with built-in tools off and an empty working folder? | Yes; keep deny-all as second guard; the live smoke must prove a file read or command is not carried out. |
| 4 | Workflow, server limits (port from `ARCHON_PORT`, 20,000-character prompts, UUIDs, 80-character titles, forms work without JS), one client per process, four error categories, partial text kept, SDK files left in place, `npm test` / `npm run test:e2e` / `npm run smoke:live`. | All accepted. |
| 5 | Design is ~2,100 words, above the 1,200–1,800 aim. Cut "Why these boundaries"? | Keep as written. |
| Gate | Approve AGENTS.md, docs/pr-workflow.md and design.md as written? | Approved. |

| Gate | plan-feature: approve plan (M-01 form chat + SDK safety, M-02 live SSE + Edge e2e)? | Approved. |
| Impl | code-feature M-02 found the lockfile resolved to a private Azure DevOps feed; CI on GitHub could not fetch it. | Rewrite every `resolved` URL to registry.npmjs.org (same integrity hashes); `npm ci` verified. Keep this rule after each install. |
