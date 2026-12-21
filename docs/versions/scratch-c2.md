# c2 scratch repository

`dunalduck0/archon-lite-arena-c2` is contestant c2's public test-data repository. It replaces new writes to the shared `dunalduck0/archon-lite-arena`. Do not add, delete, or change files in that shared repository. Do not use `meiyang_microsoft/archon-lite-arena-bob`.

Alice (`dunalduck0`, id `51274745`) owns it. Bob (`dunalduck2`, id `371530974`) is the required reviewer. His own scratch remains `dunalduck2/archon-lite-arena-bob`.

Recorded setup, 2026-12-21:

- Tree `547c6ea3460d9b241994b14dfcd7e1ae19220c71` on `main`.
- Required check `test` passed on that push: workflow run `50874004267`.
- Ruleset `c2-main`, id `30148282`, active on `refs/heads/main` only. No bypass actors.
- Collaborator invite `352996927` was accepted by the user. Bob has write. Read permission cannot approve. A later invite is accepted with Bob's stored grant: `PATCH /user/repository_invitations/{id}`. Do not ask the user when that grant is accepted.

Historical probe commits and pull-request numbers stay where they were recorded. Do not rewrite Alice `fd15aeb796cd86d3d15f318c400e66f5e8c3f569`, Bob `18e519341cb1112a6d04952fffea2eff8637cf3d`, or treat shared-repository pull requests `#8` and `#2` as objects in this repository.

## Recreate

Run these as `dunalduck0`. Do not loop. Stop on HTTP 403 `API rate limit exceeded` until `X-RateLimit-Reset`. A 401 is a sign-in problem, not a retry.

1. Create a public empty repository `dunalduck0/archon-lite-arena-c2`.
2. Push the seed tree to `main` before enabling the ruleset. The first push must be allowed, or the required check cannot be installed.
3. Invite `dunalduck2` with write (`push`). Accept that invite with Bob's stored grant when GitHub accepts it. Ask the user only if that grant is missing or GitHub returns 401.
4. If no active ruleset named `c2-main` exists, create exactly one with the payload below. A second copy is a mistake, not a repair.
5. Confirm the `test` workflow has run on `main` once. Do not open a pull request merely to prove the workflow.

The committed `seed/ruleset.json` on `main` omits `require_last_push_approval`. GitHub rejected that payload with HTTP 422. The accepted payload is:

```json
{
  "name": "c2-main",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["refs/heads/main"], "exclude": [] } },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    {
      "type": "pull_request",
      "parameters": {
        "required_approving_review_count": 1,
        "dismiss_stale_reviews_on_push": true,
        "require_code_owner_review": true,
        "require_last_push_approval": false,
        "required_review_thread_resolution": true
      }
    },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": true,
        "required_status_checks": [{ "context": "test" }]
      }
    }
  ]
}
```

Apply it with `gh api --method POST repos/dunalduck0/archon-lite-arena-c2/rulesets --input seed/ruleset.json` only after that field is present and no ruleset of this name exists.

## Scenario coverage

| Part | Design scenario |
|---|---|
| `.github/workflows/test.yml` job `test` | Required check. Passes unless `c2-fail-check` exists. A new head needs a new run. It does not assert a branch name. |
| `c2-fail-check`, added only on a later probe branch | CI failure and the bounded repair. Do not add it on `main`. |
| `.github/CODEOWNERS` | `* @dunalduck2`. Alice cannot satisfy that review herself. |
| Ruleset `c2-main` | No deletion, no force-push, one review, code-owner review, stale dismissal, resolved threads, strict required check `test`. Merge only when those rules permit the tested head. |
| `seed/c2-seed.txt` | Known checkout body `archon-lite c2 seed` plus one LF. |

This repository has no secret, client ID, or grant.

## Product binding

Current Alice scratch writes use `dunalduck0/archon-lite-arena-c2`. That is the product scratch, the push and repair targets, the store push and parented-push gates, and the live push, read, checkout, and parented-push scripts. Bob's author-bound denial remains `dunalduck2/archon-lite-arena-bob`. A new write to `dunalduck0/archon-lite-arena` is denied before HTTP or git.

Completed probe, pull, merge, and failed-check objects stay recorded on the shared repository. Their functions may authorize only that frozen repository for those recorded operations. They must not be run live again, and that exception is not a new-write grant. This repository has no probe head and no pull-request number. Do not invent either.

New checks, reviews, and later live proofs also use this repository. Do not add them to the shared repository.

The device-flow client ID stays configurable through `C2_GITHUB_CLIENT_ID`. An empty value keeps the shared app `Ov23lir7EqEd0valI9UY`. Switching waits for the contestant's own client ID, then one batched Alice and Bob sign-in. Do not issue a device code before that ID arrives and the user is present.
