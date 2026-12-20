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

## v0.2: Ubuntu backend, sessions on disk, LAN access

Brief decisions given to talk-feature (proxy): Ubuntu `homeserver-dev` bound to 192.168.1.55:4110 (no tunnels: forwarding disabled), everything under `~/arena/c1/`, transient systemd user unit `c1-archon`, `npm run deploy` ships the local commit with `git archive` over SSH, one JSON file per session written atomically, restart keeps sessions and resumes SDK context via `resumeSession`, SDK state under the data folder if auth still works, single logged-in host user, interim access key off loopback (cookie, hashed tokens, rate limit), `npm run test:remote` with headless Edge from Windows.

| # | Proposal (talk-feature) | Answer |
|---|---|---|
| 1–3 | Separate components: Session store (C-05 `src/store/`), Access (C-06 `src/access/`), Deploy (C-07 `scripts/`). | Accepted. |
| 4 | `ARCHON_HOST` must be IPv4, not 0.0.0.0; bad host/port exits with one line. | Accepted. |
| 5–9 | Save on Ctrl+C/SIGTERM; partial reply saved at most every 5 s; "running" loads as failed with restart notice; SDK session ID saved on open; per-session serialized saves with retry. | Accepted. |
| 10–12 | Resume-failure notice text; `openConversation({ resumeId? })`; sign-in/network failures keep the resume for next send, other failures start fresh. | Accepted. |
| 13–14 | SDK home `<dataDir>/copilot`; working folder `<dataDir>/workspace` (Windows smoke must show no repo files leak). | Accepted. |
| 15–20 | `npm ci --omit=dev` with cache in `~/arena/c1/npm-cache`; releases folder keeping 3; absolute Node path in unit; 30 s health wait, no auto-rollback; restart re-creates the transient unit; warn about uncommitted changes. | Accepted. |
| 21–29 | Access key 32 random bytes; token hashes in `access-tokens.json`; cookie `archon_access` 30 days; 10 wrong keys/60 s → 429; 401 form/plain text; 303 to `/`; fixed messages; unstyled form; `/healthz` open but Host-checked. | Accepted. |
| 30–32 | Versioned session files, strict file-name/ID match; `[test:remote]` sessions stay; live smoke checks resumed conversation has no tools. | Accepted. |
| 33–34 | Invariants A-09…A-13; PR workflow adds Ubuntu checks before push. | Accepted. |
| Gate | Approve design.md, AGENTS.md, pr-workflow.md for v0.2? | Approved. |

## v0.3: PostgreSQL replaces disk on Ubuntu

Brief decisions (proxy): `postgres:17-alpine` in rootless Docker as `c1-pg` (1 GB cap, 127.0.0.1:4132, volume `c1-pgdata`), password in a 0600 file read via `ARCHON_DATABASE_PASSWORD_FILE`, `pg` as the only new dependency, real `sessions`/`messages`/`access_tokens` tables with numbered forward-only migrations, store interface unchanged, Ubuntu uses Postgres while Windows dev keeps the file store, `npm run test:pg` in CI (service container) and on Ubuntu (`c1_test`), one-time idempotent import of v0.2 files (folder renamed, never deleted), verification adds import check and a `c1-pg` restart check.

| # | Proposal (talk-feature) | Answer |
|---|---|---|
| 1–2 | Store gains `loadTokens()`/`addToken()`; Access caches token hashes in memory so a DB outage signs nobody out. | Accepted. |
| 3 | Notices carry a kind for the `notice_kind` column. | Accepted. |
| 4–5 | Refuse a database URL containing a password; `/healthz` never queries the DB. | Accepted. |
| 6–7 | Postgres store and import are separate components; saves upsert the session row and insert only new messages. | Accepted. |
| 8 | Pool of 5, 5 s connect/statement timeouts, dropped idle connections never crash. | Accepted. |
| 9 | Tokens file renamed after import; imported rows take last activity as created time. | Accepted. |
| 10–13 | Deploy runs `db up` first; `db up` idempotent with 60 s readiness wait and password via mounted file; `db status`/`db stop` keep the volume; `remote -- db test`. | Accepted. |
| 14 | `test:pg` refuses databases not ending in `_test`. | Accepted. |
| 15–16 | `test:remote` checks imported IDs and a DB stop/start while the service runs. | Accepted. |
| 17–18 | Fail if the 1 GB cap is refused; fall back to `ALTER ROLE` if the password file can't be read in the container. | Accepted. |
| 19 | CI uses a fixed throwaway DB password in `ci.yml`. | Accepted (test-only, not a secret). |
| Gate | Approve design.md, AGENTS.md, pr-workflow.md for v0.3? | Approved. |
