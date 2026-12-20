# PR workflow

This is the repository's own workflow for the Archon-Lite experiment. **There are no pull requests.** It replaces every PR step in the agents and skills under `.github/` (opening or reusing draft PRs, posting reviews on PRs, marking Ready, native Copilot review and merging). Skip those steps; a missing PR is never a blocker.

## Branch and commits

- All work happens on the branch `arena/c1-opus`.
- No pull requests, no draft PRs and no merges, into any branch.
- Agents (`talk-feature`, `plan-feature`, `code-feature`) commit locally on `arena/c1-opus`. They do not push.
- The main session squashes each version's local commits into one commit and pushes it to `arena/c1-opus`. It squashes only commits that have not been pushed yet, so a push never rewrites published history.

## Checks

- **Windows:** before the push, the main session runs the Windows checks listed under Environments in [AGENTS.md](../AGENTS.md#environments).
- **Ubuntu:** before the push, the main session deploys the version's final local commit with `npm run deploy` and runs the Ubuntu checks listed under Environments in [AGENTS.md](../AGENTS.md#environments): from Windows, `npm run remote -- db status`, `npm run remote -- db test` (`npm run test:pg` on the host against `c1_test`), `npm run test:remote` and `node scripts/smoke-ubuntu.ts --deployed` (the live smoke on the host over SSH).
- **Linux:** GitHub Actions CI ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)) runs on that push and is the Linux check: `npm test`, then `npm run test:pg` against the job's PostgreSQL service container. A version is done only when CI is green on its pushed commit. If CI fails, fix it in a new commit on the same branch and push again.

## Reviews

The independent local reviews (`review-design-docs`, `review-code-security`, `review-code-quality`) and `simplify-code` are optional and **skipped by default** to save time. When the main session does run one, it runs locally and read-only, and its findings go back to the author to fix. Nothing is posted to GitHub.

## Live proof

Live GitHub writes and operator-only steps (for example registering a GitHub sign-in app, issuing HTTPS certificates or anything that needs sudo on the server) use test stand-ins. Each one is recorded as outstanding live proof in [`docs/versions/report.md`](versions/report.md).
