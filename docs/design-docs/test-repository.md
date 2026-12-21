# c1's test-data repository

`dunalduck0/archon-lite-arena-c1` (public, owned by Alice, @dunalduck0) is the repository c1's live proofs and Flow 4 use. It replaces the shared `dunalduck0/archon-lite-arena`, where c1 adds nothing new. `ARENA_REPOSITORY` in `scripts/ubuntu.ts` names it, and `test/live/device.ts` uses the same constant.

## What it holds

- **Seed** (`scripts/test-repo-seed/`, pushed to `main` once): a CommonJS Node 24 project with no dependencies.
  - `npm test` runs `node --test`.
  - `src/text.js` (`slugify`, `wordCount`) and `test/text.test.js` are the code the scenarios extend.
  - It also has a `README.md` and a `.gitignore`.
- **CI** (`.github/workflows/ci.yml`): the job `test` runs `npm test` on every pull request and on pushes to `main`.
  - It has read-only permissions, and a newer push cancels an older run for the same ref.
  - `test` is `main`'s required status check (target §3: validation for each head).
- **Reviewer** (`.github/workflows/review.yml`): the operator plays the human reviewer. The github-actions bot submits the review, and its approval counts toward the required review (target scenario 8):
  ```
  gh workflow run review -R dunalduck0/archon-lite-arena-c1 -f pr=<n> -f event=APPROVE|REQUEST_CHANGES|COMMENT -f body="..."
  ```
  It accepts only a numeric `pr` and the three events.
- **Ruleset `main protection`** on the default branch, which nobody can bypass:
  - a pull request with 1 approving review, with stale reviews dismissed on push;
  - the `test` check passing on a branch that is up to date with `main` (strict), so a new commit on `main` forces an update before merge (target scenario 9);
  - no force push and no deletion.
- **Settings:** merge, squash and rebase are all allowed, as is updating a branch from the PR. Auto-merge is off, because Archon merges by head SHA itself. Head branches are kept after a merge. The Actions token is read-only by default, and Actions may approve pull requests.
- **Copilot code review** (the account's own setting) may add a `COMMENTED` review to new PRs. It neither approves nor blocks.

## Recreate from scratch

As the operator on Windows (`gh` logged in as @dunalduck0, used only for this setup and the reviewer, never as a product credential):

```
node scripts/setup-test-repo.ts
```

The script is idempotent:
1. It creates the repository if it is missing.
2. It pushes the seed as `main` only while `main` does not exist.
3. It checks that the two workflows on `main` still match the seed.
4. It reapplies the settings, the Actions permissions and the ruleset.
5. It verifies `main`'s effective rules.

Later changes to `main` go through a PR like any other. Rerunning the script is the check.

## Evidence (setup on this branch)

- The first run seeded `main` and printed `setup: OK`. A second run printed `main exists; not reseeded` … `setup: OK`.
- PR #1 (smoke check, closed unmerged):
  - `test` passed.
  - The bot's `REQUEST_CHANGES` gave `CHANGES_REQUESTED`/`BLOCKED`, and its `APPROVE` gave `APPROVED`/`CLEAN`.
  - A new push dismissed the approval (`DISMISSED`, `REVIEW_REQUIRED`/`BLOCKED`).
  - A direct `git push origin HEAD:main` was refused: `push declined due to repository rule violations`.
- PR #2 made the seed CommonJS, because Flow 4's prompt asks for `module.exports`.
  - `test` passed and the bot approved it (`CLEAN`).
  - It was merged with `gh pr merge 2 --squash --match-head-commit 619c3d1…`.
