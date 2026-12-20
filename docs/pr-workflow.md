# PR workflow

This is the repository's own workflow for the Archon-Lite experiment. **There are no pull requests in this repository.** It replaces every PR step in the agents and skills under `.github/` (opening or reusing draft PRs, posting reviews on PRs, marking Ready, native Copilot review and merging). Skip those steps; a missing PR is never a blocker.

## Branch and commits

- All work happens on the branch `arena/c1-opus`.
- No pull requests, no draft PRs and no merges, into any branch.
- Agents (`talk-feature`, `plan-feature`, `code-feature`) commit locally on `arena/c1-opus`. They do not push.
- The main session squashes each version's local commits into one commit and pushes it to `arena/c1-opus`. It squashes only commits that have not been pushed yet, so a push never rewrites published history.

## Checks

- **Windows:** before the push, the main session runs the Windows checks listed under Environments in [AGENTS.md](../AGENTS.md#environments).
- **Ubuntu:** before the push, the main session deploys the version's final local commit with `npm run deploy` and runs the Ubuntu checks listed under Environments in [AGENTS.md](../AGENTS.md#environments): from Windows, `npm run remote -- db status`, `npm run remote -- db test` (`npm run test:pg` on the host against `c1_test`) and `npm run test:remote` (with the cookie saved by `npm run remote -- signin`, a real device-flow sign-in started only when the user is ready).
- **Linux:** GitHub Actions CI ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)) runs on that push and is the Linux check: `npm test`, then `npm run test:pg` against the job's PostgreSQL service container. A version is done only when CI is green on its pushed commit. If CI fails, fix it in a new commit on the same branch and push again.

## Reviews

The independent local reviews (`review-design-docs`, `review-code-security`, `review-code-quality`) and `simplify-code` are optional and **skipped by default** to save time. When the main session does run one, it runs locally and read-only, and its findings go back to the author to fix. Nothing is posted to GitHub.

## Live proof

From round 2, every requirement needs live proof with real implementations; the blanket permission for stand-ins is withdrawn. Fakes stay inside offline tests only. A new stand-in needs the coordinator's approval, and is recorded as outstanding live proof in [`docs/versions/report.md`](versions/report.md).

- **Sign-in:** the real GitHub OAuth app (device flow, client ID `Ov23lir7EqEd0valI9UY`, no secret). Each live sign-in needs the real person to enter a code, so agents announce readiness and start a device flow only after the user is confirmed ready.
- **Live repositories:** Alice (@dunalduck0) works in `dunalduck0/archon-lite-arena` and Bob (@dunalduck2) in `dunalduck2/archon-lite-arena-bob`. Pull requests are allowed there, and nowhere else, on this contestant's `c1/...` branches only. Never change those repositories' settings, rules or workflows. The operator plays the human reviewer with `gh workflow run review -R dunalduck0/archon-lite-arena -f pr=<n> -f event=APPROVE|REQUEST_CHANGES|COMMENT -f body="..."`.
