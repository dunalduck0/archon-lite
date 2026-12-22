# Review and PR lifecycle

## Create the draft before PR review

**Written designs, plans and implementations follow the same process.** Discussion and no-write responses require neither reviews nor a PR. After committing the saved design, plan or assigned implementation, the working session checks that it can push the feature branch and create or reuse the PR. If either permission is missing, stop before publishing and report which permission is needed. Otherwise push the branch and automatically open a draft PR to `main` (`gh pr create --draft`, no Agent assessment block) or reuse the matching draft.

Before dispatching or counting each local round, run `gh pr view <number> --json state,baseRefName,baseRefOid,headRefName,headRefOid,isDraft`. Verify an open draft from that branch to `main` at the expected head SHA. On a changed head, follow the reset rule below. If verification cannot be established, stop and report why. Reviewing a local diff alone does not count toward either PR round.

The session or authorized automation can coordinate reviews, post results and handle delivery. The same gates apply to both. Neither PR creation nor automation grants merge authority.

## Independent local review

For formal PRs, this lifecycle takes precedence over caller defaults for review scope, round limits and dispatch. A request to verify Round 1 fixes never replaces the integrated review below. Use the author's pair in **both rounds**; choose by assignment, not file extension.

| Author | Independent reviewers | Security mode | Finding IDs |
|---|---|---|---|
| `talk-feature` (written design) | `review-design-docs` and `review-code-security` | Planning / Design | `D1`, `S1`, ... |
| `plan-feature` (written plan) | `review-design-docs` and `review-code-security` | Planning / Design | `D1`, `S1`, ... |
| `code-feature` (implementation) | `review-code-quality` and `review-code-security` | Code / Implementation | `Q1`, `S1`, ... |

All reviewers are **read-only**. They report findings without editing files, changing Git or PR state, spawning Docker containers or starting persistent daemons. The author handles fixes and verification. The author's independent simplification pass, when applicable, comes before Round 1 and is not a review round. A standalone document check never counts toward a PR.

Require a verdict from each reviewer based on the most severe finding: `BLOCK` for `critical`, `REQUEST_CHANGES` for `high`, `APPROVE_WITH_NOTES` for `medium` or `low`, `APPROVE` for none. An incomplete review is not a verdict and cannot count. Resolve `critical` and `high` findings before advancing.

### Count rounds per PR head

**Every new commit pushed to the same PR resets the local round count to 0** for the new head, without human intervention. This includes review fixes, native fixes and bookkeeping, even after two completed rounds. Allow at most two rounds per head; require both on the head that advances to Ready. Prior results are history, not approval of the new head. A retry, Stop hook, CI rerun or duplicate event for the same SHA resumes existing progress; never start a third round or repeat completed work.

Start Round 1 only after every commit planned for the assignment, including queued follow-ups, is pushed. Do not review intermediate pushes. A new commit immediately cancels in-progress reviewer requests on the old head: stop them, discard their results and do not post them. Close a finished reviewer job after its result is recorded or when the result is superseded. The reset-on-new-head rule and two-round limit still apply.

Keep the PR in draft through local review. Before pushing to a Ready PR, return it to draft (`gh pr ready <number> --undo`) and verify. On any head change, suspend delivery, retire outstanding requests and reconcile the new head with the assigned work. Restore draft if necessary and restart at Round 1 on the latest verified head without waiting for superseded jobs. Never adopt an unexpected head without verification.

### Review the integrated PR in both rounds

New commits are a **starting point, not a review boundary**. Give each reviewer the cumulative PR diff (merge base to current head), resulting files at that head and the incremental delta in **both rounds**. Trace interactions with earlier PR work and affected callers, contracts, tests, plans and verification, even where files did not change. Report material cross-file inconsistencies; avoid unrelated re-audits, wishlists and reopening unrelated deferred nits.

For designs and plans check the map, design, applicable evidence and lifecycle together with existing plans and linked plans. Plans require `AGENTS.md`, `DESIGN`, `PLAN` and `LIFECYCLE`; a design need not have a plan yet. Retain readable historical snapshots only when needed to review a deletion or replacement. Supply pinned snapshots and diffs to `review-design-docs` (read/search only); it reviews documented claims across the integrated change, using code and tests as evidence.

- **Round 1:** Initially review the full PR. For subsequent heads start with all changes since the last ancestor with a verified, posted Round 1 pair, including intervening pushes, outstanding findings and fixes. If coverage is uncertain, use the full PR as the delta. Address `critical`/`high` findings; `medium`/`low` fixes are optional.
- **Round 2:** After posting Round 1 on this SHA, verify accepted fixes, including those carried into this head. Independently check the integrated PR for inconsistencies and regressions even if there is no fix commit. Address `critical`/`high` findings.

After each local or native review, the working session compares findings and verification evidence across rounds and commits by underlying problem, not file. Refine the approach when failing cases demonstrably narrow. If the same defect persists or returns, patches oscillate, or complexity grows without meaningful progress, stop patching symptoms. Revisit the root cause and choose a materially different, preferably simpler, in-scope approach.

All heads of the same PR share one initial batch of accepted local review fixes and one automatic follow-up batch for blocking regressions only. A newly discovered non-regression blocker can use the initial batch if unused, never the follow-up. Further local repairs outside those limits require explicit human authorization. Native fixes and bookkeeping neither consume nor renew local batches. Reverify each fix SHA. A new head or pivot never erases failed attempts, expands scope or replenishes either local batches or native passes. If no safe in-scope fix remains or a required fix exceeds those limits, report a blocker with the attempts, evidence and decision needed before any further repair.

Record routine outcomes and later CI on the PR, not in tracking commits. Write required `DONE` bookkeeping once. If delivery fails after provisional `DONE`, follow `code-feature`'s mandatory `BLOCKED`/`BLOCKER:` rollback, including the rollback commit and authorized non-force push. Never roll back a confirmed merge. A pushed rollback resets local review like any other new head; it does not clear the blocker or trigger another `DONE`.

### Dispatch and collect without blocking

The owning PR session or authorized automation coordinates the cycle and resumes the author for fixes and verification. Keep the author's assignment open in the background across completion events. Yielding control is not a terminal agent handoff: pending jobs alone mean neither completion nor blockage. Use a runtime that supports this continuation without ending the author task; if unavailable, report the limitation rather than bypassing Stop hooks or blocking the PR session.

1. One coordinator records the PR, round, reviewer request IDs and three pinned SHAs: head, merge base (`git merge-base <baseRefOid> <headRefOid>`, not the moving tip of `main`) and delta baseline (merge base for a full review). Give both reviewers identical pinned inputs, not a moving checkout. When the PR edits this document, include its readable merge-base copy or state that it did not exist there. Select live models from different families, also different from the working session where available. Inherit only when model selection is unavailable. No self-review.
2. Dispatch the selected pair **independently in parallel as background tasks** each round. Prefer native background subagents; only if needed and permitted use asynchronous CLI jobs with completion notifications. Return control to the PR session immediately. Resume on completion events, never foreground waits or polling loops. Escalate unavailable reviewers or missing async support; do not bypass a gate.
3. Match each completion to the active request, PR, pinned SHAs, round and role. Ignore duplicate, superseded or mismatched results for advancement. Reconcile with existing jobs and posts before resuming. Retry only a missing or failed role in the same round with a fresh request ID.
4. After both valid results and fresh draft verification, publish **one GitHub `COMMENT` review per pair** as described below, not a top-level PR comment. Count the pair once, only after verifying the submitted review and the draft again. Neither pending work nor a stale post satisfies a gate.

### Publish reviews on open PRs

The owning session or its authorized automation publishes on behalf of the read-only reviewers under its own authenticated account. The same procedure applies to **draft and regular (Ready) PRs**. An explicitly requested review on a regular PR is advisory: it cannot count toward the two draft rounds, trigger a third formal round or replace native Copilot review. Use `COMMENT` only, never GitHub approval or a change request, even when reporting a local verdict.

1. **Verify before writing.** Confirm permission to write PR reviews and recheck the open PR, repository, base and head branches, intended draft/Ready state and pinned head SHA. Stop on missing permission or unexpected state. Before publishing or retrying, reconcile all pages of submitted reviews, pending work and threads with the coordinator's records. Key each publication by repository, PR, head and formal round or advisory request ID. Reuse a verified matching publication from the expected account; never duplicate a review or thread after an uncertain write.
2. **Prepare the review.** Include the publication key, scope, head, merge base, delta baseline, reviewer roles, request IDs, models, verdicts, accepted fixes and deferrals in the body, even for a clean round. Never invent findings to create threads.
3. **Anchor real findings.** For each actionable finding with a valid anchor in the pinned PR diff, include a replyable, resolvable inline comment with `path`, `line`, `side` (`RIGHT` for new lines, `LEFT` for deletions) and `body`. Put findings without a valid diff anchor in the review body with a source reference; never guess a line. In either location attribute the reviewer role, finding ID (`D1`, `Q1`, `S1`, etc.), severity, evidence, impact and recommended fix. Reference existing threads for repeated findings instead of opening duplicates.
4. **Submit and verify.** Use `POST /repos/{owner}/{repo}/pulls/{number}/reviews` with `event: COMMENT`, `commit_id` set to the pinned head, `body` and optional `comments`. Re-read the submitted review and its comments. Confirm publisher, `COMMENTED` state, `commit_id`, body and expected threads against the request, then recheck PR state and head. Record the review URL and thread IDs. If publication is missing, partial or ambiguous, reconcile before any retry; report a blocker if it cannot be verified. Do not substitute a summary comment.
5. **Close the loop.** The author provides the disposition and evidence. The owning session replies in each original thread with the fix SHA and verification, or the reason for a permitted non-blocking deferral, then resolves it and verifies resolution. Record equivalent follow-up for body-only findings on the PR by review URL and finding ID. Post each fix SHA. Leave unaddressed blockers open, including on outdated lines. Recheck the current head and thread state before replying or resolving; a fix push still requires re-drafting first and restarts local rounds.

### Log every deferred item as an issue

Every problem left for later gets a GitHub issue before the PR is handed off or merged: each non-blocking review finding left unfixed and anything the user decides to defer. Logging an issue never lifts a review or merge gate; `critical` or `high` findings remain blockers even when deferred. Findings about the same problem share one issue. Label user decisions `deferred-by-user`, other deferrals `deferred-by-agent`, and add `from-release-N` for the originating release. Create missing labels and add to an existing open deferred issue when it covers the same problem.

The issue must name the source milestone and PR, the broken behavior with evidence and impact, the proposed unimplemented fix and any reverted attempt, and every deferred finding with reviewer/round, severity, linked thread or review reference, and the first affected commit. Never include secrets, credentials, callback data, tokens, cookies, environment values, key material or ready-to-use exploit detail. Link the issue in the deferral reply; `plan-feature` must revisit the release's open deferred issues after that release is done.

`code-feature`'s Stop hook blocks a `completed` handoff until a terminal handoff fence is present, local `HEAD` matches the PR head, and `gh` shows an open or verified merged PR whose head has a non-empty formal Round 1 or Round 2 `COMMENT` review from the authenticated publishing account. A formal review starts with `# Local review — Round 1` or `# Local review — Round 2` and contains the reviewed head SHA. An explicit final `blocked` or `needs_approved_plan` handoff may end without review so the blocker can be reported. The hook fails closed for completion when the PR cannot be verified or Git/`gh` is missing, unauthenticated, errors or times out. This is only a floor; this document defines the required rounds. The design and plan Stop hooks check only current-author evidence for the expected artifact or an explicit no-write turn; all policy and schema checks belong to the agent docs and independent reviews.

## Ready and native review

After both rounds are posted for the current head, require no review blockers, all applicable completion checks and a green `Linux Verification Gate (Offline + Docker/Postgres Integration)` on the reviewed SHA. Then mark it Ready without waiting for Agent merge or native review. A keep-draft or do-not-mark-Ready instruction holds only this transition and the native review and merge that need it, never posting rounds, CI or any earlier step. Under that hold, verify the PR is still a draft at the expected head and report draft delivery complete.

Without a hold, check `gh pr view <number> --json headRefOid,isDraft` against the expected local head. If still draft, run `gh pr ready <number>`. Verify `headRefOid == expected_local_head` and `isDraft == false` before proceeding.

- **Check whether GitHub started Copilot review.** Schedule a check about 30 seconds after marking Ready. Verify the remote head still matches the expected SHA. A queued or running Copilot Actions job or Copilot in `requested_reviewers` means a review is pending. Do not request another one.
- **Request a missing review.** If no Copilot review covers the expected SHA and none is pending, run `gh api -X POST repos/{owner}/{repo}/pulls/{n}/copilot-code-review -H "X-GitHub-Api-Version: 2026-03-10"`. A `409 Conflict` means a review is pending. Only `422` or `404` from this POST permits skipping native review.
- **Verify Copilot reviewed this commit.** Poll in the background for up to **30 minutes per review**, including each refresh. Require a `copilot-pull-request-reviewer[bot]` review with `commit_id` equal to the expected SHA in `GET /repos/{owner}/{repo}/pulls/{n}/reviews` **and** Copilot absent from `GET /repos/{owner}/{repo}/pulls/{n}/requested_reviewers`. An empty thread list does not prove the review ran.
- **Check unresolved discussions.** Use GitHub's GraphQL API (`gh api graphql`) to query the PR's `reviewThreads`. Read every thread where `isResolved` is `false`.
- **Fix findings in at most two passes per PR.** In pass 1, fix valid `critical`/`high` findings within the assigned scope; quick `medium` fixes are optional. In pass 2, fix only valid `critical`/`high` findings from the refreshed review. Any `critical`/`high` finding outside scope or remaining after pass 2, including new findings, prevents merge. Never defer or resolve those threads.
- **After each fix push:** Post the fix SHA, reply to and resolve fixed or deferred non-blocking threads. Complete local review, Linux CI and Ready verification for the new head before refreshing native review. Local resets never replenish the two native fix passes per PR. Recheck threads even after pass 2.

## Merge and outcome

Run `gh pr merge --squash --match-head-commit <verified_head_sha>` only with separate merge authority, `headRefOid == expected_local_head`, both local rounds posted and Ready verified on that head, `Linux Verification Gate (Offline + Docker/Postgres Integration)` green on that exact PR head, native review satisfied or explicitly unavailable, zero unaddressed `critical`/`high` findings (custom and native) and zero unresolved threads.

Report the actual outcome. A completed review or confirmed merge is not blocked. If merge authority is absent, leave the PR open for human action. Only when required work is incomplete and cannot proceed (for example, a timeout or unexpected head), stop and report **Blocked: <reason>** on the PR first if one exists. Do not merge. For `action_required`, request approval immediately with the workflow run URL.
