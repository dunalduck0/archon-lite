# c5 proxy decisions

The user's explicit arena authorization makes this session the proxy for all design and plan questions and approvals. No user questions are sent. The target and UI target guide all decisions.

| Version | Question or gate | Proxy decision |
| --- | --- | --- |
| All | Is a full roadmap required before starting? | No. The user explicitly allowed any fashion and said not to enforce an upfront roadmap. Plan one version ahead; sketch only the next likely boundaries. |
| All | May the agent commit, push, or open PRs? | Commits and pushes only to `arena/c5-mai`; never open a PR. |
| All | What may be used for GitHub writes and operator-only steps? | Use test stand-ins and record outstanding live proof. The authenticated `gh` credentials are used only for branch pushes. |
| All | Which environments and ports are allowed? | Windows for Git and headless Edge; Ubuntu through `homeserver-dev` SSH, scoped to `~/arena/c5/`, ports 4500-4599; prefix c5- for new services and containers. |
| 0.1 | Should the first release be a CLI or a browser application? | Browser application: a real local HTTP service and Edge UI, not command-line interaction. |
| 0.1 | What should be durable from the start? | Disk-backed session history and run state; keep a clean boundary for later PostgreSQL replacement. |
| 0.1 | Is a live model mandatory if it cannot work in this environment? | Prefer the real Copilot SDK and installed logged-in CLI; do not silently substitute. Explicit fixture mode is allowed for repeatable automated UI checks, and real SDK availability must be separately reported. |
| 0.1 | What should be deferred? | GitHub sign-in, shared multi-account identity, remote GitHub writes, PostgreSQL, dev containers and PR observation; these are later versions, not v0.1 requirements. |
| 0.1 | How should interrupted execution be handled? | Preserve history; mark interrupted work visibly and never silently retry it. |
| 0.1 | Do design and plan approvals need an external gate? | No. The session explicitly approves the full v0.1 design and exact AGENTS/PR workflow changes returned by talk-feature, then authorizes plan-feature and implementation. |
| 0.1 | JavaScript or TypeScript; separate UI and backend milestones? | Plan chose JavaScript ESM for Node 24 portability and one integrated milestone proving HTTP, disk and UI together. The proxy approves the plan. |
| 0.1 | Which packages and update mechanism? | Plan chose Express 5.1.0, Copilot SDK 1.0.34, Playwright 1.58.2 and polling of committed updates; proxy approves. |
| 0.1 | Is SDK fallback needed for the real smoke? | No. The real installed SDK returned `sdk/completed` and `hello`. Keep explicit fixture fallback for unavailable SDK and automated failure tests. |
| 0.2 | How do we reach Ubuntu from Edge when SSH forwarding is disabled? | Bind a c5 service only to `192.168.1.55` on an allowed port, then point Windows Edge at that LAN address; keep databases private. |
| 0.2 | Should v0.2 replace disk with PostgreSQL? | No. Keep disk and add real Ubuntu hosting plus independently correlated Edge/backend evidence; PostgreSQL is the next boundary. |
| 0.2 | Which host and port? | Use only `homeserver-dev`, LAN `192.168.1.55:4501`, no sudo or wildcard listener. |
| 0.2 | What proves the deployment? | Windows disposable Edge submits a fresh nonce; separate SSH inspection must observe the same nonce and IDs in Ubuntu disk/backend. |
| 0.2 | What if Ubuntu SDK auth is unavailable? | Verify it separately, use explicit fixture for repeatable deployed UI checks, and record outstanding real-SDK proof. |
| 0.2 | Was the evolved design approved? | Yes. The parent proxy approves the complete v0.2 design and exact AGENTS environment changes. |
| 0.2 | Deployment transport and listener? | Strict SSH/scp to `homeserver-dev` in `~/arena/c5/`; Ubuntu exact `192.168.1.55:4501`; Windows retains loopback. |
| 0.2 | Request IDs and SDK? | Use UUID via `crypto.getRandomValues` fallback on plain LAN HTTP; attempt real Ubuntu SDK separately and disclose fallback or failure. |
| 0.2 | Is the implementation plan approved? | Yes. The proxy approves M-02 and its one integrated deployment/nonce/restart/cleanup milestone. |
| 0.2 | How to handle Ubuntu SDK auth failure? | Record actual `Copilot SDK unavailable: usable credentials were not found.`; do not transfer or use fallback credentials. Fixture flow is explicitly separate. |
| 0.3 | What should replace disk, and where? | Use real PostgreSQL in rootless Docker on Ubuntu, private `127.0.0.1:4502`, c5-prefixed owned resources; preserve Windows disk mode for compatibility. |
| 0.3 | Must the real Ubuntu SDK work before database implementation? | No. Record Ubuntu credential unavailability separately; use explicitly labeled fixture for database-backed UI tests. |
| 0.3 | Is the complete v0.3 design approved? | Yes. The proxy approves explicit PostgreSQL selection, disk default for standalone Windows, no automatic migration, SQL transaction/duplicate/rollback guarantees and owned cleanup. |
| 0.3 | Which PostgreSQL 17 variant? | Ubuntu has `postgres:17-alpine` cached (digest `84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325`); use this standard PostgreSQL 17 variant. |
| 0.3 | Is the implementation plan approved? | Yes. The proxy approves M-03 and ordered T-01 database ownership, T-02 transactional Store and T-03 integrated Edge/SQL verification. |
| 0.4 | Which boundary comes next? | GitHub sign-in/admission, shared roster and original run authorship; use stand-ins for live GitHub writes and operator-only OAuth app configuration. |
| 0.4 | What about HTTPS and real SDK? | No domain/sudo for real certificates; retain explicit LAN HTTP fixture verification and record real certificate/operator setup as outstanding. Ubuntu SDK auth remains outstanding. |
| 0.4 | Is the v0.4 design approved? | Yes. The proxy approves full design and AGENTS: shared default requiring PostgreSQL, explicitly labeled standalone for old local behavior, FIFO queue, basic author-only Resume, and legacy unattributed history without invented controls. |
| 0.4 | Is the implementation plan approved? | Yes. T-04 identity/admission, T-05 author/turn/queue/SDK isolation, T-06 shared Edge/SQL proof, in that order. |
| 0.5 | Which boundary comes next? | Shared Memory plus agent tools and minimal UI search/list; defer artifact rendering/PR automation/dev containers if needed to stay focused. |
| 0.5 | Is the v0.5 design approved? | Yes. The proxy approves shared PostgreSQL-only Memory, standalone session tools without Memory, idempotent attributed writes, redaction fail-closed and URL-backed home filters/sort. |
| 0.5 | Is the v0.5 plan approved? | Yes. T-07 redaction, T-08 home search, T-09 runtime session tools, T-10 shared PostgreSQL Memory, T-11 real Edge/SSH SQL recovery; no PRs. |
| 0.6 | Which next boundary? | Bounded session artifact lifecycle with inert safe Markdown/JSON and attribution/idempotency; no GitHub writes, PR delivery or dev containers. |
| 0.6 | Is the full design approved? | Yes. Session-only artifact routes/list/read and explicit agent creation; immutable server IDs, bounded content/list, redacted Markdown/JSON and standalone disk equivalent; no dedicated home UI. |
| 0.6 | Is the plan approved? | Yes. T-12 scoped/disk tools, T-13 PostgreSQL shared transactions, T-14 inert URLs/UI, T-15 real independent Edge/SSH SQL and cleanup. |
| 0.7 | Which next boundary? | Bounded GitHub PR delivery stand-in and per-run intent/PR association; no live application writes, dev containers or automatic repair/merge. |
| 0.7 | Is the full design approved? | Yes. `pr_open`/`pr_observe`, durable reconciliation, exact head SHA, explicit injected stand-in and minimal linked PR UI; no browser writes or default live adapter. |
| 0.7 | Is the plan approved? | Yes. T-16 durable standalone intent, T-17 exact-SHA observation, T-18 shared PostgreSQL, T-19 read-only UI, T-20 real Ubuntu/Edge/SQL and cleanup. |
| 0.7 Round 2 | Is real GitHub and DEVICE sign-in required? | Yes. Existing fakes remain tests-only; use real production GitHubPR and encrypted per-author grants. Shared public client ID `Ov23lir7EqEd0valI9UY`. |
| 0.7 Round 2 | Who is Bob? | Managed `meiyang_microsoft` cannot register apps and must not be used. The user created personal `dunalduck2`; live scratch is `dunalduck2/archon-lite-arena-bob`, same per-author path as Alice. |
| 0.7 Round 2 | May registered SDK tools run? | Yes. The real SDK requires `approve-once` for exact registered custom tools; reject everything else. The live Alice tool initially failed without this approval and then opened PR #3. |
| 0.8 | Which next boundary? | PR lifecycle: exact status/reviews/checks, configured reviewer request, explicit gated merge and three bounded repairs; preserve v0.7 and defer dev containers/code edits/branch pushes. |
| 0.8 | Is the full design approved? | Yes. The parent proxy approves durable operations and exact-SHA status, read-only shared metadata, configured reviewer requests, explicit merge gates, and a maximum three repair attempts. |
| 0.8 | Is the implementation plan approved? | Yes. The parent proxy approves M-08 exact status, M-09 durable reviewer request, M-10 confirmed merge, M-11 repair limit, M-12 safe menu and M-13–M-15 live recovery/correlation. Human-only reviewer workflow remains operator-only. |
| 0.9 | Which next boundary? | Opt-in durable background PR tracking and gated Alice auto-merge; Bob observes only. Parent approves M-16 waiting, M-17 polling, M-18 reader/control projection and M-19 shared merge ledger. |
| 0.9 | How are reviewer and live candidate limits handled? | Operator-only Alice reviewer remains separate from configured reviewer eligibility. Preserve #3/#5 and never create a new head when the approved live-input boundary is existing c5 heads; M-20–M-22 remain pending. |
| 0.9 | What is the checkpoint policy? | The user requested finishing the current item, committing/pushing and stopping for Windows restart; parent preserves this checkpoint before M-20. |
| v1 work | Which independent gaps can continue while grants are held? | Parent approves M-23–M-29: shared SDK file registry/tree/rendering, synchronized themes and rail, and isolated worktree binding/execution. Keep M-21 Bob sign-in queued for morning and M-22 Alice blocked at the token limit. |
| v1 work | How is a worktree repository authorized? | Omitted task repository defaults to the original author's own scratch; explicit value must match the author's configured allowlist. Source is an operator-owned checkout/mirror for that exact repository; tools get only fixed status/diff/build/test/typecheck, never arbitrary shell, URL, paths or network. |
| v1 work | How should files and themes behave? | Legacy explicit typed artifacts and unredacted SDK files stay separate; stable collision display names preserve original relative paths. HTML is static/sandboxed without scripts/remote loads; intentional links open separately. System/Light/Dark synchronize across tabs and OS changes; containers never fall back to host builds. |
| v1 work | Which independent gaps follow M-29? | Parent approves M-30 explicit author question/answer plus reconnect cursor fallback, M-31 HTTPS configuration and local proof, and M-32 bounded worktree edits. M-29 DONE is explicitly accepted at checkpoint `3a7e8c8`; M-21 Bob sign-in and M-22 Alice token limit stay human-gated. |
| v1 work | Which conformance gaps and morning steps can be closed without a human? | Grade every target requirement honestly; close nested Files/hover, syntax, safe conversation Markdown and public rail. Prepare Bob/Alice sign-in, M-14 reviewer request, M-15 original-run explicit merge and M-21/M-22 follow commands without invoking GitHub writes or issuing DEVICE codes. |
| v1 work | What can worktree edits change? | Bounded tracked-file update/delete and new regular-file creation inside the retained authorized tree; no Git branch/commit/push/merge, arbitrary shell, network, escaping paths or symlinks. HTTPS is opt-in with operator cert/key and exact HTTPS public origin; HTTP remains default. |
| v1 work | How should waiting/blocked states appear in discovery? | Parent approves M-33 and trims duplicate working-design text to stay within its ceiling. Filters include waiting/blocked and match any run; summary precedence active, queued, stopped, blocked, waiting, failed, interrupted, completed. `states` remain distinct in stored order. |
| v1 work | How should sessions filter by repository? | Parent approves M-34: exact case-insensitive stored run owner/repo, any run matches, no creator fallback; malformed 400, omitted/blank unrestricted. Preserve metadata; task submission still enforces scratch allowlist. |
