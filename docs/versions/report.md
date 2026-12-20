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

## v0.2: Ubuntu backend, sessions on disk, LAN access

- **Adds:** the server runs on Ubuntu `homeserver-dev` as the transient systemd user unit `c1-archon` on http://192.168.1.55:4110, deployed from Windows with `npm run deploy` (git archive of the local commit over SSH, releases folder + atomic `app` symlink, health check, keep 3 releases) and managed with `npm run remote -- status|stop|logs|restart`. Sessions are saved as one JSON file each (atomic temp+rename) under `~/arena/c1/data`, reload on start, and a turn cut off by a restart shows its partial text plus a notice. Follow-ups after a restart resume the SDK conversation (`resumeSession`) so the agent keeps context. SDK state, cache and temp live under `~/arena/c1`. An interim access key (cookie with hashed 30-day tokens, rate-limited) protects the LAN listener until GitHub sign-in. A 90 s "no new text" idle timeout on live turns.
- **Start / end:** 2026-12-20 01:50 → 04:45.
- **Words:** design 3,167; plan 6,550 (incl. progress logs for M-01…M-07).
- **Evidence:**
  - `npm test`: 148 pass, 0 fail (Windows); also 115/115 on Ubuntu during M-05.
  - `npm run test:e2e`: 9/9 headless Edge (incl. key form + restart keeps sign-in).
  - `npm run smoke:live` (Windows) and `node scripts/smoke-ubuntu.ts --deployed` (Ubuntu): real replies, resume keeps context, no tools, empty workspace, auth works with Copilot home in the data folder.
  - `npm run test:remote` from Windows headless Edge against 192.168.1.55:4110: key form → sign-in → real reply → service restart (systemd InvocationID changed) → same history without the key → follow-up recalled a code word. Passed 3 times (2 by the agent, 1 by me).
  - CI for v0.1 green on GitHub Actions.
- **Deferred:** survive host reboot (transient unit); open-conversation timeout; live proof of the idle timeout (no stall reproduced).
- **Blockers / notes:** SSH tunnels are disabled, so the LAN address is used; plain HTTP on the LAN (key + cookie in clear) until v0.4 HTTPS.
- **Outstanding live proof:** none beyond the stall timeout.
