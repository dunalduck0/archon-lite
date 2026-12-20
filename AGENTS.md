# Repository map

Archon-Lite is a self-hosted coding agent that a small team shares through one browser interface, Sessions, on an Ubuntu 26 server.

## Documents

<!-- Keep these paths as they are. The agents read and write these exact files. -->

- [Design](docs/design-docs/design.md): what the product must do and why, its components, contracts and flows. Written by `talk-feature`.
- [UI design](docs/design-docs/ui.md): the Sessions pages, theme, artifact browsing and rendering safety, with reference screenshots. Part of the design.
- [Plan](docs/exec-plans/active/plan.md): the order of work and its progress. Written by `plan-feature`.
- [UI plan](docs/exec-plans/active/plan-ui.md): browser assignments and their progress.
- [Verification](docs/verification.md): commands, isolation and evidence for implementation checks.
- [Edge and SSH probe](docs/design-docs/edge-ssh-probe.md): what the two-host experiment demonstrated and what it did not.
- [PR workflow](docs/pr-workflow.md): how reviews and PRs work.
- [Repository setup](README.md): the PostgreSQL image mirror used in CI.
- [Workspace preparation](docker/workspace/preparation.md): operator procedure for sealed npm inputs.

## Layout

<!-- The repository's folders and what each one holds. Only `code-feature` maintains this section: it updates it to match the folders before publishing each milestone. No other agent edits it. -->

## Environments

| Environment | What it is | What you can do with it |
|---|---|---|
| Windows machine | Runs the GitHub Copilot app, where the user drives agents that write Archon-Lite's code. Archon-Lite is not deployed or run here. | Edit code, run agents, commit, push and open PRs. Run one non-interactive command at a time on the Ubuntu server with `ssh homeserver-dev '<command>'`, which uses key-only sign-in and never prompts. A bare `ssh homeserver-dev` with no command is not a valid check. Open Sessions in Edge once it is deployed. |
| GitHub Actions | Runs `npm run gate` on pushes and PRs on `ubuntu-latest` with Node 24 and Docker, including PostgreSQL integration tests. See the UI plan for planned browser coverage. It does not deploy Archon-Lite. | See whether a commit passes the required gate before merge. |
| Ubuntu server | The only Ubuntu 26 server, on the home network. Archon-Lite is deployed and runs here with PostgreSQL and rootless Docker dev containers, serving Sessions over HTTPS. | Deploy and run Archon-Lite, and check it end to end with commands over `ssh homeserver-dev` and in Edge from the Windows machine. |
