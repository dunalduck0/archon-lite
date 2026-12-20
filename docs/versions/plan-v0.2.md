# Archon-Lite v0.2

**Goal:** Preserve Windows Sessions and prove [Windows Edge to Ubuntu](../../design-docs/design.md#3-windows-edge-to-ubuntu-nonce-recovery-and-cleanup) against the same service, including independent disk evidence, restart and cleanup.

## Execution policy

Use the [mapped environments](../../../AGENTS.md#environments) on `arena/c5-mai`. Windows is the sole authoring worktree; the parent owns commits, push and CI reporting. No PR, app GitHub writes, sudo, forwarding, Docker, PostgreSQL or identity work. Run commands from an isolated Windows worktree root unless noted. Implementation requires separate approval.

**Verified:** [Report](../../versions/report.md) records Windows Edge, real Windows SDK, isolated Node 24 tests and remote CI; [probe](../../design-docs/edge-ssh-probe.md) establishes SSH separately. Parent confirms the LAN address and existing `~/arena/c5/`. Inspection: Web already serves `/health` but refuses LAN; BrowserUI calls `crypto.randomUUID()` directly. Neither Ubuntu script exists. **Unverified:** current transfer/install, owned process control, two-sided readiness, LAN browser submission, remote persistence/cleanup and Ubuntu SDK runtime/auth. Prove these in M-02, not from Windows or CI results.

## Test approach

Keep offline Node listener and dependency checks, real HTTP/disk integration and Windows Playwright regression. Use the external Copilot SDK client stand-in for controlled failures and explicit Fixture for repeatable Edge checks. Exercise real SSH, scp, Ubuntu Node and LAN HTTP for deployment, correlation and teardown. The implementing agent owns one separate live Ubuntu SDK attempt. No GitHub calls or stand-in needed for these flows.

## Roadmap

Keep the LAN exception and its deployment proof together: the same temporary host, fixed port and ownership checks are needed to verify browser compatibility, restart and cleanup. Separate deliveries would duplicate setup or expose a listener without proving its use.

```mermaid
flowchart TD
  subgraph Local["v0.1 · Windows Sessions"]
    M01["M-01 · Run, stop and reopen"]
  end
  subgraph LAN["v0.2 · Ubuntu hosting"]
    M02["M-02 · Submit from Edge and recover on Ubuntu"]
  end
  M01 --> M02
```

## Milestones

### M-01 · Run, stop and reopen (complete)

**Depends on:** None.

**Owns:** `package.json`, `package-lock.json`, `.gitignore`, `README.md` (local setup and mode diagnostics), `web/`, `src/web/`, `src/sessions/`, `src/store/`, `src/agent/` including `fixture/`, `test/` (checks and synthetic inputs).

**Work:** Delivered [original scope and checks](../../versions/plan-v0.1.md#milestones): C-01–C-07 Windows loopback Sessions with durable polling, cancellation and labeled execution.

**Done when:** Create, run and return / Stop and failures (A-01–A-05) passed Windows `npm test`, `npm run test:browser` and real `npm run smoke:sdk`: ordered recovery, no dispatch on failed writes, no late result after Stop and `sdk/completed`. See log for Linux evidence.

### M-02 · Submit from Edge and recover on Ubuntu

**Depends on:** M-01.

**Owns:** `src/web/index.js`, `src/web/server.js`, `web/app.js`, `package.json`, planned `scripts/` (deployment lifecycle), `test/` (listener regression, shared Edge helpers and planned Ubuntu driver), `README.md` (replace loopback-only guidance with both launch paths, LAN trust limits, mode diagnostics and teardown).

**Work:** Follow [contracts](../../design-docs/design.md#components-and-contracts) and [invariants](../../design-docs/design.md#architecture-invariants). Both Ubuntu scripts and their arguments below are planned.

1. First prove prerequisites with `npm ci` on Windows and the real deployment preflight below: strict noninteractive SSH/scp access, writable scoped staging, Ubuntu Node 24 and locked install, ability to identify owned listeners and a free endpoint. Start with the failing exact-address check and LAN submission; prove readiness, observation and cleanup on the first working launch. Attempt SDK independently on that deployment before relying on Fixture; unavailable auth is not a hosting failure.
2. Keep C-02 loopback defaults and aliases. Permit only the additional pair `192.168.1.55:4501`. Reject configured `PORT=0` (currently converted to numeric zero); keep ephemeral test setup outside public configuration. C-01 must generate UUIDs on plain HTTP using `crypto.getRandomValues` when `crypto.randomUUID` is absent; no weak randomness. Preserve C-03 request deduplication and polling (A-01, A-04, A-05).
3. C-08 → C-02: use `BatchMode=yes`, `StrictHostKeyChecking=yes` for both transports to `homeserver-dev` only. Transfer an allowlisted snapshot including new application and harness files, manifest and lock into unique temporary `c5-` staging under `~/arena/c5/`; exclude Git, data, credentials and installed dependencies. Verify completeness before Ubuntu `npm ci` in the transferred root. Start `node src/web/server.js` with explicit `HOST`, `PORT` and separate unique `c5-` `DATA_DIR` under that root's parent. Report ownership and state; tie listener to the launched PID, process start identity and deployment path, not just `/health` or a PID file. Revalidate before stop/restart or removal; fail closed on conflicts. Bound waits and arrange remote cleanup for abandoned test launches, including partial startup (A-04, A-06).
4. Reuse the local Playwright controls, bounded polling and disposable profile setup, not the local server launcher. C-08 observes C-04 read-only via separate SSH, never importing Store. Take the session ID from Edge's page URL and run ID from the task POST response; independently read `DATA_DIR/sessions/<id>.json` and Ubuntu's `/api/sessions/<id>` and compare locally. Never supply the expected nonce to the observer. Run the C-05 → C-06 smoke and C-05 → C-07 deterministic flow serially in separate sessions, restarting owned Web to switch mode. Restart again in fixture mode on unchanged disk for recovery (A-01–A-06).

**Done when:** Run from Windows as above; automate lifecycle checks through the same deployment entry point.

- **Create, run and return / Stop and failures** (A-01–A-05): `npm run typecheck`, `npm test`, `npm run test:browser` pass with M-01 recovery, failure and navigation behavior intact. Accept exact LAN configuration offline, reject wrong LAN port, wildcard, other addresses and out-of-range configuration. Keep `npm run smoke:sdk` Windows-local. Existing [CI](../../../.github/workflows/ci.yml) runs `npm ci` and `npm test --if-present` on Ubuntu Node 24, not live LAN checks.
- **Windows Edge to Ubuntu: nonce, recovery and cleanup** (A-04, A-06): `npm run deploy:ubuntu -- start` reports the owned service only after Ubuntu and Windows both see `{"ok":true}` at `http://192.168.1.55:4501/health`; `npm run deploy:ubuntu -- stop` targets only that deployment and verifies exit and listener release. `npm run test:ubuntu` exercises these operations, including a competing start against its own healthy listener and mismatched ownership: refuse nonzero without disturbing the first service or unrelated data. Incomplete transfer must never launch.
- **Same LAN flow plus Stop and failures** (A-01–A-06): `npm run test:ubuntu` separately attempts a harmless `AGENT_MODE=sdk` task with Ubuntu's available runtime/auth only. Record actual mode, state and safe reason; only `sdk/completed` with a result proves SDK. Report unavailability or execution failure and outstanding proof separately, without replay, host-login fallback, credential transfer or raw errors. In `AGENT_MODE=fixture`, fresh headless Windows Edge creates a session and submits a fresh `c5-<nonce>` via the form. Require a UUID request ID, labeled ordered progress/result, matching task and IDs on disk and backend, and Stop on a second active run. Reopen the same link after restart and refresh: one matching completed run, unchanged stopped run and ordered history in Edge and SSH observations.
- **LAN cleanup** (A-04, A-06): `npm run test:ubuntu -- --force-failure` fails nonzero after Edge submission with resources live. On normal completion, mismatch, timeout or forced failure, verify owned PID/listener gone, Edge closed, profile, staging, test disk and temporary metadata removed; preserve concurrent resources. Missing independent evidence or unverified cleanup fails the run. Retain only sanitized stage, IDs, mode, outcome and cleanup evidence.

## Progress log

- 2026-12-20 — Initial v0.1 plan. M-01 pending implementation and verification.
- 2026-12-20 M-01 STARTED — arena/c5-mai; baseline b7860bf01dcdb013ff3ee3d7ff8e7ee08058c7af; parent owns commits/push/PR (no PR), user authorized dependencies.
- 2026-12-20 M-01 PROGRESS — npm install/clean npm ci (0 vulnerabilities; npm warns koffi install script not covered); npm test (7/7), npm run typecheck, git diff --check, and npm run test:browser (real disposable Edge) pass. Real default npm start smoke through Edge: sdk/completed, progress “Copilot SDK is processing the task.” and “hello”, result “hello”; no fixture fallback in the final smoke. Prior fallback and execution-failure attempts were corrected (SDK empty mode needs baseDirectory; tool filters must use supported source patterns). Forced browser failure exited 1 and its finally block verified disposable resource deletion. Isolated Ubuntu 26.04/Node v24.11.1 copied checkout: npm ci and npm test (7/7) passed; no remote CI SHA/PR exists because parent owns Git publication and requested no commit/push/PR.
- BLOCKER: remote CI on an implementation SHA is unavailable to this agent; parent owns commit/push and explicitly requested no publication by this agent. Isolated Ubuntu Node 24 equivalent passed; no PR or local reviewer was requested in this arena.
- 2026-12-20 M-01 COMPLETE — prior CI blocker resolved: [report](../../versions/report.md) records GitHub Actions run `50605029984` successful on `bc561f7353f5cf3954678ba00cdd00e4169c2203`.
- 2026-12-20 PLAN UPDATED IN PLACE — M-02 planned from approved v0.2 design and environment map. Ubuntu hosting, SDK and cleanup evidence pending; designed, not enforced.
- 2026-12-20 M-02 STARTED — arena/c5-mai; baseline bc561f7353f5cf3954678ba00cdd00e4169c2203; parent owns commit/push (no PR). Windows npm ci, npm test (7/7), npm run typecheck, npm run test:browser and git diff --check passed on the baseline. Strict SSH to homeserver-dev: Ubuntu Node v24.24.0, npm 11.21.3, writable ~/arena/c5/, 4501 free; Windows OpenSSH 9.5 lacks DisableForwarding, so use supported ClearAllForwardings=yes (plus host config’s disabled forwarding).
- 2026-12-20 M-02 PROGRESS — exact LAN/UUID fallback red first (npm test failed at old loopback-only listener); green npm test (7/7), npm run typecheck, npm run test:browser (also forced absence of randomUUID), git diff --check. `npm run test:ubuntu` passed normal: Ubuntu Node 24 locked install and bundled Linux SDK runtime, Windows/Ubuntu health, Edge plain HTTP nonce `c5-7b1da687d2324a649f7bc6ff3371a4ad`, session `88865fb6-e5d8-40aa-8fea-5b22853c01d6`, run `7e7aeaee-cb47-486f-a928-4c05059426cd`, independent SSH disk/backend equality, ordered fixture events, Stop/late state, restart/history, fixture failure, competing start, mismatched stop and incomplete transfer. SDK attempt separately: mode sdk, state failed, `Copilot SDK unavailable: usable credentials were not found.`; no system `copilot` binary, but the locked npm Linux runtime exists and started; real `sdk/completed` remains unproven, no credential transfer/login fallback. Forced `npm run test:ubuntu -- --force-failure` exited 1 as expected after Edge submission; finally closed Edge and removed profile, process, listener and unique disk/staging; independent SSH afterward showed empty `~/arena/c5/` and no listener. Manual CLI `npm run deploy:ubuntu -- start`, `status`, `stop` passed (PID 178689, exit and listener false); scoped manual cleanup independently showed empty staging and no listener. Simplification: runtime unknown ID (GPT family, explicitly selected gpt-5.3-codex), two proven no-op reductions applied (redundant LAN guard and unused import); checks rerun afterward. No PR/review publication or local commit/push by this agent; parent owns publication.
- DECISION: Windows OpenSSH 9.5 does not recognize DisableForwarding; use ClearAllForwardings=yes plus strict BatchMode, StrictHostKeyChecking and no password prompts, with the host’s forwarding disabled.
- BLOCKER: implementation-SHA Linux CI and publication remain parent-owned; no commit/push by this agent and no M-02 CI SHA available here. Parent handles publication; no PR in this arena.
