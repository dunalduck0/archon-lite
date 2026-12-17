# Archon-Lite Repository Map & Agent Rules

## What This Repository Is

**Archon-Lite** is a compact, local-first, Linux-first, sessions-only coding-agent harness running 24/7 on **Ubuntu 26 Server** as a dedicated non-root `systemd` service (`archon-lite`).
It replaces cloud-dependent Archon services with native PostgreSQL 16+ `pgvector` (`vector(1024)`) on the daemon's Ubuntu host (Unix socket with peer authentication; ephemeral PG16 containers are test-only), RRF hybrid search shared by the separate Session and Memory domains, hardened native Linux Docker Engine workspaces, and GitHub App OAuth for <=10 allowlisted users.
Core capabilities include async dual-reviewer publication gating, typed in-process Copilot SDK tools, a 24/7 durable PR progress clock, and a single-tab Session Web UI over **LAN / Tailscale HTTPS**.

## Document Map

- `ARCHITECTURE.md` — Concise entry point for the 11-component target architecture, 5 layers, trust boundaries, and runtime topology.
- `docs/design-docs/design.md` — Authoritative timeless specification: directory tree, 5-layer 34-edge Mermaid dependency graph, data flows, invariants (`A-01`..`A-12`), and unified contracts (`C-01`..`C-11`).
- `docs/verification.md` — Timeless verification specification mapping every `A-XX` and `C-XX` to positive/negative cases, gate commands, and expected diagnostics.
- `docs/exec-plans/active/plan.md` — **Single source of truth** for execution status, approval state, milestone ordering, enforcement state, and the `Progress log`.

## Custom Agents & Role Guide

- **Planning (`start-repo`, `plan-feature` — `.github/agents/start-repo.agent.md`, `.github/agents/plan-feature.agent.md`):**
  - Initialize or synchronize all 5 planning files together, keeping the 4 spec files timeless (`AGENTS.md`, `ARCHITECTURE.md`, `docs/design-docs/design.md`, `docs/verification.md`) and tracking status/milestones only in `docs/exec-plans/active/plan.md`.
- **Review (`review-code-quality`, `review-code-security` — `.github/agents/review-code-quality.agent.md`, `.github/agents/review-code-security.agent.md`):**
  - Strictly read-only quality and security reviewers auditing plans and diffs against `A-01`..`A-12`, `C-01`..`C-11`, and `docs/verification.md` (never spawning Docker containers or persistent daemons).
- **Implementation (`code-feature` — `.github/agents/code-feature.agent.md`):**
  - Build the executable enforcement harness first and run the **Linux-only** `npm run gate` (`npm run gate:offline && npm run gate:integration`) on every milestone (`BLOCKER: non-Linux execution environment` on non-Linux hosts).

## Review, PR & Merge Policy

`AGENTS.md` is the single source of truth for this repository's review, PR, and merge workflow:

- **Planning reviews (`start-repo`, `plan-feature`):** 2-round cap (`Round 1` full planning-artifact audit -> fix `critical`/`high`, `medium`/`low` optional; `Round 2` scoped fix/regression verification -> fix any `critical`/`high` regression; never run Round 3+); callers MUST assign `review-code-quality` and `review-code-security` to different model families (and different from planner where available, using live spawn-time IDs) whenever the runtime exposes a `model` selector, and escalate unresolved `critical`/`high` blockers to the user.
- **Milestone implementation delivery (`code-feature`) — one-milestone-per-PR flow targeting `main`:**
  1. **Implement & open Draft PR:** Verify (`npm run gate`), commit on the milestone branch, push, and open a Draft PR targeting `main` (`gh pr create --draft`, no Agent assessment block).
  2. **Round 1 review & fix (full PR diff):** Run `review-code-quality` and `review-code-security` in parallel across different model families (and different from implementer where available, live spawn-time IDs), triage (`critical`/`high` mandatory, `medium`/`low` optional), post a structured PR comment (`gh pr comment`) recording models, verdicts, accepted findings to fix, and deferred items (labeling findings as `Q1`/`S1`, never `#1`, so PR comments do not auto-link to unrelated PRs/issues), commit & push fixes after `npm run gate`, and post the fix commit SHA comment.
  3. **Round 2 review & fix (scoped verification — hard 2-round cap):** Re-run both reviewers scoped strictly to Round 1 fixes & regressions, post the Round 2 PR comment (labeling findings as `Q1`/`S1`, never `#1`), fix any `critical`/`high` regression + re-run `npm run gate` + push. Never run Round 3+.
  4. **Ready, native Copilot review & conditional squash auto-merge:** Append plan-bookkeeping-only `DONE` (and update final plan completion status when closing) in the milestone's owning active plan (`docs/exec-plans/active/plan.md` or linked `docs/exec-plans/active/plan-<slug>.md`), commit, push, and mark PR Ready (`gh pr ready`). Before polling or merging, verify remote `headRefOid == expected_local_head` (your own custom-reviewed + bookkeeping/native-fix commits); if an unexpected remote collaborator push advanced the branch, immediately post a blocked PR comment, stop without merging, and hand off for human review. After `gh pr ready` (and after any native-review fix push), wait ~30s grace; auto-triggered Copilot review runs as a dynamic Actions run and may not appear in REST `requested_reviewers` (returning `409 Conflict` on `POST .../copilot-code-review`). If `copilot-pull-request-reviewer[bot]` has no review matching `headRefOid` and is neither listed in `requested_reviewers` nor running as a queued/in-progress Copilot review run, explicitly request it via `gh api -X POST repos/{owner}/{repo}/pulls/{n}/copilot-code-review -H "X-GitHub-Api-Version: 2026-03-10"`; treat `409 Conflict`, a queued/in-progress Copilot review run, or presence in `requested_reviewers` as review pending, and skip the native-review gate **only** when `POST .../copilot-code-review` returns `422` or `404` (unavailable/ineligible on this repo, relying on green CI + Rounds 1–2). Otherwise poll up to **20 min** until `GET /repos/{owner}/{repo}/pulls/{n}/reviews` contains a `copilot-pull-request-reviewer[bot]` review matching `headRefOid` AND `GET /repos/{owner}/{repo}/pulls/{n}/requested_reviewers` no longer lists Copilot (never treat empty `reviewThreads` alone as proof of completion).
     - **Native Copilot fixes (at most 2 passes per milestone PR):** Inspect unresolved GraphQL `reviewThreads`. Within owned paths, fix valid `critical`/`high` findings in pass 1; quick `medium` fixes are optional. Run pass 2 only if the refreshed review leaves valid `critical`/`high` findings to fix, and fix only those.
     - For each pass, re-run `npm run gate` before pushing, record the fix SHA on the PR, and reply to and resolve fixed or deferred non-blocking threads. After each push, repeat the grace period and trigger/poll procedure, wait for CI and refreshed Copilot review on the expected new `headRefOid`, then recheck unresolved threads, including after pass 2.
     - **No third pass.** Any `critical`/`high` finding that cannot be fixed within scope or remains after pass 2's refreshed review (including new or out-of-scope findings) blocks merge even with green CI. Never defer or resolve such threads; follow the blocked-delivery rollback below and leave the PR open for human review.
     - When waiting for required CI checks, if any check run enters `action_required` (e.g., GitHub Actions holding a bot/co-authored workflow run for manual approval), do **not** treat it as passing, do **not** spin until timeout, and do **not** misclassify it as a code defect: immediately post a clear PR status comment with the workflow run URL asking the user to approve the run, apply the blocked-delivery rollback below, leave the PR open, and stop with `"status": "blocked"`. Run `gh pr merge --squash --match-head-commit <verified_head_sha>` **only when** `headRefOid == expected_local_head`, zero unaddressed `critical`/`high` findings (custom + native), green CI, and zero unresolved threads all hold on that exact head SHA. On any blocker, timeout, `action_required` check, unexpected remote commit, or SHA mismatch: post the blocked status PR comment **first**, supersede provisional `DONE` by **appending** `BLOCKED` to the owning active plan's append-only `Progress log` (reverting only final plan completion status when closing), commit and attempt a non-force rollback push (leaving the PR open for human review), and stop with `"status": "blocked"`.

## Core Universal Invariants

Details and executable checks live in `docs/design-docs/design.md` and `docs/verification.md`.

- **Executable enforcement over prose:**
  - Markdown describes rules; executable checks enforce them—never skip or weaken lint rules, and never claim enforcement before `npm run gate` passes and is logged in `docs/exec-plans/active/plan.md`.
- **Module boundaries & strict isolation:**
  - Respect the 5-layer downward-or-same-layer-acyclic 34-edge dependency matrix, barrel-only `index.ts` imports, single-owner `loadConfig(env)` in `daemon-app`, private `pg` pools in `storage-core`, and single-file `@github/copilot-sdk` isolation under `src/` (`src/orchestrator/sdk-client.ts`) with `mode: "replace"` custom prompts. The in-process `session` module owns lifecycle, event replay and redacted projections independently of SDK orchestration, Memory owns the memory lifecycle, and both use the same search service.
- **Zero cloud, K8s, native-addon, or legacy sprawl:**
  - Zero cloud/K8s SDKs (`@azure/*`, `@kubernetes/client-node`), K8s manifests, native DB addons (`better-sqlite3`, `libpg-query`), `.sh` scripts, or legacy non-session Archon domains (`A-02`, `A-03`).
- **Ubuntu 26 Server security perimeter:**
  - Keep daemon HTTP strictly loopback-only behind a TLS reverse proxy, production PostgreSQL on a restricted same-host Unix socket with peer authentication and no TCP listener, workspace containers hardened non-root (rootless default) behind internal `WorkspaceRuntime`, and Git/GitHub operations host-brokered.
  - Enforce separate maintenance peer identities and least-privilege database grants. Require rootless Docker where maintenance UIDs must be isolated from runtime compromise; the explicit rootful fallback grants host-root-equivalent authority. Expose typed SDK tools with no database MCP or arbitrary SQL, per-turn acting-user attribution and repository scope, full-field revision-bound human approval, and mandatory redaction before SDK input, tool dispatch, persistence, or SSE output (`A-04`..`A-12`).
- **Opt-in live checks & developer hooks:**
  - Human-only `--live` validation scripts stay outside `npm run gate`; Python 3 is a local developer prerequisite solely for `.github/hooks/scripts/` Stop hooks and is never a runtime dependency.
