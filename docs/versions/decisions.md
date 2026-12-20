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

## v0.4: GitHub sign-in (owner only), HTTPS, per-user SDK credentials

Brief decisions (proxy): GitHub OAuth web flow with state + PKCE, admit only `ARCHON_OWNER_GITHUB_ID` (numeric ID), "not admitted" page otherwise; access key (C-06) retired and `access_tokens` replaced by browser sessions (`__Host-` cookie, hashed, 30 days, CSRF-protected sign-out); HTTPS only on 192.168.1.55:4143 with a self-signed cert (SAN IP), plain 4110 retired; OAuth token encrypted at rest (AES-256-GCM, `secret-key` 0600); one SDK client per user with `useLoggedInUser:false` + `gitHubToken`, turns use the author's client only, no fallback; v0.3 sessions assigned to the owner; Copilot home per user with the old home moved to the owner; fake GitHub for tests; `c1-oauth-standin` on 4144 issuing the real `gh auth token` so `/user` and Copilot are proven live (only the OAuth app redirect is stood in); themes, members, real cert and real OAuth app deferred.

| # | Proposal (talk-feature) | Answer |
|---|---|---|
| 1–2 | TLS required off 127.0.0.1; GitHub URLs may be `http:` only on loopback or `ARCHON_HOST` (stand-ins). | Accepted. |
| 3 | Move `<dataDir>/copilot` once into `users/<ownerId>/` (0700); failed move stops startup, rerun completes. | Accepted. |
| 4 | Open routes `/healthz`, `/static/*`, `/signin`, `POST /auth/github`, callback; other GET → 303 `/signin`, else 401. | Accepted. |
| 5 | Live stream re-checked on open, before each event, every 60 s. | Accepted. |
| 6–7 | Account menu is `<details>`; CSP allows avatars only from `avatars.githubusercontent.com`, else initial letter. | Accepted. |
| 8–10 | Token looked up per turn; fixed `no-credentials`/`not-signed-in` notices; adapter `openConversation({resumeId?, user})`, changed token → new client, old one retired when idle. | Accepted. |
| 11 | Live smoke takes its token from `gh auth token`, memory only. | Accepted. |
| 12 | File store keeps users/browser sessions in `identity.json` (0600); authorless sessions are the owner's. | Accepted. |
| 13–18 | Deploy creates cert once (P-256, SAN IP, 825 days), client secret once, rewrites `standin-token` under umask 077 each deploy, refuses unless host `gh api user` is the owner; health check over HTTPS pinned to the deployed cert; `remote` covers both units. | Accepted. |
| 19–20 | Migration 002: `users`, `browser_sessions`, drop `access_tokens`, author column set to owner, one transaction; v0.2 import sessions only. | Accepted. |
| 21–27 | Identity API `begin/finish/check/formToken/signOut/tokenFor`; pending sign-in in memory 10 min bound by `__Host-archon_signin`, single use; 10 s GitHub timeouts; non-admitted token discarded; AES-GCM record with GitHub ID as AAD; CSRF token = HMAC of session hash; failed save logs one line. | Accepted. |
| 28–30 | `startFakeGitHub(...)` helper; `npm run standin` on 127.0.0.1:4101 for Windows; Windows e2e over loopback HTTPS with a throwaway cert plus one plain-loopback cookie test. | Accepted. |
| 31–32 | `test:remote` resumes the newest pre-deploy code-word session; read-only SQL check that every session's author is the owner. | Accepted. |
| 33–34 | No extra OAuth scope; stand-in serves plain HTTP on 192.168.1.55:4144. | Accepted. |
| Risk | While the stand-in runs, anyone on the LAN can sign in as the owner via its button (weaker than v0.3's key). | Accepted for the arena; mitigation: the stand-in is stopped at the end of the night and replaced by a real OAuth app (outstanding live proof). |
| Length | Design is 3,976 words (aim ~3,600). | Accepted; still well below the v1.0 target. |
| Gate | Approve design.md and AGENTS.md for v0.4? | Approved. |
| Fix | plan-feature flagged that A-05 forbade pages from holding prompts and replies, which conflicts with C-02 chat pages. | Proxy corrected A-05: signed-in pages show the escaped conversation; logs and diagnostics never hold prompts or replies; secrets are banned everywhere. |
| Plan | M-11 identity core offline, M-12 HTTPS + per-user SDK clients, M-13 deploy + remote verification. Approve? | PLAN APPROVED (user proxy). |

## v0.5: the agent works on a repository in a dev container

Brief decisions (proxy): optional Repository (`owner/repo`) on new sessions, bound for life to author and repo; first-turn clone with the author's token into a per-session worktree on `archon/<short-id>`, no token on disk, hooks disabled; custom SDK tools (list/read/write/edit files confined to the worktree, `run_command` only in the dev container, git status/diff/commit local only, no push); tool entries in the transcript; tool activity counts as progress; one disposable rootless-Docker container per command from pinned `node:24-alpine`, `--network none`, 1 GB/2 CPU/256 pids, cap-drop ALL, only the worktree mounted, no host fallback; stand-in bare repo `c1-fixture/demo` on Ubuntu plus a real read-only clone of `dunalduck0/archon-lite`; Windows has no Docker (fake runner in tests).

| # | Proposal (talk-feature) | Answer |
|---|---|---|
| 1–2 | `ARCHON_GIT_OWNER_URLS` owner→base override (fixture never hits GitHub); `ARCHON_DEVCONTAINER=docker` enables the real runner. | Accepted. |
| 3 | Main prepares `worktrees/`, `gitdirs/`, `git/` (empty hooks/config), refuses non-empty hooks or git < 2.31. | Accepted. |
| 4, 8 | Tool entry = closed `<details>` (name · args · status, escaped `<pre>`), `tool-started`/`tool-finished` events; saved on finish, `interrupted` after restart. | Accepted. |
| 5–7 | Strict repo-name check → `invalid-repository`; 60-minute limit for repository turns; `clone-failed` and `worktree-missing` notices. | Accepted. |
| 9–10 | Exactly `custom:<name>` tools with skipPermission, re-registered on resume, SDK cwd stays the empty workspace; idle timer paused during a tool; throwing tool → "Tool failed." | Accepted. |
| 11–12 | Session files stay format 1; migration 003 adds repository/branch/worktree and tool message fields. | Accepted. |
| 13–14 | Deploy checks git, rootless Docker, image digest; seeds the fixture once; `remote -- status` lists `c1-dc-*`. | Accepted. |
| 15–19 | Clone default branch only into staging then rename (5 min, no submodules/LFS); git dir outside the worktree (`gitdirs/<id>.git` via GIT_DIR/GIT_WORK_TREE); token only as `http.extraHeader` via `GIT_CONFIG_COUNT` on clone, checked absent afterwards; host git ignores system/global config, pager, external diff, textconv, fsmonitor, hooks; local unsigned commits as `login <id+login@users.noreply.github.com>`. | Accepted (git dir outside the worktree is an important hardening; the token check moves to the git dir). |
| 20–22 | Tool caps (list 1,000, read 256 KB, write 1 MB, diff 32 KB, model 32 KB, transcript 4 KB); tools serialized per session; fixed tool error texts. | Accepted. |
| 23–24 | `--user 0:0` under rootless Docker (maps to copilot-dev, no caps), refuse unless rootless; unique container names, startup cleanup of `c1-dc-*` only. | Accepted; recorded as satisfying "non-root" on the host. |
| 25–26 | e2e repository session with scripted tools + fake runner; remote check reruns tests in `c1-dc-<short>-verify`, checks ownership, no leftover containers, token grep counts only. | Accepted. |
| 27 | Allow-listed registry proxy later. | Accepted as deferred. |
| Edit | 10-minute turn cap would kill a 10-minute command → repository turns get 60 minutes (`turnLimitMs`). | Accepted. |
| Open | Private-repo clone with a real OAuth app needs the `repo` scope, which conflicts with v0.4's "no extra scope". | Proxy answer: request `repo` scope when the real OAuth app is registered (needed for v0.7 pushes anyway); the stand-in token already has it. Record as outstanding live proof. |
| Gate | Approve design.md and AGENTS.md for v0.5? | Approved. |
| Plan | M-14 workspaces + dev container (offline + Ubuntu runner proof), M-15 agent tools + repository turn + UI, M-16 deploy + remote proof. Approve? | PLAN APPROVED (user proxy). |

## v0.5 amendment (round 2): device-flow sign-in and real repository

Brief decisions (proxy, new user rules): stand-ins withdrawn (OAuth stand-in, `c1-oauth-standin` on 4144, `standin-token`, `github-client-secret`, `c1-fixture/demo`), fakes only inside tests, every requirement proven live; per-user credentials only via the product's sign-in (never `gh auth token` or `COPILOT_GH_ACCOUNT_*`; host gh only pushes the arena branch), so `smoke:live` and `scripts/smoke-ubuntu.ts` are retired; sign-in becomes GitHub's OAuth device flow with the shared public client ID `Ov23lir7EqEd0valI9UY` (no secret, scope `repo read:org`); token expiry sealed with the grant, no refresh, expiry or 401 → `not-signed-in`; real repository `dunalduck0/archon-lite-arena` (read-only, commits local); deploy stops setting `ARCHON_GIT_OWNER_URLS` (kept as a test-only seam) and removes stand-in leftovers; Flow 4 signs in once via `npm run remote -- signin` and reuses the saved cookie; real sign-out only with `--sign-out`; owner-only (Bob later); new invariant A-29.

| # | Question or proposal (talk-feature) | Answer |
|---|---|---|
| Length | design.md is ~5,700 words, over the 3,000 ceiling; A) move contract detail to a linked file or B) allow exceeding. | B: exceed allowed for v0.5 (as v0.4); edit in place, keep additions tight. |
| 1 | Seal new grants as `v2` (token + expiry); refuse `v1` grants (stand-in's host token) so the owner signs in once; no migration. | Accepted. |
| 2 | Routes `POST /auth/github`, `GET /signin/device` (code or completion), `GET /signin/device/status`; Try again re-posts; callback removed. | Accepted. |
| 3 | Server poller independent of the page; grant stored at once, browser session on next ask; sign-in cookie lasts as long as the code (≤ 15 min). | Accepted. |
| 4 | At most 5 pending device sign-ins server-wide, fixed "Too many sign-ins in progress" message. | Accepted. |
| 5 | Check GitHub's answers: verification link on the OAuth origin, user code `^[A-Z0-9-]{4,16}$`, interval 1–60 s (default 5). | Accepted. |
| 6 | `tokenFor` → `"expired"`, shown as `not-signed-in`; a 401 clone is `unauthorized` → `not-signed-in`. | Accepted. |
| 7 | `ARCHON_GIT_OWNER_URLS` only `file:`; deploy never sets it (deploy unit test). | Accepted. |
| 8 | Flow 4 token scan by pattern `gh[opsu]_…`, counts only. | Accepted. |
| 9 | Flow 4 chat-only session shows no tool entry (A-02's live evidence). | Accepted. |
| 10 | `remote -- signin` accepts the self-signed cert; cookie in `data/remote-session` (operator-only); `--sign-out` deletes it. | Accepted. |
| 11 | Deploy drops the host `gh api user` owner guard; `scripts/fixtures/demo/` deleted; cleanup runs every deploy (no-op when clean). | Accepted. |
| 12 | Risk: device-code phishing; owner approves only codes from pages they opened. | Accepted. |
| 13 | AGENTS.md: old Windows `standin-token`/`github-client-secret` unused, delete by hand. | Accepted. |
| Sign-out | How does test:remote prove sign-out without a new code each run? | Forged sign-out every run; real sign-out only with `--sign-out` (then a new sign-in is needed); default reports "not run". Trade-off recorded. |
| Open | Is `read:org` needed? | Record "verify live; drop if unnecessary". |
| Open | Does Copilot accept this OAuth app's token? | Unproven assumption; proven by a local Windows sign-in, then Flow 4. |
| Gate | Approve the amended design.md and AGENTS.md Environments? | Approved in advance by the proxy for exactly this content. |

### v0.5 plan amendment (round 2)

| # | Question (plan-feature) | Proxy answer |
|---|---|---|
| 1 | Flow 1, Flow 4 and the phishing rule conflict: may the operator start a device flow and relay the code? | Yes. Design amended (025da19): the owner approves codes from sign-ins the owner or the operator started on this product (4143 pages, the Windows loopback server, `remote -- signin`, the M-16 proof), relayed by the operator's agent. |
| 2 | When may an agent start a live device flow? | Only after the proxy says the user is ready ("ready for Alice sign-in" first); codes last about 15 minutes. |
| Note | Bob is live | Coordinator: Bob = dunalduck2, repository dunalduck2/archon-lite-arena-bob (public, no CI, no rules). Same per-author path as Alice; few live prompts (Copilot Free). Mock-Bob approval withdrawn. |

## v0.5 completion (round 2)

- **Q (coordinator rule, 11:31):** may live checks sign users out or start new device flows? **A:** no. Stored grants are reused; a new device flow only after GitHub returns 401 on the stored token or when a target scenario needs a fresh sign-in. `remote -- signin` reuses a working cookie; `test:remote` runs the real sign-out only with `--sign-out`.

## v0.6 design (run lifecycle)

| # | Question (talk-feature) | Proxy answer |
|---|---|---|
| 1 | Roadmap order? | Members v0.7, push+PR v0.8, CI repair+merge v0.9, Memory/files/UI/backups v1.0 (adaptable). |
| 2 | Bob? | dunalduck2, `dunalduck2/archon-lite-arena-bob`; not admitted until v0.7; drop meiyang_microsoft. |
| 3 | What is a run? | One accepted prompt = one run (author, session, repository), several executions; v0.5 history has no run. Accepted. |
| 4 | When blocked? | Conversation not resumable after restart; 3 recoveries without progress. Accepted. |
| 5 | Authorization failures? | Split `not-signed-in` into Copilot-refused, GitHub-refused, sign-in-expired messages. Accepted. |
| 6 | Turn time limits? | Drop whole-turn limits; keep 90 s stall, 10-min command, 5-min clone. Accepted. |
| 7 | What holds the session / queue? | Running, waiting, blocked hold; sends queue; author may Stop (withdraw) a queued run. |
| 8 | Stop? | Form POST by author; record stopped + new epoch first, then abort, kill container, cancel clone/question; next queued starts. Accepted. |
| 9 | Resume? | Only when nothing running/waiting/blocked/queued; same conversation, worktree, author, run; fixed resume message. Accepted. |
| 10 | Questions mechanism? | Custom `ask_author` tool (survives restarts), not SDK `ask_user`. |
| 11 | Chat-only questions? | Yes, chat-only gets only `ask_author`. |
| 12 | Question UI? | Free text answer, ≤ 20,000 chars, author only. Accepted. |
| 13 | Request IDs? | Hidden per-page ID in both forms; same content → original; different → 409. Accepted. |
| 14 | Replay? | Per-session event seq as SSE id; in-memory buffer (1,000); `reload` when cursor gone. Accepted. |
| 15 | Fencing? | Per-run epoch checked by every callback and in the Postgres save transaction. Accepted. |
| 16 | Recovery? | Running runs resume under author; failed resume blocks, never resends a prompt once a conversation exists. |
| 17 | Capacity? | slots = max(1, min(⌊cores/2⌋, ⌊free mem/1.5 GB⌋)), shown on home; no operator override; SSH-checkable. |
| 18 | Storage? | Migration 004 (runs table etc.), file format 2. Accepted. |
| 19 | Proof? | Offline, e2e and six Flow 4 additions with few real prompts. Accepted. |
| 20 | AGENTS.md? | Only v0.6 must-show lines. Accepted. |
| 21 | Length? | Compress v0.5 Decisions into "Carried over (v0.5)". Yes. |

## v0.6 planning (plan-feature)

- **Q (plan-feature, design blocker):** Flow 5/A-18 keep v0.3's "a prompt sent during a PostgreSQL outage still gets a reply", but C-03, A-30, A-31 and C-08 require the run and its epoch to be saved (and fenced inside the Postgres transaction) before anything runs. Which wins? **A:** durability and fencing. During an outage new prompts and run controls are refused with the retryable "The database is unavailable. Try again shortly."; signed-in browsers, open pages and /healthz keep working; executing runs finish in memory with logged failed saves; the same prompt is accepted once PostgreSQL returns. Flow 5 and A-18 amended.
- **Q (plan-feature): is `read:org` necessary?** **A:** verify first in T-06; remove it only on conclusive live evidence, and any fresh sign-in that needs needs the proxy's confirmation (grant-reuse rule).
- **Q (plan-feature): does Copilot end its reply after `ask_author`?** **A:** verify first in M-21; every later call in that execution is refused regardless.
- **Q (plan-feature): can Copilot resume a conversation cut off mid-reply?** **A:** verify first in M-22; on lost context block with `context-lost` and never re-send silently.
- **Q (plan-feature): how to keep real prompt use low?** **A:** bulk coverage on the scripted SDK; live Flow 4 v0.6 checks target about eight executions as the owner.
- **Q (plan-feature): when does migration 004 reach production?** **A:** only in M-24, after verified backups and the rollout preflight.
- **Approval gate (plan):** approved as written (7 milestones M-18..M-24, tasks T-05..T-09). Stale outage summaries in design.md's Database line and AGENTS.md's Must show were aligned with the amended Flow 5 by the proxy.
