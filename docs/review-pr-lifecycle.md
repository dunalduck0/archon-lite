# Review, PR & Merge Policy

This document is the single source of truth for this repository's review, PR, and merge workflow. See the [repository map](../AGENTS.md) for roles and constraints. Reviewers are strictly read-only; never spawn Docker containers or persistent daemons.

## Design simplification

After saving and checking a new or materially revised design, `talk-feature` runs one read-only `simplify-design` pass in fresh context on a different model family. If that cannot be verified, keep the draft and report review blocked. This never replaces planning or implementation reviews.

## Planning workflow (`plan-feature`)

1. **Scope.** Follow the [planner contract](../.github/agents/plan-feature.agent.md#steps). If no change is specified, stop and ask. Read all four core files and linked plans before editing. Clarify material decisions and record assumptions.
2. **Synchronize.** Align the repository map with the design's dependency diagram and contracts. Update `plan.md` in place for small changes; link a focused `plan-<slug>.md` for new features or larger additions. Plan harness changes first. Map each rule and contract to a milestone and positive/negative cases, commands and expected results in `docs/verification.md`.
3. **Audit and review.** Check all four core files and linked plans for consistency, coverage and stale references. Run `review-code-quality` and `review-code-security` **in parallel in each round**. Whenever a `model` selector exists, choose live spawn-time IDs from different families (also different from the planner where available).
   - **Round 1:** Both reviewers audit all planning artifacts. Fix `critical`/`high`; `medium`/`low` optional.
   - **Round 2:** Re-run both reviewers strictly on Round 1 fixes and regressions. Fix any `critical`/`high` regression. Never run Round 3+. Escalate unresolved `critical`/`high` findings or unavailable reviewers to the user; no self-review.
4. **Hand off for approval.** Report absolute paths, changes, milestones, dependencies, planned checks, assumptions and blockers. New or changed rules are designed, not enforced. End with `planning-handoff-json`. Implementation requires user approval of the plan.

## Implementation and delivery (`code-feature`)

One approved milestone or task per PR targeting `main`. Push, PR and merge permissions are separate. A verification push is **not a delivery handoff**: continue through all authorized steps.

1. **Baseline and implementation.** Record the pre-change SHA. Once the harness exists, verify architecture lint, structural tests and the offline gate against that SHA's Linux CI. Fill gaps on the unchanged revision via authorized feature-branch push or isolated Linux checkout. Run non-CI baseline checks separately; investigate failures, never assume success. Implement within `Owns`, preserving failing-first evidence (authorized test-only CI push or isolated Linux run for Linux-only cases).
2. **Checks, Draft PR and Linux CI.** Before pushing and after fixes, run compatible local checks (e.g. `git diff --check`, `npm run typecheck`, relevant unit tests). Ubuntu server access is optional; never bypass Linux guards.
   - **Before Round 1**, the authorized owning session commits on the feature branch, pushes for CI and creates (`gh pr create --draft`, no Agent assessment block) or reuses its draft PR. Use `gh pr view <number> --json state,baseRefName,headRefName,headRefOid,isDraft` to verify an open draft from that branch at the expected SHA to `main`. If the draft cannot be established, report the blocker; do not substitute local-only review. Keep it in draft through verification and both custom rounds. Authorized pushes may precede full CI but waive no gates.
   - Inspect `CI` job `Linux Verification Gate (Offline + Docker/Postgres Integration)` (`npm run gate`) for each expected commit. Record SHA, run URL and outcome separately from local results. Missing, pending, skipped, cancelled, failed or stale results never pass. Local or server runs cannot replace required CI.
   - Run the plan's `Verification gate` and applicable `Done when` and `docs/verification.md` checks (positive and negative), covering CI gaps in a compatible environment. Fix attributable failures and reverify after every fix.
3. **Review and fix.** In each round run `review-code-quality` and `review-code-security` in parallel on different model families (live spawn-time IDs; different from the implementer where available). Post each round's structured summary on that PR with `gh pr comment <number>`: models, verdicts, accepted fixes and deferrals (`Q1`/`S1`, then `Q2`/`S2`, never `#1`). Commit and push fixes for Linux CI, post the fix SHA and reverify.
   - **Round 1:** Review the full PR diff. Fix `critical`/`high`; `medium`/`low` optional.
   - **Round 2:** Re-run both reviewers strictly on Round 1 fixes and regressions. Fix any `critical`/`high` regression. Never run Round 3+.
4. **Verify and record provisional `DONE`.** After both rounds (quality and security in each), confirm the expected head, green full Linux CI on the reviewed implementation SHA, all applicable verification, `Done when` and closing checks passed, and no blockers from either round.
   - **Bookkeeping:** Append `DONE` with that SHA and CI run URL to the owning plan's `Progress log` (`docs/exec-plans/active/plan.md` or linked `docs/exec-plans/active/plan-<slug>.md`). Update status only when closing. Commit only bookkeeping and push for CI. Record later results on the PR only.
5. **Draft → Ready (mandatory).** Once the prerequisites above are met, the owning session must mark the PR Ready. Do not stop at draft or wait for Agent merge or native review. Honor an explicit human draft hold and report it.
   - Check `gh pr view <number> --json headRefOid,isDraft` against the expected local head. If still draft, run `gh pr ready <number>`. Whether already Ready or just converted, verify `headRefOid == expected_local_head` and `isDraft == false` before continuing. If blocked, report why using the blocker procedure below. Ready does not authorize merge.
6. **Native review.**
   - **Trigger:** Before polling or merging require remote `headRefOid == expected_local_head` (reviewed work plus bookkeeping and native fixes). Wait ~30s after Ready and each native fix push. A queued/in-progress Copilot Actions run, Copilot in `requested_reviewers` or `409 Conflict` means pending, even if REST omits the run.
   - **Confirm:** If no `copilot-pull-request-reviewer[bot]` review matches `headRefOid` and none is pending, run `gh api -X POST repos/{owner}/{repo}/pulls/{n}/copilot-code-review -H "X-GitHub-Api-Version: 2026-03-10"`. Skip only native review and only on `422`/`404` from `POST .../copilot-code-review`. Otherwise poll for up to **30 minutes per review**, including each refresh, until a matching bot review appears in `GET /repos/{owner}/{repo}/pulls/{n}/reviews` **and** Copilot is absent from `GET /repos/{owner}/{repo}/pulls/{n}/requested_reviewers`. Empty `reviewThreads` is insufficient.
   - **Native fixes (two passes maximum per PR):** Inspect unresolved GraphQL `reviewThreads`. Within `Owns`, fix valid `critical`/`high` findings in pass 1 (quick `medium` optional). Pass 2 is only for valid `critical`/`high` findings from refreshed review. Any `critical`/`high` finding that cannot be fixed within scope or remains after pass 2, including new findings, blocks merge. Never defer or resolve those threads.
   - **Each pass:** Run focused checks, commit, push for Linux CI, post the fix SHA, reply to and resolve fixed or deferred non-blocking threads. Repeat verification, grace, trigger and polling. Await full CI and refreshed review on the new expected head, then recheck threads, including after pass 2.
7. **Merge conditionally and report.** Run `gh pr merge --squash --match-head-commit <verified_head_sha>` only with merge authority, `headRefOid == expected_local_head`, full Linux CI green on that exact PR head (including bookkeeping and native fixes), native review satisfied or explicitly unavailable, zero unaddressed `critical`/`high` findings (custom and native) and zero unresolved threads.
   Report changes, evidence, decisions, blockers and actual delivery outcome in the `code-feature` handoff. Use `"status": "completed"` only after clean delivery, never with verification or required reviews outstanding.

**Blocked at any step:** On a blocker, timeout, unexpected remote commit or SHA mismatch, do not merge. Immediately post the blocked status on the PR **first** if one exists. For `action_required`, request user approval with the workflow run URL there (directly if no PR); never wait for timeout or treat it as a pass or defect.

- **Before `DONE`:** Leave the task incomplete. Never invent a success entry to roll back.
- **After provisional `DONE`:** Append `BLOCKED` and `BLOCKER:` to the owning plan's append-only `Progress log`, reverting only final plan status when closing. Commit the rollback and, for an active PR with push authority, attempt a non-force push.

In either case, leave any PR open for human review, report the blocker and stop with `"status": "blocked"`.
