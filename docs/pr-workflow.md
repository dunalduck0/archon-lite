# PR workflow

This repository uses an **arena commit-only workflow**: **no pull requests, no draft PRs, and no GitHub PR comments**. Do not run `gh pr create`, `gh pr ready`, `gh pr merge`, or post PR reviews to GitHub.

## Delivery and commits

**Written designs, plans, and implementations follow a commit-only process on the active feature branch.** Discussion and no-write responses require neither reviews nor commits.

Before committing code changes for an assigned milestone, complete all required local verification on the Windows developer machine:

1. Typecheck: `npm run typecheck`
2. Automated unit and integration tests (offline, using the deterministic adapter stand-in): `npm test`
3. End-to-end UI verification: Playwright headless Microsoft Edge (`msedge.exe` with a fresh disposable user-data directory) against the local server.

Once local verification passes, create a scoped commit on the feature branch with a clear message describing what changed.

For written designs (`docs/design-docs/design.md`, `AGENTS.md`, `docs/pr-workflow.md`) and plans (`docs/exec-plans/active/plan.md`), obtain user approval before committing.

## Optional local review and simplification

Independent local review agents and simplification passes are **optional** in this workflow:

| Author | Optional local reviewers | Security mode | Finding IDs |
|---|---|---|---|
| `talk-feature` (written design) | `review-design-docs`, `review-code-security` | Planning / Design | `D1`, `S1`, ... |
| `plan-feature` (written plan) | `review-design-docs`, `review-code-security` | Planning / Design | `D1`, `S1`, ... |
| `code-feature` (implementation) | `review-code-quality`, `review-code-security` | Code / Implementation | `Q1`, `S1`, ... |

- When invoked, reviewers are **read-only**: they report findings without editing files, changing Git state, spawning containers, or starting persistent daemons.
- `simplify-code` may optionally run before final verification and commit.
- If a local reviewer reports `critical` or `high` findings, resolve them and re-verify before committing.

## CI and outcome reporting

- GitHub Actions CI (`.github/workflows/ci.yml`) runs `npm ci && npm test` on `ubuntu-latest` (Node.js 24) offline on push. Keep tests deterministic and free of live Copilot or GitHub calls so CI remains green.
- Report the actual outcome of local verification and commits. If required verification fails or a required tool is unavailable, stop and report **Blocked: <reason>** rather than committing unverified work.
