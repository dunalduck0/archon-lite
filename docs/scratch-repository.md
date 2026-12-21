# c5 scratch GitHub repository

The owned, public Alice fixture is [dunalduck0/archon-lite-arena-c5](https://github.com/dunalduck0/archon-lite-arena-c5). Bob's separate fixture remains [dunalduck2/archon-lite-arena-bob](https://github.com/dunalduck2/archon-lite-arena-bob). The prior shared `dunalduck0/archon-lite-arena` is only a historical read target for Alice PRs #3 and #5; do not add new branches, commits, comments, reviews or PRs there.

## Recreate Alice's fixture

The repository must already exist and be public; this script never creates repositories. It initializes an empty repository once, copies the templates from `scripts/scratch-repo/`, and then applies main protection. It refuses to overwrite an existing nonempty main; `--protection` is safe to rerun.

```sh
npm run setup:scratch -- --repo dunalduck0/archon-lite-arena-c5 --protection
npm --prefix scripts/scratch-repo test
```

The script requires `gh` authenticated as a repository administrator. It never prints tokens. To use a different fixture, set `C5_ALICE_REPOSITORY` in future live runners and pass `--repo` to setup. Bob's default is `dunalduck2/archon-lite-arena-bob`; `C5_BOB_REPOSITORY` can override it.

| Fixture surface | Contract | Target scenarios |
|---|---|---|
| `main`, `package.json`, `src/health.cjs`, `test/seed.test.cjs` | Node 24+, `npm test` runs `node --test`; seed verifies actual health behavior and passes offline | S7 retained worktree/container; S8 local verification before push |
| `.github/workflows/ci.yml` | Job and required check name `test`, on PRs, pushes to main and manual dispatch; no contestant-specific branch assumptions | S8 failing CI, repair, exact-head revalidation; S9 changed-head mismatch |
| `.github/workflows/review.yml` | Operator-only `workflow_dispatch`, inputs `pr`, `event` and `body`; posts as `github-actions[bot]` | S8 requested changes, reply-only answers, review approval and merge |
| Main branch protection | One approval, stale reviews dismissed, strict up-to-date branch, required `test`, no force pushes/deletions, admin enforcement | S8 waiting and merge gates; S9 never merge an unverified head |
| `c5/` disposable branches and PRs | Agent worktree push is restricted to `c5/`; PRs target `main`; no shared repository writes | S8/S9 original author, exact SHA, no duplicate writes |

The reviewer workflow is operator-side evidence, not product impersonation. Dispatch it only for a disposable PR:

```sh
gh workflow run review -R dunalduck0/archon-lite-arena-c5 -f pr=1 -f event=REQUEST_CHANGES -f body='Please address the failing check.'
gh workflow run review -R dunalduck0/archon-lite-arena-c5 -f pr=1 -f event=APPROVE -f body='The exact head passed.'
```

For two-account scenarios against Alice's owned fixture, Bob is invited with `push` permission and accepts using his own stored grant (never Alice's token):

```sh
node scripts/live-gaps.js <owned-deployment-id> collaborator
```

This operator helper uses `PUT /repos/dunalduck0/archon-lite-arena-c5/collaborators/dunalduck2` as Alice, then `GET /user/repository_invitations` and `PATCH /user/repository_invitations/{id}` as Bob. It verifies access if the invitation was already accepted. This does not make Bob an owner or a reviewer eligible under Alice's configured policy.

Future live configuration uses Alice's owned repository and an isolated `scratch-sources/alice-c5` checkout; Bob's checkout remains separate. The current `:4501` process is not redeployed by setup. `GITHUB_CLIENT_ID` remains configurable; when the coordinator supplies the contestant-specific OAuth app, Alice and Bob must each perform one fresh sign-in for that app.
