# Arena c2 release evidence

**Round 1: v1.0 under arena stand-ins, not a production GitHub deployment.** Ten incremental releases on `arena/c2-astra`. The [round 1 design](design-v1.0.md) matches the immutable target. See [operator commands](../../README.md#interactive-synthetic-deployment), [decisions](decisions.md) and the [round 1 proof log](plan-v1.0.md#progress-log). Round 2 requires live verification and independent review; earlier simulations do not qualify.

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

## v1.0 | 02:51:55–03:58:33 | Integrated arena deployment | 2998 design / 2959 plan words

The Ubuntu service now starts independently of Edge and uses the same operator deployment for interactive tasks and acceptance. Run `npm ci`, `npm run deploy`, `npm run attach` on Windows with the documented prerequisites. Close Edge and use `npm run teardown` to delete the disposable deployment.

Windows and Ubuntu offline 19/19, PostgreSQL and Docker 31/31. `npm run edge`, `npm run edge -- --deployed`, `npm run edge -- --restored` and the separate real text `npm run live` passed. Direct scenario evidence covers nine design and five UI cases: author handoff and waits, memory, inert previews, browser-only logout, recovery, three linked simulated PRs, third repair waiting for review, fourth blocked and stale heads refused. Forced failure cleanup and independent PostgreSQL correlation passed.

`npm run remote -- restore` exercised protected cold rollback into fresh storage. The hardest case was an external merge newer than the local checkpoint: reconcile current independent effects before allowing another write. Missing or ambiguous evidence blocks. This requires original ownership evidence, not total-host-loss recovery. A transient concurrency test failure was reproduced twice and fixed by observing both active calls before releasing them.

`npm run remote -- capacity` measured 1.27, 1.73 and 2.56 verified synthetic tasks/s at two, three and four slots; host CPU 26%, 35%, 48%. Selected four for this host. Maximum observed queue delay fell from 4,548 to 1,511 ms. No measured batch failures. These are not live Copilot throughput estimates.

**Outstanding live proof:** GitHub OAuth registration and provider identity, separate real per-user SDK grants and model-selected tool calls, real repository checkouts and edits, GitHub pushes, PRs, checks, reviews, branch rules and merges, and public certificate provisioning. The shared client uses explicit synthetic commands; the isolated live SDK smoke proves text only. No production data, repository creation or live product GitHub writes. No remaining arena blocker.

## v1.1 | 09:35:45–09:48:30 | Live Sessions home | 462 design / 2603 plan words

New session composer above the main list, URL filters and sorting, compact navigation, native tabs, UTC timestamps and synchronized themes. Windows and Ubuntu offline 23/23. `npm run live` passed after intentional failure cleanup. Two real single-user text sessions in headless Edge matched PostgreSQL IDs, ordered history and activity over pinned LAN HTTPS. Native middle-click initially lost the required header; exact-origin interception in the disposable live profile resolved it.

Round 2 remains incomplete. This does not establish OAuth, per-user SDK clients, tool use, real repository changes or GitHub delivery. The execution boundary for these live integrations remains unresolved.

## v1.2 | 09:49:01–10:06:23 | Live continuity | 875 design / 1210 plan words

`npm test` passed 25/25 on both machines, `node test/remote.js store` 3/3. `npm run live` passed after forced cleanup with Edge, Ubuntu PostgreSQL and the isolated text-only SDK. The browser recovered a lost acknowledgement after closing, without posting again. Separate server and database interruptions blocked uncertain work without replay. Stop released queued followers; deliberate Resume reused the original run. Twelve accepted requests produced thirteen observed SDK sends, including that one deliberate repeat. This counts local dispatches, not provider execution.

No shared account, credential, repository or GitHub delivery evidence was obtained. Independent live conformance is outstanding.

## v1.3 | 10:06:56–10:20:24 | Live text redaction | 1152 design / 1345 plan words

Windows and Ubuntu offline 27/27. `npm run live` passed after forced cleanup. The real tool-free SDK returned both harmless generated markers. Neither appeared in observed requests, committed records or captured logs. Edge showed checked excerpts and reopened replies, rejected differently masked retries and withheld malformed text without accepting it. The interruption and replay checks also passed.

This covers the observed single-user text path only. Shared OAuth, SDK tools, per-author files, actual repository edits and live GitHub delivery remain unverified and block independent conformance.

## v1.4 | 10:21:00–11:57:00 | Device-flow sign-in | 2285 design / 1177 plan words

Continued from v1.3 at `5523d05`. The start is that release's end; verification finished at 11:57 Pacific. Identity now starts a GitHub device flow for product sign-in, stores one grant per admitted user, and reuses it. A local eight-hour clock does not spend another code. A new code is only for GitHub HTTP 401 or a named scenario. The browser session lasts one day and survives worker replacement. Fixture browser rows still expire.

Windows Node 24.24.0 `npm test` passed 29/29. Ubuntu `node test/browser.js device --force-failure` exited 1 after `Admission, replacement, sign-out, restart and revoke: pass` and owned cleanup. `node test/browser.js device` passed that same correlation, missing-key 403, anonymous `/runs` 401, the device-code screen, no browser call to GitHub token or user endpoints, leak check `absent`, and owned cleanup. No `c2-` container left.

No real device code was issued. Alice and Bob grants, per-author SDK tools, scratch-repository writes, checks, reviews and merges remain outstanding. Simplification review stayed with the contestant.

## v1.5 | 11:57:00–12:33:49 | Author-bound scratch probe | 2991 design / 2286 plan words

Continued from v1.4 at `52e228c`. Identity resolves the stored grant by verified author and runs one scratch probe. The token stays out of Web, Sessions, Memory, tools, logs and git. Product calls `https://api.github.com`. Tests inject a loopback base only.

The single live attempt used the stored grants and was not repeated. Alice targeting Bob's repository was denied with zero HTTP calls. Alice committed `fd15aeb796cd86d3d15f318c400e66f5e8c3f569` on `dunalduck0/archon-lite-arena` branch `c2/v15-probe`. Bob committed `18e519341cb1112a6d04952fffea2eff8637cf3d` on `dunalduck2/archon-lite-arena-bob`. Both commits are message `c2 v1.5 probe`, authored by that account, and change only `c2/v15-probe.txt`. A second run stopped at `branch-exists`. Independent unauthenticated reads match those heads and the 26-byte blob `e54175c4c18fe8d7ebb9375eb1bd5669d27c338a`. The public read alone does not prove grant use.

Windows Node 24.24.0 `npm ci`, policy tests 16/16, and `npm test` 33/33 passed. Ubuntu `node test/probe-evidence.js` and `node test/browser.js device` passed. `c2-grants-db` stayed up. No new device code. No pull request, review, CI observation, merge, or live SDK tool call. This is not full conformance.

## v1.6 | 12:33:49–13:11:02 | Probe pull request | 2966 design / 3309 plan words

Continued from v1.5 at `fd1c66d`. Identity opens one pull request per author from the existing `c2/v15-probe` head. No new commit, review, comment, CI decision, or merge. A lost create stops and is not retried.

The live open ran once. Read-only preview found no existing pull request. GitHub accepted Alice [dunalduck0/archon-lite-arena#8](https://github.com/dunalduck0/archon-lite-arena/pull/8) at `fd15aeb796cd86d3d15f318c400e66f5e8c3f569` and Bob [dunalduck2/archon-lite-arena-bob#2](https://github.com/dunalduck2/archon-lite-arena-bob/pull/2) at `18e519341cb1112a6d04952fffea2eff8637cf3d`. Both are open, titled `c2 v1.6 probe`, based on `main`. A public read confirmed those numbers. No second open.

Windows Node 24.24.0 `npm ci`, policy tests 17/17, and `npm test` 34/34 passed. Ubuntu `node test/browser.js device` passed, including lost-create recovery with no second POST. Staged `node test/probe-pr.js --open-once` exited 0 and the stage was removed. `c2-grants-db` stayed up. No new device code. Simplification review stayed with the contestant. This is not full conformance.

## v1.7 | 01:10:35–01:41:36 | Probe review and merge | 2999 design / 4722 plan words

Continued from v1.6 at `6f9f91c`. Identity merges a pinned head and does not merge twice. Alice's branch was behind, so the stored grant merged `main` into `c2/v15-probe` before review. No force-push and no probe rewrite.

Bob [dunalduck2/archon-lite-arena-bob#2](https://github.com/dunalduck2/archon-lite-arena-bob/pull/2) merged once at `18e519341cb1112a6d04952fffea2eff8637cf3d`. Merge commit `935bd7698ebafa3913d6f430b3e3c946daaa60bf`. A later read was already merged.

Alice [dunalduck0/archon-lite-arena#8](https://github.com/dunalduck0/archon-lite-arena/pull/8) updated to `37e4c5e6105b26f0ed778d3f38ef0ac3560934d9`. Check `156676737198` succeeded. The probe blob stayed `e54175c4c18fe8d7ebb9375eb1bd5669d27c338a`. Operator review run `50772128463` approved that head as review `6437855260`. The pull request merged once. Merge commit `e07b62821103cb57b1cecb93ba625d989ef0702e`. A public read confirmed both merged states. The Copilot rename comment did not change the probe.

Windows Node 24.24.0 `npm test` passed 35/35. Ubuntu `node test/browser.js device` passed, including merge recovery. `c2-grants-db` stayed up. No new device code. No 401. Simplification review stayed with the contestant. A failed-check repair remains open. This is not full conformance.

## v1.8 | 01:41:36–02:21:21 | Failed-check repair | 2943 design / 6108 plan words

Continued from v1.7 at `74eecfb`. Sessions stores one shared repair count per pull request. Identity reads GitHub and commits the verified fix. Up to three attempts. A fourth needed fix does not push. Polling, waiting, restart, and a running check do not spend an attempt. Merged probes #8 and #2 are not repaired. Alice targeting Bob makes zero HTTP calls.

The live proof is one new Alice pull request, not a merge. [dunalduck0/archon-lite-arena#19](https://github.com/dunalduck0/archon-lite-arena/pull/19) opened at `10f78d077f2a801d469f37fb79e0dd88d7735c8f`. Required check `156699279095` failed. One repair commit `c2 v1.8 repair fix` moved the head to `ea4d9336cae77edeb57c7a5f1dd422ebc8907285`. Check `156699835871` succeeded. A later public read was still open and mergeable. No second repair and no merge.

Windows Node 24.24.0 `npm ci`, policy tests 37/37, and `node test/browser.js device` passed. Ubuntu stage `c2-3a7b88f8-f9f8-42cc-9ff8-da900217cf4e` ran the same policy tests and was removed. `c2-grants-db` stayed up. No 401 and no new device code. Simplification review stayed with the contestant. Per-author SDK tools, a real Git checkout, and the remaining target scenarios remain open. This is not full conformance.

## v1.9 | 02:21:21–02:59:16 | Author-bound Copilot client | 2679 design / 7271 plan words

Continued from v1.8 at `9737530`. Sessions passes the original author's stored grant to Model only in memory. Model creates that author's `CopilotClient` with client `gitHubToken` and `useLoggedInUser: false`. A missing, revoked, or unadmitted grant makes zero SDK calls. The only registered tool is `write_workspace_file`, confined to a new `c2-v19-` directory.

The one live prompt ran once. Author `51274745`, invocations 1, byte-match true for `c2-v19-tool.txt`. The live SDK called the confined handler without `onPermissionRequest`, so the recorded permission is none. Offline tests still enforce `approve-once` and denial of every other request. No second prompt and no GitHub write. Stage `c2-6997f08a-3348-4474-89a7-640e58430bd6` and the workspace were removed.

Windows Node 24.24.0 `npm ci` and `npm test` passed 39/39. Ubuntu `node test/browser.js device` passed. `c2-grants-db` stayed up. No 401 and no new device code. Simplification review stayed with the contestant. A real Git checkout, live permission-callback evidence, and the remaining target scenarios remain open. This is not full conformance.

## v1.10 | 02:59:16–04:05:06 | Author-bound checkout stopped | 2960 design / 8927 plan words

Continued from v1.9 at `40b7581`. Identity looks up the checkout grant itself. Sessions does not receive it. The helper file does not contain the token. An anonymous clone is not proof.

The bare URL was cloned once. Git exited 0 with no prompt. That attempt is `51274745 bare stopped`. It was not replayed. The revised URL `https://x-access-token@github.com/dunalduck0/archon-lite-arena.git` was tried once. Git again exited 0 with no password prompt, so no branch or SHA was recorded and no commits read ran. That attempt is `51274745 revised stopped`. A public repository does not challenge, so askpass cannot prove the grant. No second token channel was opened. No push. Bob was not cloned. Stage `c2-170491a6-5727-4fee-99a0-2c8990f0a1a6` was removed.

Windows Node 24.24.0 `npm test` passed 41/41. Ubuntu `node test/remote.js offline` passed 41/41. `node test/browser.js device` passed. `c2-grants-db` stayed up. No 401 and no new device code. Simplification review stayed with the contestant. Authenticated git checkout, live permission-callback evidence, and the remaining target scenarios remain open. This is not full conformance.

## v1.11 | 04:05:06–05:00:29 | Authenticated repository read | 2922 design / 9989 plan words

Continued from v1.10 at `2253fe3`. The Edge proof is withdrawn until morning because a browser session still requires device flow, and the user is absent. No browser session was minted. Identity read Alice's repository with the stored grant. Sessions did not receive it. The grant was not copied to Windows.

The one sequence ran once. Default branch `main`. Commits SHA `95c1b492b4fe038317ae32aaa50712eefe0011e2`. A public read of that branch returned the same SHA. `README.md` matched by zip entry name. The archive was not unpacked and was removed. No second sequence. This is not a git checkout. The stopped clones were not replayed.

Windows Node 24 `node test/remote.js read-test` passed. Ubuntu `node test/probe-read.js --alice-once` exited 0. `c2-grants-db` stayed up. No 401 and no new device code. Simplification review stayed with the contestant. The Edge proof, authenticated git checkout, live permission-callback evidence, and the remaining target scenarios remain open. This is not full conformance.

## v1.12 | 05:00:29–05:50:12 | Stored repository tool | 2988 design / 11062 plan words

Continued from v1.11 at `d13c02c`. Identity wrote the recorded v1.11 result once into the evidence row. That write was not a second GitHub read. `read_stored_repository` read only that row and returned branch `main`, SHA `95c1b492b4fe038317ae32aaa50712eefe0011e2`, and README `README.md`. The tool received no grant and made zero GitHub calls.

Windows Node 24 `node test/remote.js stored-test` passed Ubuntu `npm test` 43/43 and disposable PostgreSQL. The one live prompt ran once: `npm exec --offline --package=node@24 -- node test/remote.js stored`. Exit 0. Line: `51274745 0 0 1 none match main 95c1b492b4fe038317ae32aaa50712eefe0011e2 README.md`. Invocations 1. Permission none. No second prompt. No device flow. The grant was not copied. `c2-grants-db` stayed up.

Simplification review stayed with the contestant. The Edge proof, authenticated git checkout, live permission-callback evidence, and the remaining target scenarios remain open. This is not full conformance.

## v1.13 | 05:50:12–06:43:30 | Askpass branch push | 2992 design / 12202 plan words

Continued from v1.12 at `c4ad887`. Identity created one local commit and pushed `c2/v113-probe` to `dunalduck0/archon-lite-arena` through the existing askpass helper. There was no clone and no token in the URL. The push prompted once.

Windows Node 24 `npm test` passed 44/44. `node test/remote.js offline` and `node test/remote.js push-test` passed on Ubuntu. The one live push ran once: `npm exec --offline --package=node@24 -- node test/remote.js push`. Exit 0. Line: `51274745 c2/v113-probe a51560c77551d02f0d93816a937599da1b2da8c9 askpass 1`. A public read returned the same SHA, message `c2 v1.13 probe`, and file `c2-v113-probe.txt`. No second push. No device flow. The grant was not copied. `c2-grants-db` stayed up.

The stopped clones were not retried. No pull request was opened. Simplification review stayed with the contestant. The Edge proof, a prompt-bearing clone, live permission-callback evidence, and the remaining target scenarios remain open. This is not full conformance.

## v1.14 | 06:43:30–07:16:22 | Probe pull request stopped | 2995 design / 13400 plan words

Continued from v1.13 at `988ab5b`. Identity tried one pull request from existing head `c2/v113-probe` at `a51560c77551d02f0d93816a937599da1b2da8c9`. GitHub returned HTTP 422. That rejection is not sign-in and was not retried. A public list of that head returned no pull request.

Windows Node 24 `node test/remote.js offline` and `node test/remote.js pull-test` passed Ubuntu `npm test` 45/45. The one live create ran once: `npm exec --offline --package=node@24 -- node test/remote.js pull-once`. Exit 1. Line: `51274745 dunalduck0/archon-lite-arena c2/v113-probe a51560c77551d02f0d93816a937599da1b2da8c9 http 422`. No second POST. No push. No device flow. The grant was not copied. `c2-grants-db` stayed up.

The fresh root commit has no shared history with the default branch. Rewriting that history is not this version. Simplification review stayed with the contestant. The Edge proof and the remaining target scenarios remain open. This is not full conformance.

## v1.15 | 07:16:22–07:56:59 | Parented probe push | 2997 design / 14974 plan words

Continued from v1.14 at `3c26579`. Identity fetched the public default-branch tip without a grant, committed one child on that tip, and pushed `c2/v115-probe` once through askpass. The HTTP 422 create was not retried. `c2/v113-probe` was not rewritten.

Windows Node 24 `npm test` passed 47/47. `node test/remote.js offline` and `node test/remote.js parented-test` passed on Ubuntu. The one live push ran once: `npm exec --offline --package=node@24 -- node test/remote.js parented-once`. Exit 0. Line: `51274745 c2/v115-probe 8b25cfc8ec8ac616a28bc7d6246f6d262104a128 cc04307d00ff51b0973c8a08786ac66c7e94b86e askpass 1`. A public read returned the same child, parent `8b25cfc8ec8ac616a28bc7d6246f6d262104a128`, message `c2 v1.15 probe`, and file `c2-v115-probe.txt`. No second push. No pull request. No device flow. The grant was not copied. `c2-grants-db` stayed up.

Simplification review stayed with the contestant. The Edge proof, a prompt-bearing clone, live permission-callback evidence, and the remaining target scenarios remain open. This is not full conformance.

## v1.16 | 07:56:59–08:21:42 | Parented-head pull request | 2969 design / 16202 plan words

Continued from v1.15 at `fbf6937`. Identity opened one pull request from the existing head `c2/v115-probe` at `cc04307d00ff51b0973c8a08786ac66c7e94b86e`. There was no new commit and no push. The HTTP 422 create was not retried.

Windows Node 24 `node test/remote.js offline` passed Ubuntu `npm test` 48/48. `node test/remote.js parented-pull-test` passed on Ubuntu. The one live create ran once: `npm exec --offline --package=node@24 -- node test/remote.js parented-pull-once`. Exit 0. Line: `51274745 dunalduck0/archon-lite-arena c2/v115-probe cc04307d00ff51b0973c8a08786ac66c7e94b86e created 25`. A public read of [dunalduck0/archon-lite-arena#25](https://github.com/dunalduck0/archon-lite-arena/pull/25) returned open, title `c2 v1.16 probe`, body `archon-lite c2 v1.16 probe`, the same head, and base `main`. No second create. No review, comment, or merge. No device flow. The grant was not copied. `c2-grants-db` stayed up.

Simplification review stayed with the contestant. The Edge proof, a prompt-bearing clone, live permission-callback evidence, review, CI, merge, and the remaining target scenarios remain open. This is not full conformance.

## v1.17 | 08:21:42–08:46:24 | Failed required check | 2910 design / 17069 plan words

Continued from v1.16 at `2e8302e`. Identity classifies the pinned required `test` check. Sessions records a sanitized stop. The parent recorded the already-observed public failure without another GitHub call. That observation is not a product pass.

The required `test` check on `cc04307d00ff51b0973c8a08786ac66c7e94b86e` completed failure. `npm test` failed because `c5-live-15fba013.test.cjs`, already on the default branch, asserts `/^c5\//`. The checkout was `c2/v115-probe`. Compare showed the head one commit ahead of `main` and zero behind. No review, update-branch, merge, push, or edit of that file. [dunalduck0/archon-lite-arena#25](https://github.com/dunalduck0/archon-lite-arena/pull/25) stays open.

Windows Node 24.24.0 `node test/remote.js offline` passed Ubuntu `npm test` 49/49. `node test/remote.js failed-check-test` passed, including disposable PostgreSQL cleanup. No device flow. The grant was not copied. `c2-grants-db` stayed up.

Simplification review stayed with the contestant. The Edge proof, a prompt-bearing clone, live permission-callback evidence, and the remaining target scenarios remain open. Merging #25 is blocked by the other contestant's branch assertion. This is not full conformance.

## v1.18 | 08:46:24–09:22:33 | Permission callback stopped | 2965 design / 18112 plan words

Continued from v1.17 at `8a4da1b`. One Alice prompt removed the pre-allow. `onPreToolUse` returned ask for `write_workspace_file` and deny for every other tool. The handler still approves once only for the one fresh custom-tool request.

Windows Node 24.24.0 `node test/remote.js offline` passed Ubuntu `npm test` 50/50. `node test/remote.js permission-test` passed, including disposable PostgreSQL cleanup. The one live prompt ran once: `node test/remote.js permission-once`. Exit 1. Line: `mismatch`. The SDK responded, the pre-tool decision was ask, and the file bytes did not match. No second prompt. No 401. No device flow. The grant was not copied. `c2-grants-db` stayed up.

Simplification review stayed with the contestant. The Edge proof, a prompt-bearing clone, a matched permission file, and the remaining target scenarios remain open. Merging #25 stays blocked. This is not full conformance.

## v1.19 | 09:22:33–10:18:11 | Shared entry omitted | 2895 design / 19485 plan words

Continued from v1.18 at `5bba1e3`. One new tool, `write_shared_entry`, has no parameters and no grant. It writes `archon-lite c2 v1.19 memory` plus LF, attributed to the run author and source run. The same request does not create a second row.

Windows Node 24.24.0 `node test/remote.js shared-test` passed. Ubuntu `npm test` 51/51, then disposable `shared-test` passed, including forced cleanup. The one live prompt ran once: `node test/remote.js shared-once`. Exit 1. Line: `omitted`. The SDK responded, the callback asked, and the tool was not invoked once. No second prompt. No 401. No device flow. The grant was not copied. `c2-grants-db` stayed up.

The queued Alice Edge sign-in completed separately. The grant for `dunalduck0` / `51274745` was stored and is unexpired. That is not this prompt's result.

Simplification review stayed with the contestant. A matched shared entry, merging #25, and the remaining target scenarios remain open. This is not full conformance.

## v1.20 | 10:18:11–10:41:20 | Memory read by id | 2743 design / 20577 plan words

Continued from v1.19 at `905d3c4`. Sessions can recall one committed Memory entry by stored id for the bound author. No new model tool, prompt, GitHub write, or browser screen.

Windows Node 24.24.0 `node test/remote.js shared-test` passed. Ubuntu `npm test` 51/51, then disposable `shared-test` passed, including owned cleanup. A known id returned the stored body, author, and source run. An unknown id and both cross-author directions returned none. The no-term query returned only that author's committed rows, never the stopped omitted attempt. A missing binding returned none and made zero SDK and zero GitHub calls. Repeated reads wrote nothing. No prompt was sent. `shared-once` was not run. `c2-grants-db` stayed up.

Simplification review stayed with the contestant. A matched live shared entry, search, update, session notes, merging #25, and the remaining target scenarios remain open. This is not full conformance.

## v1.21 | 10:41:20–10:58:04 | Bound memory search | 2967 design / 21648 plan words

Continued from v1.20 at `97b5cca`. A non-empty search term is a case-sensitive substring of one author's stored body. It does not trim, fold case, rank, or cap at 21 rows. An empty term remains the existing author query. Misses return none and write nothing.

Windows Node 24.24.0 `node test/remote.js shared-test` passed. Ubuntu `npm test` 51/51, then disposable `shared-test` passed, including owned cleanup. More than 21 literal matches included the late stored text. Case, surrounding spaces, spaces alone, and literal `%` and `_` stayed distinct. Neither author received the other's rows or the omitted attempt. Missing actor and removed account binding returned none. Repeated hits and misses wrote nothing. Zero SDK, GitHub, and git calls. No prompt was sent. `shared-once` was not run. `c2-grants-db` stayed up.

Simplification review stayed with the contestant. A matched live shared entry, update, session notes, merging #25, and the remaining target scenarios remain open. This is not full conformance.
