# archon-lite-arena-c1

Test-data repository for the c1 contestant of the Archon-Lite arena. Archon-Lite's agent clones it, edits it and runs `npm test` in a dev container. From v0.7 it also pushes `archon/<short-id>` branches and opens, repairs and merges pull requests here as @dunalduck0 (Alice). Nothing here is production code.

- `npm test` runs `node --test` on Node 24, with no dependencies.
- `src/text.js` and `test/text.test.js` are small seed files the live scenarios extend.
- `ci.yml`'s job `test` runs on every pull request and on pushes to `main`. It is `main`'s required status check.
- `review.yml` lets the github-actions bot act as the human reviewer: `gh workflow run review -R dunalduck0/archon-lite-arena-c1 -f pr=<n> -f event=APPROVE|REQUEST_CHANGES|COMMENT -f body="..."`. Its approval counts toward the required review.
- The `main protection` ruleset on the default branch requires a pull request with 1 approving review and dismisses stale reviews on push. It requires `test` to pass on a branch that is up to date with `main`, and it blocks force pushes and deletion. Nobody can bypass it.

`scripts/setup-test-repo.ts` on the `arena/c1-opus` branch of `dunalduck0/archon-lite` creates and checks this setup. `docs/design-docs/test-repository.md` on that branch describes it.
