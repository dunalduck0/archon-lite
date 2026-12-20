# Sessions v0.2

**Goal:** Prove both [design flows](../../design-docs/design.md#end-to-end-flows) over direct LAN HTTPS to Ubuntu with persistent PostgreSQL.

## Execution policy

One release after implementation approval: replacing synchronous storage changes acknowledgment, worker lifetime and restart proof together. Follow [Environments](../../../AGENTS.md#environments); no GitHub writes. Use Node 24 and `npm ci` at each isolated source root. Script changes below are planned. Windows hosts Edge, not a required second app deployment.

## Test approach

Keep import lint and Model checks offline in CI. Run real Store, HTTP and process integration on Ubuntu and drive remote Web from Windows Playwright. Only the explicitly selected SDK client fixture substitutes a service. Attempt real generation separately under the homeserver-dev account operator’s existing authorization.

## Roadmap

```mermaid
flowchart TD
  subgraph Release["Ubuntu release"]
    M-02["M-02 Durable Sessions over HTTPS"]
  end
```

## Milestones

### M-02 — Durable Sessions over HTTPS

**Depends on:** No open work; [M-01 delivered](../../versions/plan-v0.1.md#progress-log).

**Owns:** `src/store/`, `src/sessions/`, `src/web/`, `test/` including launchers and fixtures, `package.json`, `package-lock.json`, `README.md`, `AGENTS.md` Layout.

**Work:**

1. Stage matching worktree sources via trusted SSH in a unique `~/arena/c2/c2-…` directory on homeserver-dev. Verify rootless Docker memory enforcement (≤1 GB), PostgreSQL readiness and persisted marker after restart on loopback 4202, competing advisory lock refusal and release on disconnect. Use direct HTTPS only on 192.168.1.55:4201, with ephemeral access header and pinned test certificate. Check pinned SDK availability and denial before the live attempt; server authentication remains unverified until then.
2. C-03/A-02: replace SQLite without touching old history. Acquire the approved dedicated session lock before recovery; serialize transactions there, preserving request identity, ordered turns and guarded terminal updates. Expose only committed records. On ownership loss stop Web and claims, discard late results and require fresh startup.
3. C-01/C-02/A-02: await Store throughout startup, HTTP and shutdown. Preserve validation, polling and serial drain without losing submissions as the worker goes idle. Commit running before calling unchanged Model (C-04/A-01) with successful context at execution. Adapt SQLite checks and import fixtures for a Store-only driver.
4. Document persistent `npm start` setup and restart separately from disposable proofs. Reuse verified Edge profiles and pause/release fixture; keep remote worker control independent of the browser connection. Wait for owned Sessions readiness, reject occupied ports, and always remove only run-owned processes, profiles, containers and temporary data. Retain sanitized stage/outcome only.

**Done when:**

- Both flows, A-01: Ubuntu CI `npm test --if-present` rejects forbidden imports, tools and permissions; unsafe setup, unavailable access and serialized input over 16 KiB fail safely without truncation or fallback.
- Both flows, A-02: homeserver-dev `npm run test:postgres` rejects foreign hosts, cross-origin writes, blanks, missing sessions and ID conflicts. Race identical requests and sessions: one saved run per request, no overlap. Lose commit confirmation: no success acknowledgment, retry reconciles by ID. A separate process against the same database exits on ownership contention, not port collision, leaving active work untouched. Break the owner connection during generation: service stops, late completion cannot change recovered state.
- New task and return / Follow-up and recovery, A-02: Windows `npm run edge -- --force-failure` fails cleanly, then `npm run edge` must pass against Ubuntu. Confirm a unique submission in PostgreSQL, close the page mid-task and reconnect to recent links, status, activity and literal saved reply. Restart app and database with running and queued turns on the same data. Verify completed turns and retry IDs survive, interruption once without replay across another startup, oldest-first queue completion once and deliberate follow-up recalling only successful history.
- Both flows, A-01: homeserver-dev `npm run live` must attempt synthetic SDK reply and follow-up recall through the default app. Only missing operator authentication may remain outstanding: record the actionable failure, not a pass. No simulated substitute or claim of exactly-once SDK execution.

## Progress log

- 2026-12-20 — Initial plan, not implemented. Verified by repository inspection: README and tree show no app or harness; CI already gates npm commands on packaging. [Edge evidence](../../design-docs/edge-ssh-probe.md) covers synthetic rendering only.
- 2026-12-20 M-01 STARTED — arena/c2-astra
- DECISION: Store history in the user's home directory; use a fresh empty-mode SDK session per turn with the full successful history. Reject serialized input above 16 KiB to bound context without dropping turns.
- DECISION: Verify the actual Edge profile via edge://version before navigation. After a transient launch check failure, wait for the generated directory to appear before comparing real paths. Forced cleanup and both reruns passed.
- 2026-12-20 M-01 local evidence — baseline b7860bf01dcdb013ff3ee3d7ff8e7ee08058c7af; Windows Node 24.24.0 npm ci, npm test (9 passed), npm run edge, npm run live passed; both launchers rejected occupied port and exited 1 on forced failure. Windows Node 26.13.0 npm test --if-present passed. C-01–C-04, A-01/A-02.
- M-01 DONE under arena policy: same sources copied to Ubuntu 26.04 Node 24.24; npm ci and npm test --if-present passed 9/9. Hosted CI and independent review not claimed.
- 2026-12-20 — PLAN UPDATED IN PLACE. M-02 designed, not enforced. Verified in source: synchronous SQLite recovery on open, local-only browser launcher, reusable SDK denial and profile checks; CI already runs npm tests. Prior evidence does not prove remote recovery.
- 2026-12-20 M-02 STARTED — arena/c2-astra
- DECISION: Stage only src, test and package manifests in fresh c2-UUID directories; use pg 8.23.1 and a disposable rootless PostgreSQL 17 container. Baseline 0f9cd2ca70133efd8b06e30071f5d014e58a7fa2 Ubuntu Node 24 npm ci and npm test --if-present passed 9/9.
- RESOLVED: probe verified 512 MiB enforcement, persistent marker and advisory lock contention/release. SSH forwarding prohibited. Coordinator and proxy approved direct LAN HTTPS instead, no tunnels or policy changes. Proceed with M-02.
- M-02 DONE: Windows and Ubuntu 5 offline checks, 7 PostgreSQL checks, two recovery cycles, forced Edge failure and clean rerun, independent database nonce check and live server SDK recall passed. No remaining c2 containers or listeners.
