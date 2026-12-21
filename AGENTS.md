# Repository map

Archon-Lite: a self-hosted coding-agent harness. Engineers sign in with GitHub and work in shared Sessions in Edge, and the agent designs, implements and tests changes, then follows each pull request through merge.

## Documents

- [Design](docs/design-docs/design.md): what the product must do and why, its components, contracts and flows. Written by `talk-feature`.
- [Plan](docs/exec-plans/active/plan.md): the roadmap of releases, the current release's milestones and progress. Written by `plan-feature`.
- [PR workflow](docs/pr-workflow.md): how reviews and PRs work.
- [v1.0 target](docs/target/README.md): the read-only v1.0 design and UI design the working design grows toward. Don't edit it.

## Layout

<!-- The repository's folders and what each one holds. Only `code-feature` maintains this section: it updates it to match the folders before publishing each milestone. No other agent edits it. -->

## Environments

- **CI:** GitHub Actions workflow `CI`, job `Linux tests` (`.github/workflows/ci.yml`): Ubuntu, Node.js 24. It runs `npm ci` and `npm test --if-present` when `package.json` exists, and passes with nothing to test otherwise.
- **Server:** one Ubuntu 26 server with HTTPS and PostgreSQL, used from Edge over LAN or Tailscale. GitHub and Copilot are external services.

<!-- Add the developer machine and what each environment must show. -->
