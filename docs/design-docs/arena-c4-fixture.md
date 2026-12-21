# Arena c4 delivery fixture

Approved design for `dunalduck0/archon-lite-arena-c4` (GitHub repository ID `1506026676`). The initial public `main` was seeded and read back at [`38d4c97df35bd996443d9369d926a9763d4e63a0`](https://github.com/dunalduck0/archon-lite-arena-c4/tree/38d4c97df35bd996443d9369d926a9763d4e63a0). See the [cutover progress log](../exec-plans/active/arena-c4-fixture.md#progress-log) for evidence beyond seed publication. This recipe belongs on the product branch `arena/c4-sol`; it does not change the [v0.34 product design](design.md), the [product PR rules](../pr-workflow.md), or either immutable v1.0 target.

The fixture supports the [v1.0 delivery lifecycle and exact-head merge](../target/design-v1.0.md#pull-request-lifecycle), [the v1.0 scenarios](../target/design-v1.0.md#6-user-scenarios) and, later, inputs for the [Sessions PR list](../target/ui-v1.0.md#pr-drop-down). It does not by itself prove product delivery, restart recovery, UI behavior, or Copilot access.

## Seed: exactly five files

Use UTF-8, LF and regular non-executable files (`100644`). Everything committed or supplied in PRs, reviews and CI logs must be synthetic. No review workflow, lockfile, dependencies, secrets, private config/data, or additional tracked files.

| Path | Contents |
|---|---|
| `.github/workflows/ci.yml` | The single workflow below. |
| `README.md` | Title `Archon-Lite c4 delivery fixture`; describe the synthetic-only fixture, Node.js 24 and dependency-free `npm run build` / `npm test`, and the scenario branch and punctuation-repair procedure below. |
| `package.json` | The exact JSON shape and key order below. |
| `src/greet.mjs` | Named export `greet(name)`. Return the literal prefix `Hello, `, then `name`, then `!`. No side effects or other exports. |
| `test/greet.test.mjs` | One `node:test` case, `greets the synthetic fixture subject`, using `node:assert/strict` to check that `greet('Arena')` equals the literal `Hello, Arena!`. Import `greet` from `../src/greet.mjs`. |

```json
{"name":"archon-lite-arena-c4","version":"0.0.0","private":true,"scripts":{"build":"node --check src/greet.mjs","test":"node --test test/greet.test.mjs"}}
```

### CI workflow body

Before upload, independently verify both proposed action pins against the official releases: `actions/checkout` v4.2.2 at `11bd71901bbe5b1630ceea73d27597364c9af683` and `actions/setup-node` v4.4.0 at `49933ea5288caeca8642d1e84afbd3f7d6820020`. Stop on mismatch. Use a single check with no paths filter, conditional skip, cache, install, or deployment. Push-only deliberately avoids a duplicate PR job or a result on GitHub's synthetic test-merge commit.

```yaml
name: Arena c4 CI

on:
  push:
    branches:
      - main
      - 'fixture/**'

permissions:
  contents: read

jobs:
  node:
    name: arena-c4-node
    runs-on: ubuntu-24.04
    timeout-minutes: 5
    steps:
      - name: Check out the pushed commit
        uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2
        with:
          ref: ${{ github.sha }}
          persist-credentials: false
      - name: Set up Node
        uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0
        with:
          node-version: '24.24.0'
      - name: Verify the tested commit, build and test
        run: |
          set -euo pipefail
          test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
          npm run build
          npm test
```

Hosted CI does not establish rootless execution. Local build/test qualification belongs in the existing fixed, non-root, network-isolated Ubuntu container with its existing image, input, resource and cleanup gates; no host fallback. The [historical fixed source contract](../../tests/c4-worktree-validation-source.ts) still names a different remote, SHA, tree and package, so it will refuse this seed as-is. After publication, a separate reviewed change can repin the source contract to the exact new seed SHA, five-file tree and package shape without changing the rootless workload/runtime semantics. If `main` advances, do not move the pin to follow it or weaken the current exact-ref gate; block that historical check until the source/ref contract is separately reviewed. No repin or implementation change is part of this recipe.

## Product cutover

For new OAuth deployments, this decision supersedes the shared OAuth client and delivery fixture bindings in the released design. Both admitted authors retain their own numeric GitHub actor IDs, but their delivery operations target only the exact owner/name and numeric repository ID above. Requests and observations bound to the old repository do not become authorized for the new one. Historical provisions, recovery profiles, release evidence, and denial fixtures remain unchanged.

Hosted OAuth startup requires an explicit, validated `C4_OAUTH_CLIENT_ID` for device flow, with no built-in shared client ID, secret, or fallback. Controlled runs provide a synthetic client ID. The new live client uses a fresh, separate private database provision; do not copy grants or reuse browser profiles from the old app. After the fixture, policy, and Bob's reviewer access are verified, coordinate one joint readiness request for one fresh sign-in per author. Do not start either device flow before the coordinator confirms readiness.

## Recreate from the empty repository

These are future operator commands, not commands run for this document. Use Bash, Git and `gh`, in a new scratch directory outside the product worktree. The URL and ID below are fixed; never redirect to another repo. Stop if the repository is not empty at first bootstrap, if either identity differs, or if any required setting cannot be read back. Do not reset a populated repo to repeat bootstrap.

1. **Verify the target and Alice's authority.** Use only separately authorized Alice (`dunalduck0`) credentials for bootstrap. Do not use her old quota-exhausted OAuth app or assume the pending client ID is usable. Check `full_name`, `id`, `private`, `default_branch`, and Alice's `admin` permission. Confirm the remote shows no heads or tags. Do not create another repository.

   ```sh
   R=dunalduck0/archon-lite-arena-c4
   URL=https://github.com/dunalduck0/archon-lite-arena-c4.git
   gh api user --jq .login
   gh api "repos/$R" --jq '{full_name,id,private,default_branch,permissions}'
   git ls-remote --heads --tags "$URL"
   ```

2. **Publish the reviewed seed once, before enabling protection.** Use the exact five-file manifest above and no untracked inputs in the checkout. Verify the initial commit has only those five `100644` blobs, that the package is exact, and that `git remote -v` shows only the intended URL. Record the full seed SHA and tree before pushing. If the push outcome is uncertain, read the remote ref before doing anything else; do not blindly push again.

   ```sh
   git init -b main
   git remote add origin "$URL"
   git add -- .github/workflows/ci.yml README.md package.json src/greet.mjs test/greet.test.mjs
   git diff --cached --check
   git diff --cached --name-status
   git commit -m "Seed synthetic arena c4 delivery fixture"
   SEED=$(git rev-parse HEAD)
   git ls-tree -r "$SEED"
   git show "$SEED:package.json"
   git remote -v
   git push origin HEAD:refs/heads/main
   git ls-remote --exit-code origin refs/heads/main
   ```

3. **Observe CI and configure the repository.** Require the remote `main` SHA to equal `SEED`. From the seed checks, verify one `arena-c4-node` result with `head_sha == SEED`, `status == completed`, `conclusion == success`, and the GitHub Actions publisher. Record its numeric `app.id`; it is not the OAuth client ID or either action commit pin. Use it in step 4. Use only merge commits so later readback can verify the exact second parent. Keep auto-merge and automatic head deletion off during the scenarios.

   ```sh
   gh api "repos/$R/commits/$SEED/check-runs" --paginate \
     --jq '.check_runs[] | {name,head_sha,status,conclusion,app}'
   gh api --method PATCH "repos/$R" --input repo-settings.json
   gh api "repos/$R" --jq \
     '{id,default_branch,allow_merge_commit,allow_squash_merge,allow_rebase_merge,allow_auto_merge,delete_branch_on_merge}'
   ```

   `repo-settings.json` (operator scratch only, not a seed file):

   ```json
   {
     "default_branch": "main",
     "allow_merge_commit": true,
     "allow_squash_merge": false,
     "allow_rebase_merge": false,
     "allow_auto_merge": false,
     "delete_branch_on_merge": false
   }
   ```

4. **Protect only `main` with classic branch protection.** Require PRs, a strict required CI check (branch must be up to date), one approval, dismissal of stale approvals, an approval by someone other than the latest pusher, and resolved conversations. Enforce for admins, with no PR bypass actors; disallow force pushes and deletion. Alice retains administrative ability to change repository settings but must not change protection to get a scenario through. `restrictions: null` does not bypass the PR gate; it avoids an additional push allowlist. No ruleset fallback without a new decision.

   ```sh
   gh api --method PUT "repos/$R/branches/main/protection" --input protection.json
   gh api "repos/$R/branches/main/protection"
   ```

   `protection.json` (operator scratch only; replace `<observed_app_id>` with the verified JSON **number** before use):

   ```json
   {
     "required_status_checks": {
       "strict": true,
       "contexts": [],
       "checks": [{"context": "arena-c4-node", "app_id": <observed_app_id>}]
     },
     "enforce_admins": true,
     "required_pull_request_reviews": {
       "dismiss_stale_reviews": true,
       "require_code_owner_reviews": false,
       "required_approving_review_count": 1,
       "require_last_push_approval": true
     },
     "restrictions": null,
     "allow_force_pushes": false,
     "allow_deletions": false,
     "required_conversation_resolution": true
   }
   ```

   Read back every setting, including the check source and absence of bypass actors. An unsupported or unverified control blocks qualification; do not send `app_id: -1`, accept any publisher, or turn off admin enforcement.

5. **Invite Bob only after protection is confirmed.** Alice uses the collaborator endpoint for `dunalduck2`. On a personal repository the collaborator role is write, not owner/admin; the request expresses that intent and the readback decides. Bob accepts the invitation as himself in GitHub, or by accepting the exact repository invitation with his own authorized credentials. A pending invite is not write access. Verify Bob's effective write access before treating him as an eligible author and reviewer.

   ```sh
   # Alice
   gh api --method PUT "repos/$R/collaborators/dunalduck2" -f permission=push
   # Bob, with a separate authenticated identity, if accepting via REST:
   gh api user --jq .login
   gh api user/repository_invitations --paginate \
     --jq ".[] | select(.repository.full_name == \"$R\" and .repository.id == 1506026676) | .id"
   gh api --method PATCH "user/repository_invitations/$INVITATION_ID"
   # Alice, after acceptance:
   gh api "repos/$R/collaborators/dunalduck2/permission" --jq '{permission,role_name,user:.user.login}'
   ```

   Set `INVITATION_ID` only from a unique exact match. For bootstrap, Alice needs repository administration for configuration/invitations, contents write and workflow-file write to push the seed (for example, a compatible owner fine-grained credential or classic public-repo authorization plus workflow scope). Authors need their own credentials with contents write for branch push and merge, pull-request write for PRs and reviews, and reads for repository, PR and check evidence. A public read, app sign-in, or Copilot grant is not proof of write authority; verify that the chosen credential type works for a collaborator in this personally owned repo. No shared or fallback credential. Alice reviews Bob; Bob reviews Alice. Only the other actor's review counts in the recipe.

6. **Keep the joint sign-in separate.** Bob's invitation acceptance is one human dependency. A later joint Alice/Bob product sign-in is another: get separate authorization, have both disposable pinned Edge profiles ready, notify the coordinator once, and wait for confirmation before either starts. Neither step authorizes the other. Repository provisioning does not enable product dispatch, new app consent, or any product write.

## Scenario matrix and exact-head evidence

For later authorized fixture exercises use `fixture/alice-<case>` and `fixture/bob-<case>`, branch from the recorded current `main`, and keep only synthetic changes to the greeting module on scenario branches. The protected CI/test inputs must match the reviewed versions. Open same-repo PRs to `main`. Serialize merges so one scenario does not invalidate another's base. Clean up only the scenario refs by exact name after evidence is captured and cleanup is authorized; never rewrite `main`.

| v1.0 scenario | Fixture recipe and expected evidence |
|---|---|
| Alice and Bob share Sessions; handoff does not change authorship | Alice and Bob use their own branches and credentials on the same repo, cross-review only, and record the PR actor and head. A later authorized product test supplies the Sessions handoff, restart and original-author proof; repository access does not prove these. |
| Bob rebuilds after losing a dev container | Retain the synthetic edit and use the fixed offline rootless check in a new container after separate pin qualification. Missing runtime or cleanup proof blocks; hosted CI is not a substitute. |
| Alice's PR fails CI and a reviewer requests changes | As a deliberate operator injection, push a branch-only greeting punctuation mismatch without changing CI or tests. Observe the failed check on that SHA. Bob requests changes: “Restore the exclamation mark to match the greeting contract.” Repair in the same PR, validate the fixed commands, push and resolve any blocking thread. Require a green result and a new Bob approval for the repaired head. Reverse reviewer roles for Bob's PR. Keep the fourth-repair blocker as a separate controlled case; do not burn live attempts to simulate it. |
| Head changes after green CI and approval | On green approved A, the **author** pushes distinct B before merge. Observe stale dismissal and required review on B; A's CI/approval do not count for B. A stale SHA-conditioned merge must not merge B. Independently validate B and get a fresh cross-review before any newly authorized merge. |
| A write succeeded but the reply was lost, or the outcome cannot be proved | Start in a controlled stand-in: record one PR-open or merge effect, then drop the reply before local settlement. Recover by bounded, exact readback. For open, match repo ID, base/head refs, head SHA, original actor and run association; for merge, match the exact PR and tested head and verify the resulting merge commit. Settle only a unique confirmed effect. Zero, conflicting, multiple or incomplete matches block; no blind replay. A control case with no effect must not create one during recovery. No live fault injection is part of this recipe. |
| Session PR status and link | Use synthetic PR coordinates and recorded colors/status inputs for later controlled UI checks. GitHub check evidence identifies a commit and publisher; it does not authorize disclosure or prove PR association, live updates or rendering. |

For a future authorized merge, independently compare the exact tested commit to the current PR head, require the successful `arena-c4-node` check from the pinned App on that SHA, and check current eligible reviews, conversation resolution and branch rules. Do not substitute “most recent green,” a PR number, or a ruleset readback for head proof. `PR` is the recorded positive PR number; `TESTED_HEAD` is the full independently proven SHA.

```sh
gh api "repos/$R/pulls/$PR" --jq '{number,state,user,head,base,merged,merge_commit_sha}'
gh api "repos/$R/commits/$TESTED_HEAD/check-runs" --paginate \
  --jq '.check_runs[] | {name,head_sha,status,conclusion,app}'
gh api "repos/$R/pulls/$PR/reviews" --paginate \
  --jq '.[] | {state,commit_id,user:.user.login}'
gh api --method PUT "repos/$R/pulls/$PR/merge" -f merge_method=merge -f sha="$TESTED_HEAD"
```

On a lost merge response, use `GET /repos/{owner}/{repo}/pulls/{number}` first, then `GET /repos/{owner}/{repo}/commits/{merge_commit_sha}` for a confirmed merged PR. Require `.merged == true` and a merge commit whose second parent is `TESTED_HEAD`. On lost PR-open response, query `GET /repos/{owner}/{repo}/pulls?state=all&head=dunalduck0%3A<fixture-branch>&base=main` with the branch value URL-encoded (both authors' same-repo branches are owned by `dunalduck0`). Correlate using the recorded intent, not just the branch filter. An unconfirmed result is a blocker, not permission to retry. Action provenance, effective rules, checks, reviews, invitations and exact-head behavior remain to be verified after separate authorization.
