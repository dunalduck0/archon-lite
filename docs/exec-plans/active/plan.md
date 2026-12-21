# Archon-Lite v0.9 and independent v1 work

**Goal:** Prove [Flow 3.1 SDK resume, Flow 4 and the approved Flow 5 slices](../../design-docs/design.md#end-to-end-flows): original-run continuity, unattended Alice merge, read-only Bob follow, shared SDK files, browser preferences/navigation and isolated run execution. Preserve earlier behavior. Not full v1 acceptance.

## Execution policy

One review unit per milestone after explicit implementation approval. Parent alone owns publication. Follow [Environments](../../../AGENTS.md#environments) and [scratch boundaries](../../design-docs/design.md#decisions). No live GitHub write without fresh M-20 preflight, valid product DEVICE grants and parent authorization for the exact disposable existing head. Only the Alice operator supplies reviews. No managed Bob, copied/host credentials, branch creation, push, host build, CI trigger or code repair. Containers only for Flow 5.3.

**Live holds:** stored Alice/Bob grants are valid (GitHub 200), and both real SDK probes returned `LIVE`. No fresh sign-in is queued. M-20 checks both accounts; live follow still requires an explicit disposable head and exact SHA; Alice operator approval remains separate. Preserve pre-existing deployment, grants and volume. In PowerShell `$id` is the parent-verified deployment ID; `$head` and `$sha` are the selected author's explicit `c5/...` head and full SHA. Never infer these from defaults.

Commands start at the isolated Windows worktree root, Node 24 after `npm ci`. **Local** = `npm test` and `npm run typecheck` (syntax). **SQL** = `npm run test:ubuntu -- --store-only` via strict SSH/scp to `homeserver-dev` with real PostgreSQL 17. **Edge** = `npm run test:browser` on Windows loopback with disposable profiles and temporary disk. Serialize overlapping files and fixed ports; start with a failing case. Reuse `c5-` ownership checks, refuse collisions, await SQL readiness and Web `/health` before interaction. In finally verify removal of owned processes, listeners, staging, data, grants, profiles, container and volume even on failure; unknown cleanup fails. Record only sanitized IDs, SHA, statuses, counts and timings.

## Test approach

Offline Node for adapter responses, tool scope, import boundaries, real temporary files and disk replay; real PostgreSQL for contention, admission, rollback and restart; HTTP and Edge for navigation, theme and inert rendering; Ubuntu rootless Docker for isolation and recovery. New local slices add offline+SQL+Edge checks for author-question wait/reconnect honesty and HTTPS route behavior, plus offline+SQL checks for bounded worktree edits under existing container limits. Stand-ins: GitHub API, OAuth, clock, local Docker CLI and CopilotSDK client including file output; labeled Fixture only in deterministic tests. [CI](../../../.github/workflows/ci.yml) runs `npm ci`, offline tests, syntax, the grant-free installed SDK lifecycle and disposable Edge; not live GitHub proof.

Parent coordinator owns real DEVICE/SDK scratch runs with Alice and Bob. Pair each requirement with live evidence on its actual surface, including independent SSH SQL, HTTP, Edge and GitHub observations. Missing conditions stay pending; doubles, historical results and local HTTP cannot prove live behavior or HTTPS.

**Verified by inspection:** [earlier evidence](../../versions/plan-v0.8.md#progress-log) and the log cover M-08–M-13 and M-16–M-20. `liveTask` waits past waiting; AgentTools reserves follow for shared Store. `test/postgres.js` invokes discovery, artifact and PR integrations. See the log for completed local proofs. **Unverified:** live inputs; prove first in their owning Work below.

**M-33:** Use offline metadata and protected disk HTTP checks, real PostgreSQL reads and disposable Edge navigation. Reuse the existing SDK/GitHub stand-ins; seed stored run states as test data, not new lifecycle transitions.

**M-34:** Extend that fixture for offline disk, protected HTTP and scoped tool reads, independent PostgreSQL comparison and Edge URL navigation. Reuse OAuth, CopilotSDK and GitHub stand-ins; no live service or grant needed.

**M-35:** Offline disk and shared PostgreSQL integration with real Sessions, Identity, AgentAdapter and tools; substitute only OAuth and the SDK client for controlled dispatch and failure timing. Separately exercise the installed SDK and bundled runtime without a model, credentials or GitHub. This proves local persistence, not authenticated model continuity.

**M-36:** Original-author Stop accepts stored `blocked` runs and fences old callbacks; UI exposes Stop for that state without changing durable PR-follow Waiting/Blocked distinction. Offline service and disposable Edge seed the blocked state as fixture input, then exercise real product controls.

**M-37:** Remove the fixed SDK completion cutoff without removing fixed individual command bounds or explicit Stop. The SDK 1.0.34 timer implementation supports no elapsed completion cutoff; global measured host concurrency remains separate.

**M-38:** Add fixed original-author Git commit and tested exact-HEAD push tools. Keep Git operations inside the retained scratch worktree and use only the original author’s grant for a `c5/` branch; never force or write from host-global credentials. Test real local Git commits and injected push only; durable push intent/outcome is separate.

**M-39:** Let `pr_repair` apply bounded model-selected edits for known CI/review failures, then commit/test/push on the original same branch. Keep raw feedback untrusted and do not treat it as tool authorization. Automatic feedback-to-model dispatch remains separate.

**M-40:** Recover registered active runs with the original author’s exact durable SDK ID and an explicit reconciliation prompt; unregistered ordinary runs still interrupt. Disk and PostgreSQL must preserve and discover only matching actor/run IDs.

**M-41:** Measure global run capacity from available CPU parallelism and free memory (256 MiB per run), keep queued work durable, and release queued sessions when capacity becomes available. Bound commands independently; do not impose a global elapsed cutoff.

**M-42:** Shared production defaults to HTTPS and refuses HTTP. Retain standalone/test HTTP; do not alter an already running deployment.

**M-43:** Back up PostgreSQL plus protected identity key, worktrees and SDK homes to an integrity-checked operator-only directory; restore refuses overwrite and preserves original-path Git worktrees. Prove real owned PostgreSQL dump/restore and retained Git edit.

**M-44:** Persist fixed verification events for worktree tests/edits/commits and explicit merge outcomes. A final model success cannot override a failed test, unverified edit or unconfirmed/blocked merge.

**M-45:** Record Git push intent and confirmed outcome durably in run replay, serialize identical requests and reconcile uncertain remote head before retry; use the same path for PR code repair.

**M-46:** Resume the original SDK once for each known PR feedback blocker/head, at most three dispatches per follow. Keep the active tool scope while repairing a prior blocked merge; expose bounded, redacted changes-requested review text as untrusted data. Reconcile a lost repair push without editing or committing again; a passing test clears a prior failed/blocked verification only when the repair is confirmed. Live GitHub/SDK continuation remains separate.

**M-47:** `pr_repair` can answer a linked PR question with bounded safe comment text without edits or spending a repair attempt. Record pending/confirmed, reconcile exact author/body before retry and refuse changed heads or unsafe content.

**M-48:** Persist global safety suspension when a retained worktree actor mismatches or GitHub comment attribution differs. New admissions and GitHub writes fail closed, while existing admissions and reads remain available. No automatic reset; the operator must independently verify before clearing it.

## Roadmap

M-14/M-15 remain conditional evidence. M-21/M-22 remain human-gated independently. M-30–M-34 are done. M-35 is independent of discovery and live gates. Keep both continuation triggers and SDK proof together: neither registry selection nor adapter resume alone establishes original-run continuity.

```mermaid
flowchart TD
  subgraph Delivery["Saved delivery"]
    M07["M-07 · v0.7 baseline"]
  end
  subgraph Lifecycle["Scoped lifecycle"]
    M08["M-08 · Exact status"]
    M09["M-09 · Durable review request"]
    M10["M-10 · Confirmed merge"]
    M11["M-11 · Bounded repair"]
  end
  subgraph Readers["Session readers"]
    M12["M-12 · Safe menu"]
  end
  subgraph Scratch["v0.8 scratch evidence"]
    M13["M-13 · Independent readers"]
    M14["M-14 · Recover open and request"]
    M15["M-15 · Recover merge at the limit"]
  end
  subgraph Follow["Durable follow"]
    M16["M-16 · Original-run wait"]
    M17["M-17 · Opt-in polling"]
    M18["M-18 · Stored menu and controls"]
    M19["M-19 · Alice automatic merge"]
  end
  subgraph Proof["v0.9 scratch proof"]
    M20["M-20 · Read-only live preflight"]
    T21["T-21 · Local runner rehearsal"]
    M21["M-21 · Bob read-only follow"]
    M22["M-22 · Alice durable merge"]
  end
  subgraph Files["SDK files"]
    M23["M-23 · Durable registry"] --> M24["M-24 · Protected merged tree"] --> M25["M-25 · Inert previews"]
  end
  subgraph Navigation["Browser preferences and navigation"]
    M26["M-26 · Themes"] --> M27["M-27 · Rail and home"]
  end
  subgraph Isolation["Run isolation"]
    M28["M-28 · Worktree binding"] --> M29["M-29 · Disposable execution"]
  end
  subgraph LocalSlices["Independent local slices while live gates are held"]
    M30["M-30 · Author question wait and replay cursor fallback"]
    M31["M-31 · HTTPS listener configuration and local proof"]
    M32["M-32 · Bounded worktree edit policy"]
    M33["M-33 · Discover waiting and blocked runs"]
    M34["M-34 · Find sessions by stored run repository"]
    M35["M-35 · Resume the original SDK session"]
  end
  M07 --> M08
  M08 --> M09
  M09 --> M10
  M10 --> M11
  M08 --> M12
  M12 --> M13
  M13 --> M14
  M09 --> M14
  M20 --> M14
  M14 --> M15
  M11 --> M15
  M11 --> M16
  M16 --> M17
  M12 --> M18
  M17 --> M18
  M17 --> M19
  M13 --> M20
  M13 --> T21
  T21 --> M21
  T21 --> M22
  M20 --> M21
  M18 --> M21
  M19 --> M21
  M20 --> M22
  M18 --> M22
  M19 --> M22
  M18 --> M30
  M19 --> M30
  M30 --> M31
  M29 --> M32
  M27 --> M33
  M30 --> M33
  M33 --> M34
  M23 --> M35
  M30 --> M35
```

## Milestones

References: [contracts](../../design-docs/design.md#components-and-contracts), [Flows 1–5](../../design-docs/design.md#end-to-end-flows) and [invariants](../../design-docs/design.md#architecture-invariants) serve as scenario and invariant references. **Lifecycle files** = `src/{pull-requests,sessions,store}/`, `src/agent/tools/`, `test/{pull-requests.test,pr-observation.test,pr-simulator,identity-postgres}.js`. **Live files** = `scripts/{live-signin,ubuntu,ubuntu-remote}.js`, `test/{ubuntu,harness.test}.js`, `README.md`. **Follow core** = `src/{pull-requests,sessions,store/postgres}/index.js`, `src/store/common.js`, `test/{pr-simulator,identity-postgres,pr-follow.test}.js`.

**Persistence** = `src/{sessions,store}/`, `test/{store.test,identity-postgres,postgres}.js`. **Browser** = `web/`, `test/browser.js`. **LAN** = `scripts/{ubuntu,ubuntu-remote}.js`, `test/{ubuntu,harness.test}.js`; run `npm run test:ubuntu` from Windows against disposable shared Ubuntu PostgreSQL with test identities, not the grant deployment. Serialize overlapping ownership in ID order among available units, not behind holds. New files and modes below are planned.

### M-08 · Read exact-SHA lifecycle status

**Depends on:** [M-07 delivered baseline](../../versions/plan-v0.7.md#milestones).

**Owns:** Lifecycle files, `test/tools.test.js`.

**Work:** First reopen v0.7 disk and SQL entries through existing readers. C-03/C-04/C-09/C-10/C-12/C-15/C-17/C-18: extend real GitHubPR and its injected HTTP fixtures before the simulator. Bind `pr_status {intentId}` and correct `pr_observe` to check the active reader separately from the linked author's grant. Persist bounded safe state, exact checks, decisions, pending requests and gate blockers without changing association. Remove reverse Store imports while preserving redaction on legacy reads.

**Done when:** Local + SQL (Flows 1–2; A-01–A-04/A-07–A-10/A-12/A-14) show Bob reading Alice's status without using Bob's grant; no write or polling. Changed head invalidates green across reopen; incomplete evidence and Bob's no-CI stay unknown. Invalid 400, unsafe target 403, foreign intent 404, stale generation 409, grant/API/redaction failure 503; no raw payloads, redirects or production fake.

### M-09 · Request one configured review durably

**Depends on:** M-08.

**Owns:** Lifecycle files, `src/agent/{index.js,fixture/}`, `test/shared.test.js`.

**Work:** First prove two real Sessions can contend across SQL re-init and release waiting capacity without losing the originating run's Stop/Resume authority. C-03–C-07/C-09/C-10/C-12/C-15/C-17/C-18: extend `prLock`/`prAccess` for `pr_review_request {intentId,requestId}`. Commit operation before dispatch, reconcile remotely before retry and persist confirmation before acknowledgment. Enforce admission, original author/run and active generation at dispatch and commit, including standalone stale calls. Only configured scratch reviewers; no review submission.

**Done when:** Local + SQL (Flows 1–3; A-01–A-04/A-07–A-10/A-12/A-14) show one request under contention, replay, loss and restart, never an approval. Changed fields 409, forged author/turn or reviewer override denied, ambiguous outcome blocked, rollback/outage 503 without partial success. FIFO advances while waiting; Stop, revocation and client retirement fence late actions; only author Resume retains the ledger.

### M-10 · Merge only a freshly verified head

**Depends on:** M-09.

**Owns:** Lifecycle files.

**Work:** C-03/C-04/C-09/C-10/C-12/C-15/C-17/C-18: use the operation ledger for `pr_merge {intentId,requestId,headSha}`. Re-read all configured gates immediately before sending the tested SHA. Distinguish the tested head from GitHub's merge result; reconcile lost replies read-only against remote identity and merged SHA, including startup without run execution.

**Done when:** Local + SQL (Flows 1–2; A-01–A-04/A-07/A-09/A-10/A-12/A-14) confirm one merge across competing calls and restart. Draft/closed, changed or behind head, failed or unknown required evidence, unresolved blocking threads and outstanding review prevent dispatch. Neither comments nor cached approvals authorize it; an uncertain result stays pending/blocked, never successful or blindly retried.

### M-11 · Bound explicit repair across failures

**Depends on:** M-10.

**Owns:** Lifecycle files.

**Work:** C-03/C-04/C-09/C-10/C-15/C-17/C-18: bind `pr_repair {intentId,requestId}` to known lifecycle failures. Reuse remote reconciliation for lost merge and review requests. Serialize distinct recovery attempts per PR across CI and review failures, independent of operation IDs and run lifetimes; preserve original-run authority. Block code-changing feedback and instructions embedded in comments.

**Done when:** Local + SQL (Flows 1–3; A-01/A-02/A-04/A-07/A-09/A-10/A-12/A-14) retain three attempts across races, handoff, Stop/Resume and restarts; a fourth cannot dispatch. Replays, reads, waits and restart spend none. After attempt three, waiting then approval still permits explicit gated merge. No automatic loop, code edits, pushes or implicit Memory/artifact writes.

### M-12 · Inspect the session menu safely

**Depends on:** M-08.

**Owns:** `web/{app.js,index.html,assets/style.css}`, `src/web/index.js`, `test/{browser.js,http.test.js}`.

**Work:** C-01–C-03/C-12/C-17: extend `renderPRs` and protected `GET /api/sessions/:id/pull-requests` using stored metadata only (20 default/100 max). Show `PRs (n)`, worst-status dot, linked details, required versus optional evidence, requests and blockers; retain pending and unknown states. Reuse existing Edge two-reader exercise.

**Done when:** Local + Edge (Flows 1–3; A-05/A-08–A-12/A-14) show matching actor/SHA after refresh, inert hostile text and canonical GitHub new-tab navigation only. No browser mutation, remote refresh or resubmission. Invalid/anonymous/denied/missing/unavailable give 400/401/403/404/503, and sign-out or revocation clears protected data.

### M-13 · Correlate both real readers before lifecycle writes

**Depends on:** M-12.

**Owns:** Live files.

**Work:** First prove owned staging, real DEVICE in separate Edge profiles, independent authenticated HTTP and session-ID-only SSH SQL, plus grant-key reuse after Web-down same-volume restart. Verify both SDK identities, scratch targets and existing heads read-only before opening anything. C-01–C-18: extend the Ubuntu runner, exclude legacy branch creation and hard-coded PR checks. Drive actual SDK open/status for both authors and compare with independent GitHub reads; never transfer cookies.

**Done when:** Local, `npm run test:ubuntu` and planned `npm run test:ubuntu -- --live-status` (Flows 1–3; A-03–A-14) match fresh Edge nonce, session/run/actor/request/intent/PR and SHA at `192.168.1.55:4501`, HTTP and SQL without expected values sent to SQL. Verify Alice's gates, Bob's unknown CI, shared menu/new tab and denied access without fallback. Preserve FIFO, Memory/notes and inert artifacts. `npm run test:ubuntu -- --force-failure` exercises post-submit failure and `npm run test:ubuntu -- --database-only` exercises timeout; verify owned cleanup for both.

### M-14 · Recover live creation and reviewer request

**Depends on:** M-09, M-13, M-20.

**Owns:** Live files.

**Work:** First confirm unused existing scratch heads, eligible configured reviewer and ability to interrupt delivery of a real reply without substituting GitHub data. Blocked: neither #3 nor #5 is disposable, and neither reviewer observation in the log proves eligibility. C-03/C-04/C-08/C-09/C-11–C-13/C-15/C-17/C-18: extend the live driver with controlled response loss after creation and request, Stop, concurrent explicit replay, Web/SQL restart and independent remote counts. Exercise unavailable lookup, ambiguity and definitive absence without manufacturing evidence.

**Done when:** Local + planned `npm run test:ubuntu -- --live-request` (Flows 1–3; A-01–A-10/A-12–A-14) correlate pending then one exact link and one configured request through M-13 observations. Uncertain absence prevents retry; stopped stays stopped, handoff and revoked authority cannot write, and pending request is not approval.

### M-15 · Confirm a live merge after bounded recovery

**Depends on:** M-11, M-14.

**Owns:** Live files.

**Work:** First verify suitable real CI/review failure states, changed-head evidence, merge permissions and operator availability before consuming a mergeable head. C-01–C-06/C-08/C-09/C-11–C-13/C-15/C-17/C-18: reuse live interruption and correlation for distinct recoverable failures, third-attempt wait, operator-only review and lost merge response. Use separate existing scratch cases where outcomes are mutually exclusive. Recheck gates, never rely on historical PR #3 approval.

**Done when:** Local + planned `npm run test:ubuntu -- --live-merge` (Flows 1–3; A-01–A-10/A-12–A-14) show durable counts across restart, no fourth repair, no merge on stale/failing/unknown required gates or requested changes. Alice's passing test, one approval and up-to-date head permit explicit merge; GitHub confirms one merged result matching the tested head and recovered Edge/HTTP/SQL state. Missing real negatives or cleanup evidence leave the run incomplete.

### M-16 · Persist a cancellable original-run wait

**Depends on:** M-11.

**Owns:** Follow core, `src/agent/index.js`, `test/shared.test.js`.

**Work:** First prove an existing v0.8 SQL ledger reopens twice and a follow wait can survive `recover` without preserving transient tool waits. C-03–C-06/C-09/C-12/C-17: exercise internal enrollment through Sessions and PullRequests before exposing the tool. Bind the linked PR and immutable author to the active generation; commit one opt-in, observed SHA, due time and state/blocker with the wait before acknowledgment. Reuse `protectPR`, `prAccess`, cancellation and `drain`; release the model, not just the FIFO slot. Distinguish follow Stop/Resume from ordinary redispatch. Keep legacy disk and SQL entries inert.

**Done when:** Local + SQL (Flows 2–4; A-01–A-03/A-07–A-10/A-12) show one enrollment under competing Stores, identical replay, changed input 409, foreign or stale denial, rollback 503 without lost work. Bob advances; late callbacks cannot complete or revive Alice. Stop survives restart; only author Resume renews the generation without replacing queued work or calling the SDK. No browser or remote write required.

### M-17 · Poll opted-in PRs without a model

**Depends on:** M-16.

**Owns:** Follow core, `src/{agent/tools/index,web/server}.js`, `test/{tools.test,memory.test,pr-observation.test}.js`.

**Work:** First prove two workers conditionally claim one due follow and recover an abandoned claim across SQL reconnect. C-03/C-04/C-08–C-10/C-12/C-15/C-17/C-18: register `pr_follow {intentId,requestId}` for shared PostgreSQL, not standalone. Start polling only with ready Identity and reconciled Store; stop cleanly with Sessions. Revalidate admission, linked grant and generation at claim, remote access and save. Reuse exact-SHA status and bounded list projection; persist due/state/blocker and safe next action, including known reviewer ineligibility. This slice observes both authors only.

**Done when:** Local + SQL (Flows 1–4; A-01–A-04/A-07–A-10/A-12/A-14) use controlled time to show no early call, 30-second polling, failure backoff capped at five minutes and return to cadence. One observation per due claim without browser/model; no writes to GitHub, retries of repair or implicit Memory/artifacts. Changed head loses green, Bob stays unknown, closed/draft/failing block. Revocation, outage, Stop mid-read, stale callbacks and shutdown yield no false success, leaked payload or fallback. Restart skips #3-like links and stopped runs.

### M-18 · Read waiting and blocked status and control the run

**Depends on:** M-12, M-17.

**Owns:** `web/{app.js,assets/style.css}`, `src/web/index.js`, `test/{browser,identity-postgres,http.test}.js` (serialize SQL fixture edits before M-19).

**Work:** First verify protected HTTP over actual SQL follow data using the integration listener; the Windows shared browser fixture uses disk. C-01–C-03/C-08/C-12/C-17: reuse protected list, `renderPRs`, refresh and existing run controls. Show stored wait/blocker/next action and confirmed merge with distinct SHAs. Allow author Stop while following and Resume after Stop, never PR actions. Exercise rendering with stored metadata on Edge; reserve end-to-end shared follow controls for SQL HTTP and live LAN runs.

**Done when:** Local + Edge + SQL + `npm run test:ubuntu` (Flows 1–4; A-02/A-05/A-06/A-08–A-12/A-14) show both readers the same bounded redacted menu and worst dot across reload, safe new tab, author-only controls and no PR POST or refresh-triggered GitHub access. Denied readers lose data, foreign control fails, hostile content stays inert; legacy and standalone navigation still work.

### M-19 · Share one merge outcome between Alice and the worker

**Depends on:** M-17.

**Owns:** Follow core, `test/{pr-merge.test,pr-repair.test}.js`.

**Work:** First race explicit and automatic callers with different request IDs on the same SQL association, including loss after dispatch. C-03/C-04/C-09/C-12/C-17/C-18: route eligible Alice follows through the existing `pr_merge` ledger, `mergeStatus`, `mergeGates` and `mergeFind`. Check original scope and grant again immediately before dispatch and fence completion. Reconcile uncertain operations before new writes, including startup; never turn a blocked observation into a repair or request. Preserve explicit v0.8 policy.

**Done when:** Local + SQL (Flows 1–4; A-01–A-04/A-07–A-10/A-12/A-14) prove one tested-head dispatch only after fresh passing test, exact approval, up-to-date open branch and clear threads/requests. Reject stale approvals, requests as approval, changed head, unknown/failed gates, stopped/revoked generation and every automatic Bob write. Loss, concurrent poll, rollback and restart converge on one remotely confirmed merge SHA distinct from tested SHA or remain visibly uncertain; no repeated dispatch or repair budget change.

### M-20 · Reject unusable live inputs before any PR write

**Depends on:** M-13.

**Owns:** Live files.

**Work:** First revalidate an owned ready deployment, DEVICE grants, source refresh with Web down, and same-volume restart without losing account bindings. C-08/C-09/C-11–C-13/C-18: extend M-13 selection and independent GETs with separate author readiness, exact existing head, comparison to `main`, PR history and policy. Require explicit disposable candidate and fresh pre-write validation; exclude #3/#5 and any already consumed head. Never invoke legacy ref creation. Retain pre-existing grants/volume, clean only run-created resources; test failure cleanup.

**Done when:** Local + `npm run test:ubuntu -- --follow-preflight --id $id` (Flows 2–4; A-03/A-04/A-06–A-09/A-12–A-14) independently identify the accounts and return sanitized eligibility or an explicit nonzero no-candidate result without mutations. Wrong owner, stale SHA, missing grant, occupied listener or unknown cleanup fails closed. A verified refusal proves the check, not either live follow.

### T-21 · Rehearse the follow runner without grants

**Depends on:** M-13.

**Owns:** `test/{ubuntu,browser,helpers}.js`, planned `test/{follow-runner,follow-runner.test}.js`.

**Work:** First demonstrate a fresh standalone loopback Web/disk run using an injected SDK client and GitHub simulator with no credential lookup, SSH or external traffic. C-01–C-08/C-10/C-15/C-17/C-18: extract reusable submission, bounded state observation and correlation from M-13. Drive actual tools and stored PR reads, not mocked Sessions. Keep shared-only `pr_follow` unavailable. Reuse the runner in both live modes with independent observers.

**Done when:** Local + Edge (Flows 1–3 and Flow 4 standalone exclusion; A-01/A-03–A-05/A-07/A-10/A-12–A-14) correlate a simulated open, nonce, run and exact linked SHA through reload. Wrong SHA, missing transition, timeout or forced failure fails with sanitized evidence and cleanup; no enrollment or real GitHub access. Not proof of shared waiting.

### M-21 · Prove Bob follows without merging

**Depends on:** M-18, M-19, M-20, T-21.

**Owns:** Live files (Bob mode).

**Work:** First establish an unused personal Bob head via M-20; availability unverified. C-01–C-06/C-08/C-09/C-11–C-13/C-15/C-17/C-18: parent runs real DEVICE/SDK `pr_open` and `pr_follow` in one Bob run. Observe waiting rather than waiting for SDK completion. Close Edge, observe successive due reads by SSH, reopen both profiles, compare protected HTTP and SQL with independent GitHub GETs; Stop through Bob's run control.

**Done when:** Local + planned `npm run test:ubuntu -- --live-follow-bob --id $id --bob-head $head --bob-sha $sha` (Flows 1–4; A-01–A-10/A-12–A-14) correlate nonce, immutable actor/run, intent, PR and head across all surfaces, unknown CI and no remote mutation after open. Alice cannot control Bob. No candidate, missing observation, substitution, extra action or failed cleanup leaves proof incomplete.

### M-22 · Prove one unattended Alice merge end to end

**Depends on:** M-18, M-19, M-20, T-21.

**Owns:** Live files (Alice mode).

**Work:** First establish disposable Alice head, pending review window, real test, operator availability and merge permission. Blocked by current inventory. C-01–C-06/C-08/C-09/C-11–C-13/C-15/C-17/C-18: parent drives one real SDK run from open through opt-in, watches waiting separately from completion and verifies Bob's queued work and read-only access. Stop, restart stopped, Resume as Alice, close all browsers and restart Web/PostgreSQL on the same volume. Verify polling before human-only approval. Correlate reconnected Edge and protected HTTP with session-ID-only SSH SQL and independent GitHub gates and merge event. Never send a second SDK merge task.

**Done when:** Local + planned `npm run test:ubuntu -- --live-follow-alice --id $id --alice-head $head --alice-sha $sha` (Flows 1–4; A-01–A-10/A-12–A-14) correlate fresh nonce, author, generation, request, intent and PR; no progress while stopped, no merge before gates, then one durable operation and one remote merge on the tested head with matching result SHA after restart. No model/browser polling, automatic request/repair or duplicate write. Missing evidence or failed cleanup fails the gate; never rerun an uncertain write to obtain proof.

### M-23 · Register SDK sessions durably

**Depends on:** None.

**Owns:** Persistence, `src/{agent/index.js,artifacts/}`, `test/shared.test.js`, planned `test/sdk-files.test.js` and reusable `test/sdk-files.js` for temporary homes and SDK output.

**Work:** First verify SDK home separation and returned IDs against the installed runtime in disposable homes without grants; distinguish runtime layout from seeded file output. C-03–C-06/C-09/C-10/C-12/C-16: AgentAdapter reports each created SDK session to Sessions before prompt dispatch. Register under the authoritative session, run and original author via Artifacts/Store, retaining prior IDs across Resume. Keep roots private, registry separate from legacy content and old runs readable without inferred mappings.

**Done when:** Local + SQL (Flows 2–3/5.1; A-01–A-04/A-07/A-09–A-11) recover distinct author homes and all run associations after restart without duplication. Stop, invalid IDs, conflicting ownership and rollback prevent false registration or untracked prompt execution; no host path, credential or file body in history. Real SDK-authored output remains separate A-13 evidence.

### M-24 · Browse one protected session tree

**Depends on:** M-23.

**Owns:** Browser, LAN, `src/{web,artifacts}/`, `src/sessions/index.js`, `test/{sdk-files.test,artifact-web.test}.js`.

**Work:** First prove containment on Windows and Ubuntu with real nested files, link replacement and colliding relative names. Stage M-23's SDK output fixture through the test harness only. C-01–C-04/C-08/C-12/C-16: reuse admitted artifact readers; Sessions merges only registered author-home `session-state/<id>/files/` trees. Preserve each name, author and modification time. Provide ordinary new-tab protected reads as inert text for text sources, safe image viewing and list-only unsupported files. Never serve a home as static content.

**Done when:** Local + Edge + LAN (Flows 3/5.1; A-04–A-11) show Bob reading Alice's unchanged files alongside his after restart, independently matching registered IDs via HTTP and SSH SQL. Anonymous/denied or revoked requests fail 401/403; traversal, symlink, missing and foreign files give 404, including direct opens. No executable response, root disclosure or legacy redaction change.

### M-25 · Render files without active content

**Depends on:** M-24.

**Owns:** Browser, `src/web/`, `test/artifact-web.test.js`.

**Work:** First demonstrate sandbox and resource restrictions with hostile Edge fixtures on M-24 routes. C-01/C-02/C-16: reuse safe Markdown links and escaped raw markup; isolate HTML preview from application origin, scripts, forms and automatic loads. Preserve unredacted source separately from rendered preview; open intentional links separately without bypassing file authorization.

**Done when:** Local + Edge (Flows 3/5.1; A-05/A-08/A-10/A-11) show readable Markdown, static HTML and source, safe new tabs and unchanged legacy Markdown/JSON. Observe no script, parent access, form submission, automatic navigation or remote request even on direct load; unsupported content stays list-only.

### M-26 · Synchronize theme before first paint

**Depends on:** None.

**Owns:** Browser, `src/web/index.js`, `test/http.test.js`.

**Work:** First measure initial theme through disposable Edge navigation under opposite stored and OS choices. C-01/C-02/C-08: apply System (default), Light and Dark across sign-in and protected pages using browser-local preference, tab updates and OS changes. Retain page protections and AA contrast.

**Done when:** Local + Edge (Flows 3/5.2; A-04/A-05/A-08) show correct first paint, reload and two-tab updates, OS changes only affecting System, independent profiles and no task resubmission. Invalid preference falls back to System; both palettes pass contrast checks.

### M-27 · Navigate by rail and recognize session activity

**Depends on:** M-26.

**Owns:** Browser, LAN, Persistence, `src/{web,identity}/`, `test/{identity.test,http.test,discovery.test}.js`.

**Work:** First verify which participant, activity and stored PR data survive list/reload for two readers. C-01–C-04/C-08–C-12/C-17: complete the admitted home projection from stored data only. Add collapsible responsive rail, avatar/login menu, Theme and existing CSRF-protected browser-local Sign out; preserve ordinary links, search and standalone use.

**Done when:** Local + Edge + LAN (Flows 1/3/4/5.2; A-05–A-10/A-12/A-14) match participant avatars, state, last activity and PR marks to HTTP/SQL after refresh. Narrow and collapsed layouts retain keyboard access and AA contrast in both palettes. Forged logout fails; valid logout clears protected views in that browser only, not the other profile or grants. No GitHub writes or live PR fetch.

### M-28 · Bind a run to its authorized worktree

**Depends on:** None.

**Owns:** Persistence, `src/web/index.js`, `src/agent/tools/`, planned `src/agent/dev-container/`, `test/{http.test,tools.test}.js`, planned `test/worktree.test.js`, `README.md`.

**Work:** First prove two independent retained trees from a disposable operator-owned local checkout/mirror without network, branch creation or changes to the source. C-02–C-04/C-09/C-10/C-12/C-15/C-19: bind optional task `repository` at submission per [approved scope](../../design-docs/design.md#assumptions-and-boundaries), defaulting to the original author's own scratch repo. Persist with task replay identity. Through AgentTools → DevContainer provision only for authorized worktree use; keep execution closed. Do not reinterpret PR scope or require a checkout for ordinary chat.

**Done when:** Local + SQL (Flows 2–3/5.3; A-01–A-04/A-07–A-10/A-14) prove Alice/Bob defaults, explicit allowed binding, same-run reuse through queue, handoff, Stop/Resume and restart, and distinct trees for concurrent runs. Changed target conflicts; wrong author, stale generation, unavailable or mismatched source, arbitrary URL/path and escaping links cannot allocate or redirect a tree. No GitHub calls or host build.

### M-29 · Execute and recover without host fallback

**Depends on:** M-28.

**Owns:** LAN, `src/agent/{dev-container,tools}/`, `src/{agent,sessions}/index.js`, `test/{worktree.test,tools.test}.js`, planned `test/container.js`, `README.md`.

**Work:** First prove fixed trusted image availability, rootless non-root writable single-tree mount, resource limits and network denial on owned Ubuntu Docker. C-03/C-05/C-08/C-15/C-19: automate isolated fixture checkout and readiness, dispatch fixed status/diff/build/test operations only via M-28 scope. Exercise the real runner locally with a standalone temporary tree and Docker CLI stand-in (no grants or product authorization bypass); verify operation selection, cancellation and startup refusal before remote integration. Reject repository container config and arbitrary shell, arguments, paths or network. Fence Stop and late results; reconcile owned abandoned containers without removing retained worktrees or restarting stopped runs.

**Done when:** Local + planned `npm run test:ubuntu -- --worktree` (Windows to owned Ubuntu Docker/PostgreSQL; Flows 2–3/5.3; A-01–A-04/A-06/A-09/A-10/A-14) run actual allowlisted operations on two disposable sources without grants. Verify effective UID, bounds, no credentials, sockets, peers or private connectivity. Bob's edits survive removal and restart into a fresh container on Resume. Startup failure, timeout, Stop and forced interruption yield no host fallback or false success; verify owned cleanup including fixture trees only at teardown.

### M-30 · Author question wait/answer and reconnect cursor fallback

**Depends on:** M-18, M-19.

**Owns:** `src/{agent/tools,sessions,store,web}/`, `src/store/postgres/`, `web/app.js`, `test/{tools,http,identity-postgres,browser,postgres}.js`.

**Work:** First prove baseline run-event ordering, waiting release and replay behavior on current fixtures before adding new APIs. C-02/C-03/C-04/C-09/C-10/C-15 with Flow 5.4 and A-15: add AgentTools `session_question {requestId,text}` for the active original run, persist one pending question per run and expose it in run/session reads. Add author-only answer (request-id idempotent) that resumes the same generation unless stopped. Waiting must release execution capacity/FIFO while preserving Stop/Resume fencing and restart durability. Add reconnect `GET` cursor reads that return committed run/note deltas only; when cursor is unknown/compacted, return explicit full-reload instruction instead of fabricated progress.

**Done when:** Local + SQL + Edge (Windows isolated worktree: `npm test`, `npm run typecheck`, `npm run test:browser`; Ubuntu PostgreSQL: `npm run test:ubuntu -- --store-only`; Flows 2/4/5.4; A-01/A-02/A-05/A-07–A-10/A-15) prove author-only question/answer with request replay idempotency, queue release while waiting, restart/Stop fencing, and reconnect delta-vs-reload honesty across browser reconnect and protected HTTP. Invalid cursor/question input 400, anonymous 401, foreign/unadmitted 403, missing run/cursor 404, stale generation or duplicate conflicting request 409, store/outage 503.

### M-31 · HTTPS listener configuration and local proof

**Depends on:** M-30.

**Owns:** `src/web/{index,server}.js`, `scripts/`, `test/{http,identity,identity-postgres,browser,ubuntu}.js`, `README.md`.

**Work:** First prove cert/key fixture handling in local tests and refusal behavior for partial configuration. C-02/C-08 with Flow 5.5 and A-16: add explicit listener mode (`http` or `https`) where HTTPS requires operator-provided cert+key together, keeps host/port bounds, and does not imply public-domain trust. Keep secure-cookie behavior, sign-out CSRF/origin checks and protected routes working over TLS; preserve current HTTP mode unchanged.

**Done when:** Local + SQL + Edge (Windows isolated worktree: `npm test`, `npm run typecheck`, `npm run test:browser`; Ubuntu PostgreSQL planned HTTPS smoke: `npm run test:ubuntu -- --store-only --https`; Flow 5.5 and Flow 3 route protections; A-04/A-05/A-08/A-10/A-16) show successful TLS handshake and protected navigation in HTTPS mode plus hard failure for cert-only/key-only/invalid paths and out-of-policy host/port. Cookies must be secure in HTTPS mode, mutation CSRF checks still reject cross-origin attempts, and protected APIs stay denied after logout/revocation.

### M-32 · Bounded worktree edit policy without branch mutation

**Depends on:** M-29.

**Owns:** `src/agent/{worktree,tools}/`, `src/sessions/index.js`, `test/{worktree,tools,postgres,identity-postgres}.js`, `README.md`.

**Work:** First prove existing M-29 operation fences and retained-tree behavior before adding writes. C-15/C-19 with Flow 5.6 and A-16: add one constrained worktree edit primitive for tracked-file create/update/delete inside the bound repository tree with path containment and size bounds. Keep immutable run repository binding, fixed operation allowlist and non-root networkless execution; explicitly deny branch/commit/push/merge or arbitrary command/path/network inputs.

**Done when:** Local + SQL (Windows isolated worktree: `npm test`, `npm run typecheck`; Ubuntu PostgreSQL+Docker planned integration via `npm run test:ubuntu -- --worktree`; Flows 5.3/5.6; A-01–A-04/A-09/A-10/A-14/A-16) show allowed bounded edits persist in the retained worktree and are visible to allowed status/diff/test/typecheck/build operations, while escaped paths, oversized writes, untracked-target policy violations, branch mutation requests and arbitrary execution inputs fail closed (400/403/409/503 as applicable) with no host fallback.

### M-33 · Discover waiting and blocked runs

**Depends on:** M-27 (home rows), M-30 (durable author wait).

**Owns:** `src/store/discovery.js`, `web/app.js`, `test/{discovery.test,theme-ui.test,identity-postgres,browser}.js` including inline fixtures.

**Work:** First prove the unverified mixed-state round trip: persist repeated, out-of-priority run states including `blocked` in both stores, read them back and reproduce rejected filters and wrong summaries. Verified by inspection: both adapters call `discover`; `sessionMetadata` already preserves first-seen distinct `states`, and comma parsing and any-state matching precede pagination. Extend validation and summary priority per [Flow 5.7](../../design-docs/design.md#end-to-end-flows) without sorting `states`. C-01–C-04/C-09/C-10: retain `GET /api/sessions` and session run reads, `homeParams`/`homeUrl` and lowercase machine values. Show Waiting/Blocked in options, rows and run text. Reuse the Edge blocked-follow fixture to distinguish C-17 status from run state; no new controls, writes or transitions.

**Done when:** Flow 5.7, preserving 3.1, 4.2 and 5.4 (A-02/A-05/A-07–A-09/A-12/A-15). From the isolated Windows root:

- `npm test` and `npm run typecheck` pass. Exercise every summary boundary against reverse run order, duplicates and `empty`; single and comma filters include non-summary matches, exclude unrelated sessions and reject `waiting,bogus` with 400. Retain admission, FIFO and author-only Stop/Resume checks.
- `npm run test:ubuntu -- --store-only` on owned `homeserver-dev` PostgreSQL 17 passes: `discoveryIntegration` compares independent reads with stored run order and the same disk expectations for filters, `states` and `status`.
- `npm run test:browser` passes in disposable Windows Edge: select each state, reload a combined status URL with another filter, follow a result and return without losing filters. Verify labels against actual rows and runs; a waiting run with only a blocked PR follow remains Waiting and absent from blocked-only results. Keep the existing theme/row structural check separate from browser proof.

### M-34 · Find sessions by stored run repository

**Depends on:** M-33.

**Owns:** `src/store/discovery.js`, `src/agent/tools/index.js`, `web/app.js`, `test/{discovery.test,tools.test,browser,identity-postgres}.js` and their inline fixtures. Retain the existing theme/row check unchanged.

**Work:** First prove the unverified mixed-repository round trip on disk and PostgreSQL with a later matching run and a legacy run lacking `repository`; reproduce the unfiltered HTTP result and rejected tool argument. Verified by inspection: protected `GET /api/sessions` forwards `req.query`, Sessions `query` delegates to `list`, both adapters use `discover`, and PostgreSQL `runFrom` restores `c5_runs.repository`. No migration or submission change.

For [Flow 5.8](../../design-docs/design.md#end-to-end-flows) (C-01–C-04/C-09/C-10/C-12/C-15), add optional string `repository` to the labeled home form and `homeKeys` URL round trip, and to the `session_query` schema and scoped argument validation only, not `session_search`. Use the existing task `owner/repo` syntax, **not** task authorization or defaults. In shared discovery, omitted/blank is unrestricted; otherwise match any stored `run.repository` exactly ignoring case. Intersect at session level with existing predicates before pagination, preserving full-session metadata. Never infer from creator, author, text or PRs, grant access or contact GitHub.

**Done when:** Flow 5.8 with 3.1 and 5.7 preserved (A-04/A-05/A-07–A-10). From the isolated Windows worktree root:

- `npm test` and `npm run typecheck` pass. Protected HTTP and scoped tool agree: mixed case and repeated hits return one unchanged row; partial names, legacy-only and empty sessions miss. Valid non-scratch names are queryable even with no hits; malformed nonblank or non-string input fails with safe 400. Compare blank with omission. Retain admission, stale-scope and scratch submission denials; no extra fields, private content or GitHub calls.
- `npm run test:ubuntu -- --store-only` passes on owned `homeserver-dev` PostgreSQL 17. Compare independent `discoveryIntegration` reads against ordered `c5_runs.repository` including NULL and disk expectations. Combine repository with search, participant and waiting/blocked on different runs; a preceding nonmatch must not consume offset or limit. Preserve sort, `matches`, `states` and summary.
- `npm run test:browser` passes in disposable Windows Edge. Submit a repository alongside status, reload, follow an ordinary result link and go Back with both filters and matching rows intact. Clear only repository to restore other rows; malformed input shows an error rather than unrestricted results.

### M-35 · Resume the original SDK session

**Depends on:** M-23 (registry checkpoint), M-30 (durable answer dispatch).

**Owns:** `src/{sessions,agent}/index.js`, planned `test/sdk-resume.test.js` and `test/sdk-lifecycle.js`, `test/identity-postgres.js` and inline fixtures. Reuse existing Store APIs and SQL runner; no schema, UI or live driver changes.

**Work:** First prove the **unverified** grant-free lifecycle with the planned Windows command below. **Verified by inspection:** installed `@github/copilot-sdk` 1.0.34 exposes `resumeSession(sessionId, config)` and empty-mode persistence; `smoke:sdk` is not a no-prompt check. Run the installed client in an isolated credential-free environment with unique empty `c5-` base and working directory, `mode: 'empty'`, `useLoggedInUser: false` and deny permissions. Bound startup and calls, await `start()`, create, disconnect, stop, then restart a fresh client against the same base and resume the exact ID. Never send a prompt or bypass product authentication. Disconnect, stop and verify owned cleanup even on timeout. If unsupported, report the sanitized failing stage as an evidence gap, never a skip/pass or request for grants.

Reproduce today's second `createSession` on continuation. Verified: `Sessions.dispatch` already distinguishes the two prompts and fences events by handle; `Artifacts.listSDK` passes `runId` to `sdkFileList` (disk insertion order, PostgreSQL `ORDER BY ordinal`), but shared readers can see other authors. For [SDK resume](../../design-docs/design.md#decisions) (C-03–C-06/C-09/C-10/C-12/C-15/C-16), resolve the latest durable registration for the exact session, run and immutable actor ID (`operator` standalone) at SDK dispatch, including FIFO drain. Pass that ID privately to AgentAdapter. Fresh runs and confirmed absence use creation with existing registration before send. Preserve every prior registration and reader access.

Use the original author's current client/home and `client.resumeSession` with the same scoped tools, permission restrictions and streaming as creation. Require the requested ID before sending. Keep cancellation effective through lookup, SDK open, registration and disconnect, including immediate reuse while the previous handle retires. Preserve safe failure and queue release; never substitute a different ID, client, Fixture or fresh session on failure. Retain C-07 Fixture behavior and C-17 model-free follow re-enrollment.

**Done when:** Flows 3.1 and 5.4, preserving 4.2 and 5.1 (A-01–A-04/A-07–A-10/A-13/A-15). From the isolated Windows root:

- Planned `node --test test/sdk-resume.test.js` passes: Stop/Resume sends the original task on the incremented generation; a durable answer after restart or queue wait sends only the answer continuation once, including request replay. Pending unanswered questions stay waiting. Exercise a current scoped tool; stale tools and late callbacks cannot mutate. Stop during asynchronous resume prevents send. Ordinary active crash recovers `interrupted` with zero SDK dispatch.
- Prove fresh/empty creation versus lookup failure, conflicting author, revoked credential, missing/rejected known ID and absent/mismatched returned ID. Fail safely without prompt, replacement, older-ID retry or raw error disclosure; subsequent eligible queued work proceeds. `npm test` and `npm run typecheck` pass, retaining registration, file reads, credential rotation and follow checks.
- `npm run test:ubuntu -- --store-only` passes on owned `homeserver-dev` PostgreSQL 17. Extend `questionIntegration` coverage using the real adapter and synthetic admitted users. Compare dispatch from a second instance with independent `c5_runs` and `c5_sdk_files` reads after recovery: multiple IDs for Alice's run, a later unrelated run and Bob's turn must yield only Alice's latest ID, unchanged order/count and no duplicate delivery.
- Planned `node --test test/sdk-lifecycle.js` separately proves exact-ID reopen across clients and rejection of an unknown ID without creation. Record SDK version, lifecycle stages, equality and cleanup results, focused and regression counts and SQL outcome in the log. Keep real runtime evidence separate from doubles and the still-unproven authenticated path.

## Progress log

Immutable [v0.6 history including links to v0.1–v0.5](../../versions/plan-v0.6.md#progress-log).

- 2026-12-20 PLAN UPDATED IN PLACE — parent confirms M-06 at `8507d3bd1888bf254c7a83b0303154a80a654019`, CI `50650326361` succeeded. Saved design and map approved. M-07 / T-16–T-20 designed, not enforced.
- 2026-12-20 T-16 STARTED — arena/c5-mai; pre-change HEAD `8507d3bd1888bf254c7a83b0303154a80a654019`; parent approves T-16 only, owns final commit/push/CI, no commit/PR/live GitHub writes. Baseline offline suite 47/47, typecheck and git diff --check passed; cached Node 24.24.0 available. Existing saved design/plan/map/report edits were already present.
- 2026-12-20 T-16 PROGRESS — failing-first tests exposed missing `pr_open`; implemented a standalone atomic disk PR ledger separate from ordinary session projections, per-run original actor/generation fencing, pending-before-dispatch, find-before-retry, exact private replay digest, exclusive pending/linked ownership and safe redacted external inputs. Added independent test-only simulator and 10 focused cases; registered Fixture/SDK tools without a live default. Simplifier `claude-sonnet-5` (Claude family) found duplicated artifact/PR scope; `prScope` now delegates it. Local quality `gpt-5.3-codex` (GPT-5 family) and security `gemini-4-neon` (Google Gemini family) approved after fixes and final recheck. Cached Node 24.24.0 full offline suite 57/57, syntax and `git diff --check` passed. No commit/PR/live GitHub writes; T-17 not started.
- DECISION: reject dot-prefixed repository names except the canonical GitHub special `.github` name; exact dot segments and deceptive dot-prefixed paths must not become PR links.
- BLOCKER: final reviewed implementation SHA, Linux CI and publication remain parent-owned; this assignment explicitly forbids commit/push/PR and assigns final real remote gates to the parent.
- 2026-12-20 PLANNER RESOLVED — parent explicitly reviewed T-16 and waived the intermediate reviewed-SHA/Linux-CI blocker for the single final version commit; parent owns final gates.
- 2026-12-20 T-16 DONE — parent accepted prerequisite and explicitly waived intermediate publication/CI; T-17 ready.
- 2026-12-20 T-17 STARTED — arena/c5-mai; pre-change HEAD `8507d3bd1888bf254c7a83b0303154a80a654019` (T-16 working tree present); parent assigns T-17 only and owns single final commit/CI. Baseline cached Node 24 offline suite 57/57, typecheck and `git diff --check` passed.
- DECISION: explicit observation exposes top-level `ci` and `state: head_changed` when applicable; metadata retains the immutable linked state plus nested safe observation and never calls the adapter.
- 2026-12-20 T-17 DONE — gate: pass — verified: C-03/C-04/C-07/C-10/C-15/C-17/C-18, A-01–A-03/A-07/A-09/A-10/A-12 — commands: focused 5/5, cached Node 24 offline 62/62, typecheck, `git diff --check` — notes: base `8507d3bd1888bf254c7a83b0303154a80a654019`; parent explicitly waived intermediate SHA/CI for the single final commit and owns final gates; independent simplifier `claude-sonnet-5` (Claude) found no cuts, quality `gpt-5.3-codex` (GPT-5) and security `gemini-4-neon` (Google Gemini) approved. No commit/PR/live writes; T-18 not started.
- 2026-12-20 T-18 STARTED — arena/c5-mai; pre-change HEAD `8507d3bd1888bf254c7a83b0303154a80a654019` (T-16/T-17 working tree present); parent accepts T-17, assigns T-18 only and owns final commit/real gates. Baseline cached Node 24 offline suite 62/62, typecheck and `git diff --check` passed.
- 2026-12-20 PLAN UPDATED IN PLACE — Round 2 parent-approved design. T-16/T-17 retained offline; parent adapter, DEVICE grants, SQL ledger and protected UI present, not verified. T-18 integration underway. Alice readiness pending coordinator; personal Bob forthcoming. No live or publication gate claimed.
- 2026-12-20 ROUND 2 LIVE — Alice `dunalduck0` and Bob `dunalduck2` DEVICE grants persisted in PostgreSQL, independent `GET /user` returned each matching login, Bob's real SDK returned `LIVE`. Alice's real SDK called scoped `pr_open` after permission fix; GitHub PR #3 open at exact SHA `d95a8b0abfcdd45d1154de1ee00b5a71e7d7b375`, session `7eb25228-dc78-42c7-92b1-19ba98f51045`. Independent GitHub GET and protected HTTP for Alice/Bob confirmed URL/SHA. Real PostgreSQL focused reconciliation passed. Offline Edge pending/link verified; no live browser-cookie transfer.
- 2026-12-20 PLAN UPDATED IN PLACE — parent reports [v0.7](../../versions/plan-v0.7.md) pushed at `1b589abe9cefc066102c654d9a59980347fedc84`, CI [50661013288](https://github.com/dunalduck0/archon-lite/actions/runs/50661013288) green; Alice PR #3 operator `github-actions` bot approval and passing test. Not v0.8 proof. M-08–M-15 designed, not enforced.
- 2026-12-20 M-08 STARTED — arena/c5-mai; pre-change HEAD `1b589abe9cefc066102c654d9a59980347fedc84`; parent explicitly approves M-08 only and owns commits/push/PR/live scratch work. Existing documentation edits were already present. Baseline offline suite 68/68, typecheck and `git diff --check` passed on Node 26.13.0.
- 2026-12-20 M-08 PROGRESS — implemented real exact-SHA lifecycle status and registered `pr_status`; `pr_observe` and `pr_status` resolve the linked author's grant while fencing the active reader separately. Added disk/SQL reopening and real-adapter HTTP fixture cases; no GitHub writes or polling. Focused tests 4/4, final offline suite 72/72, typecheck and `git diff --check` passed. Two distinct earlier fixture timing failures each passed isolated reruns; final full suite passed. Optional simplification returned suggestions but runtime did not expose reviewer identity; parent owns final version reviews/CI. No live proof or publication claimed.
- BLOCKER: final reviewed implementation SHA/Linux CI and publication remain parent-owned; this assignment explicitly forbids commit/push/PR and assigns live tests to the parent.
- 2026-12-20 M-08 PARENT ACCEPTED — parent accepts local implementation, focused 4/4, full 72/72 and syntax/whitespace; live SQL/scratch and final version review/CI remain parent-owned, not per-milestone publication blockers. M-09 explicitly approved and may proceed.
- 2026-12-20 M-08 LIVE SQL — parent ran owned real Ubuntu PostgreSQL `scripts/live-signin.js ... --pr-sql` after refreshing M-08 source/test simulator: `PR_SQL verified: lost response, one association, independent reader and revocation`; M-08 SQL independently verifies Bob reading Alice-linked status, persisted state and changed-head reopening. M-12 explicitly approved independently of M-09.
- 2026-12-20 M-08 LIVE SDK — Bob `dunalduck2` called real per-author `pr_status` in Alice's linked session `7eb25228-dc78-42c7-92b1-19ba98f51045`: PR #3 `open`, `ci=passing`, `reviews=COMMENTED,APPROVED`, requests 0, blockers none, SHA `d95a8b0abfcdd45d1154de1ee00b5a71e7d7b375`. Alice's prior stale owned process was recovered without losing the PR; Bob's queued task resumed and completed.
- 2026-12-20 M-12 PARENT ACCEPTED — safe stored PR menu, protected list, HTTP 1/1 and combined 14/14, disposable Edge, syntax/whitespace passed; concurrent M-09 tool registration caused a legacy exact tool-list failure in full suite, assigned back to M-09. Parent owns final CI and live browser correlation.
- 2026-12-20 M-09 PARENT ACCEPTED — focused durable review request 5/5 passed independently, including replay, loss/restart, FIFO waiting/Stop/Resume, real adapter configured reviewer and admission/rollback; legacy tool-list expectation fixed. Parent owns full final suite, SQL, live reviewer eligibility and version CI. M-10 explicitly approved.
- 2026-12-20 M-13 LIVE EDGE DEVICE — separate Windows disposable Edge profiles used the real live Ubuntu sign-in UI and independent `/api/identity`: Alice `dunalduck0` ID `51274745`, Bob `dunalduck2` ID `371530974`. The existing real PostgreSQL grants were separately verified via GitHub `GET /user`. M-13 runner is assigned independently; M-10 merge is assigned independently after M-09 local acceptance.
- 2026-12-20 M-09 LIVE SQL — parent ran owned real PostgreSQL `--pr-sql`: one confirmed configured request across competing Stores, lost response reconciled after restart, no duplicate POST and original author retained; independent SQL assertions passed. The SQL fixture's second PR now uses a distinct branch to avoid the intentional same-fields exclusive association rule.
- 2026-12-20 M-10 PARENT ACCEPTED — gated merge focused 6/6 plus M-09 5/5 passed together; exact SHA, gates, lost result recovery, contention/Stop and production adapter covered. M-11 explicitly approved independently; parent owns final CI/live merge and cleanup.
- 2026-12-20 M-13 STARTED — arena/c5-mai; pre-change HEAD `1b589abe9cefc066102c654d9a59980347fedc84`; parent explicitly assigns M-13, owns commits/push/PR/live and final CI. Existing working-tree edits were already present.
- 2026-12-20 M-10 LIVE SQL — owned real PostgreSQL independently proved lost merge pending then confirmed once across restart; exact PR identity/URL and merged SHA `cccc...` persisted, with one simulated external POST. This is SQL proof, not a live GitHub merge.
- 2026-12-20 M-11 PARENT ACCEPTED — repair focused 4/4 plus M-10 6/6 passed together; distinct attempts across failures, replay without spending, lost reviewer/merge reconciliation and fourth dispatch blocking are covered. M-13 flags/SQL/HTTP focused 2/2 passed; runner implementation remains in progress.
- 2026-12-20 M-11 LIVE SQL — parent ran `node scripts/live-signin.js /home/copilot-dev/arena/c5/c5-78dc4bdcc6094e38b08bc9308f4ac5b0 Ov23lir7EqEd0valI9UY --pr-sql` on owned Ubuntu: competing Stores yielded attempts 1/2/3 plus blocked fourth, replay unchanged, independent SQL confirmed exactly three attempted and four total rows. This is real PostgreSQL with controlled external fixture responses, not live GitHub writes.
- 2026-12-20 M-13 PARENT ACCEPTED — live runner and independent SSH SQL/HTTP/GitHub observers implemented; focused harness 4/4, offline selection, syntax/whitespace passed. Parent independently ran final offline 91/91 and disposable Edge. Real `npm run test:ubuntu -- --live-status --id c5-78dc4bdcc6094e38b08bc9308f4ac5b0 --session 7eb25228-dc78-42c7-92b1-19ba98f51045 --number 3 --refresh --browser-timeout 900000` passed: nonce `c5-03c350175f2f40cc9fa4acb18137ed72`; real SDK runs `6b6f4af8-0cc7-4bec-9291-9842d9f73036,1add337f-9f50-4d36-a50c-5d12727ab754`; intent `dec40201-4932-4cad-b9e6-bdfcf90729c3`; linked PR #3 exact SHA `d95a8b0abfcdd45d1154de1ee00b5a71e7d7b375`. Separate Edge DEVICE identities, HTTP, SQL and GitHub matched; owned Web stopped, PostgreSQL/grants preserved. M-14/M-15 live writes remain separate.
- 2026-12-20 v0.8 PARENT EVIDENCE — `98fb2e2724552d59b0daa201bc1413c64c1021c4`, CI `50670524962` green. Real Alice adapter merged #5 at tested head `ad9e4da647b53b043d0da3a315a10863dc025f5d`, result `74027ddcca88f44d0f3179334e17dbb91ff10bdd`; durable SQL proof separate, not SDK-to-merge. Bob reviewer 422; bot request pending but absent on independent GET. Neither M-14 nor M-15 fully demonstrated.
- 2026-12-20 PLAN UPDATED IN PLACE — parent approves v0.9 design including Bob read-only follow. M-16–M-22 designed, not enforced; implementation approval separate. Parent reports only #3 open and #5 merged on existing Alice heads; preserve both, no enrollment or branch creation. Parent owns publication and live gates.
- 2026-12-20 M-17 STARTED — arena/c5-mai; pre-change HEAD `98fb2e2724552d59b0daa201bc1413c64c1021c4`; parent explicitly approves M-17 only and reports M-16 real PostgreSQL integration passed; existing working-tree changes were present. Parent owns publication and live gates; no commit, push, PR or live GitHub calls.
- DECISION: M-17 legacy T-17 Fixture timing failed once (active instead of completed); the identical isolated check passed (2.8s). No fixture change.
- DECISION: M-17 legacy T-10 Memory Fixture timing also failed once (progress instead of the final result); the identical isolated check passed (0.14s), and the serial targeted suite passed 24/24. No fixture change. Simplifier runtime: `claude-sonnet-5` (Claude family); applied two local duplication reductions, retained distinct scope fencing and test evidence.
- DECISION: M-17 safe next actions are `wait`, `retry`, `signin`, `review` and `stop`; they are observations only, never automatic repair or merge. Local quality `gpt-5.3-codex` (GPT family) and security `gemini-4-neon` (Gemini family) approved with no blocking findings; runtime model IDs verified.
- BLOCKER: M-17 reviewed implementation SHA, Linux CI and final publication remain parent-owned; this assignment explicitly forbids commit/push/PR and assigns real gates to the parent. The M-17 PostgreSQL assertions were added but not run locally; parent previously ran M-16 real PostgreSQL integration successfully.
- 2026-12-20 M-18 STARTED — arena/c5-mai; pre-change HEAD `98fb2e2724552d59b0daa201bc1413c64c1021c4`; parent explicitly approves M-18 only and reports M-16/M-17 implemented. No implementation edits, commit, push, PR or live GitHub calls.
- BLOCKER: M-18 stored follow data is not exposed by its owned Web/Sessions interface. `PullRequests.list` returns only `pr_open` entries; `publicRun` strips `followId`, `publicSession` strips `prFollows`, and confirmed `mergedSha` is stored only on `pr_merge`, which is excluded from the list. `prReaderAccess` returns entries but no follows. M-18 owns `web/{app.js,assets/style.css}`, `src/web/index.js`, and named tests, not Follow core; Web cannot call Store directly under C-01–C-04/C-17. Needs an approved ownership handoff for the read-only Sessions/PullRequests/Store projection, or an explicit M-18 ownership extension. Baseline offline 99/99, focused 14/14, typecheck and whitespace passed; Edge first failed at shared turn-holder wait, identical rerun passed.
- 2026-12-20 PLANNER RESOLVED — parent explicitly extends M-18 ownership to the Sessions/PullRequests/Store read-only projection needed for stored follow state/blocker/next action and confirmed merged SHA through protected PR list, plus Web/UI rendering and author-only controls. This resolves the preceding M-18 ownership blocker; Web remains unable to call Store directly. Parent owns publication and live gates; no commit, push, PR or live GitHub.
- 2026-12-20 M-18 PROGRESS — arena/c5-mai; pre-change HEAD `98fb2e2724552d59b0daa201bc1413c64c1021c4`; resumed explicit M-18 assignment. Baseline offline 99/99, syntax and whitespace green. Failing-first focused HTTP exposed missing `following`; implemented safe public follow projection through disk/PostgreSQL reader access and PullRequests, confirmed merge/tested-head projection, waiting author Stop, stored menu and worst dot. Final focused 9/9, offline 100/100, disposable Edge (standalone and shared), typecheck and `git diff --check` passed. Real PostgreSQL HTTP/SQL assertions were added but not run locally (no Docker); parent owns live gates. No commit, push, PR or live GitHub.
- DECISION: M-18 public `following: true` is the only run marker; raw `followId` remains internal. The PR list exposes allowlisted `follow` plus top-level `mergedSha`/`mergeHeadSha` only for a confirmed merge matching intent, original run/actor and tested head. Legacy standalone navigation remains inert; the protected list never refreshes GitHub.
- BLOCKER: simplification review blocked — `claude-sonnet-5` was explicitly requested, and the fresh simplifier completed static review with no worthwhile cuts, but its runtime explicitly reported model identity not exposed. The actual reviewer family therefore cannot be verified; stopped before independent review or DONE. Parent-owned real SQL/Linux CI/publication remain unverified here.
- 2026-12-20 M-18 PARENT ACCEPTED — parent corrected the integration timing after Resume to respect its persisted wall-clock due time. Owned Ubuntu real PostgreSQL `--pr-sql` passed, including protected HTTP follow state, confirmed merge SHA and original-author controls. Parent independently ran offline 104/104, typecheck, disposable Edge and whitespace after M-19.
- 2026-12-20 M-19 PARENT ACCEPTED — Alice auto-merge shares explicit/automatic request ledger, fences original grant/generation and confirms once; Bob remains read-only. Focused M-19 4/4 and offline 104/104 passed; real owned Ubuntu PostgreSQL race/explicit/automatic dedupe and lost-response restart passed (1/1). Independent quality `gpt-5.3-codex` and security `gemini-4-neon` approved; a concurrent reviewer rerun reported a legacy fixture timing failure, while parent and quality runs passed 104/104. Final version publication/CI remains parent-owned. M-20–M-22 are not started; user requested a checkpoint commit/push before Windows restart.
- 2026-12-20 M-19 STARTED — arena/c5-mai; pre-change HEAD `98fb2e2724552d59b0daa201bc1413c64c1021c4`; parent explicitly approves M-19 and reports M-16/M-17/M-18 implemented, owns real SQL and live/publication, and forbids commit/push/PR/live GitHub. Existing working-tree changes were present. Baseline typecheck/whitespace passed; offline 99/100 with legacy T-17 Fixture timing failure (active instead of completed), identical isolated rerun passed 1/1.
- 2026-12-20 M-19 PROGRESS — failing-first 0/3 exposed absent automatic merge and stale in-flight explicit scope. Implemented eligible Alice follow merge through the existing ledger, fresh exact gates, original grant/generation fencing and uncertain startup reconciliation; explicit/automatic requests dedupe and Bob remains read-only. Added four offline focused cases and an optional real SQL race/restart test in `test/pr-follow.test.js` (`M19_POSTGRES_URL`). Final offline 104/104; typecheck, `git diff --check` and focused syntax passed. Parent owns real SQL and final Linux CI/publication; no commit, push, PR or live GitHub.
- DECISION: M-19 automatic requests reuse the existing explicit operation when present and mark it shared; explicit-only v0.8 distinct requests retain their prior policy. Ambiguous dispatched lookups stay pending for startup reconciliation; only a GitHub-confirmed merge SHA can mark a follow merged. No automatic reviewer request or repair.
- BLOCKER: simplification review blocked — explicitly selected `gpt-5.3-codex`, but the fresh simplifier reported actual runtime model ID/family not exposed; it found no worthwhile cuts and also reported the full base-vs-working unified diff was not available to it. Stopped before independent review or DONE; parent can independently review once. Real SQL was not run locally (parent independently owns it); reviewed SHA/Linux CI/publication remain parent-owned.
- 2026-12-21 M-20 STARTED — arena/c5-mai; pre-change HEAD `feb2ddd3f356c01f5602d7925ea79e9e7ecacfdc`; parent explicitly approves M-20 only and resumes after interrupted sync; M-13 PARENT ACCEPTED in the active and saved v0.8 plan. Baseline `npm test` 104/104, `npm run typecheck` and `git diff --check` passed. No live GitHub, browser, commit, push or PR; parent owns real preflight and publication.
- 2026-12-21 M-20 PROGRESS — failing-first focused 0/6 exposed missing follow flags/grant/scratch functions; final focused 8/8, `npm test` 112/112, `npm run typecheck` and `git diff --check` passed. Implemented read-only follow preflight: both stored DEVICE grants with sanitized per-account expiry, owned ready PostgreSQL/listener/key checks without creation, exact existing refs versus main, full PR history and Alice/Bob policy, no candidate exit 2, no browser/SDK/GitHub writes/ref creation or pre-existing cleanup. Parent reports existing Alice/Bob DEVICE grants expired (03:23:26.969Z / 03:24:30.221Z); offline tests model those exact values without live calls. No commit, push, PR or live GitHub/browser was run.
- BLOCKER: M-20 simplification review blocked — explicitly selected `claude-sonnet-5`, and the fresh reviewer completed full read-only inspection with no worthwhile cuts, but runtime did not expose its actual model ID/family, so a different-family reviewer cannot be verified. Stopped before independent review or DONE; parent may independently review and owns real preflight/publication.
- 2026-12-21 M-20 PARENT REVIEW — independent quality `gpt-5.3-codex` and security `gemini-4-neon` reviewed; quality identified a grant expiry race, fixed by safe per-account expiry recomputation on credential failure. Parent owns real preflight/publication and Bob's manual sign-in is queued for morning; Alice remains blocked at the token limit.
- 2026-12-21 M-20 REAL PREFLIGHT — owned Ubuntu returned `grant_unavailable` (expected exit 1), PostgreSQL ready and same volume present; per-account expiry Alice `2026-12-21T03:23:26.969Z`, Bob `2026-12-21T03:24:30.221Z`. No GitHub mutation/sign-in, no cleanup of existing resources. Offline 112/112, typecheck, whitespace and focused fix 12/12 passed; quality reapproved fix.
- 2026-12-21 M-20 PUBLISHED — parent reports `6824811`, CI [50771068679](https://github.com/dunalduck0/archon-lite/actions/runs/50771068679) green. Refusal evidence only, not a live follow.
- 2026-12-21 PLAN UPDATED IN PLACE — retained live holds and M-21/M-22; added grant-free T-21 runner integration and independent M-23–M-29 after saved approval of Flow 5 and repository authority. Designed, not enforced; implementation requires explicit approval.
- 2026-12-21 M-23 STARTED — arena/c5-mai; pre-change HEAD `68248113839fc8b66adefd977de03fd65d7f4580`; parent explicitly approved M-23–M-25, owns publication and integration wiring. Baseline `npm test` 112/112 and `npm run typecheck` passed.
- 2026-12-21 M-24 STARTED — arena/c5-mai; M-23 registry and M-24/M-25 rendering implemented together under the explicit parent assignment.
- 2026-12-21 M-25 STARTED — arena/c5-mai; focused registry/tree/preview checks were red first, then green; parent owns browser integration and final gates.
- DECISION: SDK file selectors accept stable opaque IDs or registered relative paths; duplicate original paths require the deterministic collision display name. HTML source remains unredacted and separate; static preview allows sanitized intentional new-tab links but no scripts, same-origin access or remote resources.
- 2026-12-21 M-23/M-24/M-25 PROGRESS — focused `node --test test/sdk-files.test.js test/agent-sdk-files.test.js` 7/7; `npm run typecheck` and `git diff --check` green. Baseline full suite was 112/112; subsequent parent T-21 integration failed in full runs at disk `Store.commit` (isolated Bob 1/1 passed). Parent-owned HTTP integration initially failed 403 vs 401 and then passed in focused 7/7.
- BLOCKER: simplification review blocked — explicitly selected `gpt-5.3-codex`; fresh reviewer found no worthwhile cuts but runtime did not expose its actual model ID/family, so different-family review cannot be verified. Stopped before independent review or DONE. Parent owns publication and live gates; no commits/push/PR/live GitHub.
- 2026-12-21 M-26 STARTED — arena/c5-mai; pre-change HEAD `68248113839fc8b66adefd977de03fd65d7f4580`; parent explicitly approves M-26/M-27 and owns publication; this turn takes M-26 first. Baseline `npm test` 112/112, `npm run typecheck` and `git diff --check` passed on Node 26.13.0; existing documentation and concurrent scripts edits were present. No target edits, commit, push, PR or live GitHub.
- 2026-12-21 M-26 PROGRESS — failing-first theme checks 0/2, then focused 2/2; disposable Edge `npm run test:browser` passed, including standalone/shared and existing PR checks; owned syntax and whitespace passed. The separate new request asks to wire SDK Files in `web/app.js`; M-23 (prerequisite for M-24) has no unsuperseded DONE in this plan, and M-24 (prerequisite for M-25) has none either, so SDK wiring was not edited.
- BLOCKER: M-26 simplification review blocked — explicitly selected `claude-sonnet-5`; the fresh reviewer completed full read-only inspection and found no worthwhile cuts, but runtime did not expose its actual model ID/family. Stopped before independent review or DONE; parent owns publication.
- 2026-12-21 M-27 STARTED — arena/c5-mai; assigned HEAD `65683ef5cd68cd5a8ec1b4eec7c5d18c4b7bf772`; parent explicitly approves M-27 plus M-24/M-25 browser wiring, waives milestone DONE log sequencing for this parallel assignment, and manages reviewer identity. Existing M-26 theme work remains in the same worktree; no commit, push, PR or live GitHub.
- 2026-12-21 M-28 STARTED — arena/c5-mai; pre-change HEAD `65683ef5cd68cd5a8ec1b4eec7c5d18c4b7bf772`; parent explicitly approves M-28/M-29 and owns wiring/publication. Baseline `npm test` had 121/122 (unrelated `T-21 bob` Storage unavailable, repeated in isolation); `npm run typecheck` and `git diff --check` passed. Docker is unavailable on Windows. No commit, push, PR, target edits or live GitHub.
- 2026-12-21 M-28/M-29 PROGRESS — implemented isolated retained worktrees, fixed tool registration, Docker non-root/networkless execution and cleanup, and failing-first local tests; focused worktree plus parent binding: 7 passed, 1 real-Docker skipped locally; syntax and whitespace passed. Parent owns real Ubuntu proof and publication. No commit/push/PR/live GitHub.
- BLOCKER: simplification review blocked — explicitly selected `claude-sonnet-5` (Claude family), but the fresh reviewer completed inspection and reported actual runtime model identity/family not exposed; stopped before independent review or DONE. Full offline suite had unrelated T-21 Bob Storage unavailable and M-27 rail assertion failures; local Docker unavailable.
- 2026-12-21 M-23–M-29 checkpoint — offline 133/134 (one Windows Docker skip), typecheck and disposable Edge passed; real owned Ubuntu PostgreSQL `--store-only` passed including registry immutability and Bob reader; real owned Ubuntu Docker passed separate Alice/Bob source trees, Bob edits through instance/container restart, status/diff/test/build/typecheck, UID `1000:1000`, no network/credentials/socket and owned cleanup. Parent independent quality review found a transient duplicate test declaration; fixed and reran syntax. M-21 Bob manual sign-in remains queued; M-22 Alice remains at GitHub token limit. No live GitHub operation or fresh sign-in.
- 2026-12-21 T-21 Windows atomic rename hardening — a rerun exposed transient `EPERM` replacing the same session file; bounded `EPERM`/`EBUSY` retries preserve persistent failure and atomic replacement. Added focused disk test.
- 2026-12-21 M-28/M-29 VERIFICATION — latest `npm test` 132/134, 1 skipped (local Docker), 1 unrelated T-17 fixture timing failure, repeated in isolation (active vs completed); earlier runs showed unrelated T-21 Bob Storage unavailable and M-27 assertion. Latest `npm run typecheck` exposed parent concurrent duplicate `bobRun` in `test/identity-postgres.js:346`; owned `node --check src/agent/worktree.js`, tools, test and `git diff --check` passed. No commit/push/PR/live GitHub.
- 2026-12-21 PLAN UPDATED IN PLACE — parent approved exact M-30 scope (author `session_question`, author-only idempotent answer, waiting release/fencing, stored question/answer visibility, reconnect cursor delta-or-full-reload honesty) and requested M-31 HTTPS and M-32 bounded edit-policy slices next while M-21/M-22 remain human-gated; checkpoint reference `3a7e8c8`. Added M-30/M-31/M-32 roadmap and milestones; no new GitHub sign-in requested.
- 2026-12-21 M-30 STARTED — arena/c5-mai; pre-change HEAD `3a7e8c8461992656f388ee7ed30849ecf6675ea3`; parent explicitly approves M-30 and owns commit/push/CI, no commit/PR/live GitHub. Baseline `npm test` 134 passed/1 Docker skip, typecheck and whitespace passed. Focused failing-first 0/3: missing tool, cursor and protected route.
- 2026-12-21 M-30 PROGRESS — focused 3/3; full offline 144 passed/1 Docker skip; typecheck, whitespace and disposable Edge passed, including author-only answer, reconnect fallback and draft preservation. Added real PostgreSQL integration for durable question/answer, ordinary active/waiting recovery and bounded compaction; parent owns rerun/publication. No commit, push, PR or live GitHub.
- DECISION: PostgreSQL `jsonb` question arrays must be explicitly JSON-stringified; node-postgres otherwise serializes JavaScript arrays as PostgreSQL array literals (`22P02`). Removed temporary SQL diagnostics after identifying the error.
- DECISION: PostgreSQL recovery must use `blocker IS DISTINCT FROM 'author_answer'` for waiting runs; SQL `NOT (... AND blocker=...)` yields NULL for ordinary legacy NULL blockers and incorrectly preserves waiting.
- BLOCKER: simplification review blocked — explicitly selected `claude-sonnet-5`; fresh reviewer found no worthwhile cuts but runtime did not expose actual model ID/family. Parent owns independent review and publication; no DONE.
- 2026-12-21 M-29 DONE — parent explicitly accepts implementation checkpoint `3a7e8c8` and real owned Ubuntu Docker proof, waives prior optional model-identity reporting and supersedes the old simplifier blocker. M-32 dependency is satisfied; M-32 and M-31 are independently implementable while M-30 is in progress, with non-overlapping file ownership.
- 2026-12-21 M-32 STARTED — arena/c5-mai; pre-change HEAD `3a7e8c8461992656f388ee7ed30849ecf6675ea3`; parent explicitly approves M-32 independently of M-30 and owns wiring/publication. No commit, push, PR or live GitHub.
- BLOCKER: M-32 simplification review blocked — explicitly selected `claude-sonnet-5`; reviewer completed inspection and found no worthwhile cuts, but runtime did not expose actual model ID/family. Parent owns independent review, integration and publication; no DONE.
- 2026-12-21 M-31 PROGRESS — explicit HTTPS transport with cert/key together, safe HTTP default, secure-cookie/HSTS/CSRF handling, and operator `--store-only --https` wiring added. Focused local and owned Ubuntu 3/3 plus disposable Edge HTTPS protected navigation passed. Combined owned PostgreSQL plus TLS initially failed during M-30 in-progress recovery edits (ordinary active run became waiting); rerun after M-30 settles.
- 2026-12-21 M-30/M-31/M-32 PROGRESS — real owned PostgreSQL plus HTTPS passed after fixing JSONB arrays and NULL-blocker recovery; disposable Edge baseline and HTTPS passed; real owned Ubuntu Docker proved Bob `worktree.edit` persisted across new worktree/container while Alice remained isolated. Parent owns publication; M-21/M-22 remain human-gated.
- 2026-12-21 M-30/M-31/M-32 DONE — parent independently reviewed the integrated fences, SQL null handling and HTTPS listener; full offline 145 passed/1 local Docker skip, typecheck and whitespace passed, disposable Edge baseline/HTTPS passed, and owned Ubuntu SQL+HTTPS and Docker proof passed. Optional simplifier model-identity reporting is waived; M-21/M-22 remain human-gated.
- 2026-12-21 PLAN UPDATED IN PLACE — parent proxy approved Flow 5.7 at reported baseline `a192c71`. M-33 planned only; parent owns independent review and commit/push on `arena/c5-mai`, no PR.
- 2026-12-21 M-27 DONE — parent accepts published `3a7e8c8` rail/avatar/logout and URL-backed home navigation plus disposable Edge and prior focused checks; optional model-identity reporting is waived, superseding the old M-27 blocker. M-33 prerequisite is satisfied.
- 2026-12-21 M-33 DONE — parent independently reviewed shared discovery precedence, ordered distinct states and browser data labels; offline 148 passed/1 local Docker skip, typecheck/whitespace and disposable Edge passed; real owned Ubuntu PostgreSQL `--store-only` passed. Parent owns publication; M-34 may start.
- 2026-12-21 M-34 DONE — parent independently fixed the legacy real-SQL fixture's missing required mode/createdAt and reran owned Ubuntu PostgreSQL `--store-only`; offline 151 passed/1 local Docker skip, typecheck, whitespace and disposable Edge passed. Independent quality/security reviews found no issues. Parent owns publication.
- 2026-12-21 M-33 STARTED — arena/c5-mai; pre-change HEAD `a192c71d7e79301371882427c65bbc0ba1055d3f`; parent explicitly approves M-33, owns real SQL and publication, no PR. Baseline offline 145 passed/1 Docker skip, typecheck and whitespace passed.
- 2026-12-21 PLAN UPDATED IN PLACE — parent proxy approved Flow 5.8 repository discovery. M-34 planned only, held until M-33 DONE. Parent owns commit, push and CI; no PR.
- 2026-12-21 PLAN UPDATED IN PLACE — parent proxy approved Flow 3.1 SDK resume. M-35 planned only against the registry checkpoint and durable answers. Installed API inspected; grant-free runtime proof pending. No new live gates or publication.
- 2026-12-21 M-35 STARTED — arena/c5-mai; pre-change HEAD `97f304594ba6ba6cf0b8bd82d7824fdd1da1ab3c`; parent explicitly assigns SDK resume only and owns docs/publication. Existing working-tree changes preserved; no commit, push or PR.
- BLOCKER: M-35 simplification review blocked — explicitly requested `claude-sonnet-5`; reviewer found no worthwhile cuts, but runtime did not expose actual model ID/family. Parent owns independent review and publication; no DONE.
- 2026-12-21 M-46 — known GitHub feedback resumes the original SDK and bounded `pr_repair` edits under the original author. A prior blocked merge can be repaired; lost push retry reuses the tested head. Focused tests pass; offline 176 passed/1 optional Docker skip; typecheck/whitespace passed; real owned Ubuntu PostgreSQL verified durable dispatch/replay and FIFO acceptance order. Live GitHub and authenticated SDK continuation remain separate.
- 2026-12-21 M-50 — real product Alice/Bob SDK edits, retained Docker tests, Git commits/pushes, GitHub PR opens and cross-author protected readers; Alice real CI failure resumed the original SDK across process restarts and repaired the same PR, with fresh exact-SHA passing GitHub `test`. Followed recovery now preserves active scope and replays an interrupted pending repair; own confirmed repair can explicitly advance observation to its new SHA without changing the immutable initial association. Offline 190 passed/1 optional local Docker skip, typecheck/whitespace passed. [Verbatim live output](../../versions/evidence/live-product.log); eligible reviewer/merge remains separate.
- 2026-12-21 M-51 — linked GitHub review-thread reply/resolve and replay are wired through `pr_repair`; original Alice SDK repaired linked feedback with an explicit same-episode continuation, then product durable follow auto-merged #24 at exact SHA `997502cf68c6b7a7aab3e888a62306d503f3a7f6`, merge commit `8b25cfc8ec8ac616a28bc7d6246f6d262104a128`. Bob’s protected reader observed merged; Bob’s fresh #4 real SDK exact SHA `8c2389bc921a398c52be848244b8e5f5ec866570` passed required `test` and Alice’s protected reader saw `waiting` without blocker, auto-merge false. Bob #3’s changed head from scratch setup correctly blocked. Offline 194 passed/1 optional local Docker skip; typecheck/whitespace passed. [Repair](../../versions/evidence/live-thread-main.log), [Alice merge](../../versions/evidence/live-merge.log), [Bob SDK](../../versions/evidence/live-bob.log), [Bob reader](../../versions/evidence/live-bob-observe.log).
- 2026-12-21 M-52 — real Bob SDK fourth repair boundary, lost real GitHub PR-open and merge responses reconciled exactly once, real Alice/Bob queued/shared author question/controls and simultaneous sessions, real SDK-authored files in Bob’s protected HTTP/Edge, and real three-PR red menu with GitHub tabs. Offline 195 passed/1 optional local Docker skip; typecheck/whitespace passed. [Fourth](../../versions/evidence/live-fourth.log), [lost open](../../versions/evidence/live-loss.log), [lost merge](../../versions/evidence/live-loss-merge.log), [shared SDK](../../versions/evidence/live-other.log), [capacity](../../versions/evidence/live-capacity.log), [menu](../../versions/evidence/live-menu-observe.log), [Edge menu](../../versions/evidence/live-menu-edge.log), [Edge files](../../versions/evidence/live-files-edge.log).
- 2026-12-21 M-52 recovery — real owned process `SIGKILL` preserved Alice’s unanswered SDK question and Bob’s stopped run; explicit Alice answer resumed the same SDK ID. Bob #7 original SDK tested retained Git HEAD after prior owned Docker removal in a new container, and real GitHub blocker survived explicit Stop/Resume. [Crash](../../versions/evidence/live-crash.log), [restart](../../versions/evidence/live-crash-recover.log), [Docker](../../versions/evidence/live-container.log), [blocked controls](../../versions/evidence/live-blocked-control.log).
