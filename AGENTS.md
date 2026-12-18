# Archon-Lite Repository Map & Agent Rules

**Archon-Lite** is a compact, local-first, Linux-first, sessions-only coding-agent harness running 24/7 on **Ubuntu 26 Server** as a dedicated non-root `systemd` service (`archon-lite`).
It uses native PostgreSQL 16+ `pgvector` (`vector(1024)`) on the daemon's Ubuntu host (Unix socket with peer authentication; ephemeral PG16 containers are test-only), RRF hybrid search shared by the separate Session and Memory domains, hardened native Linux Docker Engine workspaces, and GitHub App OAuth for <=10 allowlisted users.
Core capabilities include live Copilot SDK coding sessions, automatic scoped Memory, independent automatic dual review and human publication approval, durable PR monitoring, and a single-tab Session UI over LAN / Tailscale HTTPS.

## Document Map

- `AGENTS.md` — Repository map, agent roles and review, PR and merge policy.
- [Architecture and design](docs/design-docs/design.md) — Runtime topology, trust boundaries, directory tree, dependency graph, data flows, invariants (`A-01`..`A-12`) and contracts (`C-01`..`C-11`).
- [Verification](docs/verification.md) — Positive/negative cases, gate commands and expected diagnostics for every `A-XX` and `C-XX`.
- [Execution plan](docs/exec-plans/active/plan.md) and linked `plan-<slug>.md` files — **Single source of truth** for execution status, approval state, milestone ordering, enforcement state, and the `Progress log`. Keep the other three specs timeless.

## Custom Agents & Role Guide

- **Design and planning:** [`talk-feature`](.github/agents/talk-feature.agent.md) discusses without edits. Use `write-design: Design this repo from our discussion` for a hook-checked design from visible context or a supplied summary. [`simplify-design`](.github/agents/simplify-design.agent.md) independently recommends reductions without edits. Separately, [`plan-feature`](.github/agents/plan-feature.agent.md) synchronizes the four core planning documents and linked plans without implementing code.
- **Review:** [`review-code-quality`](.github/agents/review-code-quality.agent.md) and [`review-code-security`](.github/agents/review-code-security.agent.md) audit plans and diffs against `A-01`..`A-12`, `C-01`..`C-11` and `docs/verification.md`. Strictly read-only; never spawn Docker containers or persistent daemons.
- **Implementation:** [`code-feature`](.github/agents/code-feature.agent.md) builds the executable enforcement harness first. Prefer one Windows session per milestone or task for authoring, review and fixes. The application and full gates remain Linux-only; Windows is not a blocker for development.

## Review, PR & Merge Policy

`AGENTS.md` is the single source of truth for this repository's review, PR, and merge workflow. After saving and checking a new or materially revised design, `talk-feature` runs one read-only `simplify-design` pass in fresh context on a different model family. If that cannot be verified, keep the draft and report review blocked. This never replaces planning or implementation reviews.

### Planning workflow (`plan-feature`)

1. **Scope.** Follow the [planner contract](.github/agents/plan-feature.agent.md#steps). If no change is specified, stop and ask. Read all four core files and linked plans before editing. Clarify material decisions and record assumptions.
2. **Synchronize.** Align this map with the design's dependency diagram and contracts. Update `plan.md` in place for small changes; link a focused `plan-<slug>.md` for new features or larger additions. Plan harness changes first. Map each rule and contract to a milestone and positive/negative cases, commands and expected results in `docs/verification.md`.
3. **Audit and review.** Check all four core files and linked plans for consistency, coverage and stale references. Run `review-code-quality` and `review-code-security` **in parallel in each round**. Whenever a `model` selector exists, choose live spawn-time IDs from different families (also different from the planner where available).
   - **Round 1:** Both reviewers audit all planning artifacts. Fix `critical`/`high`; `medium`/`low` optional.
   - **Round 2:** Re-run both reviewers strictly on Round 1 fixes and regressions. Fix any `critical`/`high` regression. Never run Round 3+. Escalate unresolved `critical`/`high` findings or unavailable reviewers to the user; no self-review.
4. **Hand off for approval.** Report absolute paths, changes, milestones, dependencies, planned checks, assumptions and blockers. New or changed rules are designed, not enforced. End with `planning-handoff-json`. Implementation requires user approval of the plan.

### Implementation and delivery (`code-feature`)

One approved milestone or task per PR targeting `main`. Push, PR and merge permissions are separate. A verification push is **not a delivery handoff**: continue through all authorized steps.

1. **Baseline and implementation.** Record the pre-change SHA. Once the harness exists, verify architecture lint, structural tests and the offline gate against that SHA's Linux CI. Fill gaps on the unchanged revision via authorized feature-branch push or isolated Linux checkout. Run non-CI baseline checks separately; investigate failures, never assume success. Implement within `Owns`, preserving failing-first evidence (authorized test-only CI push or isolated Linux run for Linux-only cases).
2. **Checks, Draft PR and Linux CI.** Before pushing and after fixes, run compatible local checks (e.g. `git diff --check`, `npm run typecheck`, relevant unit tests). Ubuntu server access is optional; never bypass Linux guards.
   - Commit on the milestone branch, push for CI and, when authorized, open a Draft PR (`gh pr create --draft`, no Agent assessment block). Keep it in draft through verification and both custom rounds. Authorized pushes for initial work and fixes may precede full CI but waive no gates.
   - Inspect `CI` job `Linux Verification Gate (Offline + Docker/Postgres Integration)` (`npm run gate`) for each expected commit. Record SHA, run URL and outcome separately from local results. Missing, pending, skipped, cancelled, failed or stale results never pass. Local or server runs cannot replace required CI.
   - Run the plan's `Verification gate` and applicable `Done when` and `docs/verification.md` checks (positive and negative), covering CI gaps in a compatible environment. Fix attributable failures and reverify after every fix.
3. **Review and fix.** Run `review-code-quality` and `review-code-security` in parallel on different model families (live spawn-time IDs; different from the implementer where available). Comment on the PR each round using `Q1`/`S1`, never `#1`. Commit and push fixes for Linux CI and reverify.
   - **Round 1:** Review the full PR diff. Record models, verdicts, accepted fixes and deferrals in a structured `gh pr comment`. Fix `critical`/`high`; `medium`/`low` optional. Post the fix SHA.
   - **Round 2:** Re-run both reviewers strictly on Round 1 fixes and regressions. Fix any `critical`/`high` regression. Never run Round 3+.
4. **Provisional `DONE`, Ready and native review.** First confirm the expected head, green full Linux CI on the reviewed implementation SHA, all applicable verification, `Done when` and closing checks passed, and no blockers from either round.
   - **Bookkeeping:** Append `DONE` with that SHA and CI run URL to the owning plan's `Progress log` (`docs/exec-plans/active/plan.md` or linked `docs/exec-plans/active/plan-<slug>.md`). Update status only when closing. Commit only bookkeeping, push for CI and mark Ready (`gh pr ready`). Record later results on the PR only.
   - **Trigger:** Before polling or merging require remote `headRefOid == expected_local_head` (reviewed work plus bookkeeping and native fixes). Wait ~30s after Ready and each native fix push. A queued/in-progress Copilot Actions run, Copilot in `requested_reviewers` or `409 Conflict` means pending, even if REST omits the run.
   - **Confirm:** If no `copilot-pull-request-reviewer[bot]` review matches `headRefOid` and none is pending, run `gh api -X POST repos/{owner}/{repo}/pulls/{n}/copilot-code-review -H "X-GitHub-Api-Version: 2026-03-10"`. Skip only native review and only on `422`/`404` from `POST .../copilot-code-review`. Otherwise poll for up to **30 minutes per review**, including each refresh, until a matching bot review appears in `GET /repos/{owner}/{repo}/pulls/{n}/reviews` **and** Copilot is absent from `GET /repos/{owner}/{repo}/pulls/{n}/requested_reviewers`. Empty `reviewThreads` is insufficient.
   - **Native fixes (two passes maximum per PR):** Inspect unresolved GraphQL `reviewThreads`. Within `Owns`, fix valid `critical`/`high` findings in pass 1 (quick `medium` optional). Pass 2 is only for valid `critical`/`high` findings from refreshed review. Any `critical`/`high` finding that cannot be fixed within scope or remains after pass 2, including new findings, blocks merge. Never defer or resolve those threads.
   - **Each pass:** Run focused checks, commit, push for Linux CI, post the fix SHA, reply to and resolve fixed or deferred non-blocking threads. Repeat verification, grace, trigger and polling. Await full CI and refreshed review on the new expected head, then recheck threads, including after pass 2.
5. **Merge conditionally and report.** Run `gh pr merge --squash --match-head-commit <verified_head_sha>` only with merge authority, `headRefOid == expected_local_head`, full Linux CI green on that exact PR head (including bookkeeping and native fixes), native review satisfied or explicitly unavailable, zero unaddressed `critical`/`high` findings (custom and native) and zero unresolved threads.
   Report changes, evidence, decisions, blockers and actual delivery outcome in the `code-feature` handoff. Use `"status": "completed"` only after clean delivery, never with verification or required reviews outstanding.

**Blocked at any step:** On a blocker, timeout, unexpected remote commit or SHA mismatch, do not merge. Immediately post the blocked status on the PR **first** if one exists. For `action_required`, request user approval with the workflow run URL there (directly if no PR); never wait for timeout or treat it as a pass or defect.

- **Before `DONE`:** Leave the task incomplete. Never invent a success entry to roll back.
- **After provisional `DONE`:** Append `BLOCKED` and `BLOCKER:` to the owning plan's append-only `Progress log`, reverting only final plan status when closing. Commit the rollback and, for an active PR with push authority, attempt a non-force push.

In either case, leave any PR open for human review, report the blocker and stop with `"status": "blocked"`.

## Core Universal Invariants

Details and executable checks live in `docs/design-docs/design.md` and `docs/verification.md`.

- **Executable enforcement over prose:**
  - Markdown describes rules; executable checks enforce them—never skip or weaken lint rules, and never claim enforcement before `npm run gate` passes and is logged in `docs/exec-plans/active/plan.md`.
- **Module boundaries & strict isolation:**
  - Use the architecture linter's component map as the single import policy; check the design's caller table and diagram against it. Keep acyclic barrel-only imports, config in `daemon-app`, private `pg` in `storage-core` and the sole production SDK import in `src/orchestrator/sdk-client.ts`.
  - PostgreSQL owns history. Ordinary same-user follow-ups must reuse the live coding session with new turn fences. Block coding if unsafe; rebuild only on invalidation. Never persist SDK checkpoints. Keep unavailable capabilities disabled.
- **Zero cloud, K8s, native-addon, or legacy sprawl:**
  - Zero cloud/K8s SDKs (`@azure/*`, `@kubernetes/client-node`), K8s manifests, native DB addons (`better-sqlite3`, `libpg-query`), `.sh` scripts, or legacy non-session Archon domains (`A-02`, `A-03`).
- **Ubuntu 26 Server security perimeter:**
  - Use loopback HTTP behind host-preserving TLS and socket-only PostgreSQL. All coding uses isolated broker-owned Git worktrees; offline rootless sandboxes see files only. GitHub establishes external outcomes. Never blindly replay writes.
  - Interactive and unattended workspaces use approved checks and read-only dependencies only. Use a pinned image or reuse a verified npm tree prepared once per approved input set outside the workspace with scripts disabled. Dependency changes are manual. No workspace installs, writable dependency caches or automatic fallback.
  - Separate peer identities. Check daemon state safety, not continuity; independently pin recovery controls. Development data and unpushed work can be lost entirely. Backup and verified restoration are separate production prerequisites. Keep caches in RAM and durable due work in one queue.
  - Expose typed tools only (no database MCP or arbitrary SQL). The server identifies the user and checks their current repository access; the model cannot supply either.
  - Human search is Sessions-only. Memory is untrusted context: automatic extraction plus scoped conversational agent requests, never direct UI/API management. Require explicit current intent and exact revisions for destructive changes. Git publication still requires explicit human approval; a branch push is not final delivery. See [flows](docs/design-docs/design.md#end-to-end-flows).
  - Send user messages unchanged or, if a secret is detected, ask the user to revise before sending. Mask secrets in retrieved context and tool results before SDK input, and before tool dispatch, storage, logging or SSE (`A-04`..`A-12`).
- **Opt-in live checks & developer hooks:**
  - Human-only `--live` validation scripts stay outside `npm run gate`; Python 3 is a local developer prerequisite solely for `.github/hooks/scripts/` Stop hooks and is never a runtime dependency.
