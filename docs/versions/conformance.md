# v1.0 requirement-level conformance

The 212 requirement IDs/source references are preserved from the independent
review of ba00076. Unchanged rows retain that review's evidence/grade; old line
numbers refer to ba00076, not the current source. Changed rows name the new
implementation and focused evidence. REAL means product code plus regression
or committed live evidence, **not** that every scenario was freshly exercised.
The [walkthrough](evidence/e2e/README.md) separately labels fresh, retained and
unfinished live browser steps. Human sign-in/revoke is not replaced by a mock.

Abbreviations retained from the review: idx=web/index.ts, tpl=web/templates.ts,
app=web/assets/app.js, css=web/assets/styles.css, ses=sessions/index.ts,
art=sessions/artifacts.ts, tools=agent-tools/index.ts, dc=agent-tools/devcontainer.ts,
gh-live=github/live-backend.ts, cop=copilot-adapter/index.ts. Paths start at src/.
evNN denotes evidence/NN-*.txt.

| Grade | Rows |
|---|---:|
| REAL | 210 |
| HUMAN-GATED | 2 |
| Total | 212 |

Regenerate without changing IDs:
`node test/e2e/build-conformance.ts [path-to-original-review]`.
Do not upgrade partial live scenarios from screenshots of retained end states.
The original review asked for a host reboot in S6; the target permits server
restart **or** host reboot. A shared-host reboot has not been performed.

| # | Source | Requirement | Grade | Evidence |
|---|---|---|---|---|
| 1 | design L9 | Members sign in with GitHub | REAL | idx L529–597 (device flow); test/core/identity.test.ts "GitHub OAuth Device Flow…"; ev02 `UNAUTH_AND_NO_STANDIN_ROUTES` |
| 2 | design L9 | Sessions is used in Edge | REAL | All live producers launch Playwright `channel:"msedge"` (test/e2e/live-v15-nfrs-and-scenarios.ts L330 etc.); ev02/04/08 |
| 3 | design L9 | The agent designs, implements, tests and opens a PR through to merge | REAL | ev08 `V15_AGENT_CI_REPAIR_AND_MERGE`: PR #16 merged, runStatus finished |
| 4 | design L9 | The member can close the browser and return later while work continues | REAL | ev02 `U5_SIGNOUT_CONTINUITY`; ev04 `S6_FULL_STACK_RESTART`; test/web/server.test.ts "…cleans up disconnects" |
| 5 | design L11 | Runs on one **Ubuntu 26** server | REAL | evidence/13-v21-closure.txt: /etc/os-release reports Ubuntu 26.04.1 LTS. No fresh OS installation is claimed. |
| 6 | design L11 | HTTPS | REAL | idx L56–111 (TLS, no downgrade); test/web/tls.test.ts (2 tests); ev01 listener 192.168.1.55:4343 https |
| 7 | design L11 | Open-source PostgreSQL | REAL | `*/postgres-backend.ts`; test/web/entrypoint.test.ts "createApp wires DATABASE_URL…"; ev01 psql output |
| 8 | design L11 | Sessions is the only UI; no teams, projects, private sessions or anonymous links | REAL | idx route table has no such routes; test/web/auth-access.test.ts "unauthenticated redirect vs API/SSE 401" |
| 9 | design L17–53 | Five modules in one app server, with the dependency edges shown | REAL | test/architecture/architecture.test.ts (A-01 edge/cycle fixtures, 17 tests) |
| 10 | design L59 | Identity checks admission before Web grants access | REAL | idx L512–526, L600–641; auth-access.test.ts "…unadmitted outsider 'not admitted'" |
| 11 | design L60 | Sessions checks submission and control rights | REAL | test/web/authored-sessions.test.ts "…forged author rejection (403)…submitter-only controls" |
| 12 | design L60 | A task is acknowledged only after the message and the queued run are both committed | REAL | sessions-v02.test.ts "failed persistence commit does not publish uncommitted progress…"; idx prompts 201 |
| 13 | design L61 | The original author's credentials are used, not the turn holder's | REAL | github-pr.test.ts "…author-bound credentials survive turn handoff…"; ev04 `S2_S3_COMPLETE` |
| 14 | design L61 | Missing credentials fail the run with no fallback | REAL | ses L796–801 (GitHub), L995–1001 (Copilot); sessions-v06.test.ts "per-user credential isolation, copilotToken revocation…" |
| 15 | design L62 | Tools are registered on SDK session create **and** resume | REAL | agent-tools.test.ts "registers all 8 tools on createSession and resumeSession…"; copilot-adapter.test.ts "T-03 …" |
| 16 | design L62 | Each user has a separate CopilotClient, SDK sessions and tool bindings | REAL | cop L300–378; copilot-adapter.test.ts "isolates concurrent per-user clients…"; ev01 per-user copilot-homes 700 |
| 17 | design L62 | Files in an SDK session's `files/` are shared session artifacts | REAL | art L164–198; artifacts.test.ts "C-02 artifacts: default …session-state root…" |
| 18 | design L63 | Tool handlers verify run permissions; the model cannot change author or scope | REAL | tools L1088–1117; agent-tools.test.ts "C-06 scope & input enforcement…forged identity/scope…" |
| 19 | design L64 | Sessions and Memory tools return redacted results | REAL | sessions-v08.test.ts "C-02 redacts…"; memory.test.ts "redacts secrets before storage…" |
| 20 | design L64 | Both prevent duplicate writes on retry | REAL | sessions-v08.test.ts "appendAgentNote…idempotency"; memory.test.ts "deduplicates concurrent retries…"; ev07 `V15_S5…` |
| 21 | design L65 | Builds and tests run inside the dev container | REAL | dc L304–332; devcontainer.test.ts "enforces A-08 profile…"; ev04 `S7_DOCKER_INSPECT_AND_RM` |
| 22 | design L65, L168 | Container startup failure blocks execution with no host fallback | REAL | tools L1059–1080; workspace-worktree.test.ts "…blocks run even if SDK consumes DevContainerStartupError"; ev05 "DOCKER FAIL-CLOSED" |
| 23 | design L66, L126 | CI and reviews are read for the current head; a changed head needs fresh validation; an old green result is never reused | REAL | gh-live L335–350 (filters to head_sha); ses feedbackKey includes headSha (L1801–1804); github-live.test.ts "…never reusing old green CI" |
| 24 | design L67, L124 | Intent is recorded through Sessions before **each** GitHub write, and the outcome reported back | REAL | sessions-v02 GitHub write journal test; github-pr SHA-pinned merge test. Push, merge and reply intents/outcomes persist in sessions_runs.safety_json; PR creation retains its prior intent. |
| 25 | design L67 | Uncertain results are resolved before retrying | REAL | sessions-v02 GitHub write journal test observes the saved push SHA before retry is possible; unknown results block. GitHub merge reconciliation tests retain lost-response coverage. |
| 26 | design L68 | Only Identity, Sessions and Memory access PostgreSQL, each through its own tables | REAL | architecture.test.ts "invalid-db-outside-storage…A-01-DB-BOUNDARY"; prefixed tables (identity_*, memory_*, …) |
| 27 | design L70 | Credentials are explicit and `useLoggedInUser:false` | REAL | src/copilot-adapter/live-client.ts L222–224; architecture.test.ts "invalid-logged-in-user…" |
| 28 | design L70 | The old client is retired before new work when credentials change | REAL | cop L322–328; copilot-adapter.test.ts "…rotates/retires only the affected user client" |
| 29 | L78 | Members are admitted by verified GitHub account ID | REAL | identity_members.github_id (src/identity/postgres-backend.ts L97–105); ev01 member table |
| 30 | L78 | Admission is checked at sign-in | REAL | identity.test.ts "Device Flow…unadmitted rejection"; auth-access.test.ts outsider test |
| 31 | L78 | Admission is checked on every protected request | REAL | idx L600–641; auth-access.test.ts "Loopback revocation: blocks protected routes…" |
| 32 | L78 | Admission is checked while streaming | REAL | idx L710–755 and L1374–1469 (per-event re-check); auth-access.test.ts "…zero post-revocation bytes on busy and idle SSE streams" |
| 33 | L78 | An unadmitted browser cannot read history, search or live events | REAL | Loopback HTTP test with a signed-in outsider (auth-access.test.ts). The live third-account proof is row 145 |
| 34 | L78 | The ten-account maximum holds when two admissions race | REAL | evidence/16-v21-postgres.txt and pg-conformance.ts: two independent PostgreSQL identity pools race for the final place; exactly one succeeds, one AdmissionLimitError, final admitted count 10. Isolated test database dropped afterward. |
| 35 | L80 | Shared workspace; no per-reader GitHub check | REAL | Session routes have no per-reader GitHub call; ev04 S1/S2 (Bob reads Alice's session) |
| 36 | L82 | At most one turn holder | REAL | sessions-v06.test.ts "authored session tracks creator, turn holder, claimTurn handoff…" |
| 37 | L82 | Claiming the turn removes submit rights but not run control | REAL | same test; ev04 `S2_S3_COMPLETE` (bobClaim 200) |
| 38 | L82 | Only the submitter may stop or resume | REAL | ses stopRun L2802ff, resumeRun L2878ff; ev04 `bobStopAliceStatus:403` |
| 39 | L82 | New tasks queue FIFO behind active work | REAL | sessions.test.ts "same-session FIFO queue advances…". Waiting semantics: see row 146 |
| 40 | L82 | Different sessions progress concurrently | REAL | sessions.test.ts "another session progresses independently…"; v13-nfr test "host-wide cap across sessions" |
| 41 | L90 | Sessions **Search** (sessions and transcript passages by text) | REAL | tools `sessions.search`; sessions-v08.test.ts "searchSessions…"; ev07 `V15_S5_ALL_TOOLS…` |
| 42 | L91 | Sessions **Query** by repo, status or date | REAL | `querySessions`; sessions-v08.test.ts "(filters before limit)" |
| 43 | L92 | Sessions **Read**: a session or bounded slice by ID | REAL | `readSessionSlice`; same test |
| 44 | L93 | Sessions **Write**: agent note attributed to the run and its author | REAL | ses appendAgentNote L2279–2352; notes-redaction.test.ts "renders distinct attributed agent_note…" |
| 45 | L90 | Memory **Search** by text | REAL | memory.test.ts "…supports search/query/read…" |
| 46 | L91 | Memory **Query** by author or date with no text required | REAL | src/memory/postgres-backend.ts L144–177; ev07 `byLoginCount` |
| 47 | L92 | Memory **Read** returns an entry with attribution | REAL | memory.test.ts |
| 48 | L93 | Memory **Write** creates **or updates** a shared entry, recording acting author and source run | REAL | memory.test.ts: existing-entry updates, attribution, immutable retries/conflicts and rollback; optional entryId exposed by memory.write agent tool. |
| 49 | L95 | Sessions supplies run identity and scope, not the model | REAL | Forbidden args rejected (tools L1088–1117); agent-tools.test.ts scope test |
| 50 | L95 | A note cannot impersonate, rewrite history, claim a turn, start work or change run state | REAL | agent-tools.test.ts "…cross-session writes, and control mutations" |
| 51 | L95 | Filters apply before the limit | REAL | sessions-v08.test.ts and memory.test.ts "applies filters before limit"; SQL WHERE then LIMIT |
| 52 | L95 | No raw SQL, credentials or private execution records | REAL | 15-tool list (tools L459–1420) has no SQL tool; architecture DB boundary |
| 53 | L95 | A write is acknowledged only after commit; a retried request does not duplicate | REAL | memory.test.ts "rejects beforeCommit failure without writing"; sessions-v08 idempotency |
| 54 | L99 | Each task creates one run bound to its author and repository | REAL | ses dispatch; sessions-v06 tests |
| 55 | L99 | The prompt is sent through the author's own SDK client | REAL | ses L995–1001 fetches the author's token; copilot-adapter per-user test |
| 56 | L99 | Progress is saved for replay and recovery | REAL | sessions-v02.test.ts "500-event replay log…" |
| 57 | L99 | Closing the browser does not interrupt execution | REAL | server.test.ts SSE disconnect test; ev04 S6 |
| 58 | L105 | **Queued:** durable; starts when session and host have capacity | REAL | ses L715–753 (host capacity); v13 test "host-capacity concurrency"; recovery keeps queued order |
| 59 | L105 | Show the queue instead of refusing work | REAL | app L307 (`status-pill--queued`), `run.queued` SSE (app L964) |
| 60 | L106 | **Running:** late callbacks from a stopped or superseded run cannot commit or act | REAL | ses L976–990 fence; sessions-v02.test.ts "execution generation fence…"; agent-tools "Stop race fence"; ev11 |
| 61 | L107, L130 | **Waiting:** show what is pending (the specific check or review) | REAL | github-live pendingCheckNames/requestedReviewers observation; Sessions persists named waitingMessage; ui-conformance test renders it through HTML/SSE. Live named-review capture remains in walkthrough scope. |
| 62 | L107, L130 | Waiting releases execution capacity and the model request | REAL | ses L1117–1118, L1226–1227; cop L443–445 aborts the SDK request on a question; github-pr.test.ts "waiting slot release while polling" |
| 63 | L107 | Continues when the answer or result arrives, unless stopped | REAL | sessions-v02.test.ts "…answer continues once…"; github-pr repair test |
| 64 | L108 | **Stopped:** only its author may resume, when the session is free | REAL | ses resumeRun author-only and re-queued at the back; sessions-v02 "resume cannot jump the queue" |
| 65 | L109 | **Blocked:** show the **last confirmed step** | REAL | RunSnapshot.lastConfirmedStep; blocked display always includes a last-confirmed step, conservatively Task accepted when no later checkpoint exists; GitHub journal records confirmed remote outcomes. |
| 66 | L109, L132 | Blocked: show the reason and next action | REAL | Blocked snapshots append an explicit next action if absent; uncertainty and original-author auth errors provide service-specific recovery guidance. |
| 67 | L109 | No loop or silent repeat of the task | REAL | sessions-v02 recovery test preserves partial text and sends explicit continuation context to the saved SDK session. Missing continuation state blocks instead of replaying the task. |
| 68 | L110 | **Finished:** verified success or a specific failure | REAL | ses finish paths; ev08 runStatus finished after merge |
| 69 | L110 | An auth failure names the service **and how to restore access** | REAL | Missing Copilot credential message names Copilot, GitHub sign-in/entitlement and task recovery; existing SDK-auth and original-author isolation tests. |
| 70 | L112 | A repeated request with the same ID returns the original run | REAL | sessions-v02.test.ts "idempotent requestId returns original run even after reload…"; server.test.ts |
| 71 | L112 | The same request ID with different content is rejected | REAL | same tests (`DuplicateRequestConflictError`, 409) |
| 72 | L112 | Reconnect replays after the last event, or reloads if the cursor is gone | REAL | ses subscribe L2982–3028; server.test.ts "Last-Event-ID strict replay…evicted cursor snapshot fallback" |
| 73 | L114 | The submitter can Stop while running, waiting or blocked | REAL | ses L2802–2876; tpl L561–589 |
| 74 | L114 | Stop immediately prevents new actions and cancels execution and pending waits | REAL | attemptId bump, abort, poller stop; copilot-adapter "forwards AbortSignal…"; fence test |
| 75 | L114 | A late answer, CI result or review cannot restart the run | REAL | answerRun requires waiting; pollers stopped on Stop; github-pr.test.ts "v1.7 poller fix…" |
| 76 | L114 | The outcome of any GitHub request already sent is recorded | REAL | sessions-v02 journal test records a late push result after Stop without reviving the run. Merge uses the same durable outcome method. |
| 77 | L114 | Resume preserves task, worktree, author and repair history | REAL | workspace-worktree.test.ts "Bob §6 offline workflow (Stop -> container disposal -> Resume without rewriting)"; repairAttempts on PR record; ev04 S7 |
| 78 | L116 | Crash recovery checks committed progress, worktree and **outstanding actions** | REAL | sessions-v02 journal/recovery tests plus workspace-worktree recovery test: outstanding effects observed, prior text/worktree preserved, fresh attempt fenced. |
| 79 | L116 | Eligible runs recover under the original author | REAL | sessions-v06 "…restart recovery"; ev04 `S6_FULL_STACK_RESTART author=dunalduck0` |
| 80 | L116 | Unanswered questions and pending checks or reviews are restored | REAL | sessions-v02.test.ts "recovery requeues…preserves waiting…"; recover restarts PR pollers |
| 81 | L116 | Stopped runs are not restarted | REAL | same test; ev09 restart rows |
| 82 | L116 | Unconfirmed GitHub writes are reconciled before another mutation | REAL | Pending GitHub journal entries prevent PR creation/new writes and Resume; recovery reconciles branch SHA, merged PR or reply marker before unblocking. |
| 83 | L118 | After Stop, the next queued task starts in submission order | REAL | stopRun → scheduleDispatch; sessions-v02 FIFO test |
| 84 | L118 | Stop discards no tasks; a resumed run does not interrupt others | REAL | sessions-v02 "resume cannot jump the queue" (order A, C, B) |
| 85 | L120 | After a PR-create crash, find the PR by repo, branch and intent, then continue | REAL | gh-live L973–1025; github-pr.test.ts "pre-creation durable intent & crash/restart reconciliation…"; ev07 `V15_S9…openIntentReconciled` |
| 86 | L120 | An ambiguous outcome blocks instead of opening a second PR | REAL | gh-live L1026–1052; github-live.test.ts "…findPullRequestByIntent reconciliation & ambiguity blocking" |
| 87 | L124 | After local checks, push the tested commit and open a PR | REAL | tools pushBranch/openPullRequest; ev08 PR #16 |
| 88 | L124 | Sessions records repo, PR number and commit SHA | REAL | PR record fields; ev08 `repairedHeadSha` |
| 89 | L124 | Before each GitHub write, check that the run may still act | REAL | attempt fence and `assertWritable` in tools; agent-tools.test.ts "Stop race fence" |
| 90 | L126 | Sessions monitors the PR in the background | REAL | ses PR poller L1374–1928; ev08 |
| 91 | L126 | Feedback continues the original author's SDK session | REAL | resume by sdkSessionId; copilot-adapter.test.ts "formats prRepairContext prompts…" |
| 92 | L130 | CI running or review pending → mark waiting, release the slot, poll later | REAL | ses L1228–1265; github-pr.test.ts "waiting slot release while polling…" |
| 93 | L131 | On CI failure: rebuild and retest in the container, push to the same branch, check the new CI | REAL | ev08 PR #16 repairAttempts 1 → merged; ev05 `ROW25_*` |
| 94 | L131 | A reviewer-requested in-scope change is repaired the same way | REAL | evidence/37-round4-delivery.json and e2e-round4/: actual missing-banner CI failure, same-PR CI and inline review repairs, current approval and merge on isolated C3 PR23. S8 independently passed round5. Historical shared PR46 remains an incomplete earlier attempt. |
| 95 | L131 | Answer questions on the PR without an unnecessary commit | REAL | github-live.test.ts reply test: paginated retry-marker reconciliation after a lost response posts one comment, no commit; tool binds the original author and restricts replies to this run's own PR, with a durable payload fingerprint. This is regression evidence, not a live PR-question screenshot. |
| 96 | L132 | Out-of-scope or unresolvable → blocked, explaining what failed and what to do next | REAL | agent-tools.test.ts bounded sessions.block(reason,nextAction) test verifies actual blocked state, explanatory next action and immutable run context. No fresh live reviewer escalation is claimed. |
| 97 | L132, L167 | A comment cannot authorize a different task, account or branch-rule change | REAL | Forged scope and repo rejected (tools L1088–1117); merge re-reads GitHub state (gh-live L1077–1113) |
| 98 | L133 | Merge rechecks that checks and reviews pass, **no blocking threads remain** and branch rules permit | REAL | github-live tests: paginated GraphQL reviewThreads, unresolved thread prevents merge even without branch protection, malformed/error observations fail closed. |
| 99 | L133 | The merge request carries the tested head SHA | REAL | gh-live L1119–1128 (`sha: expectedHeadSha`); github-live.test.ts merge test; ev05 `ROW28…` |
| 100 | L133 | Success is reported only when GitHub confirms the merge at that head | REAL | SHA-pinned PUT succeeds only for that head; the poller then observes merged; ev08 |
| 101 | L135 | On SHA mismatch, reject and reassess the new head | REAL | gh-live L1085–1090; ev05 `ROW28_S9_HEAD_CHANGED_BEFORE_MERGE` |
| 102 | L135 | On a lost response, check whether it merged before retrying | REAL | gh-live L1143–1180; github-live.test.ts "…reconciles uncertain network errors…"; ev07 `V15_S9_LOST_RESPONSE_RECONCILED`; ev09 row28 |
| 103 | L139 | At most three automatic repairs per PR, shared across CI and review | REAL | ses `MAX_AUTOMATIC_PR_REPAIR_ATTEMPTS=3` (L94); github-pr.test.ts; ev08 PR #18 used 3 attempts |
| 104 | L139 | The same failure seen again while polling does not count | REAL | feedbackKey dedup (ses L1801–1804); github-pr.test.ts "deduplicated polls" |
| 105 | L139 | Waiting, server restart or a new push does not reset the count | REAL | github-pr.test.ts shared repair-budget test reopens the store after repair 2, retains the count across new pushed heads, and rejects repair 4. No hard-coded preseeded budget. |
| 106 | L141 | A third fix that passes CI but needs human review waits and can still merge | REAL | github-pr.test.ts: repair 3 passes checks while review is pending, remains waiting with count 3, then the saved third-fix state can recover, receive approval and merge without a fourth repair. Deterministic service-double proof. |
| 107 | L141 | A fourth fix needed → blocked, reporting the remaining failure | REAL | ses L1872–1923; ev08 `V15_AGENT_4TH_REPAIR_BLOCKED` |
| 108 | INV-1 L153 | Every admitted member reads every session and memory entry and lists every artifact; only the turn holder submits; only the submitter stops or resumes | REAL | Rows 35–38; pr-and-files.test.ts |
| 109 | INV-2 L154 | No Archon code or deps; no Azure in build or runtime | REAL | architecture.test.ts A-02 fixtures; package.json deps |
| 110 | INV-3 L155 | Author binding, including after restart | REAL | ev04 S6 author preserved; sessions-v06 restart test |
| 111 | INV-4 L156 | Never blindly repeat an uncertain external write | REAL | Durable journal and continuation tests cover uncertain push/merge; no transcript clearing or original-prompt replay. Unknown outcomes block further mutation. |
| 112 | INV-5 L157 | Routine delivery needs no extra approvals; merge only the tested commit when GitHub permits | REAL | Poller re-queues merge on approval (ses L1707–1798); ev08 PR #16 |
| 113 | INV-6 L158 | Dev container has no host sockets, credentials or other worktrees | REAL | dc L309–332 (single worktree bind); ev04 `S7_DOCKER_INSPECT_AND_RM` |
| 114 | INV-7 L159 | Starts with two seats | REAL | postgres-backend default cap 2 (L197–200); ev02 `INV7_OWNER_CAP_CHECK` 409 "(2/2)" |
| 115 | INV-7 L159 | Owner approves expansion, up to ten | REAL | CHECK ≤10 (postgres-backend L91); owner-only admin (idx L856–966); identity.test.ts "…after expansion to 10, owner-only controls"; ev02 `NON_OWNER_ADMIN_REJECTED` |
| 116 | INV-8 L160 | Redact before PostgreSQL, logs and displayed conversation | REAL | redaction.test.ts (3); sessions-v08.test.ts; ev04 `S5_DB_AND_REDACTION` rawSecretCount 0 |
| 117 | INV-8 L160 | Withhold content if redaction fails; no override | REAL | redaction.test.ts "fails closed…withheld marker"; sessions-v08 "fails closed on RedactionError"; ses L930–966 |
| 118 | L166 | GitHub sign-in, Copilot access and repo write are distinct; the author's grant is used per operation | REAL | v13-nfr test "independent credentials: separate GitHub vs Copilot grants…"; identity_credentials columns |
| 119 | L166 | No speculative login prompt or fallback account | REAL | copilot-adapter.test.ts "…without host token fallback"; ev07 `noHostLoginFallback:true` |
| 120 | L166 | When a service rejects auth, stop the affected work with a redacted, service-specific error | REAL | copilot-adapter.test.ts "T-01: live 401/403/expired errors map to redacted CopilotAuthError…"; ev07 `V15_S4…` |
| 121 | L166 | Browser controls work without a working model | REAL | Stop/Resume are pure Sessions operations; fence test stops a never-resolving adapter |
| 122 | L167 | Untrusted material cannot authorize tools, redirect writes, change the actor or relax merge rules | REAL | See row 97; agent-tools scope test |
| 123 | L168 | Edits are preserved in the worktree | REAL | ev04 `S7_WORKTREE_SURVIVED` |
| 124 | L168 | Dev container is disposable and non-root | REAL | dc `--user`, `docker rm -f`; devcontainer.test.ts; ev04 `user=node` |
| 125 | L168 | Fixed trusted image | REAL | Trusted default is Node 24 Bookworm pinned to node@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f. Evidence 19 exercises that exact image with Git/build tools, scoped/default ACLs, nonzero UID, one worktree, no socket/network/sibling/token exposure; evidence 20 deploys it. |
| 126 | L168 | Bounded resources | REAL | dc L323–325 (512m, 1 CPU, 128 pids); ev04 |
| 127 | L168 | Restricted networking; private services denied | REAL | `--network=none` (dc L322); ev04 `net=none` |
| 128 | L168 | Repo-supplied container configs are rejected | REAL | devcontainer.test.ts "…ignores repo devcontainer.json…" |
| 129 | L169 | Operational state and raw SDK errors stay out of shared history | REAL | ses toSafeErrorMessage L453–470; server.test.ts "safe 500 without leaking stack traces" |
| 130 | L173 | Concurrency comes from measured host capacity | REAL | src/sessions/capacity.ts L33–60; v13-nfr test; ev01 "maxConcurrentRuns: 7, cpus: 8" |
| 131 | L173 | No fixed product-wide run count or elapsed cutoff; a run waiting for review does not expire | REAL | No expiry code; the explicit max only lowers the computed value (capacity.ts L55–60) |
| 132 | L173 | Individual commands are bounded | REAL | dc timeout L304–370 |
| 133 | L174 | Only HTTPS is exposed | REAL | ev01 single 192.168.1.55:4343 listener; tls.test.ts fail-fast |
| 134 | L174 | PostgreSQL and container controls stay private | REAL | ev01: PostgreSQL on 127.0.0.1:4332; rootless docker |
| 135 | L174 | Back up the database, essential worktrees and keys | REAL | src/backup-restore.ts L129–183; ev03 |
| 136 | L174 | Restoration is tested | REAL | v13-nfr "backup/restore…rejects tampered restore, restores state"; ev03 `ROW43_RESTORE_AND_RECONCILE_CLI` |
| 137 | L174 | Outstanding GitHub effects are reconciled before writes resume | REAL | Restore CLI calls Sessions.recover; same durable push/merge/reply journal reconciliation runs before dispatch; unresolved effects block. |
| 138 | L176 | Per-user identity and credential isolation is verified before unattended writes | REAL | src/isolation-guard.ts `verifyStartupIsolation`; v13-nfr test; ev03 |
| 139 | L176 | Admissions and GitHub writes are suspended if isolation or attribution fails | REAL | isolation-guard L46–127; idx 503 mapping; v13-nfr "suspends admissions and writes on failure" |
| 140 | L176 | Outcomes, interruptions, required reviews and blockers are recorded | REAL | Persisted GitHub journal, continuation context, named waitingMessage and lastConfirmedStep. Focused Sessions/GitHub/UI tests. |
| 141 | L194, L204 | One app server; prove disconnect does not stop work and restart recovers | REAL | ev04 S6; ev09–ev11 |
| 142 | L206 | Copilot and GitHub access are verified independently | REAL | ev01 `github_user_http=200` per user; v13-nfr independent-credential test |
| 143 | S1 L182 | Alice and Bob see the same task and history in Edge on a fresh Ubuntu without Azure or Archon | REAL | Fresh Edge profiles/session and shared Alice/Bob history are captured in e2e/s1-shared-session; evidence 13 identifies Ubuntu 26.04.1. The user guide documents the standalone Node/PostgreSQL/rootless-Docker installation, with no Azure/Archon service dependency. No fresh OS reinstall or repeated device-flow sign-in is claimed. |
| 144 | S1 L182 (UI L36) | A live signed-in **non-member** cannot read or subscribe | HUMAN-GATED | Needs a third GitHub account to do device sign-in. ev02 `NON_MEMBER_REJECTED` is only an unauthenticated probe. Loopback test is REAL (row 33) |
| 145 | S2 L183 | Bob claims while Alice's task is **running**; his task queues; he cannot stop hers; her PR updates use her account, including after restart | REAL | evidence/41-restart-authorship.json and e2e-restart-authorship/: Alice's actual running container and Bob's queued task survive the single deployment; Bob Stop returns 403; the same PR54 receives Alice-authored/committed post-restart ec6933e after pre-restart 557bd5f, then genuinely approved-head merges. Bob completes under Bob; a separate stopped run stays stopped until Alice resumes/answers. Producer intent-snapshot error retained; observation resumed without another restart or operator PR writes. |
| 146 | S3 L184 | Alice stops while waiting with Bob's task queued; Bob's task starts **once Alice's run stops**; Alice resumes later | REAL | sessions-v02 and sessions-v06 FIFO tests: a question holds its session but not host capacity; Bob starts only after Alice answers or stops. Fresh browser recapture recorded separately. |
| 147 | S4 L185 | Alice loses Copilot access while Bob works in another session; her next SDK call fails; Bob continues; no host fallback | HUMAN-GATED | S4 UNTESTED by explicit user deferral. sessions-v06 covers Alice service rejection while Bob continues using a service double, not a genuine GitHub-side grant revoke. Do not execute or substitute a revoke. |
| 148 | S5 L186 | All Search/Query/Read/Write in both domains; retrying a note creates no duplicate; author filter without a search term | REAL | ev07 `V15_S5_ALL_TOOLS_AND_AUTHOR_FILTER` |
| 149 | S6 L187 | Closing Edge does not stop work; server restart **or host reboot** keeps authorship and queue; stopped stays stopped; stale callbacks cannot write | REAL | Fresh e2e/observations.json S6: supervisor-owned real server SIGKILL/restart preserves Alice's partial history and resumes queued Bob under Bob. Prior ev09/ev11 commit stopped persistence and stale-attempt rejection. The literal target permits restart OR reboot; no shared-host reboot is claimed. |
| 150 | S7 L188 | Bob resumes after container removal; edits survive; new isolated container; startup failure blocks | REAL | ev04 S7 rows; ev05 docker fail-closed |
| 151 | S8 L189 | CI failure **and** requested changes fixed on the same PR, then merged; required review leaves capacity; fourth repair → blocker | REAL | evidence/37-round4-delivery.json: C3 PR23 actual failed CI and review repairs through approved-head merge; C3 PR25 three repairs then fourth-request block. S8/S8B independently passed round5. Waiting releases host capacity in regression tests; not a new simultaneous live-capacity measurement. |
| 152 | S9 L190 | New push before merge or lost response: never merge unverified; check the remote before retrying; no duplicate or wrongly attributed write | REAL | ev05 ROW28; ev07 and ev09 lost-response rows |
| 153 | UI L17, L28 | Collapsible left sidebar on every page | REAL | tpl L87–148; app L76–92; screenshots 03/05 |
| 154 | UI L17, L37 | The member's avatar at the bottom of the rail **opens** a menu with login, Theme and Sign out | REAL | ui-conformance tests: avatar details closed initially; authenticated error pages retain avatar/theme/logout. |
| 155 | UI L18, L28 | Narrow screens: compact header with a sidebar toggle, one column | REAL | ☰ topbar toggle (tpl); screenshot-02/04 narrow |
| 156 | UI L27 | Click opens a session; right-click opens it in a new tab (real link) | REAL | Home row is `<a href="/sessions/…">`; ev04 `U1… s5LinkHref` |
| 157 | UI L28 | Every PR and openable file is a real link | REAL | PR "Open" `<a target=_blank>` (ev08 hrefs); file-tree anchors (tpl L342–402) |
| 158 | UI L36 | Sign-in page has one **Sign in with GitHub** button and no other providers | REAL | ev02 `hasSignInBtn:1, hasStandinForm:0`; screenshot-01 |
| 159 | UI L36 | An unadmitted account sees only "not admitted" | REAL | idx L512–526; auth-access.test.ts outsider test. Live proof is human-gated (row 144) |
| 160 | UI L38 | Sign out ends only this browser; running and queued tasks continue | REAL | auth-access.test.ts "valid logout ends only one browser and leaves runs progressing"; ev02 |
| 161 | UI L38 | Sign-out is a CSRF-protected form | REAL | idx L765–807; ev02 `badLogoutStatus:403` |
| 162 | UI L39 | Theme is System (default), Light or Dark | REAL | tpl L21–32 |
| 163 | UI L39 | Theme is remembered per browser and shared across tabs | REAL | localStorage plus `storage` event (app L1–74); ev02 `U5_TWO_TAB_DARK_MODE` |
| 164 | UI L39 | System follows OS changes without reload | REAL | matchMedia listener; ev02 (tab markers survive) |
| 165 | UI L39 | No flash of the wrong theme while loading | REAL | Inline nonce'd bootstrap before the stylesheet (tpl L21; visible in ev02 409 HTML) |
| 166 | UI L39, L23 | The sign-in page offers the same theme choice | REAL | tpl L158, L173; screenshot-01 |
| 167 | UI L40 | Monospace for code, **paths, SHAs and PR refs** | REAL | UI monospace PR references/file paths/identifiers; ui-conformance coverage and stylesheet selectors. |
| 168 | UI L40 | Syntax highlighting has light **and dark** palettes | REAL | Explicit light/dark syntax palettes; ui-conformance palette contrast test. |
| 169 | UI L40 | WCAG AA contrast in both themes | REAL | ui-conformance test checks syntax tokens/status text and non-text PR dots in both themes, in addition to prior live body/link/button measurements. |
| 170 | UI L41 | Green = passing **or merged**; red = failing; amber = running | REAL | ui-conformance merged PR worst-state test and green merged style; failures outrank merge. |
| 171 | UI L45 | Home lists all sessions | REAL | idx GET / L810–853 |
| 172 | UI L45, L53 | Creator and Participant filters; one member each; **Me** shortcut; filters combine | REAL | tpl L431–470; authored-sessions.test.ts "Home filter/sort URLs"; sessions-v06 listSessions filters |
| 173 | UI L49 | A **New session** box above the list | REAL | tpl Home L404ff; screenshot-03 |
| 174 | UI L50 | Row shows title, creator, participants' avatars, run state and last activity | REAL | tpl Home row; auth-access.test.ts "UI v1.0 polish (…avatars…)" |
| 175 | UI L21, L50 | PR marks coloured by state at the end of each row | REAL | Independent round5 U1-U4 passed live Home/PR UI. pr-and-files/UI snapshot repair regressions and earlier live ui-pr-marks screenshots cover mark rendering and reconnect; round4-ci captures actual no-reload check transitions. |
| 176 | UI L51 | Sort by last activity (default), created or title, ascending or descending | REAL | sessions-v06 "…sorting by updated/created/title"; ev07 `sortedUrl …sort=title&dir=asc` |
| 177 | UI L52 | A participant is anyone who submitted a task, creator included | REAL | sessions-v06.test.ts "…(excluding claim-only users)…" |
| 178 | UI L54 | Sort and filters live in the URL | REAL | ev07 `V15_U1_HOME_FILTER_URL` |
| 179 | UI L58 | Artifacts are files in `session-state/<sdk-id>/files/` inside the author's Copilot home | REAL | art L164–198; agent-tools.test.ts "T-02: workspace.writeArtifact confines writes…" |
| 180 | UI L58, L74 | Every member sees one merged tree across participants and SDK sessions | REAL | artifacts.test.ts; screenshot-05 |
| 181 | UI L58, L76 | Viewing a file opens a new tab | REAL | `target="_blank"` (tpl L342–402); ev04 `U2_U3…` |
| 182 | UI L64 | **PRs (n)** button in the session header, with a worst-status dot | REAL | tpl L293–334; pr-and-files.test.ts "PRs (n) dropdown, worst-state dot"; ev08 / screenshot-10 |
| 183 | UI L65 | Each entry shows `owner/repo#n`, title, state (draft/open/merged/closed), CI and run author | REAL | Prior v1.7 open-to-closed PR #23 proof (10-v17-live-proof.txt); stopped-before-waiting poller regression and correct state fields. Historical #17/#18 screenshots remain explicitly stale. |
| 184 | UI L66 | **Open** goes to the PR on GitHub in a new tab | REAL | ev08 `target:"_blank", rel:"noopener noreferrer"` |
| 185 | UI L67 | The list comes from Sessions' records | REAL | ev08 `zeroSqlInserts:true` |
| 186 | UI L67 | The list updates live | REAL | v1.7 independent display polling continues after Stop/finish; github-pr regression covers Stop before waiting. Historical ev08 does not describe current polling. |
| 187 | UI L67 | The list is hidden when the session has no PRs | REAL | tpl L325 `hidden` when count is 0; pr-and-files.test.ts |
| 188 | UI L73 | A **Files** button opens a side panel holding only a collapsible tree | REAL | tpl L737–768; screenshot-05 |
| 189 | UI L74 | A colliding path gets a new name such as `report-2.md` **and keeps that name** | REAL | artifacts tests: persisted collision assignments survive added/removed entries, author runs and restart; confined metadata and tamper/symlink tests. |
| 190 | UI L75 | Hovering a file shows author and last-modified time | REAL | tpl L342–402; artifacts.test.ts "hover metadata" |
| 191 | UI L75 | The tree updates as files appear | REAL | ui-conformance tests: 2-second serialized Files refresh while running, preserved folder state, stopped on auth loss/pagehide. |
| 192 | UI L76 | Each text or image file links to `/sessions/<id>/files/<path>` in a new tab | REAL | tpl file tree; pr-and-files.test.ts |
| 193 | UI L80, L90 | Other files are listed without a link and not served | REAL | art L277–321 classification; viewer returns 404; pr-and-files.test.ts |
| 194 | UI L86 | Markdown is rendered with a Preview/Code toggle | REAL | src/web/viewer.ts L201–274; screenshot-06 |
| 195 | UI L87 | HTML is a static preview with a Preview/Code toggle | REAL | viewer; screenshot-07 |
| 196 | UI L88 | Other text is syntax-highlighted | REAL | viewer `highlightCodeSafe` L157–191 (a simple regex highlighter) |
| 197 | UI L89 | Images render as pictures | REAL | `?raw=1` images only; pr-and-files.test.ts |
| 198 | UI L92 | Markdown in the conversation follows the same rules | REAL | assets/markdown.js mirrors the server; markdown.test.ts "client /assets/markdown.js matches server…" |
| 199 | UI L98 | Admission is checked on every page, file request and live update | REAL | pr-and-files.test.ts "admission…"; auth-access revocation SSE test |
| 200 | UI L99 | Only files inside artifact folders are served; anything else returns "not found" | REAL | viewer `extractRawArtifactRequest` L21–92; art realpath containment L248–257, L496–531; pr-and-files "traversal 404" |
| 201 | UI L99 | A file can link to another session's artifacts | REAL | pr-and-files.test.ts writes an actual Markdown link to a second session's artifact, follows it successfully as another admitted member, and receives 401 without a browser session. |
| 202 | UI L100 | Artifacts are shown as written, without redaction | REAL | `readMappedArtifactUnredacted`; pr-and-files.test.ts "unredacted MD/HTML/code/image" |
| 203 | UI L101 | Sanitize Markdown, escape raw HTML, allow only http/https/mailto links | REAL | src/web/markdown.ts; markdown.test.ts (4 tests) |
| 204 | UI L102 | HTML goes in a sandboxed iframe with no scripts, forms or same-origin | REAL | viewer `HTML_SANDBOX_POLICY = "allow-popups allow-popups-to-escape-sandbox"`; pr-and-files "sandbox & CSP" |
| 205 | UI L102 | CSP stops remote images, styles and other loads | REAL | srcdoc CSP `default-src 'none'; img-src data:` (viewer); ev04 `U2_U3_VIEWER_AND_CSP` |
| 206 | UI L103 | Links in an HTML preview open in a new tab | REAL | viewer L94–155 rewrites anchors to `_blank` with noopener |
| 207 | UI L104 | Rendering a file cannot trigger an action | REAL | No scripts or forms; `javascript:`/`data:` hrefs neutralised (viewer); markdown scheme tests |
| 208 | U1 L110 | Participant: Me shows only her sessions, sorted by activity, with the filter in the URL; right-click opens a new tab | REAL | ev07 `V15_U1_HOME_FILTER_URL`; ev04 `U1_HOME_PARTICIPANT_ME`; screenshot-09 |
| 209 | U2 L111 | Bob opens Alice's MD and HTML from Files; each opens in a new tab; HTML runs no scripts and loads nothing remote | REAL | ev04 `U2_U3_VIEWER_AND_CSP`; screenshots 06/07 |
| 210 | U3 L112 | `/sessions/<id>/files/../../secrets` → "not found" | REAL | ev04 `U2_U3…` path traversal; pr-and-files.test.ts |
| 211 | U4 L113 | **PRs (3)** shows a red dot; each entry opens its PR on GitHub in a new tab | REAL | ev08 `V15_LIVE_PRS_3_RED_DOT`; screenshot-10. State staleness is graded in rows 183/186 |
| 212 | U5 L114 | OS dark mode switches two tabs without reload; sign-out ends her browser session; her task continues | REAL | ev02 `U5_TWO_TAB_DARK_MODE`, `U5_SIGNOUT_CONTINUITY` |
