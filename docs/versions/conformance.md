# Archon-Lite target conformance

This grades all 212 distinct requirements of the read-only [design](../target/design-v1.0.md) and [UI](../target/ui-v1.0.md), using the independent reviewer’s exact row wording and numbering at `ae46b82`. It is not a full-v1 acceptance claim. Historical milestone provenance remains in [the saved M52 report](report.md). Current working branch: `arena/c5-mai`.

| Grade | Count |
|---|---:|
| HUMAN-GATED | 5 |
| PARTIAL | 7 |
| REAL | 200 |

**REAL** means the actual product surface or external effect was verified; **PARTIAL** means only part of the requirement or proof exists; **STAND-IN** means fixture/injected external behavior; **MISSING** means unimplemented; **HUMAN-GATED** means real accounts or explicit operator actions are needed. The 20 reviewer gaps and remaining proof are not silently treated as N/A. The real [Edge walkthrough](evidence/e2e/README.md) captures current Alice/Bob UI; historical raw live outputs are in [evidence](evidence/).

Human gates remain: 34 (ten-account race), 115 (owner-approved expansion), 144 and 159 (a real non-member), 147 (live Copilot revocation; explicitly not performed). The reviewer’s live GitHub facts include [Alice #24](https://github.com/dunalduck0/archon-lite-arena/pull/24), [Bob #4](https://github.com/dunalduck2/archon-lite-arena-bob/pull/4) and [Bob #5](https://github.com/dunalduck2/archon-lite-arena-bob/pull/5).

| # | Requirement | Grade | Evidence / gap |
|---|---|---|---|
| 1 | Members sign in with GitHub | REAL | `src/identity/index.js` OAuth device flow + PKCE web callback; real dunalduck0/dunalduck2 grants (`grant-probe.log`: both GitHub 200) |
| 2 | Sessions is used in Edge | REAL | Live Edge against https://192.168.1.55:4501: `live-menu-edge.log`, `live-files-edge.log`; CI disposable Edge (run 50858933660, 4 PASS lines) |
| 3 | The agent designs, implements, tests and opens a PR through to merge | REAL | Alice PR dunalduck0/archon-lite-arena#24: product SDK authored → Docker test → push → PR → CI-failure + thread repair → product auto-merge `8b25cfc8` at head `997502cf` (`live-merge.log`, verified with gh) |
| 4 | The member can close the browser and return later while work continues | REAL | `live-crash.log`/`live-crash-recover.log`: no browser open during SIGKILL/restart; `live-product.log` runs continued across script/server restarts |
| 5 | Runs on one **Ubuntu 26** server | REAL | `ubuntu-26-host.log`: Ubuntu 26.04.1 LTS, kernel 7.0.0-48 |
| 6 | HTTPS | REAL | `src/web/tls.js`; every live log header `listening on https://192.168.1.55:4501` |
| 7 | Open-source PostgreSQL | REAL | `pg` 8.16.3, PostgreSQL in Docker (`scripts/ubuntu-remote.js` L252); `ubuntu-host-proof.log` pg_dump/pg_restore |
| 8 | Sessions is the only UI; no teams, projects, private sessions or anonymous links | REAL | Single Sessions UI (`web/index.html`, `src/web/index.js`); no team/project/private/anonymous routes; all routes protected |
| 9 | Five modules in one app server, with the dependency edges shown | REAL | `src/web`, `src/identity`, `src/sessions`, `src/memory`, `src/agent/tools` in one process (`src/web/server.js`); extra helper modules (pull-requests, artifacts, store) — see row 26 for the storage boundary gap |
| 10 | Identity checks admission before Web grants access | REAL | `src/web/index.js` protectedRoute → `identity.actor()` admission check on each request; 401 signin / 403 denied |
| 11 | Sessions checks submission and control rights | REAL | `src/sessions/index.js` L493 turn-holder check; Stop/Resume author check; live 403 (`live-other.log` forbidden:403) |
| 12 | A task is acknowledged only after the message and the queued run are both committed | REAL | Postgres store commits message + queued run in one transaction before 201; CI `store`/`postgres` tests |
| 13 | The original author's credentials are used, not the turn holder's | REAL | `live-other.log`: Bob held the turn, Alice's run kept Alice's SDK (`actor_id 51274745`) and Bob's run his own (`371530974`) |
| 14 | Missing credentials fail the run with no fallback | REAL | `src/agent/index.js` shared mode fails on missing credential (no global token, AGENT_MODE=auto rejected); real grant-expiry refusal (conformance L3) |
| 15 | Tools are registered on SDK session create **and** resume | REAL | `src/agent/index.js` passes tools on `createSession` and `resumeSession`; live resume of SDK `1d36718a…` executed tools after restart (`live-crash-recover.log`) |
| 16 | Each user has a separate CopilotClient, SDK sessions and tool bindings | REAL | Per-author `CopilotClient` + `author-<sha256>` baseDirectory; distinct live SDK IDs per account (`live-grants-sdk.log`, `live-other.log`) |
| 17 | Files in an SDK session's `files/` are shared session artifacts | REAL | `src/artifacts/files.js` L52/L88 `session-state/<sdk>/files`; live `sdk_file` outputs `reports/live-fdec3bde.md` (Alice) and `reports/bob-fdec3bde.md` (Bob) in `live-other.log` |
| 18 | Tool handlers verify run permissions; the model cannot change author or scope | REAL | `src/agent/tools/index.js` `toolScope` from server-side run; tools take no actor/branch/repo override; stale-scope 409s (`sessions/index.js` L248/L380) |
| 19 | Sessions and Memory tools return redacted results | REAL | Redaction on Sessions/Memory reads/writes (`redaction.test.js`, `identity-postgres.js` real PostgreSQL redaction assertions) |
| 20 | Both prevent duplicate writes on retry | REAL | requestId idempotency; live note retry returned same ID `7ba769a9…` (`live-other.log`) |
| 21 | Builds and tests run inside the dev container | REAL | `src/agent/worktree.js` `dockerArguments`; live `Verification: worktree_test=passed` in real Docker (`live-product.log`, `live-container.log`) |
| 22 | Container startup failure blocks execution with no host fallback | REAL | Owned Ubuntu Docker returned 125 for a deliberately nonexistent digest; the real Bob SDK run failed with product 503 `Worktree container startup is unavailable.`, unchanged Git HEAD/status and no host execution. `evidence/live-container-failure.log`; Linux CI enables M-29. |
| 23 | CI and reviews are read for the current head; a changed head needs fresh validation; an old green result is never reused | REAL | PR gates read for the current head; `head_changed` blocker; live Bob #3 external head advance blocked (`live-merge.log`), #24 re-validated at `997502cf` |
| 24 | Intent is recorded through Sessions before **each** GitHub write, and the outcome reported back | REAL | Durable PR intents (`pending/dispatched`) before each write; live open/merge intent rows in `live-loss.log`/`live-loss-merge.log` |
| 25 | Uncertain results are resolved before retrying | REAL | Live dropped GitHub 201 (PR open) and 200 (merge) reconciled before retry: `live-loss.log` remote=1, `live-loss-merge.log` merge `0f6648a8` |
| 26 | Only Identity, Sessions and Memory access PostgreSQL, each through its own tables | PARTIAL | Cross-module admission checks now use `PostgresStore.identityAdmission`; the physical tables still share one store and pool. The source remains `src/store/postgres/index.js`. |
| 27 | Credentials are explicit and `useLoggedInUser:false` | REAL | `src/agent/index.js` `useLoggedInUser:false` + explicit `gitHubToken` |
| 28 | The old client is retired before new work when credentials change | REAL | `src/agent/index.js` retires the client when the credential version changes; `sdk-resume.test.js` |
| 29 | Members are admitted by verified GitHub account ID | REAL | Roster keyed by stable GitHub numeric ID (`51274745`, `371530974` in live logs) |
| 30 | Admission is checked at sign-in | REAL | `identity.finish()` admission check at sign-in |
| 31 | Admission is checked on every protected request | REAL | `identity.actor()` on every protected route (`src/web/index.js`) |
| 32 | Admission is checked while streaming | REAL | Live updates are HTTP polling (`setInterval(refresh,500)`); every poll is a protected request; CI Edge shows revocation → 'Not admitted.' (`test/browser.js` L644) |
| 33 | An unadmitted browser cannot read history, search or live events | REAL | Unauthenticated → 401 `signin.html`, `/api` protected; synthetic outsider 403 on real PostgreSQL/HTTP |
| 34 | The ten-account maximum holds when two admissions race | HUMAN-GATED | SQL trigger + advisory lock (`store/postgres` L114–115, L514–520); real-PostgreSQL race of 14 concurrent admits across two instances (`test/identity-postgres.js` L1001). Only real ten-GitHub-account contention is unproven |
| 35 | Shared workspace; no per-reader GitHub check | REAL | Bob reads Alice's session/PR without per-reader GitHub check (`live-merge.log` reader lines) |
| 36 | At most one turn holder | REAL | Single `turnHolder` field; claim replaces it (`sessions/index.js` L466) |
| 37 | Claiming the turn removes submit rights but not run control | REAL | Live: Bob claimed; Alice kept Stop/Resume; Bob's Stop of Alice → 403 (`live-other.log`) |
| 38 | Only the submitter may stop or resume | REAL | Live 403 for Bob stopping Alice (`live-other.log`); `live-blocked-control.log` original author Stop/Resume |
| 39 | New tasks queue FIFO behind active work | REAL | Live Bob run `queued` behind Alice `active` (`live-other.log`); FIFO `queueOrder` tests |
| 40 | Different sessions progress concurrently | REAL | `live-capacity.log`: Alice and Bob sessions both `active` concurrently, both completed |
| 41 | Sessions **Search** (sessions and transcript passages by text) | REAL | `session_search` live in Bob's SDK run (`live-other.log`); real-PostgreSQL discovery tests |
| 42 | Sessions **Query** by repo, status or date | REAL | `session_query` (repo/status/date) — `discovery.test.js`, real PostgreSQL filters-before-limit (offline.log M-33/M-34) |
| 43 | Sessions **Read**: a session or bounded slice by ID | REAL | `session_read` tool with bounded slice (`agent/tools`), real PostgreSQL tests |
| 44 | Sessions **Write**: agent note attributed to the run and its author | REAL | Live `session_note` attributed to run/author (`live-other.log` notes:2) |
| 45 | Memory **Search** by text | REAL | Live `memory_search` (`live-other.log`) |
| 46 | Memory **Query** by author or date with no text required | REAL | Live `memory_query` by author ID with no search text (`live-other.log` prompt + result) |
| 47 | Memory **Read** returns an entry with attribution | REAL | `memory_read` returns author/source run; `memory.test.js`, real PostgreSQL |
| 48 | Memory **Write** creates **or updates** a shared entry, recording acting author and source run | REAL | `src/memory/index.js` create and update with actor + source run; real PostgreSQL idempotency/attribution (conformance L1); live create `eec3bf30…` author 51274745 source run 961d72d6 |
| 49 | Sessions supplies run identity and scope, not the model | REAL | Scope supplied by Sessions (`toolScope`); model args cannot set run/actor |
| 50 | A note cannot impersonate, rewrite history, claim a turn, start work or change run state | REAL | `session_note` append-only, rejects cross-session/run/actor/operation changes (`agent/tools`, `tools.test.js`) |
| 51 | Filters apply before the limit | REAL | Filters before limit in SQL (offline.log M-33/M-34/A-05) |
| 52 | No raw SQL, credentials or private execution records | REAL | No raw SQL tool; credentials/private records excluded (`memory/index.js`, `tools.test.js`) |
| 53 | A write is acknowledged only after commit; a retried request does not duplicate | REAL | Commit-then-ack; requestId replay; live note retry same ID |
| 54 | Each task creates one run bound to its author and repository | REAL | One run per task bound to author+repository (`sessions/index.js`); live runs carry account/repo |
| 55 | The prompt is sent through the author's own SDK client | REAL | Per-author SDK client (`live-grants-sdk.log` distinct SDK IDs) |
| 56 | Progress is saved for replay and recovery | REAL | Durable events + replay table `c5_session_replay`; live recovery after SIGKILL |
| 57 | Closing the browser does not interrupt execution | REAL | No browser open during live runs/crash (`live-crash*.log`) |
| 58 | **Queued:** durable; starts when session and host have capacity | REAL | Durable `queued` run, starts with session/host capacity (`capacity.js`); live `bobAtSubmit:queued` |
| 59 | Show the queue instead of refusing work | REAL | Submit returns 201 `queued` (not refused); UI shows queued state (CI Edge 'queue') |
| 60 | **Running:** late callbacks from a stopped or superseded run cannot commit or act | REAL | Generation fencing (`sessions/index.js` L170/L200/L556); live Stop interrupted Alice's SDK question call; stale scope 409 |
| 61 | **Waiting:** show what is pending (the specific check or review) | REAL | PR panel shows blocker/gate (`review_unknown`, `checks_pending`) and author_answer question (`live-menu-observe.log`) |
| 62 | Waiting releases execution capacity and the model request | REAL | Waiting releases capacity (`releaseCapacity`) and model request; Bob ran while Alice waited (`live-other.log`) |
| 63 | Continues when the answer or result arrives, unless stopped | REAL | Answer → `active` → completed (`live-other.log`); follow resumes on CI/review (`live-merge.log`) |
| 64 | **Stopped:** only its author may resume, when the session is free | REAL | Author-only Resume; live Resume → `waiting` (`live-other.log`, `live-blocked-control.log`) |
| 65 | **Blocked:** show the **last confirmed step** | REAL | Bob #7 follow shows `blocked`, `changes_requested`, and `Last confirmed step: PR #7 opened at 3bee23f770d540c4c25005b42d2c93994f24cdd2` in real Edge: `evidence/e2e/08-pr/05-bob-blocked-last-step.png`, `evidence/e2e/state.json`. Historical live [blocked control](evidence/live-blocked-control.log) also records the real Bob SDK run blocked after changes requested. |
| 66 | Blocked: show the reason and next action | REAL | `blocker` + `nextAction` (wait/retry/signin/review/stop, `store/common.js` L208/L217) shown in PR panel (`live-menu-edge.log`) |
| 67 | No loop or silent repeat of the task | REAL | Repair attempt limit; live Bob #4 `attempt_limit` after 3 attempts (`live-fourth.log`) |
| 68 | **Finished:** verified success or a specific failure | REAL | Completed / specific failure states with sanitized reasons; live completed runs |
| 69 | An auth failure names the service **and how to restore access** | PARTIAL | Copilot auth failures now say to sign in again in Sessions and check Copilot access; `src/agent/index.js` and `src/sessions/index.js`, plus targeted SDK-resume tests. No live removed-grant log has been captured. |
| 70 | A repeated request with the same ID returns the original run | REAL | Same requestId returns original run (`sessions`, `http.test.js`) |
| 71 | The same request ID with different content is rejected | REAL | Different content with same requestId → 409 (task hash) |
| 72 | Reconnect replays after the last event, or reloads if the cursor is gone | REAL | `/api/sessions/:id/replay` cursor + reload; CI Edge 'polling/restart' PASS |
| 73 | The submitter can Stop while running, waiting or blocked | REAL | Live Stop of waiting (Alice, `live-other.log`) and blocked (Bob #7, `live-blocked-control.log`); running Stop in CI Edge |
| 74 | Stop immediately prevents new actions and cancels execution and pending waits | REAL | Stop bumps generation, cancels handle and follow (`sessions/index.js` L556–557); live question call interrupted |
| 75 | A late answer, CI result or review cannot restart the run | REAL | Late answers/follows fenced by generation/state (`sessions` L130, L285); `pr-follow.test.js` |
| 76 | The outcome of any GitHub request already sent is recorded | REAL | Dispatched intents recorded `pending/dispatched:true` then reconciled (`live-loss.log`) |
| 77 | Resume preserves task, worktree, author and repair history | REAL | Resume keeps task, worktree, author, durable repair entries (`live-blocked-control.log`, `live-container.log` retained head) |
| 78 | Crash recovery checks committed progress, worktree and **outstanding actions** | REAL | Recovery checks durable events, retained worktree and pending intents (`live-crash-recover.log`, `live-loss*.log`) |
| 79 | Eligible runs recover under the original author | REAL | Recovered SDK `1d36718a…` under the original author (`live-crash-recover.log`) |
| 80 | Unanswered questions and pending checks or reviews are restored | REAL | Unanswered question survived SIGKILL; follows restored across restarts (`live-crash-recover.log`, `live-merge.log`) |
| 81 | Stopped runs are not restarted | REAL | Bob's stopped run stayed `stopped` after restart (`live-crash-recover.log`) |
| 82 | Unconfirmed GitHub writes are reconciled before another mutation | REAL | Pending intents reconciled before next mutation (`live-loss.log`, `live-loss-merge.log`) |
| 83 | After Stop, the next queued task starts in submission order | REAL | Stop drains queue in `queueOrder` (`sessions` L371); live Bob completed after Alice Stop |
| 84 | Stop discards no tasks; a resumed run does not interrupt others | REAL | Stop keeps other queued tasks; Alice Resume did not interrupt Bob (`live-other.log`) |
| 85 | After a PR-create crash, find the PR by repo, branch and intent, then continue | REAL | Live dropped PR-create 201 reconciled to the one matching PR (#5 on dunalduck2/archon-lite-arena-bob, remote=1) (`live-loss.log`) |
| 86 | An ambiguous outcome blocks instead of opening a second PR | REAL | In Alice’s own fixture, the real SDK created PR #2 at `17ecbbc4ba2e51a6ff78352b16b2679497f7862c`; the product response was deliberately dropped. The operator closed #2 and opened #3 at the identical SHA/title/body; the original SDK retried the exact request and durably blocked without a third PR. `evidence/live-ambiguous-open.log`. |
| 87 | After local checks, push the tested commit and open a PR | REAL | Docker test passed → `git push` tested commit → PR (`live-product.log`) |
| 88 | Sessions records repo, PR number and commit SHA | REAL | Sessions records repository, PR number/URL, head SHA (`live-merge.log` reader lines; PR panel Head) |
| 89 | Before each GitHub write, check that the run may still act | REAL | Generation/author/admission checked in the PR write transaction (`store/postgres` L269, L232); live Bob 403 / stale scope |
| 90 | Sessions monitors the PR in the background | REAL | Durable background follow (`c5_pr_follows`); live follow on #24 and Bob #4/#6/#7 |
| 91 | Feedback continues the original author's SDK session | REAL | Feedback resumes the original SDK `1efa03da…` for Alice #24 (`live-merge.log`, `live-thread-main.log`) |
| 92 | CI running or review pending → mark waiting, release the slot, poll later | REAL | Follow → `waiting`, capacity released, polled (`store/common.js` L195–209); live #24 waiting/pending |
| 93 | On CI failure: rebuild and retest in the container, push to the same branch, check the new CI | REAL | #24 real CI failure on e78d206 → Docker re-test → push same branch → test success at 997502c (gh verified) |
| 94 | A reviewer-requested in-scope change is repaired the same way | REAL | #24 review threads (copilot-pull-request-reviewer) fixed, replied and resolved via GraphQL; CHANGES_REQUESTED → APPROVED (gh verified) |
| 95 | Answer questions on the PR without an unnecessary commit | REAL | Bob #4 original real SDK used `pr_repair` with comment only: GitHub comment 7922916443 by `dunalduck2`; exact head `8c2389bc921a398c52be848244b8e5f5ec866570` was unchanged, with three prior code attempts still at three. `evidence/live-reply-only.log`. |
| 96 | Out-of-scope or unresolvable → blocked, explaining what failed and what to do next | PARTIAL | Explicit `out_of_scope` and `unresolvable` repair blockers are stored with actionable next steps; failing follow checks now say `repair`. No live out-of-scope example has been committed. |
| 97 | A comment cannot authorize a different task, account or branch-rule change | REAL | Comments are untrusted inputs; tool scope/policy/merge gates are server-side (`toolScope`, `RepositoryPolicy`); live #24 review comments processed without scope change |
| 98 | Merge rechecks that checks and reviews pass, **no blocking threads remain** and branch rules permit | REAL | Merge gates incl. GraphQL `reviewThreads.isResolved` (`pull-requests` L465–473); #24 merged only after threads resolved + required `test` passed + approval |
| 99 | The merge request carries the tested head SHA | REAL | Merge PUT `{sha: headSha}` (`pull-requests` L483); #24 merged at tested `997502cf` |
| 100 | Success is reported only when GitHub confirms the merge at that head | REAL | Confirmation via `merge_commit_sha` (L499); live merge `8b25cfc8` and `0f6648a8` confirmed |
| 101 | On SHA mismatch, reject and reassess the new head | REAL | `head_changed` blocker; live Bob #3 head advance blocked (`live-merge.log`) |
| 102 | On a lost response, check whether it merged before retrying | REAL | Live dropped merge 200 → check remote → confirmed `0f6648a8` without retry duplicate (`live-loss-merge.log`) |
| 103 | At most three automatic repairs per PR, shared across CI and review | REAL | Durable `attempted:true` repair entries per PR URL, limit 3 (`pull-requests` L946–1129); live Bob #4 fourth denied |
| 104 | The same failure seen again while polling does not count | REAL | Attempts counted from repair requests, not observations; repeated follow polls on #24/#4 did not consume attempts |
| 105 | Waiting, server restart or a new push does not reset the count | REAL | Count durable across restarts and pushes (#24 three episodes across process restarts; `pr-repair.test.js`) |
| 106 | A third fix that passes CI but needs human review waits and can still merge | REAL | #24: third repair passed CI, waited for required approval, then product auto-merged (approver was the arena github-actions review workflow) |
| 107 | A fourth fix needed → blocked, reporting the remaining failure | REAL | Live Bob #4 `blocked / attempt_limit / attempt 3` after three `code_test_failed` (`live-fourth.log`) |
| 108 | Every admitted member reads every session and memory entry and lists every artifact; only the turn holder submits; only the submitter stops or resumes | REAL | Shared reads (Bob reads Alice's session/PR/files: `live-merge.log`, `live-files-edge.log`); turn/submitter rules live (`live-other.log`) |
| 109 | No Archon code or deps; no Azure in build or runtime | REAL | Deps only `@github/copilot-sdk`, `express`, `pg` (+playwright dev); no Archon/Azure (`package.json`) |
| 110 | Author binding, including after restart | REAL | Author binding across restart (`live-crash-recover.log`, #24 across restarts) |
| 111 | Never blindly repeat an uncertain external write | REAL | Live lost-response reconciliation without blind repeat (`live-loss*.log`) |
| 112 | Routine delivery needs no extra approvals; merge only the tested commit when GitHub permits | REAL | #24 auto-merged by product with no extra approval beyond GitHub's required review; merges only tested SHA |
| 113 | Dev container has no host sockets, credentials or other worktrees | REAL | `--network none`, no socket/credential mounts, only own worktree volume (`worktree.js` L208); live Docker proof (conformance L4, `live-container.log`) |
| 114 | Starts with two seats | REAL | Roster is owner-configured (`IDENTITY_ROSTER`); live deployment admits exactly Alice and Bob (`grant-probe.log`) |
| 115 | Owner approves expansion, up to ten | HUMAN-GATED | Expansion = owner edits roster; cap 10 enforced in trigger/advisory lock and tested on real PostgreSQL; expanding beyond two with real accounts needs additional real GitHub accounts |
| 116 | Redact before PostgreSQL, logs and displayed conversation | REAL | Redaction before store/log/display (`redaction.test.js`, real PostgreSQL redaction tests) |
| 117 | Withhold content if redaction fails; no override | REAL | Redaction failure withholds content (offline.log T-12 'failed redaction/storage do not acknowledge or mutate') |
| 118 | GitHub sign-in, Copilot access and repo write are distinct; the author's grant is used per operation | REAL | Separate grant probe (GitHub) and SDK per-account probe (`grant-probe.log`, `live-grants-sdk.log`); push/PR use author grant |
| 119 | No speculative login prompt or fallback account | REAL | Shared mode rejects `COPILOT_GITHUB_TOKEN`/`GH_TOKEN`/`GITHUB_TOKEN` and `AGENT_MODE=auto`; no fallback account |
| 120 | When a service rejects auth, stop the affected work with a redacted, service-specific error | REAL | Real grant-expiry refusal (conformance L3); sanitized service-specific errors (`agent/index.js` L13–16, `identity` L119) |
| 121 | Browser controls work without a working model | REAL | Stop/Resume/claim are HTTP controls independent of the SDK; CI Edge 'failure' + controls PASS; live Stop/Resume on blocked run |
| 122 | Untrusted material cannot authorize tools, redirect writes, change the actor or relax merge rules | REAL | Same as row 97: authority comes from server scope and policy, not content |
| 123 | Edits are preserved in the worktree | REAL | Retained worktree head `3bee23f` survived container removal (`live-container.log`) |
| 124 | Dev container is disposable and non-root | REAL | `--rm`, `--user 1000:1000` (uid 0 rejected) (`worktree.js` L206–208); live container removed after use |
| 125 | Fixed trusted image | REAL | Default image is pinned to `node@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f`; unpinned images are rejected. Owned Ubuntu Docker returned this exact RepoDigest. |
| 126 | Bounded resources | REAL | `--memory 512m --cpus 1 --pids-limit 128`, read-only rootfs, tmpfs cap (`worktree.js` L208) |
| 127 | Restricted networking; private services denied | REAL | `--network none`, `--cap-drop ALL`, `no-new-privileges` (`worktree.js` L208) |
| 128 | Repo-supplied container configs are rejected | REAL | Container image/args come only from server config with regex validation; repository content (e.g. `.devcontainer`) is never consulted |
| 129 | Operational state and raw SDK errors stay out of shared history | REAL | Only whitelisted sanitized SDK errors reach history (`sessions/index.js` L16) |
| 130 | Concurrency comes from measured host capacity | REAL | `src/sessions/capacity.js` uses `os.availableParallelism()` and `os.freemem()`; measured on Ubuntu (cpu 8, derived 8) in `ubuntu-host-proof.log`; live concurrency `live-capacity.log` |
| 131 | No fixed product-wide run count or elapsed cutoff; a run waiting for review does not expire | REAL | No global run cap or wall-clock expiry; #24 waited across long review/restarts |
| 132 | Individual commands are bounded | REAL | Per-command timeouts (`worktree.js` L113, L210–214; git push 30 s) |
| 133 | Only HTTPS is exposed | REAL | HTTPS listener only on 192.168.1.55:4501 (`tls.js`); production requires TLS |
| 134 | PostgreSQL and container controls stay private | REAL | PostgreSQL published only on `127.0.0.1:4502` (`scripts/ubuntu-remote.js` L252, `test/ubuntu.js` L822/L1313); no Docker socket exposed |
| 135 | Back up the database, essential worktrees and keys | REAL | `scripts/backup.js` covers DB (`pg_dump -Fc`), `worktrees`, `sdk`, `identity-grant.key`; `ubuntu-backup` PASS |
| 136 | Restoration is tested | REAL | Real pg_dump/pg_restore on Ubuntu PostgreSQL (`ubuntu-host-proof.log`); offline M-43 restore tests |
| 137 | Outstanding GitHub effects are reconciled before writes resume | PARTIAL | Restore fencing is proven; no restore-then-reconcile against real GitHub is committed. |
| 138 | Per-user identity and credential isolation is verified before unattended writes | REAL | Per-user identity/credential checks recorded before unattended writes (`grant-probe.log`, `live-grants-sdk.log`); automatic merge is opt-in per account (`identity/repositories.js` L17) |
| 139 | Admissions and GitHub writes are suspended if isolation or attribution fails | PARTIAL | Real owned Docker mismatch and durable safety are proven; product HTTP endpoint suspension still uses a wrapper, and attribution mismatch is injected. |
| 140 | Outcomes, interruptions, required reviews and blockers are recorded | REAL | Durable run events, follows, blockers and review states (`live-merge.log`, `live-menu-observe.log`) |
| 141 | One app server; prove disconnect does not stop work and restart recovers | REAL | Single process; disconnect + SIGKILL restart recovery proven (`live-crash*.log`). Traceability: design L194/L204 (§7 decision + comparison table) |
| 142 | Copilot and GitHub access are verified independently | REAL | GitHub grant probe and Copilot SDK probe run independently per account (`grant-probe.log`, `live-grants-sdk.log`). Traceability: design L206 (comparison table) |
| 143 | Alice and Bob see the same task and history in Edge on a fresh Ubuntu without Azure or Archon | PARTIAL | The fresh real-account install proof is still absent. The current E2E used the persistent Ubuntu 26 deployment and real Alice/Bob grants: `evidence/e2e/README.md`. |
| 144 | A live signed-in **non-member** cannot read or subscribe | HUMAN-GATED | Outsider denial implemented (`actor()` 403, `denied.html`) and tested with a synthetic outsider on real PostgreSQL/Edge; needs a real third GitHub account outside the roster |
| 145 | Bob claims while Alice's task is **running**; his task queues; he cannot stop hers; her PR updates use her account, including after restart | REAL | Live: Alice `active`, Bob claims+submits → `queued`, Bob Stop → 403 (`live-other.log`); Alice's PR updates stayed on dunalduck0 across restarts (#24) |
| 146 | Alice stops while waiting with Bob's task queued; Bob's task starts **once Alice's run stops**; Alice resumes later | REAL | Alice waiting retains the session FIFO position while releasing model/host capacity; Bob stays queued until Alice Stop and then starts. Real Edge evidence `evidence/e2e/02-claim/05-bob-still-queued-during-question.png` and `06-bob-started-after-stop.png`; targeted regression `test/tools.test.js`. |
| 147 | Alice loses Copilot access while Bob works in another session; her next SDK call fails; Bob continues; no host fallback | HUMAN-GATED | Per-author failure/no-fallback implemented and tested with injected revocation; needs a live Copilot access revocation on a real account |
| 148 | All Search/Query/Read/Write in both domains; retrying a note creates no duplicate; author filter without a search term | REAL | Fresh real SDK walkthrough calls all four Sessions operations and all four Memory operations. Bob updates Alice’s existing entry in a separate real SDK run; independent Ubuntu SQL confirms Bob as acting author and source-run owner. `evidence/e2e/05-memory/03-bob-updates-alice-entry.png`, `evidence/e2e/sql.log`, `evidence/e2e/state.json`. |
| 149 | Closing Edge does not stop work; server restart **or host reboot** keeps authorship and queue; stopped stays stopped; stale callbacks cannot write | PARTIAL | Owned service process restart is proven and persistent service is running again; no physical Ubuntu host reboot with an active/queued/question set has been performed. |
| 150 | Bob resumes after container removal; edits survive; new isolated container; startup failure blocks | REAL | Bob retained edits and a new isolated Docker container are in `evidence/live-container.log`; a new real Docker run with a nonexistent digest failed with code 125 and product 503 without host fallback in `evidence/live-container-failure.log`. Linux CI pre-pulls the pinned image and enables M-29. |
| 151 | CI failure **and** requested changes fixed on the same PR, then merged; required review leaves capacity; fourth repair → blocker | REAL | #24 CI failure + requested changes fixed on same PR then merged (gh verified); waiting released capacity (`live-capacity.log`); fourth repair → blocker (`live-fourth.log`) |
| 152 | New push before merge or lost response: never merge unverified; check the remote before retrying; no duplicate or wrongly attributed write | REAL | Bob #3 head change blocked; dropped open/merge responses reconciled with no duplicate; author attribution checked (`live-merge.log`, `live-loss*.log`) |
| 153 | Collapsible left sidebar on every page | REAL | Rail with collapse toggle on all pages (`web/assets/rail.js`); CI Edge |
| 154 | The member's avatar at the bottom of the rail **opens** a menu with login, Theme and Sign out | REAL | Avatar toggle menu with login, Theme, Sign out (`test/browser.js` L249–252) |
| 155 | Narrow screens: compact header with a sidebar toggle, one column | REAL | Narrow layout at 760px with toggle; Edge viewport 500px test (`test/browser.js` L80–81) |
| 156 | Click opens a session; right-click opens it in a new tab (real link) | REAL | Session rows are `<a>` links (`web/app.js` L402); new-tab open tested in Edge |
| 157 | Every PR and openable file is a real link | REAL | PR `Open` and file entries are anchors with `target=_blank` (`app.js` L198, `files.js` L94) |
| 158 | Sign-in page has one **Sign in with GitHub** button and no other providers | REAL | `web/signin.html` single 'Sign in with GitHub' button |
| 159 | An unadmitted account sees only "not admitted" | HUMAN-GATED | `denied.html` shows only 'Not admitted.' (Edge test L644 with fixture identity); needs a real non-roster GitHub account to sign in |
| 160 | Sign out ends only this browser; running and queued tasks continue | REAL | Logout deletes only this browser session; tasks continue (CI Edge 'Sign out' L651; U5) |
| 161 | Sign-out is a CSRF-protected form | REAL | Sign out is now a real POST form with existing Origin/Sec-Fetch-Site CSRF protection. Disposable Edge passed sign-out; `web/app.js`, `test/browser.js`. |
| 162 | Theme is System (default), Light or Dark | REAL | `web/assets/theme.js` System/Light/Dark, default System |
| 163 | Theme is remembered per browser and shared across tabs | REAL | localStorage + `storage` event cross-tab sync; Edge test L42–49 |
| 164 | System follows OS changes without reload | REAL | `matchMedia` change listener; Edge `emulateMedia` switch |
| 165 | No flash of the wrong theme while loading | REAL | `theme.js` loaded in `<head>` before CSS paint |
| 166 | The sign-in page offers the same theme choice | REAL | Theme picker on `signin.html` rail |
| 167 | Monospace for code, **paths, SHAs and PR refs** | REAL | File path labels now use monospace; disposable Edge asserts computed style. `web/assets/style.css`, `test/browser.js`; real Files UI in `evidence/e2e/07-files/01-merged-sdk-files.png`. |
| 168 | Syntax highlighting has light **and dark** palettes | REAL | Light and dark `.code-*` token palettes (`style.css`) |
| 169 | WCAG AA contrast in both themes | REAL | Disposable Edge checks text, muted, links, button/stop, syntax tokens and passing/pending/failing status colors against the surface in both themes; `test/browser.js`. |
| 170 | Green = passing **or merged**; red = failing; amber = running | REAL | `prStatus`: merged/passing green, failing/blocked red, pending amber (`app.js`) |
| 171 | Home lists all sessions | REAL | Home lists all sessions (protected discovery) |
| 172 | Creator and Participant filters; one member each; **Me** shortcut; filters combine | REAL | Creator and Participant selects (Anyone/Me/roster) combined (`test/browser.js` L437–452) |
| 173 | A **New session** box above the list | REAL | New session task box above the list creates the session and optionally submits its first task. Real Edge `evidence/e2e/01-shared/02-alice-home.png`; `web/app.js`, `test/browser.js`. |
| 174 | Row shows title, creator, participants' avatars, run state and last activity | REAL | Row title link, creator, participant avatars, state, last activity (`app.js`; Edge L430–431) |
| 175 | PR marks coloured by state at the end of each row | REAL | `homePRs` coloured dots at the end of each row (`app.js` L109) |
| 176 | Sort by last activity (default), created or title, ascending or descending | REAL | Sort activity/created/title, asc/desc, default activity |
| 177 | A participant is anyone who submitted a task, creator included | REAL | Participants persisted on submit, creator included (`src/store/discovery.js`, offline.log A-05) |
| 178 | Sort and filters live in the URL | REAL | `pushState` URL params for sort and filters; Edge asserts filter restored from URL |
| 179 | Artifacts are files in `session-state/<sdk-id>/files/` inside the author's Copilot home | REAL | `files.js` L52/L88 `<author home>/session-state/<sdk>/files`; live SDK files (`live-other.log`) |
| 180 | Every member sees one merged tree across participants and SDK sessions | REAL | Merged tree over Alice's and Bob's SDK sessions (`live-other.log` files from two SDK IDs) |
| 181 | Viewing a file opens a new tab | REAL | Files open in new tab (`files.js` L94; Edge `waitForEvent('page')` L291–314) |
| 182 | **PRs (n)** button in the session header, with a worst-status dot | REAL | 'PRs (n)' button with worst-status dot (`live-menu-edge.log` count 3) |
| 183 | Each entry shows `owner/repo#n`, title, state (draft/open/merged/closed), CI and run author | REAL | Entry: `owner/repo#n`, title, PR state, CI, Actor (`app.js` L193–205) |
| 184 | **Open** goes to the PR on GitHub in a new tab | REAL | Open link `_blank` to GitHub PR (`app.js` L198; `live-menu-edge.log` three URLs) |
| 185 | The list comes from Sessions' records | REAL | PR list from Sessions' `c5_pull_requests` records |
| 186 | The list updates live | REAL | Polling refresh updates PR list (Edge 'PRs (1)' → 'PRs (3)') |
| 187 | The list is hidden when the session has no PRs | REAL | PR section hidden with no PRs (`#pull-requests [hidden]`, Edge) |
| 188 | A **Files** button opens a side panel holding only a collapsible tree | REAL | Files side panel with `<details>` collapsible tree only (`files.js` L102–105) |
| 189 | A colliding path gets a new name such as `report-2.md` **and keeps that name** | REAL | The first holder keeps `report.md`; a newcomer receives `report-2.md` and the original URL still opens after collision and restart. `src/artifacts/files.js`, `test/sdk-files.test.js`; real merged Files in `evidence/e2e/07-files/01-merged-sdk-files.png`. |
| 190 | Hovering a file shows author and last-modified time | REAL | `title` with author and time on file entries (Edge title check) |
| 191 | The tree updates as files appear | REAL | Open panel polls and updates as files appear |
| 192 | Each text or image file links to `/sessions/<id>/files/<path>` in a new tab | REAL | Links `/sessions/<id>/files/<encoded path>` (`files.js` L62–72) in new tab |
| 193 | Other files are listed without a link and not served | REAL | Unsupported kinds have no link and the route returns 404 (`files.js` L44, L157) |
| 194 | Markdown is rendered with a Preview/Code toggle | REAL | Markdown Preview/Code toggle (`app.js` L483–490) |
| 195 | HTML is a static preview with a Preview/Code toggle | REAL | HTML static sandboxed preview + Code toggle (`files.js` L134) |
| 196 | Other text is syntax-highlighted | REAL | Other text syntax-highlighted (`.code-*` tokens; offline renderer tests) |
| 197 | Images render as pictures | REAL | Images rendered as pictures (`kind: image`) |
| 198 | Markdown in the conversation follows the same rules | REAL | Conversation Markdown uses the same inert renderer (`app.js` L121; offline.log T-14) |
| 199 | Admission is checked on every page, file request and live update | REAL | Admission on pages, file API and every poll (`src/web/index.js` L89, L118) |
| 200 | Only files inside artifact folders are served; anything else returns "not found" | REAL | Registered roots only; traversal/symlinks/encoded `..` → 404 (`test/sdk-files.test.js` L134–135) |
| 201 | A file can link to another session's artifacts | REAL | Cross-session link opened in Edge by Bob to Alice's file (`live-files-edge.log`, CI Edge PASS line 2) |
| 202 | Artifacts are shown as written, without redaction | REAL | SDK files served unredacted to admitted members (offline.log M-24) |
| 203 | Sanitize Markdown, escape raw HTML, allow only http/https/mailto links | REAL | Inert Markdown renderer, escaped HTML, http/https/mailto only (offline.log T-14) |
| 204 | HTML goes in a sandboxed iframe with no scripts, forms or same-origin | REAL | `iframe sandbox="allow-popups"` (no scripts/forms/same-origin) (`files.js` L134) |
| 205 | CSP stops remote images, styles and other loads | REAL | Preview CSP `default-src 'none'` etc. (`files.js` L3, L55) |
| 206 | Links in an HTML preview open in a new tab | REAL | Preview links forced `_blank` (`files.js` L126–128) |
| 207 | Rendering a file cannot trigger an action | REAL | Rendering only inserts inert nodes; no action endpoints reachable from preview (offline.log 'no unsafe HTML sink') |
| 208 | Participant: Me shows only her sessions, sorted by activity, with the filter in the URL; right-click opens a new tab | REAL | Participant: Me via URL, activity sort, new-tab link (`test/browser.js` L437–455) |
| 209 | Bob opens Alice's MD and HTML from Files; each opens in a new tab; HTML runs no scripts and loads nothing remote | REAL | Bob opens Alice's MD/HTML in new tabs; HTML sandbox/CSP (`live-files-edge.log`, CI Edge PASS line 2) |
| 210 | `/sessions/<id>/files/../../secrets` → "not found" | REAL | Route accepts one encoded segment; traversal forms rejected with 404 (`sdk-files.test.js` L134–135) |
| 211 | **PRs (3)** shows a red dot; each entry opens its PR on GitHub in a new tab | REAL | `live-menu-edge.log`: PRs (3), status blocked (red), three GitHub URLs opened `_blank` |
| 212 | OS dark mode switches two tabs without reload; sign-out ends her browser session; her task continues | REAL | Edge OS dark switch on two tabs without reload + sign-out with task continuing (`test/browser.js` L37–65, L651) |
