# PR workflow

## Create the PR before PR review

**Written designs, plans and implementations follow the same process.** Discussion and no-write responses require neither reviews nor a PR. After committing the saved design, plan or assigned implementation, the working session checks that it can push the feature branch and create or reuse the PR. If either permission is missing, stop before publishing and report which permission is needed. Otherwise push the branch and automatically open a regular PR, never a draft, to the default branch (`gh pr create --base <default-branch>`, no Agent assessment block) before any review, or reuse the matching open PR. This rule governs PR creation for every caller, including skills and defaults that still say to open a draft.

Before dispatching or counting each local round, run `gh pr view <number> --json state,baseRefName,baseRefOid,headRefName,headRefOid`. Verify an open PR from that branch to the default branch at the expected head SHA. On a changed head, follow the reset rule below. If verification cannot be established, stop and report why. Reviewing a local diff alone does not count as a PR round.

The session or authorized automation can coordinate reviews, post results and handle delivery. The same gates apply to both. Neither PR creation nor automation grants merge authority.

## Independent local review

For formal PRs, this PR workflow takes precedence over caller defaults for review scope, round limits and dispatch. A request to verify earlier fixes never replaces the integrated review below. Use the author's reviewers in **every round**; choose by assignment, not file extension.

| Author | Independent reviewers | Finding IDs |
|---|---|---|
| `talk-feature` (written design) | `review-design-docs` | `D1`, ... |
| `plan-feature` (written plan) | `review-design-docs` | `D1`, ... |
| `code-feature` (implementation) | `review-code-quality` and `review-code-security` | `Q1`, `S1`, ... |

All reviewers are **read-only**. They report findings without editing files, changing Git or PR state, spawning Docker containers or starting persistent daemons. The author handles fixes and verification. The author's independent simplification pass, when applicable, comes before the first round and is not a review round. A standalone document check never counts toward a PR.

Require a verdict from each reviewer based on the most severe finding: `BLOCK` for `critical`, `REQUEST_CHANGES` for `high`, `APPROVE_WITH_NOTES` for `medium` or `low`, `APPROVE` for none. An incomplete review is not a verdict and cannot count. Resolve `critical` and `high` findings before advancing.

### Count rounds per PR head

**Run exactly one local round per PR head**, except a bookkeeping-only head (below). **Every new commit pushed to the same PR resets the local round count to 0** for the new head, without human intervention. This includes review fixes, native fixes and bookkeeping. Repeated rounds come only from new commits, never from a second round on the same head. Require one posted round on the head that merges, or on its latest ancestor with a verified, posted round when every change since qualifies for the bookkeeping skip below. Prior results are history, not approval of the new head. A retry, CI rerun or duplicate event for the same SHA resumes existing progress; never start a second round on that head or repeat completed work.

Start the round only after every commit planned for the assignment, including queued follow-ups, is pushed. Do not review intermediate pushes. A new commit immediately cancels in-progress reviewer requests on the old head: stop them, discard their results and do not post them. Close a finished reviewer job after its result is recorded or when the result is superseded. The reset-on-new-head rule and one-round limit still apply.

On any head change, suspend delivery, retire outstanding requests and reconcile the new head with the assigned work. Restart the round on the latest verified head, unless it qualifies for the bookkeeping skip below, without waiting for superseded jobs. Never adopt an unexpected head without verification.

**Skip the round on a bookkeeping-only head.** Run no local round on a head when the full `git diff` from the last head with a verified, posted round to this head only appends progress or status entries (such as `DONE` or `BLOCKED`) to the end of Progress logs under `docs/exec-plans/`, without changing milestones, ownership, completion criteria or earlier entries. Such a head still needs the required CI gate green and native Copilot review. The skip never applies when no verified, posted round exists yet, or to `plan-feature` PRs, where the plan is the work under review. Changes to `.github/**` (agents, templates, defaults), this PR workflow, scripts, config and code always get a round.

### Review the integrated PR in every round

New commits are a **starting point, not a review boundary**. Give each reviewer the cumulative PR diff (merge base to current head), resulting files at that head and the incremental delta in **every round**. Trace interactions with earlier PR work and affected callers, contracts, tests, plans and verification, even where files did not change. Report material cross-file inconsistencies; avoid unrelated re-audits, wishlists and reopening unrelated deferred nits.

For designs and plans check the map, design (including the [UI design](design-docs/ui.md) and its reference screenshots), applicable evidence and PR workflow together with existing plans and linked plans. Plans require `AGENTS.md`, `docs/design-docs/design.md`, `docs/exec-plans/active/plan.md` and this PR workflow; a design need not have a plan yet. Retain readable historical snapshots only when needed to review a deletion or replacement. Supply pinned snapshots and diffs to `review-design-docs` (read/search only); it reviews documented claims across the integrated change, using code and tests as evidence.

- **First head:** Review the full PR.
- **Subsequent heads:** Start with all changes since the last ancestor with a verified, posted round, including intervening pushes, outstanding findings and fixes. If coverage is uncertain, use the full PR as the delta. Verify accepted fixes, including those carried into this head, and independently check the integrated PR for inconsistencies and regressions.
- **Every round:** Address `critical`/`high` findings; `medium`/`low` fixes are optional. A fix is a new commit, so the next head's round verifies it unless that head qualifies for the bookkeeping skip.

After each local or native review, the working session compares findings and verification evidence across rounds and commits by underlying problem, not file. Refine the approach when failing cases demonstrably narrow. If the same defect persists or returns, patches oscillate, or complexity grows without meaningful progress, stop patching symptoms. Revisit the root cause and choose a materially different, preferably simpler, in-scope approach.

All heads of the same PR share one initial batch of accepted local review fixes and one automatic follow-up batch for blocking regressions only. A newly discovered non-regression blocker can use the initial batch if unused, never the follow-up. Further local repairs outside those limits require explicit human authorization. Native fixes and bookkeeping neither consume nor renew local batches. Reverify each fix SHA. A new head or pivot never erases failed attempts, expands scope or replenishes either local batches or native passes. If no safe in-scope fix remains or a required fix exceeds those limits, report a blocker with the attempts, evidence and decision needed before any further repair.

Record routine outcomes and later CI on the PR, not in tracking commits. Write required `DONE` bookkeeping once. If delivery fails after provisional `DONE`, follow `code-feature`'s mandatory `BLOCKED`/`BLOCKER:` rollback, including the rollback commit and authorized non-force push. Never roll back a confirmed merge. A pushed rollback resets local review like any other new head; it does not clear the blocker or trigger another `DONE`.

### Dispatch and collect without blocking

The owning PR session or authorized automation coordinates the cycle and resumes the author for fixes and verification. Keep the author's assignment open in the background across completion events. Yielding control is not a terminal agent handoff: pending jobs alone mean neither completion nor blockage. Use a runtime that supports this continuation without ending the author task; if unavailable, report the limitation rather than blocking the PR session.

1. One coordinator records the PR, round, reviewer request IDs and three pinned SHAs: head, merge base (`git merge-base <baseRefOid> <headRefOid>`, not the moving tip of the base branch) and delta baseline (merge base for a full review). Give every reviewer identical pinned inputs, not a moving checkout. When the PR edits this document, include its readable merge-base copy or state that it did not exist there. Select live models from different families, also different from the working session where available. Inherit only when model selection is unavailable. No self-review.
2. Dispatch the selected reviewers **independently in parallel as background tasks** each round. Prefer native background subagents; only if needed and permitted use asynchronous CLI jobs with completion notifications. Return control to the PR session immediately. Resume on completion events, never foreground waits or polling loops. Escalate unavailable reviewers or missing async support; do not bypass a gate.
3. Match each completion to the active request, PR, pinned SHAs, round and role. Ignore duplicate, superseded or mismatched results for advancement. Reconcile with existing jobs and posts before resuming. Retry only a missing or failed role in the same round with a fresh request ID.
4. After every reviewer's valid result and fresh PR verification, publish **one GitHub `COMMENT` review per round** as described below, not a top-level PR comment. Count the round once, only after verifying the submitted review and the PR state again. Neither pending work nor a stale post satisfies a gate.

### Publish reviews on open PRs

The owning session or its authorized automation publishes on behalf of the read-only reviewers under its own authenticated account. An explicitly requested review outside a formal round is advisory: it cannot count as the formal round, trigger another formal round or replace native Copilot review. Use `COMMENT` only, never GitHub approval or a change request, even when reporting a local verdict.

1. **Verify before writing.** Confirm permission to write PR reviews and recheck the open PR, repository, base and head branches and pinned head SHA. Stop on missing permission or unexpected state. Before publishing or retrying, reconcile all pages of submitted reviews, pending work and threads with the coordinator's records. Key each publication by repository, PR, head and formal round or advisory request ID. Reuse a verified matching publication from the expected account; never duplicate a review or thread after an uncertain write.
2. **Prepare a readable review summary.** Put the outcome first: a short heading with the round and overall result, then a plain-language scope sentence, one line per reviewer with its role and verdict, and short sections for findings (if any), accepted fixes or deferrals (if any), and verification status. Use linked finding IDs or titles for navigation; never rewrite, combine or replace the individual finding bodies. Put the publication key, full head, merge base and delta baseline SHAs, reviewer request IDs and models in a final collapsible `<details><summary>Review details</summary>` section. Keep them out of the opening paragraph; readers should understand the result without expanding it. Include these details even for a clean round. Never invent findings to create threads.
3. **Post each finding as the reviewer wrote it.** Each reviewer ends its report with a JSON list, one object per finding, holding `id`, `severity`, `path`, `line`, `side` (`RIGHT` for new lines, `LEFT` for deletions) and `body`, the complete comment text. Post each object's `body` unchanged as its own replyable, resolvable inline comment at its `path`, `line` and `side`. If the anchor is `null` or not in the pinned PR diff, put that `body` unchanged in its own section of the review body; never guess a line. For a finding repeated from an open thread, reply in that thread with the `body` instead of opening a duplicate. Never rewrite, summarize, shorten or merge findings, and never post findings that are not in a list. If a list is missing, is not valid JSON or does not hold exactly one complete object per finding in the report (matching `id` and `severity`, a nonempty `body`, and either a valid anchor or `null` for `path`, `line` and `side`), ask that reviewer to resend it; never write or fix it yourself.
4. **Submit and verify.** Use `POST /repos/{owner}/{repo}/pulls/{number}/reviews` with `event: COMMENT`, `commit_id` set to the pinned head, `body` and optional `comments`. Re-read the submitted review and its comments. Confirm publisher, `COMMENTED` state, `commit_id`, body and expected threads against the request, then recheck PR state and head. Record the review URL and thread IDs. If publication is missing, partial or ambiguous, reconcile before any retry; report a blocker if it cannot be verified. Do not substitute a summary comment. If a published summary needs a readability correction, update only that review's body; preserve its finding comments and replies.
5. **Close the loop.** The author provides the disposition and evidence. The owning session replies in each original thread with the fix SHA and verification, or the reason for a permitted non-blocking deferral and a link to its issue, then resolves it and verifies resolution. Record equivalent follow-up for body-only findings on the PR by review URL and finding ID. Post each fix SHA. Leave unaddressed blockers open, including on outdated lines. Recheck the current head and thread state before replying or resolving; a fix push restarts local review unless the new head qualifies for the bookkeeping skip.

### Log every deferred item as an issue

Every problem left for later gets a GitHub issue before the PR is handed off or merged: each non-blocking review finding, local or native, left unfixed, and anything the user decides to defer. Logging an issue never lifts a review or merge gate: a `critical` or `high` finding stays a blocker even when the user defers it. Findings about the same problem share one issue. Label it `deferred-by-user` when the user decided, otherwise `deferred-by-agent`, so the user's decisions stand out when prioritizing. Create a missing label. If an open deferred issue already covers the problem, add the findings to it instead of opening another.

Make each issue complete enough to act on without reading the PR:

- **Source:** who deferred it, and from which milestone and PR, for example "Deferred by the user from the M-02 review of #82."
- **Problem:** what is wrong, with its evidence and impact.
- **Proposed fix (not implemented):** what would fix it, and the commit of any attempt that was reverted.
- **Review findings deferred:** a table with one row per finding: reviewer (role and round, such as `review-code-security` (local round 2), or Copilot code review (native)), severity (`critical`, `high`, `medium` or `low`, as the reviewer gave it or as the working session classified a native finding), the finding title linked to its thread (or the review URL and finding ID for a body-only finding), and the commit where it was first raised. Add a note on any finding the author disputed.

Issues can be public. Never put secrets, tokens, callback URLs or codes, cookies, environment values, key material, or raw page or SSH output in them. Describe a security problem by the broken control and its impact, without a ready-to-use exploit.

Link the issue in the deferral reply. A later PR that fixes it closes it with `Closes #N`. `plan-feature` goes through every open deferred issue when it plans the next release.

## Native review

After the round is posted for the current head, or the head is verified as bookkeeping-only, require no review blockers and a green required CI gate on the current head. In this repository the required gate is the `CI` workflow's `npm run gate` job on GitHub Actions (see Environments in `AGENTS.md`). Then confirm native Copilot review of that head without waiting for Agent merge. Other completion checks, such as live checks, may still be running; they gate merge, not native review. A do-not-merge instruction holds only the merge, never posting rounds, CI or native review.

- **Check whether GitHub started Copilot review.** Check about 30 seconds after the round is posted or the bookkeeping-only head is verified. Verify the remote head still matches the expected SHA. A queued or running Copilot Actions job or Copilot in `requested_reviewers` means a review is pending. Do not request another one.
- **Request a missing review.** If no Copilot review covers the expected SHA and none is pending, run `gh api -X POST repos/{owner}/{repo}/pulls/{n}/copilot-code-review -H "X-GitHub-Api-Version: 2026-03-10"`. A `409 Conflict` means a review is pending. Only `422` or `404` from this POST permits skipping native review.
- **Verify Copilot reviewed this commit.** The review runs in the background: keep doing other required work while you wait. Poll in the background for up to **30 minutes per review**, including each refresh. Require a `copilot-pull-request-reviewer[bot]` review with `commit_id` equal to the expected SHA in `GET /repos/{owner}/{repo}/pulls/{n}/reviews` **and** Copilot absent from `GET /repos/{owner}/{repo}/pulls/{n}/requested_reviewers`. An empty thread list does not prove the review ran.
- **Check unresolved discussions.** Use GitHub's GraphQL API (`gh api graphql`) to query the PR's `reviewThreads`. Read every thread where `isResolved` is `false`.
- **Fix findings in at most two passes per PR.** In pass 1, fix valid `critical`/`high` findings within the assigned scope; quick `medium` fixes are optional. In pass 2, fix only valid `critical`/`high` findings from the refreshed review. Any `critical`/`high` finding outside scope or remaining after pass 2, including new findings, prevents merge. Never defer or resolve those threads.
- **After each fix push:** Post the fix SHA, reply to and resolve fixed or deferred non-blocking threads, linking each deferral's issue. Complete any required local review and required CI for the new head before refreshing native review. Local resets never replenish the two native fix passes per PR. Recheck threads even after pass 2.

## Merge and outcome

Run `gh pr merge --squash --match-head-commit <verified_head_sha>` only with separate merge authority, `headRefOid == expected_local_head`, a local round posted on that head, or on its latest ancestor with a verified, posted round when every change since qualifies for the bookkeeping skip, the required CI gate green on that exact PR head, native review satisfied or explicitly unavailable, all applicable completion checks passed, zero unaddressed `critical`/`high` findings (custom and native) and zero unresolved threads.

Report the actual outcome. A completed review or confirmed merge is not blocked. If merge authority is absent, leave the PR open for human action. Only when required work is incomplete and cannot proceed (for example, a timeout or unexpected head), stop and report **Blocked: <reason>** on the PR first if one exists. Do not merge. For `action_required`, request approval immediately with the workflow run URL.
