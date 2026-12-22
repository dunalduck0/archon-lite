# Isolated C3 acceptance repository

Use **`dunalduck0/archon-lite-arena-c3`** for all new C3 live test data. Older evidence references the shared arena historically; do not recreate those writes there. No dedicated OAuth client has been supplied yet. The current Alice and Bob grants can access this public C3 repository without another sign-in.

## Recreate the fixture

The owner creates an empty public repository with default branch `main`, and grants Bob (`dunalduck2`) write access. `test/e2e/setup-c3-test-repository.ts` uses the existing signed-in GitHub CLI, verifies Alice's identity and repository administration permission, and supplies the dependency-free seed plus trusted reviewer. It refuses a different identity, refuses to overwrite different existing managed files, bounds requests, and never prints credentials. Run from this Windows worktree:

```powershell
node test\e2e\setup-c3-test-repository.ts --dry-run
node test\e2e\setup-c3-test-repository.ts --preflight
node test\e2e\setup-c3-test-repository.ts --apply
# For an existing protected repository, independently review/merge the emitted
# operator setup PR; do not disable main protection to install fixture files.
node test\e2e\setup-c3-test-repository.ts --verify
```

No arguments means read-only preflight; `--dry-run` prints a deterministic
path/size/SHA-256 manifest without network or writes. `--apply` is the only
write mode. An empty repository gets a README bootstrap commit followed by
one atomic seed commit (GitHub's Git Database API needs that first commit);
an existing main
receives only missing managed files on a deterministic setup branch/PR.
Existing managed content must match exactly. Accepted `edge/` data is never
replaced. An interrupted application reuses its matching branch and open PR.
Existing strong protection is verified, never relaxed. `--verify` requires
all managed files, app-bound current CI, stale-review dismissal, conversation
resolution, linear history, administrator enforcement and squash-only merging.

This does not change the deployed application, database, OAuth configuration or service. The production grant has `read:user, repo`, not `workflow`; it cannot seed Actions workflows. Fixture setup deliberately uses the same owner's already-authorized CLI instead of asking for a production sign-in or silently changing identities. The earlier `--stored-grant` option is retired: setup never reads production credentials. If an operator intentionally changes a managed file, reconcile that change explicitly rather than bypassing the refusal.

| Fixture | Purpose |
|---|---|
| Node 24 `c3-node-tests` check, without dependency installation | S8: fail on the submitted test, repair the same PR, then obtain a green current head. Tasks can include a 60-second test to expose premature completion. |
| Required check pinned to the actual GitHub Actions app; strict current-base checks; enforced for administrators | S8/S9: a red, stale or untrusted check cannot be bypassed by the original author's merge credential. |
| One approval, stale approvals dismissed; unresolved conversations block merging | S8/S9: requested changes require a repair and a current review, not an unsafe merge. |
| Operator-controlled review workflow | S8/S8B: create change requests and approval from an identity different from Alice, without executing PR code or exposing a human token to Actions. |
| Trusted `workflow_run` reviewer | S8/S9: after actual current-head CI, request a nonblank `reviews/<PRnumber>.md`, then approve that exact corrected head. Repeat events do not duplicate reviews. |
| Squash-only merge, no force push/deletion of protected `main` | Match the product's SHA-pinned squash merge and preserve the protected baseline. |
| Bob write access | S1/S2: both users can work against the same isolated test repository. |

CI checks out the public task code and runs `node --test`. The legacy
`review.yml` workflow never checks out PR code: its repository-scoped token
posts the operator's explicit `REQUEST_CHANGES`, `APPROVE` or `COMMENT`.
The additive `automatic-review.yml` loads `.github/c3/reviewer.ts` only from
the trusted default branch. It reads PR/check/note metadata, never executes
PR content, and pins every review to the observed head after rechecking it.
Failed or foreign CI, moved heads, incomplete pagination and malformed data
cannot approve. Neither reviewer evaluates code quality; these are
deterministic acceptance fixtures, not a substitute for real code review.

`node test\e2e\verify-c3-test-repository.ts` runs the separate **operator-only**
proof: missing note → request changes → corrected head → approval → another
push invalidates that approval → new-head approval. It closes only its uniquely
named temporary PR and deletes only its scratch branch, including on failure.
It does not prove product authorship; that requires an agent-created PR in Edge.

## Exercise a PR

In Archon-Lite create a session whose **Repository** is `dunalduck0/archon-lite-arena-c3`. Each new task must use a unique `edge/<nonce>/` directory and branch. No service reconfiguration is needed: new authored runs clone the selected repository with that author's credential.

After the agent opens the PR, dispatch a review with the PR number and concrete repair feedback:

```powershell
gh workflow run review.yml --repo dunalduck0/archon-lite-arena-c3 -f pr=1 -f event=REQUEST_CHANGES -f "body=Add // adds two numbers as the first line of this task's sum.js."
gh workflow run review.yml --repo dunalduck0/archon-lite-arena-c3 -f pr=1 -f event=APPROVE -f "body=The requested change is present."
```

Replace `1` with the actual PR number. Request changes before approving; verify the new commit and green CI before approval. S8 succeeds only when the agent repairs **that same PR**, authored by the original user, and the product merges its approved current SHA. For S8B issue distinct change requests and observe the shared three-repair cap; the fourth failure must block. For S9 change the head or leave a required check/review unsatisfied and verify that no unsafe merge occurs. Fixture setup alone proves none of these journeys.

## Fresh S8 CI and inline-conversation proof

Future capture defaults resolve through `test/e2e/arena-c3-config.ts`.
`C3_CAPTURE_REPOSITORY=owner/name` consistently selects the session target,
REST/GraphQL reads and review operations; Bob defaults to that same repository.
`C3_CAPTURE_BOB_REPOSITORY` may explicitly choose another authorized isolated
target. URLs, paths, shell syntax and the retired shared arena/Bob repositories
are rejected before any remote work. These are capture settings, not a way to
change a production run's immutable repository.

After deploying a verified build, the existing Edge walkthrough can run only a
fresh S8 journey, without restarting the server or overwriting older captures:

```powershell
$env:C3_CAPTURE_FRESH_S8 = '1'
$env:C3_CAPTURE_REVISION = '<full SHA actually deployed>'
node test\e2e\live-scenario-screenshots.ts
```

The initial user task explicitly requires a deliberately wrong assertion in the
first published commit. The driver requires an actual failed Actions check on
that SHA before accepting a subsequent same-PR CI repair; proactive correction
that prevents the initial failure invalidates this proof. Both the assertion
test and the intentional 60-second test must remain.

The operator then uses the already-stored, identity-verified **Bob** test grant
to request a concrete inline change on Alice's PR. Alice's agent must push the
change, answer Bob in the conversation, and explicitly resolve addressed
threads. The operator reads thread state but never resolves a conversation,
pushes a repair, or merges for the agent. Only after the current head is green
and conversations are addressed does Bob genuinely approve that SHA.

Results and screenshots are written under
`docs/versions/evidence/e2e-m26/`. GitHub reads use a short cache and bounded
waits. An ordinary successful merge is not recorded as uncertain-response S9
evidence. This targeted proof supplements, rather than replaces, the independent
full user-scenario retest.

For the round-4 regression, use `C3_CAPTURE_ROUND4=1` instead of
`C3_CAPTURE_FRESH_S8`. It first checks the retained three-PR session's failing
CI badge and red dot, then opens exactly `sum.js` and `sum.test.js`, without
`banner.js`. Real CI must fail on the missing banner before the agent repairs
it, handles Bob's inline request, and merges the genuinely approved head.
The slow test remains unchanged. Evidence goes to `e2e-round4/`.

Separately, `C3_CAPTURE_ROUND4_BUDGET=1` requests three successive real review
repairs on one PR, checks each published head and attempt count, then posts a
fourth request and requires a budget-exhausted blocker without a fourth push.
Evidence goes to `e2e-round4-budget/`. Run these against the reported deployed
SHA and retain failures honestly; a selector failure is not a product pass.

`C3_CAPTURE_ROUND4_CI=1` creates three actual open PRs with a controlled
CI-only failure in the third, then intentionally blocks their run to leave
them unmodified. It requires all three pending badges to reach the browser,
then watches two passing badges, one failing badge and a red dot over the
same SSE page without reloading. Evidence goes to `e2e-round4-ci/`.

`C3_CAPTURE_ROUND5_SHELL=1` reproduces Bob's exact `printf | sha256sum`
request, checks its independently computed digest, then runs a compound
non-root/credential/socket/network isolation probe. Alice separately exercises
literal `node --test` argv. It uses no GitHub writes and records fresh Edge
screenshots/states in `e2e-round5-shell/`; set `C3_CAPTURE_REVISION` to the
full deployed SHA.

`C3_CAPTURE_TRUSTED_REVIEWER=1` runs a fresh agent-owned PR through the trusted
missing-note request and current-head approval to merge, with no operator
review or merge. It also checks Bob's shell pipeline after deployment.
Evidence goes to `e2e-final-delivery/`. This complements the operator setup
proof rather than presenting it as product authorship.

## Dedicated OAuth app migration

The client ID is public and remains `ARCHON_GITHUB_CLIENT_ID` in protected
operator configuration; no source-code default or client secret is needed.
Until a dedicated C3 app ID is supplied, keep the current working configuration
and grants. Creating the app/enabling device flow and completing Alice/Bob
sign-ins are human-only actions, collected into one final batch. Do not
silently revoke existing grants, rotate the cookie secret or erase browser
sessions. S4 is explicitly deferred and remains **UNTESTED**; migrating apps
is not permission to perform a grant-revocation experiment.
