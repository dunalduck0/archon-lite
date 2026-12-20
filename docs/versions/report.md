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

## v0.3: PostgreSQL replaces disk on Ubuntu

- **Adds:** a PostgreSQL 17 container `c1-pg` (rootless Docker, `postgres:17-alpine` pinned by digest, 1 GB memory cap, 127.0.0.1:4132, volume `c1-pgdata`, password file 0600) stores sessions, messages and access tokens with numbered migrations (`src/store/migrations`). `ARCHON_STORE=postgres|file` selects the store; Windows dev keeps the file store. A one-time import moved the v0.2 JSON files into Postgres after a backup tarball. `npm run remote -- db up|status|stop|test` manages the database; a database outage gives a clear error and the service catches up when Postgres returns. CI runs `test:pg` against a Postgres service container.
- **Start / end:** 2026-12-20 04:45 → 05:55.
- **Words:** design 3,070; plan 9,954 (incl. collapsed history and M-08…M-10 progress logs).
- **Evidence:**
  - `npm test`: 176 pass, 0 fail (Windows).
  - `npm run test:e2e`: 9/9 headless Edge.
  - `test:pg` 23/23 on Ubuntu against `c1_test` (`npm run remote -- db test`).
  - Import on the live data: 6 sessions, 22 messages, 6 tokens; backup `~/arena/c1/backups/v0.2-data-20261220T134839Z.tgz`.
  - `npm run test:remote` (headless Edge → 192.168.1.55:4110) passed 3 times (2 by the agent, 1 by me): key form → sign-in → real reply → restart (new instance) → same history → follow-up recalled the code word → 6 imported v0.2 sessions listed → `c1-pg` stopped under the running service, outage reply shown, Postgres back + restart → same 8 messages.
  - `node scripts/smoke-ubuntu.ts --deployed`: real reply via the deployed release.
- **Deferred:** scheduled backups and restore drill (v1.0 operations); survival across a host reboot (transient units); pgvector not needed (target uses full-text search).
- **Blockers / notes:** none. Another contestant's container shares the Docker host; only `c1-` objects were touched.
- **Outstanding live proof:** none new.

## v0.4: GitHub sign-in (owner only), HTTPS, per-user SDK credentials

- **Adds:** GitHub OAuth web flow (state + PKCE) that admits only the owner's numeric GitHub ID; everyone else gets a "not admitted" page. Browser sessions use hashed `__Host-` cookies (30 days) with a CSRF-protected sign-out, an account menu, a route gate on every request, and live streams re-checked. The interim access key is gone. The OAuth token is encrypted at rest (AES-256-GCM, `secret-key` 0600). Each user gets their own Copilot SDK client (`useLoggedInUser:false`, `gitHubToken`) and Copilot home; every turn runs on the session **author's** token with no host fallback, and fixed notices for missing or rejected credentials. HTTPS only on 192.168.1.55:4143 with a self-signed cert (SAN IP); plain 4110 retired. Migration 002 (users, browser_sessions, author → owner; access_tokens dropped). Deploy creates the cert/secret, checks the owner guard and runs `c1-oauth-standin` on 4144.
- **Start / end:** 2026-12-20 05:55 → 08:25 (about 1 h lost to a DNS outage on the Windows host mid-M-12).
- **Words:** design 3,995; plan 12,746 (incl. collapsed history and M-11…M-13 progress logs).
- **Evidence:**
  - `npm test`: 210 pass, 0 fail (Windows).
  - `npm run test:e2e`: 10/10 headless Edge over loopback HTTPS (sign-in, not-admitted, cancel, sign-out, `__Host-` cookie over loopback HTTP).
  - `npm run smoke:live` (Windows, real SDK with `gh auth token` in memory): per-user reply, resume recalls context, bad token → `not-signed-in` notice, tools off, conversation saved under `copilot/users/<id>`.
  - `test:pg` 25/25 on Ubuntu (3 runs) and `remote -- db test` 25/25.
  - `npm run test:remote` (headless Edge → https://192.168.1.55:4143) passed 3 times (2 by the agent, 1 by me): pinned HTTPS health, 4110 closed, signed-out redirect, sign-in through the stand-in as dunalduck0 with **real** `GET /user` on api.github.com, all sessions authored by owner 51274745 (SQL), pre-deploy v0.3 session resumed and recalled its code word (moved Copilot home), real reply on the owner's token, restart with the same cookie and history, follow-up recall, `c1-pg` stop/start catch-up, forged cross-site and token-less sign-outs refused (403), sign-out works.
  - `node scripts/smoke-ubuntu.ts --deployed` passed.
  - Backups before migration 002: `~/arena/c1/backups/v0.3-data-20261220T161105Z.tgz` and `v0.3-archon-20261220T161105Z.sql`.
- **Deferred:** themes (UI §4); members, approval and the 10-account limit (v0.9); token expiry/refresh beyond "rejected token → sign in again"; survival across a host reboot.
- **Blockers / notes:** a DNS outage on the Windows host stopped the M-12 agent; its partial work was kept and finished. Found and fixed a flaky sign-in caused by port 4190 (a fetch "bad port"); no service uses 4190.
- **Outstanding live proof:** a real registered GitHub OAuth app (real client ID and secret, github.com authorize/token endpoints, Copilot accepting that app's token); a real CA-issued certificate. **Risk while the stand-in runs:** anyone on the LAN who can reach 4143/4144 can sign in as the owner; the stand-in is stopped at the end of the night.
