# Archon-Lite Repository Map & Agent Rules

## What This Repository Is

**Archon-Lite** is a compact, local-first, Linux-first, sessions-only coding-agent harness running 24/7 on **Ubuntu 26 Server** as a dedicated non-root `systemd` service (`archon-lite`).
It replaces cloud-dependent Archon services with native PostgreSQL 16+ `pgvector` (`vector(1024)`) on the daemon's Ubuntu host (Unix socket with peer authentication; ephemeral PG16 containers are test-only), RRF hybrid search shared by the separate Session and Memory domains, hardened native Linux Docker Engine workspaces, and GitHub App OAuth for <=10 allowlisted users.
Core capabilities include live Copilot SDK coding sessions, automatic scoped Memory, independent automatic dual review and human publication approval, durable PR monitoring, and a single-tab Session UI over LAN / Tailscale HTTPS.

## Document Map

- `ARCHITECTURE.md` — Concise entry point for the 11-component target architecture, 5 layers, trust boundaries, and runtime topology.
- `docs/design-docs/design.md` — Timeless specification: directory tree, dependency graph, data flows, invariants (`A-01`..`A-12`), and unified contracts (`C-01`..`C-11`).
- `docs/verification.md` — Timeless verification specification mapping every `A-XX` and `C-XX` to positive/negative cases, gate commands, and expected diagnostics.
- `docs/exec-plans/active/plan.md` — **Single source of truth** for execution status, approval state, milestone ordering, enforcement state, and the `Progress log`.

## Custom Agents & Role Guide

- **Planning (`start-repo`, `plan-feature` — `.github/agents/start-repo.agent.md`, `.github/agents/plan-feature.agent.md`):**
  - Initialize or synchronize all 5 planning files together, keeping the 4 spec files timeless (`AGENTS.md`, `ARCHITECTURE.md`, `docs/design-docs/design.md`, `docs/verification.md`) and tracking status/milestones only in `docs/exec-plans/active/plan.md`.
- **Review (`review-code-quality`, `review-code-security` — `.github/agents/review-code-quality.agent.md`, `.github/agents/review-code-security.agent.md`):**
  - Strictly read-only quality and security reviewers auditing plans and diffs against `A-01`..`A-12`, `C-01`..`C-11`, and `docs/verification.md` (never spawning Docker containers or persistent daemons).
- **Implementation (`code-feature` — `.github/agents/code-feature.agent.md`):**
  - Build the executable enforcement harness first. For this repository, prefer one Windows session per milestone or task for authoring, review and fixes so the work stays traceable. The application and full gates remain Linux-only; Windows is not a blocker for development.

## Review, PR & Merge Policy

`AGENTS.md` is the single source of truth for this repository's review, PR, and merge workflow.

### Planning reviews (`start-repo`, `plan-feature`)

Run `review-code-quality` and `review-code-security`. Whenever a `model` selector exists, use live spawn-time IDs from different model families (also different from the planner where available). `Round 1` audits all planning artifacts: fix `critical`/`high`; `medium`/`low` optional. `Round 2` checks only fixes and regressions: fix any `critical`/`high` regression. Never run Round 3+; escalate unresolved `critical`/`high` blockers to the user.

### Implementation and delivery (`code-feature`)

One approved milestone or task per PR targeting `main`. Respect push, PR and merge permissions separately. A verification push is **not a delivery handoff**: continue through the authorized steps below. Apply the blocker rules at every step.

1. **Establish the baseline.** Before implementation, record the pre-change SHA. Once the harness exists, check that SHA's Linux CI evidence for the architecture linter, structural tests and offline gate. Obtain missing evidence on the unchanged revision via CI (authorized feature-branch push) or an isolated Linux checkout. Run applicable non-CI baseline checks separately. Investigate failures against this baseline; unknown or failing checks never pass.
2. **Implement and iterate.** Preserve failing-first evidence (authorized test-only CI push or isolated Linux run for Linux-only cases). Work within `Owns`. Before pushing and after every fix, run compatible focused checks locally (e.g. `git diff --check`, `npm run typecheck`, relevant unit tests). The Ubuntu server is optional for Linux checks or troubleshooting, never a pre-push requirement. Do not bypass Linux guards.
3. **Push and open the Draft PR.** Commit on the milestone branch, push for Linux CI and, when authorized, open a Draft PR against `main` (`gh pr create --draft`, no Agent assessment block). Keep it in draft through verification and both custom rounds. Authorized branch pushes may precede a full gate pass for initial work and every fix; they waive no approvals, checks or reviews.
4. **Verify each revision.** Inspect the `CI` workflow's `Linux Verification Gate (Offline + Docker/Postgres Integration)` job (`npm run gate`) for the expected commit, not just the overall result. Record SHA, run URL and outcome separately from local results. Run the active plan's `Verification gate` and all applicable `Done when` and `docs/verification.md` checks (positive and negative). Run anything CI does not cover in a compatible environment. Fix attributable failures and repeat verification after every fix. No missing, pending, skipped, cancelled, failed or stale result counts as success; local or server runs cannot replace required CI.
5. **Round 1: full PR diff.** Run `review-code-quality` and `review-code-security` in parallel on different model families (also different from the implementer where available; use live spawn-time IDs). Post a structured `gh pr comment` with models, verdicts, accepted fixes and deferrals. In both rounds label findings `Q1`/`S1`, never `#1`. Fix `critical`/`high`; `medium`/`low` optional. Commit and push fixes for Linux CI, post the fix SHA and reverify.
6. **Round 2: fixes and regressions only.** Re-run both reviewers strictly on Round 1 fixes and regressions. Post the Round 2 review comment. Fix any `critical`/`high` regression, commit, push for Linux CI and reverify. Never run Round 3+.
7. **Check before bookkeeping.** Require the expected head, full Linux CI success on the reviewed implementation SHA, all applicable verification, `Done when` and plan-closing checks satisfied, and zero unfixed blocking findings from either round.
8. **Record provisional `DONE`.** Append `DONE` with that SHA and CI run URL to the owning active plan's `Progress log` (`docs/exec-plans/active/plan.md` or linked `docs/exec-plans/active/plan-<slug>.md`). Update final plan status only when closing. Commit only that bookkeeping, push for Linux CI and mark the PR Ready (`gh pr ready`). Record later results on the PR, not in another bookkeeping commit.
9. **Check the head and native Copilot review.** Before polling or merging require remote `headRefOid == expected_local_head` (your reviewed implementation plus bookkeeping and any native fixes). After Ready and each native fix push, allow ~30s for auto-triggered review. A queued/in-progress Copilot Actions run, Copilot in `requested_reviewers` or `409 Conflict` means pending; dynamic runs may not appear in REST.
   If `copilot-pull-request-reviewer[bot]` has no review matching `headRefOid` and none is pending, request it via `gh api -X POST repos/{owner}/{repo}/pulls/{n}/copilot-code-review -H "X-GitHub-Api-Version: 2026-03-10"`. Skip only the native-review gate and only on `422` or `404` from `POST .../copilot-code-review`. Otherwise poll up to **20 min** for a matching bot review in `GET /repos/{owner}/{repo}/pulls/{n}/reviews` **and** Copilot absent from `GET /repos/{owner}/{repo}/pulls/{n}/requested_reviewers`. Empty `reviewThreads` alone proves nothing.
10. **Resolve native findings (at most two fix passes per PR).** Inspect unresolved GraphQL `reviewThreads`. Within owned paths, fix valid `critical`/`high` findings in pass 1; quick `medium` fixes are optional. Run pass 2 only for valid `critical`/`high` findings left by refreshed review. For each pass, run focused checks, commit and push for Linux CI, post the fix SHA, and reply to and resolve fixed or deferred non-blocking threads.
    After each push, including pass 2, repeat verification and step 9 (grace, trigger and polling), await full Linux CI and refreshed review on the new expected head, then recheck unresolved threads. No third pass. Any `critical`/`high` finding that cannot be fixed within scope or remains after pass 2's refreshed review, including new findings, blocks merge even with green CI. Never defer or resolve those threads.
11. **Conditional squash auto-merge.** Run `gh pr merge --squash --match-head-commit <verified_head_sha>` only with merge authority, `headRefOid == expected_local_head`, full Linux CI green on that exact current PR head (including bookkeeping and native fixes), native review satisfied or explicitly unavailable as above, zero unaddressed `critical`/`high` findings (custom and native) and zero unresolved threads.
12. **Report delivery.** Give the `code-feature` handoff with changes, verification evidence, decisions, blockers and actual delivery outcome. Report `"status": "completed"` only after clean delivery under this policy, never while verification or required reviews are outstanding.

**Blocked at any step:** On a blocker, timeout, unexpected remote commit or SHA mismatch, do not merge. Immediately post the blocked status on the PR **first** if one exists. For any required check in `action_required`, request user approval with the workflow run URL in that comment (or directly if no PR); do not wait for timeout or treat it as a pass or code defect.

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
