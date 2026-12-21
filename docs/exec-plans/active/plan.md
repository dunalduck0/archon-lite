# Archon-Lite v0.6 execution plan

**Goal:** Give each accepted prompt one durable, author-bound run. Queue it fairly, let the author Stop, Resume and answer questions, and keep work and history intact across disconnects and restarts. The [design](../../design-docs/design.md) owns the [contracts](../../design-docs/design.md#components-and-contracts), [Flows 1–10](../../design-docs/design.md#end-to-end-flows) and [invariants](../../design-docs/design.md#architecture-invariants).

## Done before v0.6

From the [version report](../../versions/report.md) and v0.5 execution evidence:

- v0.1 M-01–M-02: local streaming chat.
- v0.2 M-03–M-07: file checkpoints, conversation recall between turns and Ubuntu releases.
- v0.3 M-08–M-10: private PostgreSQL, import and outage catch-up.
- v0.4 M-11–M-13: owner-only HTTPS, sealed grants and per-user SDK clients.
- v0.5 M-14–M-17: repository worktrees, eight tools, disposable containers and real device sign-in. M-16 proved Windows Copilot dispatch. T-04 verified pre-003 backups; M-17 recorded deploy, 305 offline, 13 Edge and 30 Ubuntu database checks. Its final live result belongs to the v0.5 log, not this plan.

## Execution policy

- Explicit user approval before implementation. One local review unit per milestone; nested tasks land with it. Owning session handles Git. No push, PR or GitHub write. Serialize overlapping files in listed order, including each implementer's `AGENTS.md` Layout update and append-only results here. New files and command options below are planned.
- **Every milestone**, from an isolated [Windows worktree root](../../../AGENTS.md#environments): `npm ci`, `npx tsc --noEmit`, `npm test`, `npm run test:e2e`, `npm run remote -- db status` (if needed `npm run remote -- db up`), `node scripts/test-pg-ubuntu.ts`. Require all green. **Verified:** Ubuntu staging and deploy archive HEAD, not edits; use the owning session's committed candidate, record its SHA. The Ubuntu script runs `npm run test:pg` against `c1_test` and removes its candidate. Retain [CI](../../../.github/workflows/ci.yml): Node 24 job root `npm ci`, `npm test`, `npm run test:pg`; never claim an unobserved CI result.
- Ports 4100–4199 except 4190. `ssh -o BatchMode=yes homeserver-dev`, no forwarding or sudo. A-13: only `~/arena/c1/`, `c1-` names, bind 192.168.1.55 or 127.0.0.1, rootless Docker. Name `c1-pg`, `c1-pgdata` or exact owned `c1-dc-*` objects. Never touch non-c1 objects or prune; shared Node image inspect/run by pinned digest only. Serialize host proofs with no unrelated work running.
- **Live means real** for every requirement. Alice = @dunalduck0 (51274745), `dunalduck0/archon-lite-arena` read-only; local commits only. No Bob, push/PR, CI waits or host-login credentials. Use only Archon's GitHub device flow, shared app `Ov23lir7EqEd0valI9UY`. Reuse both stored grants. Never sign out or start another flow unless GitHub returns 401 on the stored token or a scenario explicitly requires fresh sign-in. Missing cookies alone do not qualify.
- **Every eligible sign-in:** tell the proxy “ready for Alice sign-in” with the reason and wait for confirmation before starting. Relay only the verification URL and user code immediately; wait up to 15 minutes for Alice. No unattended retries. Never force sign-in. For an authorized Ubuntu renewal use `npm run remote -- signin`; ordinary checks only load the operator-only Windows `data/remote-session`. No routine `--sign-out`.
- **Windows live** (PowerShell): set `$env:ARCHON_DATA_DIR` to the existing Windows live folder, `$cookie` to its operator-only cookie path, `ARCHON_STORE=file`, `ARCHON_HOST=127.0.0.1`, free `ARCHON_PORT`, `ARCHON_OWNER_GITHUB_ID=51274745`, `ARCHON_GITHUB_CLIENT_ID=Ov23lir7EqEd0valI9UY`; real default endpoints, no Docker or test overrides. `npm start`; take `$url` from startup, require `/healthz` 200. **Reuse** = `node test/live/device.ts --url $url --cookie-file $cookie --data-dir $env:ARCHON_DATA_DIR`. Planned modes extend that command, never default to new sign-in. Keep the grant, cookie, histories and worktrees; stop only the owned server.
- Use bounded harness waits (not run limits), headless Edge with a disposable profile per run, unique scratch and free ports. On any exit close streams, clients, pools, servers and browsers, remove owned temporary data and profiles, verify port release. Record only commands, counts, timings, safe codes and outcomes. No secrets, raw errors, conversation or tool content. Missing live evidence stays open, never a pass by simulation.

## Test approach

Offline units and structural fixtures cover policy, imports and exclusive ownership. Offline integrations exercise real components through file storage, local bare Git, HTTP, SSE and disposable Edge; stand-ins only for GitHub (C-11), the Copilot SDK client, time, Docker, external Git transport and remote SSH/systemd/browser failures. Bulk and race work uses the scripted SDK under the real adapter. Real PostgreSQL proves upgrades, contention and outages; Ubuntu proves Docker. Reuse Windows live probes and Alice's single deployed Flow 4 run for product proof, including negative paths; fakes stay in offline tests. Budget about eight real executions total for checks 5–8, not eight per check.

## Roadmap

2026-12-20 — PLAN UPDATED IN PLACE — [v0.6 decisions](../../versions/decisions.md#v06-design-run-lifecycle) and [outage amendment](../../versions/decisions.md#v06-planning-plan-feature). Designed, not enforced. Storage and execution limits can be proved independently. Stop precedes waits; recovery needs both. Replay consumes the complete set of transitions. Only the rollout touches the deployed schema.

```mermaid
flowchart TD
  subgraph Admission["Durable admission and execution"]
    M18["M-18 Fenced stores"]
    T05["T-05 Measured execution budget"]
    T06["T-06 Verify OAuth scope"]
    M19["M-19 Durable queue and retries"]
  end
  subgraph Control["Author controls"]
    T07["T-07 Cancel external work"]
    M20["M-20 Stop and Resume"]
    M21["M-21 Ask and answer"]
  end
  subgraph Continuity["Continuity"]
    M22["M-22 Recover executions"]
    M23["M-23 Replay or reload"]
  end
  subgraph Ubuntu["Ubuntu rollout"]
    T08["T-08 Protect migration 004"]
    T09["T-09 Remote lifecycle driver"]
    M24["M-24 Deploy and prove"]
  end
  M18 --> M19
  T05 --> M19
  T06 --> M19
  T05 --> T07
  M19 --> M20
  T07 --> M20
  M20 --> M21
  M21 --> M22
  M22 --> M23
  M18 --> T08
  M23 --> T09
  T08 --> M24
  T09 --> M24
```

## Milestones

### M-18 — Reopen durable runs and reject stale writers

**Depends on:** none. **Owns:** `src/store/` except migrations 001–003, `src/sessions/sessions.ts` record conversions, `test/pg/`, `test/support/{store-*,memory-store}.ts`, `test/offline/{store,persistence}.test.ts`.

**Work:** C-05/C-08/C-09. **Verified:** file replacement uses rename; Postgres checks migration checksums under an advisory lock and appends messages by count. Extend both without changing history. Write format 2, load format 1 with no runs, keep identity format separate. Add `src/store/migrations/004-runs.sql` exactly per C-08. Round-trip C-05's run fields, all six states, `eventSeq`, optional `runId`, `question` and `answer`; derive legacy `sessions.state` without inventing runs. Carry `save(session, fence?)` → `saved` or `fenced` through callers. Serialize file comparison and replacement; in Postgres first lock the fenced run with `SELECT epoch … FOR UPDATE` before any writes.

**Done when:** Flows 2, 3, 5, 8–10 (storage); A-05–A-11, A-14–A-18, A-22, A-25, A-30–A-31. Windows `npm test` and `node scripts/test-pg-ubuntu.ts`: real files and rows reopen identically; populated 003 upgrades once concurrently, 005 refused, legacy import and notices intact. Reject inconsistent bindings, duplicate session sequence or author/request across sessions, bad state and negative epoch. Two independent writers race: older epoch changes no run, session, sequence or message; current save succeeds. Failed saves stay atomic; unreadable files logged once and kept. Reset only test-role objects in `*_test`.

### M-19 — Accept once, queue fairly and survive a database outage

#### T-05 — Bound steps, not whole replies

**Depends on:** none. **Owns:** `src/main.ts`, `src/{agent,sessions,web}/`, `test/{support,offline,e2e}/`, `test/live/device.ts`.

**Work:** **Unverified:** first confirm Windows cookie reuse with **Reuse** plus `--signin-only`. Check installed SDK 1.0.34 for completion without an implicit deadline; prove it with a real Windows reply and exercise both former limits with controlled time. C-04 currently passes a limit to `sendAndWait` and arms its own timer; remove both cutoffs, `turnLimitMs` and repository override, preserving final text, failures and 90-second stall paused during tools. C-01 measures `os.availableParallelism()` and `/proc/meminfo` `MemAvailable` once (`os.freemem()` if absent). Pass `max(1, min(⌊cores/2⌋, ⌊available/1.5 GiB⌋))` slots and inputs to C-03/C-02, log C-01's exact line and render the home footer. Only `startServer({ capacity })` may inject test values.

**Done when:** Flows 1–2, 4.8 (measurement); A-01–A-03, A-05–A-08, A-21, A-29, A-34. Windows `npm test`, `npm run test:e2e` and **Reuse**: floor, minimum, memory and CPU boundaries agree with the startup line and page. Active replies pass former 10/60-minute boundaries; real SDK completion and custom tools work, idle hangs fail, clone and command limits remain five and ten minutes.

#### T-06 — Establish whether the shared app needs `read:org`

**Depends on:** none. **Owns:** `src/identity/`, `test/live/device.ts`, `test/support/{fake-github,sign-in}.ts`, `test/offline/identity.test.ts`, `test/e2e/signin.test.ts`, `README.md` scope note.

**Work:** **Unverified:** first verify effective scopes, not just requested ones. M-16 proved `repo read:org` works, not necessity. Use C-10's real GitHub responses and a scope-only observation; no token export or new product setting. Use an existing demonstrably `repo`-only grant if available; otherwise this comparison explicitly needs one proxy-gated fresh sign-in on an isolated `repo`-only candidate with disposable data. Never replace either stored grant.

**Done when:** Flows 1–2, 6; A-05, A-08, A-19, A-21–A-24, A-27, A-29. Windows **Reuse** for an eligible grant or, only after confirmation, `node test/live/device.ts` for that isolated comparison. Require verified scope, Alice lookup, authenticated Git access and real Copilot dispatch; a public clone alone proves neither scope nor credentials. Drop `read:org` only on conclusive success without it. Retain on demonstrated need; inconclusive evidence remains open. `npm test` and `npm run test:e2e` preserve C-10/C-11 admission, expiry, polling, secrecy and grant reuse.

#### M-19 integration

**Depends on:** M-18, T-05, T-06. **Owns:** `src/{sessions,web}/`, `src/main.ts`, `test/{support,offline,e2e,pg}/`, `test/live/device.ts`, `README.md` local operation.

**Work:** Connect T-05's capacity and T-06's verified sign-in to M-18's durable admission path.

- C-02/C-03/C-05: replace synchronous busy/disabled paths and fire-and-forget acceptance with awaited `create(prompt, authorId, repository?, requestId)` and `send(id, prompt, senderId, requestId)`. Reuse form normalization. Resolve author/request across sessions, including concurrent creation and restart, before allocating another session; compare SHA-256 of session, repository and prompt against the original target. Rotate the hidden UUID only after acceptance. Save before 303, append the prompt only at start.
- Schedule oldest queued per free session, then global ready order under T-05's slots. Show home and run states, **Queued (n)** first lines and **Waiting for capacity** without disabling sends. Persist raised epoch before action; fence callbacks, tool reports and checkpoints, including after awaits. Record committed transitions with saved `eventSeq` for M-23. Release on completion, map `finished` to **Done** or **Failed**. Keep shutdown distinct from author Stop. Preserve legacy recovery; never treat new running records as failed v0.5 turns.
- C-03/C-04/C-10/C-12: recheck author token and repository profile each execution; map missing/expired, clone 401 and adapter `not-signed-in` to `signin-needed`, `github-refused` and `copilot-refused` with C-03 copy. Keep network, clone and missing-worktree failures distinct. Apply amended [Flow 5](../../design-docs/design.md#5-database-restart-under-a-running-service) to admissions and dispatch; distinguish failed saves from `fenced`. Document queue, credentials and retry behavior.

**Done when:** Flows 1–2, 4.5/8 (queue and slots), 5–6; A-01–A-11, A-18–A-25, A-29–A-31, A-34. Windows `npm test`, `npm run test:e2e`, `node scripts/test-pg-ubuntu.ts`: double POST → one run and 303 to original; missing/malformed ID → 400, changed content → 409, no extra work. Three quick sends finish FIFO; small capacity bounds concurrent sessions without starvation. Refusals, late callbacks and changed grants never use another identity. Replace the obsolete outage-success expectation: health, pages and cookie survive; no acknowledgment, reservation or execution on failed admission, exact “The database is unavailable. Try again shortly.”; in-flight completion stays in memory, logs safely and catches up fenced on the next change. Identical retry runs once after recovery. Windows **Reuse** with planned `--queue` proves real file admission, repeat and conflict with one execution; M-24 proves deployed order, outage and measured slots.

### M-20 — Stop, withdraw and Resume without stale actions

#### T-07 — Cancel the actual request, clone and container

**Depends on:** T-05. **Owns:** `src/{agent,workspaces,devcontainer,tools}/`, `test/{offline,support}/`, `test/live/container.ts`, `scripts/test-container-ubuntu.ts`.

**Work:** C-04 `cancel()` aborts and rejects the reply as `cancelled`. Do not let cached `binding.tools` reassignment give old handlers the new execution's authority. Extend C-12 `prepare` and C-14 `run` with `AbortSignal` → `cancelled`; reuse staging cleanup and exact-name timeout kill. Pass the execution signal through C-13, rechecking context after serialization. Keep existing callers usable until integration.

**Done when:** Flows 2, 7; A-02, A-05–A-08, A-13, A-21, A-25–A-29, A-31–A-32, A-34. Windows `npm test` and `node scripts/test-container-ubuntu.ts`: abort before launch, during work and racing completion settles once, no stale dispatch or report, staging gone and real Git retry works. Ubuntu kills only the named sleeping container, leaves no host marker, test candidate or container, keeps `c1-pg` ready.

#### M-20 integration

**Depends on:** M-19, T-07. **Owns:** `src/main.ts`, `src/{sessions,tools,web}/`, `test/{support,offline,e2e,pg}/`, `test/live/device.ts`.

**Work:** **Unverified:** first connect Stop to T-07 and prove real SDK abort and re-open under the same author with Windows **Reuse** plus planned `--controls`. Exercise cancellation, not browser closure. Wire C-02 form-token POSTs `/stop` and `/resume` under `/sessions/<id>/runs/<runId>` to C-03 with authenticated numeric author. Save stopped and new epoch **before** cancelling; keep partial, interrupted call and “Stopped by the author.”; release once and dispatch next only after cancellation. Resume only when free, preserving author, task, worktree and history; use C-03's exact continuation or original prompt for never-started withdrawal. Apply Flow 5 to both controls.

**Done when:** Flows 1–2, 4.5, 5, 7; A-01–A-05, A-11, A-18–A-21, A-23, A-25–A-32, A-34. Windows `npm test`, `npm run test:e2e`, `node scripts/test-pg-ubuntu.ts` and the live proof above: running Stop fences late deltas, tools, saves and completions even after Resume. Queued withdrawal never starts; explicit free Resume starts once. Reject forged, foreign, mismatched and queue-jumping actions with no side effects. Outage refusals neither cancel nor dispatch. Edge observes command abort and ordered handoff; M-24 times real container removal.

### M-21 — Ask the author without holding an execution

**Depends on:** M-20. **Owns:** `src/{agent,tools,sessions,web}/`, `test/{support,offline,e2e,pg}/`, `test/live/device.ts`.

**Work:** **Unverified:** first run one real chat-only `ask_author` through the narrowest C-13/C-04 path using Windows **Reuse** with planned `--question`. Record whether the model ends, attempts another call or stalls; do not rely on compliance. Register on create and resume, alone in chat and alongside eight repository tools. No `ask_user` or `onUserInputRequest`. Use execution-local `ask`, C-13's exact results and 4 KB question cap; refuse every subsequent call. Save a question, not a tool entry. On execution end enter `waiting` except Stop or authorization failure. C-02/C-03 persist an author-only, form-token `/answer` up to 20,000 characters before the next slot and epoch; send C-03's answer message. Restore unanswered waits on load.

**Done when:** Flows 1–2, 4.6, 5–8, 9 (waiting); A-02–A-08, A-11, A-18–A-21, A-23, A-25, A-30–A-34. Windows `npm test`, `npm run test:e2e`, `node scripts/test-pg-ubuntu.ts` and the same live probe through answer: escaped question and answer survive reload, including restart before answering. Another session gets the slot, same session stays held, no SDK request or container remains. Reject over-limit, foreign, duplicate, forged and outage answers. Stop shows **Cancelled**, late answer cannot restart. Stalls and failures after asking wait; auth failure finishes.

### M-22 — Recover under the author or block safely

**Depends on:** M-21. **Owns:** `src/main.ts`, `src/{sessions,agent,web}/`, `test/{support,offline,e2e,pg}/`, `test/live/device.ts`.

**Work:** **Unverified:** first interrupt a real streaming reply, restart against the same home and verify `resumeSession` continues the saved conversation, not a fresh fallback. Extend Windows **Reuse** with planned `--recover`: instead of a separately started server, launch and restart its own child on the given free port with the existing data directory, checking health and cookie each time. Never stop an external process or delete reused data. Record the outcome before relying on it. C-04 currently may return `resumed: false`; never resend on that path during recovery. Inability to resume must block, not count as successful live continuation.

- C-01/C-03: SIGTERM checkpoints running as running. After migrations and container cleanup, before listen restore holds, queues, author, progress, worktree and outstanding question. Retain partial text and record a cut-off call once as `interrupted`. Re-enter the scheduler with fresh credentials and saved epoch increase. Use C-03's restart text with tool clause only when applicable; prompt only if no conversation existed.
- Pin `context-lost` versus network and authorization failures; persist consecutive fruitless recoveries, block on the third (`no-progress`), reset on actual new tool entry or reply, not restart bookkeeping. C-02 blocked card shows reason, last confirmed step and next action; support Stop and free Resume, including C-03's explicit fresh-context warning and prompt only on author Resume of `context-lost`.

**Done when:** Flows 2–3, 4.6–7, 6–9; A-03–A-05, A-09–A-11, A-18–A-21, A-25, A-28–A-34. Windows `npm test`, `npm run test:e2e`, `node scripts/test-pg-ubuntu.ts` and the live interruption above: graceful and abrupt restart recover once, stale process loses, queues retain order, waiting/blocked/stopped/finished do not auto-run. Verify both block reasons and exits, progress reset, missing grant, missing worktree and legacy running → old restart notice. Record any SDK limitation; Flow 4.7 still requires **Done**.

### M-23 — Replay committed changes or explicitly reload

**Depends on:** M-22. **Owns:** `src/{sessions,web}/`, `test/support/{sse,server-fixture}.ts`, `test/{offline,e2e,pg}/`, `test/live/device.ts`.

**Work:** C-02/C-03/C-05: replace session snapshot-on-reconnect with `replay(id, after)` over the last 1,000 committed updates per session. Render at saved `eventSeq`, open `?after=<seq>`, prefer reconnect `Last-Event-ID`. Join replay to live delivery without a gap; `id: <seq>` on commits only, then current partial without ID. On unavailable cursor send `reload` and reload history without a loop. Preserve home list snapshots, stream admission checks and safe DOM rendering.

**Done when:** Flows 1–2, 4.7, 5, 10; A-01, A-03–A-05, A-10–A-11, A-18–A-20, A-31, A-35. Windows `npm test`, `npm run test:e2e`, `node scripts/test-pg-ubuntu.ts`, **Reuse** with planned `--reconnect`: races at render/subscribe and reconnect deliver once in sequence, never duplicate partial text or tool entries. Compare Edge history with fresh load after offline/online (`data-stream="replayed"`) and cold restart or eviction (`"reloaded"`). Check oldest retained versus evicted cursor, session isolation, failed saves and auth expiry.

### M-24 — Deploy 004 and prove the lifecycle on Ubuntu

#### T-08 — Protect the first schema change

**Depends on:** M-18. **Owns:** `scripts/{ubuntu,release,release-ops}.ts`, `test/offline/deploy.test.ts`, `README.md` backup and restore sections.

**Work:** C-07/C-08. **Verified:** T-04's locked, service-stopped backup currently skips schema 3 and hard-codes `pre-003`. Extend threshold, names, diagnostics and restore instructions for 004. Before activation on populated 003, verify a matching `pre-004` data archive and `c1-pg` dump under `~/arena/c1/backups/` (0700 directory, 0600 files). Preserve older backups, keys, grants and worktrees. No downgrade migration.

**Done when:** Flow 3; A-05–A-08, A-11, A-13, A-15–A-16, A-20, A-22, A-24, A-28–A-29. Windows `npm test`: verify readable archive with essential data, complete dump, tables and matching live session count before promotion. Collision, wrong permissions, bad archive/dump or failed preflight prevents switch with one safe line and no partial pair. Empty/new and already migrated stores skip appropriately. M-24 checks the actual pair before migration.

#### T-09 — Drive lifecycle checks with the saved browser session

**Depends on:** M-23. **Owns:** `scripts/{remote-check,test-remote,release-ops,ubuntu}.ts`, `test/offline/{remote-check,deploy,structure}.test.ts`, `test/support/structure.ts`, `test/e2e/edge.ts`.

**Work:** C-07 with C-02/C-08. Extend `runRemoteCheck`, real Edge and read-only SSH readers, not a second smoke suite. Expose the existing pinned-cookie and host probes alone as planned `npm run test:remote -- --preflight`, without prompts, sign-in or mutations. Identify runs by IDs and states, not disabled composer or message count. Retain [Flow 4](../../design-docs/design.md#4-remote-check) checks 1–4 and prior checks; add 5–8 with bounded observation of actual in-flight commands before Stop/restart. Scope SQL by validated IDs; capture exact container names, startup-specific journal capacity, `nproc` and immediate `MemAvailable`. Keep `[test:remote]` sessions.

For Flow 5 replace the two old outage prompts with a run started **before** `npm run remote -- db stop` and one prompt refused while down, retried unchanged after `npm run remote -- db up`. Use a separate repository session for that in-flight command. Between check 6's restart and answer, queue a disposable prompt behind the question. While down, try Stop and Answer there, withdrawal of its queued prompt and Resume of check 5's A4 in its free session. Require the fixed refusal without effects, safe failed-save evidence and in-memory completion. After recovery withdraw the disposable prompt before answering, retry the refused send with its ID in the outage session and verify fenced catch-up and identical history after `npm run remote -- restart`.

**Done when:** Flows 3–5, 7–10 (driver); A-03–A-08, A-11, A-13, A-16, A-18–A-21, A-23–A-25, A-27–A-35. Windows `npm test`: absent/rejected cookie stops naming `npm run remote -- signin` without starting it. Wrong order, missed interruption, stale page, surviving container, duplicate run, bad epoch/author, capacity mismatch or failed retry fails safely. On interruption settle controls, restore database then service, stop only outstanding proof work and remove its verification container. Keep harness timeouts separate from product limits.

#### M-24 integration

**Depends on:** T-08, T-09. **Owns:** `scripts/{release,release-ops,remote-check,test-remote}.ts`, `test/offline/{deploy,remote-check}.test.ts`, `README.md`, rollout evidence here.

**Work:** **Unverified:** first run Windows `npm run test:remote -- --preflight` to confirm operator-only cookie acceptance against the deployed pinned certificate, healthy schema 3, idle arena and backup prerequisites before switching. Reuse C-07's locked deploy, Git/rootless/image preflight and HTTPS probes. Integrate T-08/T-09 and document v0.6 operation, recovery, limits and safe retries. Never modify the deployed database for a test fixture.

**Done when:** Flows 2–10 live; A-01–A-05, A-11, A-13, A-15–A-16, A-18–A-25, A-27–A-35. After the common gate, from Windows:

- `npm run deploy`, `npm run remote -- status`, `npm run remote -- db status`, `npm run remote -- db test`: verified pair precedes exactly one 004, retained sign-in, active `c1-archon`, pinned HTTPS 4143 health 200 after cleanup and recovery, 4110/4144 closed, private 127.0.0.1:4132 ready and deployed suite green. Recheck idempotent deploy before prompts.
- `npm run test:remote`: real Alice, pre-v0.4 recall, chat, arena edits, tests, local commit, independent container verification, zero leaks/pushes and retained work after restart. Prove outage refusal, unchanged instance/health/cookie and one successful retry with durable history. Reject forged sign-out; real sign-out “not run”.
- In that run, check 5: A3 repeat creates nothing, A4 withdrawn stays unstarted, A1 Stop clears its container within 10 s, `QUEUE-2` precedes `QUEUE-3`, free Resume finishes. Check 6: SQL `waiting`, question survives restart, `C1-<random>` answer recalled. Check 7: replay matches fresh history, close Edge and restart during the command; **Done**, `RECOVERED`, SQL author 51274745, epoch ≥2 and `interrupted`. Check 8: page and journal agree with `nproc` and slot formula; memory within 25% of immediate SSH sample. Fail on missing evidence, leave healthy service and database, no leftover dev containers.

## Progress log

<!-- Append only. -->
- 2026-12-20 M-18 STARTED — dunalduck0-arena-c1-opus
- DECISION: M-18 legacy `sessions.state` follows the runs (`sessionStateOf`): `running` if any run is running, else `failed` if the newest run past the queue is blocked or finished with an outcome other than `done`, else `idle`; a session without runs keeps its saved state (v0.5 rows unchanged).
- DECISION: M-18 no-regression fence: a save is `fenced` (nothing written) when the fence's run or any run in the record has an older epoch than saved, so even an unfenced stale record cannot lower an epoch; Postgres also guards the upsert with `runs.epoch <= EXCLUDED.epoch`.
- DECISION: M-18 Postgres lock order is the session row (`INSERT … ON CONFLICT DO NOTHING`, then `SELECT … FOR UPDATE`) and then the runs (`ORDER BY id FOR UPDATE`) before any write, to avoid deadlocks; a save that raises a saved run's epoch (a takeover) replaces the session's messages whole, otherwise messages append by count (A-10, A-31).
- DECISION: M-18 the file store serializes compare-and-replace per resolved folder within one process only; cross-process exclusion is the Postgres store's job (C-08).
- DECISION: M-18 refusal codes: `EREQUEST` (an author's request ID held by another session), `ERUNS` (a saved run dropped, moved or rebound), `EBADSESSION` (an existing session file is damaged; it is never replaced). Only format 1 files may lack an author. A file holding a run or request an earlier file (by name) holds is skipped with one line and left untouched, but still reserves its other IDs.
- DECISION: M-18 `run.repository` must equal the session's; `run.authorId` may differ from the session author (v0.7 members per design-v1.0). Messages bind to runs by composite FK `messages(session_id, run_id) → runs(session_id, id)`; questions and answers require a run.
- DECISION: M-18 run field checks shared by both stores: request IDs are 1–128 printable ASCII, outcomes `^[a-z][a-z-]{0,39}$`, times canonical `toISOString`, counts within PostgreSQL integer.
- DECISION: M-18 Sessions carries runs and `eventSeq` through its record conversions only: sessions with runs reload as saved without a restart notice (M-19/M-22 recover them), views omit question/answer entries until M-19/M-20, the stop flush logs `session <id> save fenced` and no fence is passed yet.
- 2026-12-20 M-18 DONE — gate: pass — verified: Flows 2, 3, 5, 8–10 (storage); A-05–A-11, A-14–A-18, A-22, A-25, A-30–A-31; C-05, C-08, C-09 — commands: `npx tsc --noEmit` clean; Windows `npm test` 317/317 (baseline 305/305 at 4677c5d); `npm run test:e2e` 13/13; `node scripts/test-pg-ubuntu.ts` (`npm run test:pg`, c1_test in c1-pg, PostgreSQL 17) 39/39 (baseline 30/30); `git diff --check` clean — notes: reviewed SHA 8ae2b0e; local-only delivery per coordinator (no push, PR or CI run); simplify-code (gpt-5.6-sol) removed one duplicate race case; review-code-quality (gpt-5.6-sol) and review-code-security (gemini-4-neon) found format-2 authorless adoption, takeover message mixing and cross-file run conflicts, all fixed with red-first tests, final round APPROVE/APPROVE; migration 004 not applied to production `archon` (waits for M-24); no deploy.
- 2026-12-21 T-05 STARTED — dunalduck0-arena-c1-opus
- DECISION: T-05 the adapter passes `Number.POSITIVE_INFINITY` to `session.sendAndWait`: SDK 1.0.34 otherwise applies an implicit 60 s deadline (`timeout ?? 6e4`); its `setLongTimeout` re-arms in 2^31-1 ms chunks so Infinity never fires, and the `session.sendAndWait` RPC itself carries no timeout. The scripted SDK emulates that deadline so a regression to the default fails offline.
- DECISION: T-05 no adapter-level cutoff for a long tool step: each tool keeps its own limit (clone five minutes, `run_command` ten, git 60 s) and the 90 s idle timer stays paused while a tool runs. Security review notes (non-blocking) accepted as residual until T-07/M-20: a wedged CLI that ignores `abort()` leaves one SDK waiter per stalled turn (the turn itself still fails at 90 s), and a runaway chain of bounded tool calls has no ceiling before Stop/`cancel()` lands. Nothing is deployed before M-24.
- DECISION: T-05 Sessions and Web accept `capacity` ({cores, memAvailableKiB, slots}) now; Sessions only stores it and the M-19 integration scheduler enforces `slots`.
- DECISION: T-05 only `startServer({ capacity })` injects cores and available KiB; slots are always computed by `slotsFor`, so the line and page always follow the formula. Injected values must be safe integers (cores ≥ 1, KiB ≥ 0), else startup stops with one fixed line. `MemAvailable` is read once from `/proc/meminfo`, else `floor(os.freemem()/1024)`.
- DECISION: T-05 the `capacity: cores=<n> memAvailableKiB=<n> slots=<n>` line goes to the server's log sink (stderr from `npm start`) once, after a successful listen, so failed starts stay one problem line and port retries do not repeat it. The signed-in home page footer reads `Runs at a time: <slots> (<cores> cores|1 core, <GiB to one decimal> GiB available at start)`.
- DECISION: T-05 test collectors (`fakeIo`, the server fixture) keep the capacity line apart from other logs, so existing "nothing logged" assertions keep their meaning; `test/pg/app.test.ts` is unchanged and passes.
- DECISION: harness suggestion — `mock.timers` does not affect a `setTimeout` imported from `node:timers/promises` before it is enabled; stand-ins that must follow mocked time should use the global `setTimeout` (enforceable as a structural check on `test/support/scripted-*.ts`).
- 2026-12-21 T-05 DONE — gate: pass — verified: Flows 1–2, 4.8 (measurement); A-01–A-03, A-05–A-08, A-21, A-29, A-34 — commands: `npm ci`; `npx tsc --noEmit` clean; Windows `npm test` 324/324 (baseline 317/317 at 2921e59); `npm run test:e2e` 14/14 (was 13); `npm run remote -- db status` ready; `node scripts/test-pg-ubuntu.ts` 39/39 at 1abbe31; `git diff --check` clean; Windows **Reuse** `--signin-only` before changes PASS and full **Reuse** at fc33d70 PASS (reused sign-in as dunalduck0, footer `Runs at a time: 6 (12 cores, 15.3 GiB available at start)` matching the startup line, real repository reply with `read_file` ok and `run_command` → container unavailable, real chat reply; two real Copilot replies); offline `device.ts --signin-only` dry run against the fake GitHub PASS with footer/line agreement — notes: reviewed SHA 1abbe31 (implementation fc33d70 + simplification 1abbe31); local-only delivery per coordinator (no push, PR or CI run); simplify-code (gpt-5.6-sol) folded one redundant held-tool case and dropped an unused fixture option; review-code-quality (gpt-5.6-sol) APPROVE, review-code-security (gemini-4-neon) APPROVE_WITH_NOTES, no blocking findings; no deploy.
- 2026-12-21 T-06 STARTED — dunalduck0-arena-c1-opus
- DECISION: T-06 (proxy) no fresh sign-in, device flow, sign-out or `--force` tonight: dunalduck0 is at GitHub's 10-tokens-per-app limit and no human can approve a code. No `repo`-only grant exists, so necessity cannot be proven: the result is "inconclusive, `read:org` retained" and `SCOPES` stays `repo read:org`. The isolated `repo`-only comparison is queued for a morning, proxy-gated sign-in on a disposable data folder; GitHub's token limit is per user/app/scope, so a `repo`-only token would not revoke the stored `repo read:org` grants.
- DECISION: T-06 effective scopes are observable without exporting a token or adding a setting: Identity takes `X-OAuth-Scopes` from the `GET /user` it already makes at sign-in (GitHub's effective scopes), else the token answer's `scope`; a scope must match `^[a-z][a-z0-9:_-]{0,39}$` (at most 50, sorted, deduplicated), else it is recorded as unknown (`null`). Scopes are sealed inside the existing `v2` grant JSON, so there is no store or schema change (no `test:pg` run needed); a grant sealed without them opens as before.
- DECISION: T-06 one line `github scopes: <space-separated scopes>|none|unknown (sign-in)` per admitted sign-in on Identity's log sink (stderr from `npm start`), never the token; a not-admitted account logs nothing. Unlike the capacity line, test collectors keep it, so exact-log expectations in `test/offline/main.test.ts`, `web.test.ts` and `web-signin.test.ts` (outside T-06's Owns) were updated to expect it through the shared `SCOPES_LINE` in `test/support/sign-in.ts`; only expectations changed, no behaviour or helper outside Owns.
- DECISION: T-06 a grant stored before T-06 has no recorded scopes and no existing server path calls `GET /user` after sign-in (`profileFor` reads memory), so Identity checks each such unexpired grant once in the background at startup with one read-only `GET /user`, seals the scopes (or `null`, never re-checked) and logs `github scopes: … (stored grant)`. A failure logs `github scopes check failed: <code>` (for example `user-http-401`, `unreachable`, `user-mismatch`) and is retried at the next start; a grant replaced meanwhile is left alone; `close()` stops it quietly.
- DECISION: T-06 `test/live/device.ts` reports the scopes from that log line: a started server must log exactly one `(sign-in)` line; a reused server's output is read from `--server-log <file>` (UTF-8 or UTF-16 from PowerShell redirection), and absent lines are a note, not a failure. "Granted scopes" is not shown in the account menu: `src/web/` is outside T-06's Owns.
- DECISION: T-06 review fix (quality Q1 blocking, security S1): Identity's grant writes (sign-in and the stored-grant check) now reach the store through one ordered chain, and a write whose grant a newer one replaced in memory is skipped, so a sign-in during the check's save is the grant a restart finds; red-first test with a held store save. Security S2: the startup check runs only for the owner's grant (A-19); red-first test with a stored non-owner grant.
- 2026-12-21 T-06 DONE — gate: pass — verified: Flows 1–2 and 6 (scope evidence); A-05, A-08, A-19, A-21–A-24, A-29 (A-27 unaffected: no git or Workspaces change) — commands: `npx tsc --noEmit` clean; `git diff --check` clean; Windows `npm test` 332/332 (baseline 324/324 at 0e4421b); `npm run test:e2e` 14/14; red-first evidence for the sign-in scopes line, the stored-grant check, the save-order race and the owner-only check; offline `device.ts --signin-only` dry run against the fake GitHub PASS (`granted "read:org repo" (sign-in)`); Windows **Reuse** `--signin-only` on the stored grant (`%TEMP%\c1-m16-live`, 127.0.0.1:4120) at 7443c40 PASS with the server logging `github scopes: read:org repo (stored grant)` on first start (GitHub's effective `X-OAuth-Scopes` for the stored `repo read:org` grant) and no line on the next restart, and again at 7bd75a8 PASS (reused sign-in as dunalduck0, scopes already recorded); no real Copilot replies used; no store code change, so `test:pg` was not rerun — notes: reviewed SHA 7bd75a8 (commits 7443c40, f9ad32a, 7bd75a8); local-only delivery, no push or PR (coordinator rule); simplify-code (gpt-5.6-sol) once: removed waits that proved nothing, declined folding the scope test into the older sign-in test; review round 1 on f9ad32a: review-code-quality (gpt-5.6-sol) blocking Q1 and review-code-security (gemini-4-neon) S1/S2, fixed in 7bd75a8; round 2 on 7bd75a8: both APPROVE. Result: **inconclusive, `read:org` retained**; the isolated `repo`-only comparison stays open, queued for a morning proxy-gated sign-in on a disposable data folder.
- 2026-12-21 M-19 STARTED — dunalduck0-arena-c1-opus
- DECISION: M-19 scheduling: without an injected capacity Sessions runs unlimited slots (tests and the file mode keep their concurrency); a failed dispatch or admission save pauses the pump `retryMs` (default 5000 ms) and puts the session back at the front of the ready order. The pump dispatches before it touches the session order, so a just-freed slot goes to the oldest ready session (FIFO per session, round-robin across sessions).
- DECISION: M-19 a loaded v0.6 run saved as `running` is held (shown **Running**, not failed and not restarted) until M-22's recovery, and that session's queued runs wait behind it; v0.5 sessions keep the legacy restart notice.
- DECISION: M-19 a session's shown status is the holding/running run, else its oldest queued run, else its last run, else the legacy state; **Waiting for capacity** shows only for a queued run whose session is ready while every slot is busy. A stored session holding only queued runs keeps legacy state `idle` (M-18's `sessionStateOf`).
- DECISION: M-19 Web checks the prompt (empty, too long) before the request ID, so a draft error keeps its text; a missing or malformed request ID (lowercase UUID only) answers 400 with a fresh ID, a changed-content reuse 409 with a fresh ID, and the outage 503 keeps the draft, its request ID (and the repository on create) so the identical retry repeats. `app.js` rotates the hidden ID only on acceptance or a 409. Test fixtures and `request()` form posts add a fresh request ID when a prompt form has none.
- DECISION: M-19 (security review S1, target v1.0 "Repeating the same author's request returns the original run") a request ID that created a session is `request-reused` for a send, and a send's for a create, even with the same prompt and repository; a run made its session when it is run 1 and no earlier message lacks its run ID, so a v0.5 session's first send stays a send across restarts.
- DECISION: M-19 events: committed run transitions publish `runs-changed` with the saved `eventSeq` and the session's run summaries for M-23; only user messages in views carry `runId`.
- DECISION: M-19 each execution uses the run author's token and repository profile (rechecked at start); the pending tool snapshot is saved, fenced, as soon as a tool call starts so a crash mid-tool leaves evidence for M-22.
- DECISION: M-19 the README PostgreSQL section's old outage sentence (outside the owned local-operation section) is left for M-24's deployed proof; the local-operation section documents the queue, credentials, retries and outage refusal.
- DECISION: M-19 T-06's `github scopes … (sign-in)` line had never run under `test:pg`; the Flow 5 outage test signs in during the outage and now allows that line through `SCOPES_LINE` (105a7f3). The live **Reuse** run logged no scopes line because the stored grant's scopes were recorded at T-06 (a note, not a failure).
- DECISION: harness suggestion — run `node scripts/test-pg-ubuntu.ts` whenever an item adds or changes a log line, since the PostgreSQL suite asserts exact logs (enforce as a plan-gate rule: log-line changes require a test:pg result in the DONE line).
- DECISION: M-19 reviewer identity: the reviewers' runtime model IDs were not exposed; the explicitly selected models were gpt-5.6-sol (simplify-code, review-code-quality) and gemini-4-neon (review-code-security), both outside the author's family (Anthropic Claude).
- 2026-12-21 M-19 DONE — gate: pass — verified: Flows 1–2, 4.5/8 (queue and slots), 5–6; A-01–A-11, A-18–A-25, A-29–A-31, A-34 — commands: `npx tsc --noEmit` clean; `git diff --check` clean; Windows `npm test` 354/354 (baseline 332/332 at 66610de); `npm run test:e2e` 15/15 (was 14; queue FIFO across tabs, lost-answer resend runs once, held run after restart); `node scripts/test-pg-ubuntu.ts` (c1_test in c1-pg) 39/39 at 712414d (38/39 at ef35e98 until the scopes-line fix); red-first evidence: `runs.test.ts` and `web-runs.test.ts` failed to link against the base Sessions/Web (missing exports), and the S1 test failed with a repeat where `request-reused` was due; Windows **Reuse** `--queue` on the stored grant (`%TEMP%\c1-m16-live`, 127.0.0.1:4120) at 105a7f3 PASS: footer `Runs at a time: 6 (12 cores, 12.6 GiB available at start)`, three real replies `one | two | three` finished **Done** in order, repeat → 303 to the same session, changed content → 409, the saved file held three runs (one per request ID, the first matching the form's), no token-shaped text, server stopped and port closed — notes: reviewed SHA 712414d (commits ef35e98, 105a7f3, 02bdd36, 712414d); local-only delivery per coordinator (no push, PR or CI run); simplify-code (gpt-5.6-sol) once on 105a7f3: dropped a duplicate concurrency test and unread page-view fields (02bdd36); review round 1 on 02bdd36: review-code-quality APPROVE (README missing-sign-in copy note), review-code-security APPROVE_WITH_NOTES (S1 LOW), both fixed red-first in 712414d; round 2 on 712414d: both APPROVE. Deferred: held-run recovery (M-22), deployed order/outage/slots proof and the README PostgreSQL outage sentence (M-24), a member guard on `workspaces.prepare` when run and session authors differ (v0.7), the redundant `persist` after the eager tool snapshot (harmless), and M-20 must keep the S1 create/send check correct once a never-started run 1 can be withdrawn. No deploy; production `archon` untouched.
- 2026-12-21 T-07 STARTED — dunalduck0-arena-c1-opus
- DECISION: T-07 `AgentCancelled` is its own error class beside `AgentError` (whose `category` maps exhaustively to `FailureKind`), so a cancelled reply is never mistaken for a failure; `cancel()` is synchronous and idempotent: it aborts the SDK request, rejects the waiting reply and releases the client once.
- DECISION: T-07 `Workspaces.prepare(request, signal)` is an overload: the one-argument form keeps returning `PrepareResult` for existing callers; a session's prepares are serialized, and any prepare that settles after its signal aborted returns `cancelled` (staging removed, the token never reused).
- DECISION: T-07 (security review S1) tools are bound per turn and the adapter forgets a live session after a cancelled **or failed** turn, so the next open resumes it and registers fresh handlers; an old handler returns TOOL_FAILED. Caveat for M-20: the real SDK routes `external_tool.requested` by session ID to the currently registered session, so stopping new requests from a runtime that ignores abort relies on the SDK honouring `session.abort()` and on Sessions finishing cancel before the next dispatch — M-20's live proof must show it.
- DECISION: T-07 (review Q1/S5) once a turn has settled, a tool returning late arms no idle timer.
- DECISION: T-07 Tools drop a late tool report only when the turn's signal aborted; a turn that simply ended (no context) still reports a running call's finish, as an existing test requires.
- DECISION: T-07 (security review S2, S4) git never starts after an abort; on POSIX git runs in its own process group and a deadline, output limit or abort kills the whole group and returns on `exit` without waiting for helper pipes (proved on Ubuntu, Node 24, git 2.53). On Windows only git.exe is killed and the call still returns at once; production is Linux, so a Windows tree kill is deferred (security round 2 LOW note).
- DECISION: T-07 (security review S3) a `docker kill` that finds no container yet is retried every 200 ms until it succeeds or the client ends; the 30 s last-resort client kill and `rm --force` remain; the live launch-abort bound is 15 s.
- DECISION: T-07 the scripted SDK gains `ignoreAbort` to model a runtime that keeps going after abort; fake git gains `helperOnClone`, fake Docker `startDelayMs`.
- DECISION: T-07 skipped `node scripts/test-pg-ubuntu.ts` and `npm run remote -- db status`: the coordinator forbade touching c1-pg, T-07 changes no store code, and its one new log line (`workspaces: the clone for session … was cancelled`) appears only on a cancelled clone, which test/pg never exercises. The container script's read-only `pg_isready` was the only c1-pg contact.
- DECISION: harness suggestion — process-lifecycle code (kill, pipes, process groups) behaves differently on Windows and Linux; require Linux evidence for it (enforce: a plan-gate rule that changes to spawn/kill in src/workspaces or src/devcontainer cite a Linux run of the affected suite).
- DECISION: T-07 reviewer identity: runtime model IDs were not exposed; the explicitly selected models were gpt-5.6-sol (simplify-code, review-code-quality) and gemini-4-neon (review-code-security), outside the author's family (Anthropic Claude). Simplify (once, at df4a267) cut the duplicate wait helpers (348c3c1). Round 1 at 348c3c1: quality APPROVE_WITH_NOTES (Q1), security REQUEST_CHANGES (S1–S5), all fixed red-first in 590688a. Round 2 at 590688a: quality APPROVE, security APPROVE_WITH_NOTES (one LOW Windows-only note, deferred).
- 2026-12-21 T-07 DONE — gate: pass — verified: Flows 2, 7; C-04, C-12, C-13, C-14; A-02, A-05–A-08, A-13, A-21, A-25–A-29, A-31–A-32, A-34 — commands: `npx tsc --noEmit` clean; `git diff --check` clean; Windows `npm test` 366/366 (baseline 354/354 at 7733534); `npm run test:e2e` 15/15; Ubuntu `test/offline/workspaces.test.ts` 17/17 with no helper left; `node scripts/test-container-ubuntu.ts` PASS 12 checks at 590688a (candidates=0, devcontainers=0, decoys=0, pg=true, pgready=yes) — notes: reviewed SHA 590688a; commits df4a267, 348c3c1, 590688a; local delivery only (no push or PR per coordinator).
