# Edge discovery and Ubuntu SSH: partial verification

**2026-12-18 | GitHub Copilot Desktop on Windows**

One native `general-purpose` task subagent discovered Edge and completed a read-only Ubuntu check in a single synchronous invocation. This verifies that the same subagent could perform both actions, **not** that it could control a browser and test a live backend. No separate Copilot CLI session or second agent was involved.

## Observed results and repeat procedure

1. In one synchronous task, discover the `browser-use` tools. The probe found `list_browser`, `list_tabs`, `manage_tab`, `manage_user_tab` and `run_javascript`. Call only `list_browser` to check availability. It reported Edge online.
2. In that same task, use noninteractive `ssh.exe` with existing host trust and authentication to read the Ubuntu OS name. Require `SSH_OK Ubuntu` and exit code `0`. Both were observed. No secrets or credentials were collected or recorded.
3. Stop before browser interaction unless a fresh disposable Edge profile can be created and independently verified for this run. The available tools offered neither operation. The probe did not launch Edge, touch a user profile, access user tabs or pages, or verify a marker or page control.

No suitable custom test subagent was registered, so its capabilities remain unverified. The probe used no repository code, application credentials, database or product resources. It exercised neither Archon-Lite nor a browser test harness.

## Proposed end-to-end acceptance criteria (not tested)

- Keep the only Git worktree on Windows. Send Ubuntu a patch against a pinned baseline, including intended new files. Apply it in a disposable directory, not an Ubuntu Git worktree. Reject a baseline mismatch or incomplete transfer.
- Require the intended custom subagent to use a new, verified disposable Edge profile per run, never the everyday profile. If isolation cannot be verified, stop. Load a run-specific marker in the test UI, exercise a control and confirm the corresponding change on the same Ubuntu backend.
- Run two isolated app and PostgreSQL instances concurrently with synthetic data. Verify independent readiness and no cross-run state. Force one run to fail; confirm its processes, ports, data, temporary files and browser profile are cleaned up, the other run continues, and a fresh run succeeds.

Profile isolation, patch fidelity, live UI-to-backend interaction and concurrent startup and cleanup remain unproven. This evidence grants no permission to use production data or resources.
