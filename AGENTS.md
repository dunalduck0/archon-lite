# Repository map

Archon-Lite is a self-hosted coding agent that a small team shares through one browser interface, Sessions, on an Ubuntu 26 server.

## Documents

<!-- Keep these paths as they are. The agents read and write these exact files. -->

- [Design](docs/design-docs/design.md): what the product must do and why, its components, contracts and flows. Written by `talk-feature`.
- [UI design](docs/design-docs/ui.md): the Sessions pages, theme, artifact browsing and rendering safety, with reference screenshots. Part of the design.
- [Edge and SSH probe](docs/design-docs/edge-ssh-probe.md): how to run release tests against the live system, with a disposable Edge profile on Windows and SSH to Ubuntu. SSH forwarding is now disabled, so reach test servers over the LAN as Environments describes, not through an SSH tunnel.
- [Plan](docs/exec-plans/active/plan.md): the order of work and its progress. Written by `plan-feature`.
- [PR workflow](docs/pr-workflow.md): how reviews and PRs work.
- [README](README.md): repository overview and the PostgreSQL image mirror used by CI.
- [Workspace preparation](docker/workspace/preparation.md): how operators approve, prepare and verify reusable npm inputs.

## Layout

<!-- The repository's folders and what each one holds. Only `code-feature` maintains this section: it updates it to match the folders before publishing each milestone. No other agent edits it. -->

## Environments

| Environment | What it is | What you can do with it |
|---|---|---|
| Windows machine | Runs the GitHub Copilot app, where the user drives agents that write Archon-Lite's code. Archon-Lite is not deployed or run here. | Edit code, run agents, commit, push and open PRs. Run one non-interactive command at a time on the Ubuntu server with `ssh homeserver-dev '<command>'`, which uses key-only sign-in and never prompts. A bare `ssh homeserver-dev` with no command is not a valid check. Open Sessions in Edge once it is deployed. Browser tests use Edge with a new disposable profile, never the everyday one. |
| GitHub Actions | Runs `npm run gate` on every push and PR on `ubuntu-latest` with Node 24 and Docker, including PostgreSQL integration tests. Scripted browser checks are planned. It does not run Archon-Lite as a service. | See whether a commit passes the required gate before merge. |
| Ubuntu server | The only Ubuntu 26 server, `homeserver-dev`, on the home network. It runs rootless Docker 29, and the agent's account has no sudo. PostgreSQL currently runs as containers (for example a pgvector image), with no host install; the plan's native PostgreSQL step (M-25) must confirm its provisioning against this before it proceeds. SSH has `DisableForwarding yes`, so there are no tunnels: test servers bind to `192.168.1.55:<port>` with self-signed TLS, and Edge on Windows reaches them over the LAN. Archon-Lite is deployed and runs here with PostgreSQL and rootless Docker dev containers, serving Sessions over HTTPS. | Deploy and run Archon-Lite, and check it end to end with commands over `ssh homeserver-dev` and in Edge from the Windows machine. |
