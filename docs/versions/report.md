# Arena c2 release evidence

Times are Pacific, 2026-12-20. Counts use PowerShell Measure-Object -Word on the snapshots.

## v0.1 | 00:35:25–00:46:06 | Windows conversation | 529 design / 692 plan words

SQLite-backed new sessions, follow-ups and browser-independent FIFO work. Windows Node 24 and 26 and Ubuntu Node 24: 9/9 tests each. Playwright headless Edge on Windows: `npm run edge` passed return, interruption and queued recovery; `npm run live` passed real Copilot SDK reply and synthetic recall. Forced failures exited 1 and reruns passed. No service left running.

No release blocker. Direct Ubuntu tests, not hosted CI. Deferred server deployment, shared identity, repository work and Stop/Resume. Live GitHub writes, OAuth registration and public TLS remain unproven throughout unless explicitly noted.

## v0.2 | 00:46:29–00:58:11 | Ubuntu PostgreSQL | 717 design / 940 plan words

Replaced SQLite with PostgreSQL 17 and an exclusive worker. `npm test` 5/5 on both machines; `npm run remote -- postgres` 7/7 plus persistence, competing ownership and restart checks. Playwright headless Edge connected directly to Ubuntu over HTTPS. Forced failure then `npm run edge` passed, including a unique prompt independently read from PostgreSQL, closed-page completion and app/database restart. `npm run live` passed real Ubuntu SDK reply and recall. No c2 containers or listeners left.

SSH forwarding was prohibited, resolved with coordinator-approved direct LAN binding, temporary pinned certificate and per-run header. Not a production login. No SQLite import. Deferred shared access, Stop/Resume and repository work.

## v0.3 | 00:58:36–01:10:02 | Shared turns | 917 design / 850 plan words

Added a fixed ten-ID roster, browser sign-out, claim and author-bound retries, filters, sorting, themes and responsive layout. Offline 7/7 on both machines; PostgreSQL 9/9 plus two restarts. Two disposable Edge profiles passed direct Ubuntu HTTPS handoff, author/nonce verification, six orders, combined filters, themes, narrow and wide views after forced cleanup. Separate live single-user SDK recall passed.

No release blocker. Fresh shared data; anonymous history not migrated. OAuth and per-author clients are stand-ins, not production authorization. Dynamic admission, run controls and repository workflows deferred.

## v0.4 | 01:10:27–01:21:11 | Author controls | 1261 design / 1020 plan words

Two concurrent sessions, FIFO per session, fenced Stop/Resume, durable questions and blocked recovery. Offline 9/9 on both machines, PostgreSQL 12/12 plus two restarts, forced cleanup and two-profile headless Edge control proof against Ubuntu with database checks passed. Separate real SDK recall passed. No release blocker. Questions use explicit fixtures; live multi-user credentials, memory, artifacts and repository actions remain outstanding.

## v0.5 | 01:21:29–01:31:04 | Shared memory | 1813 design / 1579 plan words

Bounded session and memory tools, attributed notes, transactional receipts, versioned updates and fail-closed content checking. Offline 13/13 on both machines. PostgreSQL 14/14 including uncertain tool commit and handoff plus restart checks. Ubuntu HTTPS two-profile Edge proof passed after forced cleanup; separate live text recall passed. No release blocker. Tool invocations remain deterministic SDK fixtures; arbitrary unlabeled secrets, artifacts and repository delivery are not proven.

## v0.6 | 01:31:24–01:46:40 | Artifact browser | 2161 design / 967 plan words

Merged per-author artifact trees, stable filenames, Markdown, static HTML, code and image views. Windows and Ubuntu offline 15/15; PostgreSQL 14/14 plus restart and artifact checks. Two-profile Edge passed isolated previews, cross-session links and sign-out after forced failure cleanup. Separate live text recall passed. No release blocker. File producers are synthetic SDK fixtures; real multi-user SDK files and repository work remain outstanding.

## v0.7 | 01:47:08–02:09:27 | Isolated builds | 2529 design / 1075 plan words

Added retained synthetic workspaces, immutable edits and real build/test exits in rootless, non-root, network-disabled containers. Missing Node image resolved by separate digest-pinned provisioning. `npm run remote -- isolation` passed. Offline 17/17 both machines, PostgreSQL and Docker 19/19 plus crash recovery. Forced cleanup, two-profile Edge binding and reconnect against Ubuntu, independent PostgreSQL confirmation and separate live SDK recall passed. No remaining blocker. Only synthetic flat-file snapshots and scripted edits; no real Git or PR actions.

## v0.8 | 02:09:45–02:28:39 | Simulated delivery | 2905 design / 883 plan words

Separate durable remote effects, lost-response reconciliation, PR dropdown, head-bound review and merge, three repair attempts. Offline 18/18 both machines; Ubuntu PostgreSQL and Docker 27/27 including real retests, Stop and merge races and lost-open recovery. Two-profile Edge and PostgreSQL proof passed after forced cleanup; isolated real SDK recall passed. No release blocker. No GitHub API used for delivery; real GitHub identity, branch rules, CI, repairs and merge remain unverified.

## v0.9 | 02:29:08–02:49:43 | Grant isolation | 2923 design / 1294 plan words

Owner expansion from two to ten, revocation, grant rotation and isolation suspension, sidebar, theme and avatar controls. Offline 18/18 both machines; Ubuntu integration 31/31 including last-place race and restart. Two-profile Edge passed sibling clearing, theme, denied merge and database checks after forced cleanup. Live smoke caught a false lease value; fixed and reran to real SDK reply and recall. No remaining release blocker. Shared grant issuers and GitHub remain stand-ins. Restore proof and operational deployment remain.
