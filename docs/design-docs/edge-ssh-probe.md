# Ubuntu SSH and local Edge control in one Copilot task

**2026-12-18 | GitHub Copilot Desktop on Windows**

**Verified:** in one invocation, a custom subagent read a fresh, nonsecret value (a nonce) from Ubuntu over SSH and used Playwright to confirm that value in a disposable Edge profile on Windows. Copilot Browser MCP provided discovery only. The click changed a local page, not an Ubuntu backend.

## Run 1: discovery and SSH only

No custom test subagent was registered. One native `general-purpose` task subagent performed both checks synchronously, without a separate Copilot CLI session. It discovered five `browser-use` tools (`list_browser`, `list_tabs`, `manage_tab`, `manage_user_tab`, `run_javascript`) and called only `list_browser`. Edge was online. A noninteractive, read-only `ssh.exe` check returned `SSH_OK Ubuntu` with exit code `0`.

The available browser tools could neither create nor verify a fresh temporary profile. This run stopped without launching Edge or accessing any page.

## Run 2: paired check and repeat procedure

1. Register the temporary, session-only `edge-ssh-probe` custom subagent and confirm it appears in Copilot Desktop's native roster. Invoke it once for the remaining checks.
2. Run the local Node/Playwright harness. The probe also called `list_browser` for discovery, but that is not a prerequisite for Playwright control. Use strict host verification and noninteractive, read-only SSH. Require `SSH_OK Ubuntu`, a fresh nonsecret nonce and exit code `0`. All three were observed.
3. Serve a test page on Windows loopback. Launch headless Microsoft Edge with a new, empty disposable user-data directory. Never use the everyday profile; stop if the disposable profile cannot be verified. Edge 159 displayed `Ready` with the SSH nonce.
4. Use Playwright, not Browser MCP, to click `Confirm`. Require visible `Confirmed` with the identical nonce. This passed and Node exited `0`.
5. Close Edge, stop the local server and remove the temporary profile, test script and session-only extension. All were cleaned up.

SSH used existing trust and authentication. No secrets or credentials were collected or recorded, no personal tabs were accessed and nothing was installed. Neither run exercised Archon-Lite, its browser fixture or PostgreSQL. The scripted click does not demonstrate adaptive exploration.

## Follow-up: rendered content comparison

With Edge 159.0.4402.55, separate disposable profiles rendered the same synthetic page and nonce at 960 × 600 pixels (device pixel ratio 1). Comparing page content at matching states gave:

| State | Differing pixels | PNG comparison |
|---|---:|---|
| Ready | 0 of 576,000 | Byte-identical |
| Confirmed | 0 of 576,000 | Byte-identical |

Each result compares two captures of the same state, not `Ready` against `Confirmed`. It covers only this page content under these conditions, not browser chrome, other pages or general rendering equivalence.

## Proposed end-to-end acceptance criteria (not tested)

- Keep the only Git worktree on Windows. Send Ubuntu a patch against a pinned baseline, including intended new files. Apply it in a disposable directory, not an Ubuntu Git worktree. Reject a baseline mismatch or incomplete transfer.
- Use a new disposable Edge profile to operate the actual Ubuntu-hosted test app. Correlate a run-specific UI action with an independently observed change on that backend. A local marker alone does not qualify.
- Run two isolated app and PostgreSQL instances concurrently with synthetic data. Verify independent readiness and no cross-run state. Force one run to fail; confirm its processes, ports, data, temporary files and browser profile are cleaned up, the other run continues, and a fresh run succeeds.

Patch fidelity, live UI-to-backend interaction and concurrent app/database isolation and cleanup remain unproven. This evidence grants no permission to use production data or resources.
