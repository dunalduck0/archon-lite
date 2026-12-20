# Archon-Lite v0.1

**Goal:** Complete both [design flows](../../design-docs/design.md#end-to-end-flows) in local Edge, including returning to durable history after restart.

## Execution policy

One integrated delivery on `arena/c5-mai` in the sole Windows worktree. No PR, Ubuntu deployment or live GitHub operations by the app. The parent owns package authorization and branch publication. All package commands and implementation paths below are planned; run commands from the worktree root.

**Verified by inspection:** no application, manifest, fixtures or tests yet. [CI](../../../.github/workflows/ci.yml) already runs `npm ci` and `npm test --if-present` on Ubuntu Node 24 once packaged. The [arena report](../../versions/report.md) records Windows Node 26 and the [probe](../../design-docs/edge-ssh-probe.md) shows disposable Edge control only. Package compatibility, SDK usability, durable recovery and the real browser path are **unverified**; prove them in M-01.

## Test approach

Use Node’s built-in runner for offline dependency restrictions and real HTTP, lifecycle and disk integration on Windows and Linux. Substitute only the external Copilot SDK client for controlled errors and races. Use the design’s Fixture explicitly in Windows Playwright integration; keep the UI, HTTP service and persistence real. No GitHub integration or credentials in tests. Report a separate local SDK smoke result, never infer it from Fixture.

## Roadmap

The first usable result needs both sides of Stop and reconnect. One milestone shares a single launch path and deterministic fixture rather than shipping an API without its browser proof.

```mermaid
flowchart TD
  subgraph Local["v0.1 · Windows Sessions"]
    M01["M-01 · Run, stop and reopen"]
  end
```

## Milestones

### M-01 · Run, stop and reopen

**Depends on:** None.

**Owns:** `package.json`, `package-lock.json`, `.gitignore`, `README.md` (local setup and mode diagnostics), `web/`, `src/web/`, `src/sessions/`, `src/store/`, `src/agent/` including `fixture/`, `test/` (checks and synthetic inputs).

**Work:**

1. Prove the unverified prerequisites first: with authorized manifest install and lock JavaScript ESM dependencies `express@5.1.0`, `@github/copilot-sdk@1.0.34` and dev `playwright@1.58.2`. Verify clean `npm ci`, disposable Edge launch and SDK runtime/auth availability without host-login fallback. Record only safe reasons for unavailable SDK features. Start with failing real-disk restart and browser round-trip checks below; use portable Node 24 APIs and scripts, keeping Edge outside Linux tests.
2. Connect [C-02 Web → C-03 Sessions → C-04 Store](../../design-docs/design.md#components-and-contracts) for session creation/list/load, task acceptance, committed polling and Stop. Make disk commit the visibility and acknowledgment boundary, including stopped state before cancellation. Preserve ordered history and visibly interrupt unfinished work on restart without replay (A-01, A-02). Launch on loopback only, default `4500`, configurable within `4500–4599`, with persistent `c5-` data outside source control (A-04).
3. Wire Sessions → C-05 AgentAdapter → C-06 CopilotSDK or C-07 Fixture. Prefer real response-only execution without repository actions. Persist mode and safe reason with the run; distinguish unavailable SDK from execution failure, never rerun a failed task as fixture. Support explicit test selection and deterministic progress long enough to exercise Stop. Ignore all post-Stop callbacks (A-02–A-04).
4. Connect C-01 BrowserUI → Web by HTTP only. Use ordinary `/sessions/<id>` links from `/`, render untrusted text inertly and poll committed history. Keep failures, mode, reason and applicable controls visible through navigation and reconnect (A-03, A-05).

**Done when:** Both [Create, run and return](../../design-docs/design.md#1-create-run-and-return) and [Stop and failures](../../design-docs/design.md#2-stop-and-failures) pass these checks:

- `npm test` on Windows; same suite via existing Ubuntu Node 24 CI when triggered. Real API and Store recover a single acknowledged task and ordered updates; interrupted writes expose no partial history, failed writes yield no acknowledgment or dispatch, active restart shows interruption without retry. Reject malformed IDs and blank tasks, return 404 for absent IDs and clear errors for inactive Stop. Deliver late SDK progress/result after committed Stop and verify unchanged history after reload. Exercise disclosed unavailable-SDK fallback and sanitized execution failure. Check exclusive SDK/fixture imports, no Archon/Azure dependencies and rejection of nonlocal or out-of-range listeners (A-01–A-04).
- `npm run test:browser` on Windows automatically starts the real fixture-mode server, waits for HTTP readiness and opens headless `msedge` with a fresh disposable user-data directory. Create a session, exercise Back and new-tab links, submit, observe labeled progress, close and reopen to see completion, then Stop another active task. Refresh and restart the server on the same data; reopen the URL with no duplicate submission or lost stopped state. Show a failed run with usable controls using the external SDK stand-in (A-01–A-05). Both suites isolate concurrent runs with unique `c5-` temporary resources and available in-range ports; on timeout or failure exit nonzero with sanitized diagnostics. Always close owned browsers, clients and servers and delete temporary data and profiles; verify cleanup on forced failure too.
- `npm start` on Windows, default mode: implementing agent opens `http://127.0.0.1:4500/` in disposable Edge and submits a harmless text prompt. Record actual SDK progress/result or safe failure/unavailability and explicit fallback reason, then close Edge, remove its profile and stop the service. Fixture success is not SDK proof (A-03, A-04).

## Progress log

- 2026-12-20 — Initial v0.1 plan. M-01 pending implementation and verification.
- 2026-12-20 M-01 STARTED — arena/c5-mai; baseline b7860bf01dcdb013ff3ee3d7ff8e7ee08058c7af; parent owns commits/push/PR (no PR), user authorized dependencies.
- 2026-12-20 M-01 PROGRESS — npm install/clean npm ci (0 vulnerabilities; npm warns koffi install script not covered); npm test (7/7), npm run typecheck, git diff --check, and npm run test:browser (real disposable Edge) pass. Real default npm start smoke through Edge: sdk/completed, progress “Copilot SDK is processing the task.” and “hello”, result “hello”; no fixture fallback in the final smoke. Prior fallback and execution-failure attempts were corrected (SDK empty mode needs baseDirectory; tool filters must use supported source patterns). Forced browser failure exited 1 and its finally block verified disposable resource deletion. Isolated Ubuntu 26.04/Node v24.11.1 copied checkout: npm ci and npm test (7/7) passed; no remote CI SHA/PR exists because parent owns Git publication and requested no commit/push/PR.
- BLOCKER: remote CI on an implementation SHA is unavailable to this agent; parent owns commit/push and explicitly requested no publication by this agent. Isolated Ubuntu Node 24 equivalent passed; no PR or local reviewer was requested in this arena.
