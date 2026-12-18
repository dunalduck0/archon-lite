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
- **Round 2:** Review only Round 1 fixes and regressions. The session addresses `critical`/`high` regressions. Review never grants plan approval.

For implementation reviews, keep the PR in draft through both rounds. After each round post a structured `gh pr comment <number>` on that draft with models, verdicts, accepted fixes and deferrals (`Q1`/`S1`, then `Q2`/`S2`, never `#1`). Post each fix SHA and reverify.

## Ready and native review

Require both posted rounds, no review blockers, all applicable completion checks and the [required Linux CI gate](verification.md#repository-gate) green on the reviewed SHA. Honor an explicit human draft hold. Otherwise mark Ready without waiting for Agent merge or native review. Check `gh pr view <number> --json headRefOid,isDraft` against the expected local head. If still draft, run `gh pr ready <number>`. Verify `headRefOid == expected_local_head` and `isDraft == false` before proceeding.

- **Trigger:** Before polling or merging require remote `headRefOid == expected_local_head`. Wait ~30s after Ready and each native fix push. A queued/in-progress Copilot Actions run, Copilot in `requested_reviewers` or `409 Conflict` means pending, even if REST omits the run.
- **Confirm:** If no `copilot-pull-request-reviewer[bot]` review matches `headRefOid` and none is pending, run `gh api -X POST repos/{owner}/{repo}/pulls/{n}/copilot-code-review -H "X-GitHub-Api-Version: 2026-03-10"`. Skip only native review and only on `422`/`404` from `POST .../copilot-code-review`. Otherwise poll for up to **30 minutes per review**, including each refresh, until a matching bot review appears in `GET /repos/{owner}/{repo}/pulls/{n}/reviews` **and** Copilot is absent from `GET /repos/{owner}/{repo}/pulls/{n}/requested_reviewers`. Empty `reviewThreads` is insufficient.
- **Native fixes (two passes maximum per PR):** Inspect unresolved GraphQL `reviewThreads`. Within `Owns`, address valid `critical`/`high` findings in pass 1 (quick `medium` optional). Pass 2 is only for valid `critical`/`high` findings from refreshed review. Any `critical`/`high` finding outside scope or remaining after pass 2, including new findings, prevents merge. Never defer or resolve those threads.
- **Each pass:** Post the fix SHA, reply to and resolve fixed or deferred non-blocking threads. Repeat the grace period, trigger and polling. Require refreshed review and the Linux gate on the new expected head, then recheck threads, including after pass 2.

## Merge and outcome

Run `gh pr merge --squash --match-head-commit <verified_head_sha>` only with separate merge authority, `headRefOid == expected_local_head`, the [Linux gate](verification.md#repository-gate) green on that exact PR head, native review satisfied or explicitly unavailable, zero unaddressed `critical`/`high` findings (custom and native) and zero unresolved threads.

Report the actual outcome. A completed review or confirmed merge is not blocked. If merge authority is absent, leave the PR open for human action. Only when required work is incomplete and cannot proceed (for example, a timeout or unexpected head), stop and report **Blocked: <reason>** on the PR first if one exists. Do not merge. For `action_required`, request approval immediately with the workflow run URL.
