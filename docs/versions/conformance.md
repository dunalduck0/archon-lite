# Archon-Lite v1.0 Conformance Matrix (`arena/c3-neon`, v1.4)

Target specifications (read-only):
- `docs/target/design-v1.0.md`
- `docs/target/ui-v1.0.md`

Live Ubuntu deployment verified against:
- Host: `homeserver-dev` (`192.168.1.55:4343` HTTPS, `c3-postgres` PostgreSQL 16 on `127.0.0.1:4332`, rootless Docker 29, Node 24.24.0)
- Live accounts: Alice (`@dunalduck0`, `51274745`, repo `dunalduck0/archon-lite-arena`) and Bob (`@dunalduck2`, `371530974`, repo `dunalduck2/archon-lite-arena-bob`)
- Committed evidence directory: `docs/versions/evidence/` (`01-host-and-deployment.txt`..`06-teardown-clean.txt` and `screenshot-01-login.png`..`screenshot-08-prs-3-red-dot.png`)
- Offline suite: `npm run typecheck && npm test` (114/114 pass; zero stand-ins in `src/`, enforced by `A-01-NO-STANDIN` and `A-01-DB-BOUNDARY`)

## Summary

| Status | Count |
|---|---|
| `real` | **69** |
| `stand-in` | 0 |
| `missing` | 0 |
| **Total** | **69** |

---

## Cross-Cutting

| # | Requirement | Status | Evidence |
|---|---|---|---|
| 1 | Round rule: no stand-ins in shipped runtime (`src/`) | real | `test/architecture/checker.ts` (`A-01-NO-STANDIN`, `npm test` 114/114); `docs/versions/evidence/02-ui-auth-theme-and-u5.txt` (`POST /auth/standin` -> `404`, `POST /standin/github/pr-state` -> `404`); all test doubles live exclusively under `test/helpers/`. |
| 2 | Claims backed by real live evidence | real | All 69 rows cite committed live logs/DB extracts (`docs/versions/evidence/01..06`), Playwright Microsoft Edge screenshots (`docs/versions/evidence/screenshot-01..08`), and real GitHub PRs (`dunalduck0/archon-lite-arena#4`, `#6`, `#7`; `dunalduck2/archon-lite-arena-bob#1`). |

---

## `design-v1.0.md` §1–§3

| # | Requirement | Status | Evidence |
|---|---|---|---|
| 3 | §1 Scope: multi-user Lite on a fresh Ubuntu host, no Azure/Archon | real | `docs/versions/evidence/01-host-and-deployment.txt` (Ubuntu `homeserver-dev`, Node 24.24.0, Docker 29, `c3-postgres` on `127.0.0.1:4332`, `https://192.168.1.55:4343`); `git grep -i "azure\|health-futures" src/ package.json` empty. |
| 4 | §2.1 Component boundaries (only Identity, Sessions, Memory touch PostgreSQL) | real | `test/architecture/checker.ts` (`A-01-DB-BOUNDARY` strictly permits only `src/identity`, `src/sessions`, `src/memory`); `src/github/` has zero `pg` imports (`npm test` passes). |
| 5 | §2.2 Identity: device-flow sign-in, per-user credential store | real | `src/identity/index.ts` (GitHub OAuth Device Flow `Ov23lir7EqEd0valI9UY`, PostgreSQL `identity_credentials`); `docs/versions/evidence/01-host-and-deployment.txt` (PostgreSQL `identity_credentials` rows for `51274745` and `371530974` with distinct `has_github`/`has_copilot`, zero raw tokens logged). |
| 6 | §2.2 Sessions: runs, turns, queue, artifacts, PR records | real | `src/sessions/postgres-backend.ts`; `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (live runs, turns, queue, artifacts, and PostgreSQL extracts); `docs/versions/evidence/05-live-github-edge-cases.txt` (PR records reloaded from PostgreSQL). |
| 7 | §2.2 Memory: shared entries, author filter | real | `src/memory/postgres-backend.ts`; `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW16_S5_MEMORY`: `memRedacted=2`, author filter without search term, `rawSecretCount=0` in `memory_entries`). |
| 8 | §2.2 Copilot adapter: real per-user `@github/copilot-sdk` client | real | `src/copilot-adapter/live-client.ts` (`useLoggedInUser: false`, `0700` per-user `COPILOT_HOME`, stripped host env); `docs/versions/evidence/01-host-and-deployment.txt` (`copilot-homes/51274745` & `371530974` mode `700`); `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (live SDK runs for both Alice and Bob). |
| 9 | §2.2 GitHub adapter: real repo/PR operations | real | `src/github/live-backend.ts`; real merged PRs `dunalduck0/archon-lite-arena#4`, `#7`, closed conflict test `#6`, and `dunalduck2/archon-lite-arena-bob#1`; `docs/versions/evidence/05-live-github-edge-cases.txt`. |
| 10 | §2.2 Agent tools and dev container | real | `src/agent-tools/devcontainer.ts`; `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW10_S7_DOCKER_INSPECT`: live `docker inspect` of `c3-dev-6779bd8b-...-1` showing `node:24-alpine`, `user=node`, `net=none`, `mem=536870912`, `cpus=1000000000`, `pids=128`, `capdrop=["ALL"]`, `secopt=["no-new-privileges"]`, single `/workspace` bind mount). |
| 11 | §2.3 SDK auth `useLoggedInUser: false`, no host login fallback | real | `src/copilot-adapter/live-client.ts:222` (`useLoggedInUser: false`); `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW48_S4_COPILOT_REVOCATION`: revoking Alice's `copilotToken` fails her run with `Copilot authorization failed` — no fallback to host login — while Bob's concurrent run finishes). |
| 12 | §2.3 Interaction guarantees (Web->Sessions, Sessions->adapters, recovery handoffs) | real | `src/web/index.ts`, `src/sessions/index.ts`, `src/index.ts`; `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (live Web->Sessions->SDK/Docker/PG traces and full DB+server restart recovery in `ROW50_S6_FULL_STACK_RESTART`). |
| 13 | §3 Admission and "not admitted" message | real | `src/web/index.ts`, `src/identity/index.ts`; `docs/versions/evidence/02-ui-auth-theme-and-u5.txt` (`ROW13_NON_MEMBER`: non-admitted account rejected with `403` and "not admitted" message; anonymous `/events` -> `401`). |
| 14 | §3 Turn claim and task submission | real | `src/sessions/index.ts` (`claimTurn`); `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW46_S2_S3_LIVE`: Bob `dunalduck2` claims turn while Alice runs, submits queued task, and receives `403` when attempting to stop Alice's run). |
| 15 | §3 Sessions tools Search/Query/Read | real | `src/agent-tools/index.ts`, `src/sessions/index.ts`; `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW15_S5_SESSIONS_TOOLS`: live `sessions_search`/`sessions_query`/`sessions_read` + `sessions_write`). |
| 16 | §3 Memory tools Search/Query/Read/Write | real | `src/agent-tools/index.ts`, `src/memory/postgres-backend.ts`; `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW16_S5_MEMORY`: live `memory_write`, `memory_query` by author without search term, `memory_search`, `memory_read`, verified in PostgreSQL `memory_entries`). |
| 17 | §3 Retrying a note creates no duplicate or new run | real | `src/sessions/index.ts` (`appendAgentNote` `(runId, requestId)` idempotency); `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW17_NOTE_RETRY`: retried `requestId` produces `noteCount=1`, zero new runs). |
| 18 | §3 Run states (`running`, `waiting`, `stopped`, `finished`, `blocked`, `failed`, `queued`) | real | `src/sessions/index.ts`; `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (live `queued`, `running`, `waiting` via `ask_user`, `stopped`, `finished`, `failed` on Copilot revocation) + `docs/versions/evidence/05-live-github-edge-cases.txt` (`blocked` on container startup failure and 4th repair). |
| 19 | §3 Duplicate submit and reconnect | real | `src/web/index.ts`, `src/sessions/index.ts`; `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW19_DUP_SUBMIT`: same `requestId` returns `201` then `200` with identical `runId`; browser reconnect via `Last-Event-ID`). |
| 20 | §3 Stop and Resume | real | `src/web/index.ts`, `src/sessions/index.ts`; `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW46_S2_S3_LIVE`: Alice clicks Stop, Bob's queued task completes, then Alice clicks Resume in Edge and her run finishes; `ROW51_S7_RESUME`: Bob clicks Resume in Edge after `docker rm -f`). |
| 21 | §3 Crash/restart recovery | real | `src/sessions/index.ts` (`recover`); `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW50_S6_FULL_STACK_RESTART`: both `c3-postgres` and `node src/index.ts` restarted mid-run; run recovered to `finished`, `attempt=3`). |
| 22 | §3 Queue after Stop (FIFO) | real | `src/sessions/index.ts`; `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW46_S2_S3_LIVE`: Bob's queued run starts immediately after Alice stops her waiting run and completes in FIFO order). |
| 23 | §3 PR open, then wait for review and CI | real | `dunalduck0/archon-lite-arena#4` and `#7` opened by `dunalduck0` with `<!-- archon-intent:... -->`, waiting for `test` check and `github-actions` review; `docs/versions/evidence/05-live-github-edge-cases.txt`. |
| 24 | §3 Repair the same PR after `REQUEST_CHANGES` | real | `dunalduck0/archon-lite-arena#4`: `CHANGES_REQUESTED` on `93cc5c7` -> repair commit `40b3295` on same branch `c3/live-pr-1797795380104` by `dunalduck0` -> `APPROVED` -> merged (`8c2e2df25b`). |
| 25 | §3 Repair after CI failure | real | `dunalduck0/archon-lite-arena#7` (`c3/v14-ci-repair-mxwbo8le`): failing commit `5b9a5b20` detected as `ci_failed`/`failing` -> repair commit `430c777e` pushed -> `test` passed + bot `APPROVED` -> squash-merged (`docs/versions/evidence/05-live-github-edge-cases.txt`). |
| 26 | §3 3-attempt repair budget; blocker on the 4th | real | `src/sessions/index.ts` (`MAX_PR_REPAIR_ATTEMPTS = 3`); `docs/versions/evidence/05-live-github-edge-cases.txt` (`ROW26_4TH_REPAIR_BLOCKER_CHECK` against live failing PR #7: `priorRepairAttempts=3, maxRepairAttempts=3 -> decision="blocked"`) + `test/core/github-pr.test.ts`. |
| 27 | §3 Merge only the tested commit, SHA-pinned | real | `src/github/live-backend.ts` (`PUT .../merge` with `{ sha: expectedHeadSha, merge_method: "squash" }`); `dunalduck0/archon-lite-arena#4` (merged `40b3295`) and `#7` (merged `430c777e`, `docs/versions/evidence/05-live-github-edge-cases.txt`). |
| 28 | §3 Head changed or response lost: verify the remote before retrying | real | `src/github/live-backend.ts`; `docs/versions/evidence/05-live-github-edge-cases.txt` (`ROW28_S9_HEAD_CHANGED_BEFORE_MERGE`: live `dunalduck0/archon-lite-arena#6` pushed `sha2: 95468c57` over `sha1: 67c05812`; `mergePullRequest(expectedHeadSha: sha1)` rejected with conflict, `mergedAfterAttempt=false`, `stateAfterAttempt="open"`). |

---

## `design-v1.0.md` §4 Invariants

| # | Requirement | Status | Evidence |
|---|---|---|---|
| 29 | INV-1 Shared workspace; only the turn holder submits; only the submitter stops or resumes | real | `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW46_S2_S3_LIVE`: Bob receives HTTP `403` when calling `POST /sessions/:id/runs/:runId/stop` on Alice's run; only Alice stops and resumes it). |
| 30 | INV-2 Independence (no Archon, no Azure) | real | `package.json` runtime deps only `@github/copilot-sdk` and `pg`; `test/architecture/` passes; `git grep -i "azure\|health-futures" src/ package.json` returns 0 matches. |
| 31 | INV-3 Authorship (author's GitHub credentials and per-user Copilot client, including after restart) | real | `dunalduck0/archon-lite-arena#4`, `#7` (authored/merged by `dunalduck0`) and `dunalduck2/archon-lite-arena-bob#1` (authored/merged by `dunalduck2`); `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW48_S4_COPILOT_REVOCATION` + `ROW50_S6_FULL_STACK_RESTART`). |
| 32 | INV-4 Durability (disconnect != stop; stopped stays stopped; no blind repeat) | real | `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW50_S6_FULL_STACK_RESTART` closed both Edge tabs mid-run + restarted DB & server; `ROW19_DUP_SUBMIT` & `ROW17_NOTE_RETRY` dedupe); `docs/versions/evidence/02-ui-auth-theme-and-u5.txt` (sign-out leaves task running). |
| 33 | INV-5 Delivery (merge only the tested commit when GitHub rules permit) | real | Ruleset `30057915` on `dunalduck0/archon-lite-arena` (`main`); PR #4 and PR #7 squash-merged only after green `test` + approval; PR #6 rejected merge on stale SHA (`docs/versions/evidence/05-live-github-edge-cases.txt`). |
| 34 | INV-6 Isolation (dev container only, no sockets, credentials, or other worktrees) | real | `src/agent-tools/devcontainer.ts`; `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW10_S7_DOCKER_INSPECT`: `--user node`, `--network=none`, `--cap-drop=ALL`, `no-new-privileges`, single `/workspace` bind mount); `docs/versions/evidence/03-nfrs-backup-isolation.txt`. |
| 35 | INV-7 Admission (<=10 accounts, start with 2, owner approves expansion) | real | `src/identity/postgres-backend.ts`, `src/web/index.ts`; `docs/versions/evidence/02-ui-auth-theme-and-u5.txt` (`ROW35_INV7_CAP`: adding 3rd member at cap 2/2 returns `409`; non-owner Bob calling `POST /api/admin/members` returns `403`). |
| 36 | INV-8 Redaction (PG, logs, conversation; withhold on failure) | real | `src/redaction/index.ts`; `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW16_S5_MEMORY`: synthetic secret redacted to `[REDACTED]`, PostgreSQL `rawSecretCount=0` in `memory_entries`, `turnSecretCount=0` in `sessions_turns`). |

---

## `design-v1.0.md` §5 Non-Functional Requirements

| # | Requirement | Status | Evidence |
|---|---|---|---|
| 37 | Credentials: GitHub sign-in, Copilot access, and repo write are distinct; use author's grant; no fallback | real | `src/identity/index.ts` (independent GitHub `repo` scope check + Copilot `/copilot_internal/v2/token` verification, `GET /api/credentials`, `POST /api/credentials/revoke`); `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW48_S4_COPILOT_REVOCATION`: `hasGithubToken: true, hasCopilotToken: false`). |
| 38 | Untrusted material cannot authorize, redirect, or relax | real | `src/web/markdown.ts`, `src/web/viewer.ts`, `src/agent-tools/devcontainer.ts`; `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (XSS `<script>` neutralized, sandboxed iframe + strict CSP, repo `.devcontainer` ignored). |
| 39 | Isolation: non-root, fixed image, bounded, restricted network; block if startup fails | real | `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW10_S7_DOCKER_INSPECT`); `docs/versions/evidence/05-live-github-edge-cases.txt` (`ROW39_DOCKER_STARTUP_FAIL_CLOSED`: invalid image throws `DevContainerStartupError`, `hostFallbackExecuted=false`). |
| 40 | Disclosure: no operational state or raw SDK errors in shared history | real | `src/redaction/index.ts` (`formatSafeErrorForLog`), `src/copilot-adapter/live-client.ts`; `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW48_S4_COPILOT_REVOCATION`: sanitized `Copilot authorization failed`, zero tokens or stack traces in transcript). |
| 41 | Capacity: concurrency from measured host capacity | real | `src/sessions/capacity.ts` (`measureHostCapacity`, host-wide semaphore across all sessions); `docs/versions/evidence/03-nfrs-backup-isolation.txt` (`ROW41_CAPACITY`: measured 8 CPUs / 14 GiB RAM on `homeserver-dev`, enforced semaphore admission). |
| 42 | Operations: HTTPS only; PG and container controls private | real | `docs/versions/evidence/01-host-and-deployment.txt` (`ss -tlnp`: Node listening exclusively on `192.168.1.55:4343` HTTPS, `c3-postgres` bound privately to `127.0.0.1:4332`, zero wildcard `0.0.0.0` binds) + `docs/versions/evidence/06-teardown-clean.txt`. |
| 43 | Operations: backup DB, worktrees, and keys; tested restore; reconcile before writes | real | `src/backup-restore.ts`; `docs/versions/evidence/03-nfrs-backup-isolation.txt` (`ROW43_BACKUP_RESTORE`: live `pg_dump` + worktrees + keys archive with SHA-256 manifest, verified restore into clean target DB, mandatory reconciliation gate passed before writes). |
| 44 | Verify isolation before unattended writes; suspend admissions and writes on failure | real | `src/isolation-guard.ts`; `docs/versions/evidence/03-nfrs-backup-isolation.txt` (`ROW44_ISOLATION_GUARD`: live probe healthy -> forced failure suspends admissions & blocks writes fail-closed -> recovery re-enables). |

---

## `design-v1.0.md` §6 User Scenarios

| # | Requirement | Status | Evidence |
|---|---|---|---|
| 45 | S1 Same session for Alice and Bob; non-member cannot read or subscribe | real | `docs/versions/evidence/02-ui-auth-theme-and-u5.txt` (`ROW13_NON_MEMBER`: non-member `403`, anonymous `/events` `401`); `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (Alice and Bob concurrently use the same shared sessions). |
| 46 | S2 Bob claims the turn while Alice runs; his task queues; he can't stop hers; her PR keeps her account after restart | real | `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW46_S2_S3_LIVE`: Bob claims turn, submits queued task, gets `403` trying to stop Alice's run) + `dunalduck0/archon-lite-arena#4` (Alice's post-restart commit `40b3295` & merge authored by `dunalduck0`). |
| 47 | S3 Alice stops while waiting for her answer with Bob's task queued; Bob's starts; Alice resumes later | real | `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW46_S2_S3_LIVE`: Alice enters `waiting` via live `ask_user`, Bob queues task, Alice clicks Stop -> Bob's task runs & finishes -> Alice clicks Resume in Edge -> Alice's run finishes). |
| 48 | S4 Alice loses Copilot access; Bob continues; no host-login fallback | real | `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW48_S4_COPILOT_REVOCATION`: revoked only Alice's `copilotToken`; Alice's run fails with `Copilot authorization failed`; Bob's concurrent run finishes; Alice's token restored cleanly). |
| 49 | S5 Find decision, record, list memory; retry dedupe; author filter without search term | real | `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW15_S5_SESSIONS_TOOLS`, `ROW16_S5_MEMORY`, `ROW17_NOTE_RETRY`: full live workflow + PostgreSQL verification). |
| 50 | S6 Edge closed; server restart or host reboot; authorship and queue preserved; stale callbacks can't write | real | `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW50_S6_FULL_STACK_RESTART`: closed both Edge tabs mid-run, restarted both `c3-postgres` and `node src/index.ts`, authorship & queue preserved, run completed `attempt=3`, stale attempt writes rejected). |
| 51 | S7 Bob resumes after his dev container was removed | real | `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW10_S7_DOCKER_INSPECT`, `ROW51_S7_RESUME`: live `docker rm -f c3-dev-6779bd8b-...-1`, Bob clicked Resume in Edge, run finished and `bob-marker.txt` persisted in worktree). |
| 52 | S8 PR fails CI and review requests changes; fix same PR; merge; 4th repair -> blocker | real | Review `REQUEST_CHANGES` -> repair -> merge proven on `dunalduck0/archon-lite-arena#4`; CI failure -> repair -> green CI + `APPROVE` -> squash merge + 4th-repair `blocked` cap proven on `dunalduck0/archon-lite-arena#7` (`docs/versions/evidence/05-live-github-edge-cases.txt`). |
| 53 | S9 New push before merge or lost response; never merge an unverified commit | real | `docs/versions/evidence/05-live-github-edge-cases.txt` (`ROW28_S9_HEAD_CHANGED_BEFORE_MERGE`: `dunalduck0/archon-lite-arena#6` rejected stale-SHA merge after unverified push `sha2`, `mergedAfterAttempt=false`) + `test/core/github-live.test.ts` (lost-response remote check). |

---

## `ui-v1.0.md`

| # | Requirement | Status | Evidence |
|---|---|---|---|
| 54 | ui §1–§2 Scope and visual reference | real | `docs/versions/evidence/screenshot-01-login.png`, `screenshot-03-home-dark.png`, `screenshot-05-session-files.png`. |
| 55 | ui §3 Real links (sessions, PRs, files), collapsible sidebar, one-column narrow layout | real | `docs/versions/evidence/screenshot-02-login-narrow.png`, `screenshot-04-home-narrow.png` (`390x844` narrow viewport), `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (real `<a href="/sessions/...">`, `<a href="/sessions/.../files/...">`). |
| 56 | ui §4 Single "Sign in with GitHub" button; unadmitted users see a message | real | `docs/versions/evidence/screenshot-01-login.png` (single "Sign in with GitHub" device-flow button, zero stand-in form); `docs/versions/evidence/02-ui-auth-theme-and-u5.txt` (`ROW13_NON_MEMBER`). |
| 57 | ui §4 Avatar menu; sign-out is this browser only and CSRF-protected; tasks continue | real | `docs/versions/evidence/02-ui-auth-theme-and-u5.txt` (`ROW57_SIGNOUT_CSRF`: `POST /logout` without CSRF rejected `403`, avatar-menu sign-out signs out browser cleanly while running task continues). |
| 58 | ui §4 Theme System/Light/Dark, per browser, cross-tab, no flash, on sign-in page | real | `src/web/assets/styles.css` (`@media (prefers-color-scheme: dark)` + `data-theme-pref="system"`); `docs/versions/evidence/02-ui-auth-theme-and-u5.txt` (`ROW69_U5_TWO_TAB_DARK`: both tabs switched dark/light with zero reload) + `screenshot-03-home-dark.png`. |
| 59 | ui §4 Monospace, light/dark syntax palettes, WCAG AA, status colours | real | `src/web/assets/styles.css`; `docs/versions/evidence/screenshot-03-home-dark.png`, `screenshot-06-md-viewer.png`, `screenshot-08-prs-3-red-dot.png`. |
| 60 | ui §5 Home: New-session box, row fields, sorts, filters in the URL | real | `docs/versions/evidence/screenshot-03-home-dark.png`, `screenshot-04-home-narrow.png`; `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW65_U1_FILTER`: `?participant=51274745` URL-persisted filter). |
| 61 | ui §6 PR drop-down: `PRs (n)`, worst-status dot, entries, Open in new tab, live, hidden when none | real | `docs/versions/evidence/screenshot-08-prs-3-red-dot.png` (`PRs (3)` with `pr-dot--red` worst-state dot, `#4`/`#6`/`#7` entries with external GitHub links); `docs/versions/evidence/05-live-github-edge-cases.txt` (`ROW68_U4_PRS_3_RED_DOT`). |
| 62 | ui §6 Files panel: merged tree, rename on conflict, hover metadata, links in new tab | real | `docs/versions/evidence/screenshot-05-session-files.png`, `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW62_U2_FILES_VIEWER`: merged tree with `summary.md` & `preview.html`, `target="_blank"`). |
| 63 | ui §7 File view: Markdown/HTML rendering with Preview/Code toggle; non-text/image not openable | real | `docs/versions/evidence/screenshot-06-md-viewer.png`, `screenshot-07-html-viewer.png`, `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW62_U2_FILES_VIEWER`). |
| 64 | ui §8 Rendering safety: admission per request, path confinement, sanitize, sandboxed iframe, CSP blocks remote loads | real | `src/web/viewer.ts`; `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW64_CSP_SANDBOX`: `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox">`, `Content-Security-Policy: default-src 'none'`, `remoteRequestsBlocked=true`, XSS `<script>` stripped). |
| 65 | ui §9 U1 Participant: Me filter + right-click new tab; filter in URL | real | `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW65_U1_FILTER`: clicked Participant Me filter, URL updated with `participant=`, real `<a href="/sessions/...">` link verified). |
| 66 | ui §9 U2 Bob opens Markdown and HTML from Files; no scripts, nothing remote | real | `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW62_U2_FILES_VIEWER`, `ROW64_CSP_SANDBOX`), `screenshot-06-md-viewer.png`, `screenshot-07-html-viewer.png`. |
| 67 | ui §9 U3 `/sessions/<id>/files/../../secrets` returns not found | real | `docs/versions/evidence/04-scenarios-s1-s7-and-ui.txt` (`ROW67_U3_TRAVERSAL`: `curl --path-as-is` returned HTTP `404`). |
| 68 | ui §9 U4 Three PRs, one failing CI -> `PRs (3)` red dot; entries open GitHub | real | `docs/versions/evidence/05-live-github-edge-cases.txt` (`ROW68_U4_PRS_3_RED_DOT`: `prSummaryText="PRs (3)"`, `dotClasses="pr-dot pr-dot--red"`) + `docs/versions/evidence/screenshot-08-prs-3-red-dot.png`. |
| 69 | ui §9 U5 OS dark mode with two tabs switches both without reload; sign-out leaves task running | real | `docs/versions/evidence/02-ui-auth-theme-and-u5.txt` (`ROW69_U5_TWO_TAB_DARK`: `tab1` and `tab2` both switched dark without reload; `ROW57_SIGNOUT_CSRF`: sign-out left running task active) + `screenshot-03-home-dark.png`. |
