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
