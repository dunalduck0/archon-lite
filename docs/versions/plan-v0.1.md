# Sessions v0.1

**Goal:** Deliver both [design flows](../../design-docs/design.md#end-to-end-flows) as one durable local conversation, including recovery.

## Execution policy

One implementation turn after explicit approval. Keep the queue, browser and live adapter together: a saved mock reply alone cannot demonstrate continuity. No deployment or GitHub writes. New paths and npm scripts below are planned. Run from an isolated worktree root; Node 24 is the baseline, available Windows Node 26 supplemental only.

## Test approach

Offline import lint and Model boundary checks; deterministic integration through real Web, Sessions and SQLite, substituting only the Copilot SDK client via explicit test selection. Windows Playwright drives headless Edge twice: deterministic recovery, then one separate live demonstration owned by the local account holder using existing authentication and nonsecret synthetic text only.

## Roadmap

```mermaid
flowchart TD
  subgraph Local["Local Sessions"]
    M-01["M-01 Durable task and follow-up"]
  end
```

## Milestones

### M-01 — Durable task and follow-up

**Depends on:** None.

**Owns:** `src/web/`, `src/sessions/`, `src/store/`, `src/model/`, `test/` including fixtures and launchers, `package.json`, `package-lock.json`, `README.md`.

**Work:**

1. First resolve unverified prerequisites on Windows Node 24: prove SQLite reopen, Playwright disposable Edge control and pinned SDK support for tool exclusion, permission denial and complete context or explicit overflow. Inspect SDK guarantees and exercise denial before authenticated generation. Block live use if safety cannot be established; report access failures. Reuse these probes in the checks below.
2. Wire Web → Sessions → Store and Sessions → Model per C-01–C-04. Commit request identity, prompt and queued run before acknowledgment. Drive the global oldest-first worker independently of browser lifetime; persist running before generation and guard atomic terminal writes. Build context from successful session turns at execution. Implement both linked flows including polling, restart and deliberate retry.
3. Document `npm ci` and `npm start` (SDK default). Both Edge scripts launch the app with unique temporary data, require exclusive `http://127.0.0.1:4201` and wait for their own Sessions page. Refuse occupied ports or unverified profiles. Always close owned processes and delete temporary profiles and data; force a failed run then rerun to prove cleanup. Keep only sanitized stage and outcome.

**Done when:**

- Both flows, A-01/A-02: Windows Node 24 `npm ci` then `npm test`; existing Ubuntu Node 24 CI `npm ci` then `npm test --if-present`. Reject forbidden imports, tools, permissions, foreign hosts, cross-origin writes, blanks, missing sessions and ID conflicts. Identical retries share one run; concurrent sessions never overlap. Disk failure gives no false acknowledgment; late results cannot replace terminal states. SDK denial setup failure, unavailable access and oversized context yield safe actionable errors, never fallback or truncated history.
- New task and return / Follow-up and recovery, A-02: Windows Node 24 `npm run edge` shows recent links, activity, status and literal text; close mid-task and reopen to saved output. Restart with running and queued work: interrupted once without replay, queue drains with correct context, fresh submission succeeds.
- Both flows’ text path, A-01: same Windows setup `npm run live` shows a real reply and a follow-up recalling a synthetic detail absent from the second prompt. Missing access or unsafe configuration fails the check, not a simulated pass.

## Progress log

- 2026-12-20 — Initial plan, not implemented. Verified by repository inspection: README and tree show no app or harness; CI already gates npm commands on packaging. [Edge evidence](../../design-docs/edge-ssh-probe.md) covers synthetic rendering only.
- 2026-12-20 M-01 STARTED — arena/c2-astra
- DECISION: Store history in the user's home directory; use a fresh empty-mode SDK session per turn with the full successful history. Reject serialized input above 16 KiB to bound context without dropping turns.
- DECISION: Verify the actual Edge profile via edge://version before navigation. After a transient launch check failure, wait for the generated directory to appear before comparing real paths. Forced cleanup and both reruns passed.
- 2026-12-20 M-01 local evidence — baseline b7860bf01dcdb013ff3ee3d7ff8e7ee08058c7af; Windows Node 24.24.0 npm ci, npm test (9 passed), npm run edge, npm run live passed; both launchers rejected occupied port and exited 1 on forced failure. Windows Node 26.13.0 npm test --if-present passed. C-01–C-04, A-01/A-02.
- M-01 DONE under arena policy: same sources copied to Ubuntu 26.04 Node 24.24; npm ci and npm test --if-present passed 9/9. Hosted CI and independent review not claimed.
