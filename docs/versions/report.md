# Arena c1 report

Contestant c1 (Claude Opus 5.5). Branch `arena/c1-opus`. One commit per version.

## v0.1: local web chat with the Copilot SDK

- **Adds:** a Node server on Windows (127.0.0.1) with a web page in Edge: start a session, send messages, see replies stream live (SSE), session list with states (idle, working, failed). In-memory state. SDK runs as the logged-in Copilot user with built-in tools off, an empty working folder and deny-all permissions. Host/Origin checks block other websites.
- **Start / end:** 2026-12-20 00:50 → 01:50.
- **Words:** design 2,234; plan 2,216 (including progress log).
- **Evidence:**
  - `npm test`: typecheck + 61 offline tests, 61 pass, 0 fail.
  - `npm run test:e2e`: 6 headless Edge tests (disposable profile), 6 pass.
  - `npm run smoke:live`: real SDK reply; a file-read/command attempt is not carried out.
  - Live end-to-end in headless Edge against the real SDK: new session with a random nonce prompt, reply containing the nonce appeared (`LIVE_REPLY_OK`).
- **Deferred:** Markdown rendering, theme menu, persistence (v0.2), sign-in (v0.4).
- **Blockers / notes:** the generated lockfile pointed at a private Azure DevOps feed; URLs rewritten to registry.npmjs.org so CI can install.
- **Outstanding live proof:** none for this version.
