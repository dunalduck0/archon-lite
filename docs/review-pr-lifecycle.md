# Review and PR lifecycle

## Create the draft before PR review

**Implementation review:** After committing the assigned `code-feature` milestone or task, the implementing session pushes its feature branch and [automatically opens a draft PR](../AGENTS.md#review-pr--merge-policy) to `main` (`gh pr create --draft`, no Agent assessment block) or reuses the matching draft.

Before **Round 1**, the first parallel quality and security review of the full PR diff, run `gh pr view <number> --json state,baseRefName,headRefName,headRefOid,isDraft`. Verify an open draft from that branch to `main` at the expected SHA. If verification fails, stop and report why. Reviewing a local diff alone does not count toward either PR round.

**Plan-only review:** Run the two rounds below on the saved documents and return findings to the planning session. Do not create a PR or perform the PR delivery steps for that review.

The session or authorized automation can coordinate reviews, post results and handle delivery. The same gates apply to both. Neither PR creation nor automation grants merge authority.

## Independent review

`review-code-quality` and `review-code-security` are **read-only**. They report findings without editing files, changing Git or PR state, spawning Docker containers or starting persistent daemons. The session responsible for the work handles fixes and verification.

For both plans and implementations, run both reviewers **in parallel in each of two rounds**. If the runtime lets the session choose reviewer models, select from the models available at launch. Use different families for quality and security, also different from the working session's family where available. Use inherited models only when the runtime offers no choice of model. No third round or self-review. Escalate unavailable reviewers and unresolved `critical`/`high` findings.

- **Round 1:** Review the full PR diff or, for plans, all four core documents and linked plans for consistency, coverage and stale references. The session addresses `critical`/`high` findings; `medium`/`low` fixes are optional.
- **Round 2:** Review only Round 1 fixes and regressions. The session addresses `critical`/`high` regressions.

For implementation reviews, keep the PR in draft through both rounds. After each round post a structured `gh pr comment <number>` on that draft with models, verdicts, accepted fixes and deferrals (`Q1`/`S1`, then `Q2`/`S2`, never `#1`). Post each fix SHA and reverify.

## Ready and native review

After both rounds are posted, require no review blockers, all applicable completion checks and a green [Linux CI gate](verification.md#repository-gate) on the reviewed SHA. Unless the user explicitly asked to keep the PR in draft, mark it Ready without waiting for Agent merge or native review.

Check `gh pr view <number> --json headRefOid,isDraft` against the expected local head. If still draft, run `gh pr ready <number>`. Verify `headRefOid == expected_local_head` and `isDraft == false` before proceeding.

- **Check whether GitHub started Copilot review.** Wait about 30 seconds after marking Ready or pushing a native review fix. Verify the remote head still matches the expected SHA. A queued or running Copilot Actions job or Copilot in `requested_reviewers` means a review is pending. Do not request another one.
- **Request a missing review.** If no Copilot review covers the expected SHA and none is pending, run `gh api -X POST repos/{owner}/{repo}/pulls/{n}/copilot-code-review -H "X-GitHub-Api-Version: 2026-03-10"`. A `409 Conflict` means a review is pending. Only `422` or `404` from this POST permits skipping native review.
- **Verify Copilot reviewed this commit.** Poll for up to **30 minutes per review**, including each refresh. Require a `copilot-pull-request-reviewer[bot]` review with `commit_id` equal to the expected SHA in `GET /repos/{owner}/{repo}/pulls/{n}/reviews` **and** Copilot absent from `GET /repos/{owner}/{repo}/pulls/{n}/requested_reviewers`. An empty thread list does not prove the review ran.
- **Check unresolved discussions.** Use GitHub's GraphQL API (`gh api graphql`) to query the PR's `reviewThreads`. Read every thread where `isResolved` is `false`.
- **Fix findings in at most two passes per PR.** In pass 1, fix valid `critical`/`high` findings within the assigned scope; quick `medium` fixes are optional. In pass 2, fix only valid `critical`/`high` findings from the refreshed review. Any `critical`/`high` finding outside scope or remaining after pass 2, including new findings, prevents merge. Never defer or resolve those threads.
- **After each fix push:** Post the fix SHA, reply to and resolve fixed or deferred non-blocking threads. Repeat the review steps above for the new SHA and require the Linux gate on that SHA. Recheck threads even after pass 2.

## Merge and outcome

Run `gh pr merge --squash --match-head-commit <verified_head_sha>` only with separate merge authority, `headRefOid == expected_local_head`, the [Linux gate](verification.md#repository-gate) green on that exact PR head, native review satisfied or explicitly unavailable, zero unaddressed `critical`/`high` findings (custom and native) and zero unresolved threads.

Report the actual outcome. A completed review or confirmed merge is not blocked. If merge authority is absent, leave the PR open for human action. Only when required work is incomplete and cannot proceed (for example, a timeout or unexpected head), stop and report **Blocked: <reason>** on the PR first if one exists. Do not merge. For `action_required`, request approval immediately with the workflow run URL.
