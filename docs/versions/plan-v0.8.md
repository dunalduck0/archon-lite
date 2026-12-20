# Archon-Lite v0.8

**Goal:** Follow a linked scratch PR through [status, review requests, bounded repair and confirmed merge](../../design-docs/design.md#end-to-end-flows) without transferring authority or repeating uncertain writes.

## Execution policy

One review unit per milestone after explicit implementation approval. Parent alone owns snapshots, report, commits, push and CI; no agent publication PRs. Follow [Environments](../../../AGENTS.md#environments) and [scratch boundaries](../../design-docs/design.md#decisions): product DEVICE grants only, Alice and personal Bob only, existing `c5/...` → `main`. Only the human Alice operator runs the review workflow, never the agent. No managed account, host credentials, copied tokens, reviews/comments by product, code repair, branch pushes, host builds, CI triggers or dev containers.

Commands start at the isolated Windows worktree root, Node 24 after `npm ci`. **Local** = `npm test` and `npm run typecheck` (syntax). **SQL** = `npm run test:ubuntu -- --store-only` via strict SSH/scp to `homeserver-dev` with real PostgreSQL 17. **Edge** = `npm run test:browser` on Windows loopback with disposable profiles and temporary disk. Serialize overlapping files and fixed ports; start with a failing case. Reuse `c5-` ownership checks, refuse collisions, await SQL readiness and Web `/health` before interaction. In finally verify removal of owned processes, listeners, staging, data, grants, profiles, container and volume even on failure; unknown cleanup fails. Record only sanitized IDs, SHA, statuses, counts and timings.

## Test approach

Offline Node for adapter responses, tool scope, structural boundaries and disk replay; real PostgreSQL for contention, admission, rollback and restart; HTTP and Edge for protected navigation and rendering. Only external GitHub API, OAuth and CopilotSDK client stand-ins; labeled Fixture only in deterministic tests. [CI](../../../.github/workflows/ci.yml) runs `npm ci` and `npm test --if-present`, not live proof.

Parent coordinator owns real DEVICE/SDK scratch runs with Alice and Bob. Pair each requirement with live evidence on its actual surface, including independent SSH SQL, HTTP, Edge and GitHub observations. Missing conditions stay pending; doubles, historical results and local HTTP cannot prove live behavior or HTTPS.

**Verified by inspection:** [v0.7 design](../../versions/design-v0.7.md) and [M-07 / T-16–T-20 snapshot](../../versions/plan-v0.7.md#progress-log) distinguish delivered evidence from planned runs. Sessions attaches GitHubPR; `observe` currently passes the reader, both Stores import `protectPR`, and the Ubuntu observer requires stand-in OAuth. `live-signin.js` assumes PR #3 in its API check and can create commits/refs; neither path is v0.8 proof. **Unverified:** first proofs for schema reuse, waiting/Resume, real deployment and scratch conditions are assigned below.

## Roadmap

Start read-only. Prove the write ledger on reviewer requests before merge, then reuse both outcomes for the repair budget. The menu can proceed once status exists. Separate live sign-in and observation from irreversible recovery exercises so a failed preflight cannot consume a scratch head.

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
  subgraph Scratch["Live scratch"]
    M13["M-13 · Independent readers"]
    M14["M-14 · Recover open and request"]
    M15["M-15 · Recover merge at the limit"]
  end
  M07 --> M08
  M08 --> M09
  M09 --> M10
  M10 --> M11
  M08 --> M12
  M12 --> M13
  M13 --> M14
  M09 --> M14
  M14 --> M15
  M11 --> M15
```

## Milestones

References: [contracts and replay rules](../../design-docs/design.md#components-and-contracts), [Flows 1–3](../../design-docs/design.md#end-to-end-flows), [invariants](../../design-docs/design.md#architecture-invariants). Each unit owns its focused checks and setup with its outcome. **Lifecycle files** = `src/{pull-requests,sessions,store}/`, `src/agent/tools/`, `test/{pull-requests.test,pr-observation.test,pr-simulator,identity-postgres}.js`. **Live files** = `scripts/{live-signin,ubuntu,ubuntu-remote}.js`, `test/{ubuntu,harness.test}.js`, `README.md`. New flags below are planned, not available today.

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

**Depends on:** M-09, M-13.

**Owns:** Live files.

**Work:** First confirm unused existing scratch heads, eligible configured reviewer and ability to interrupt delivery of a real reply without substituting GitHub data. C-03/C-04/C-08/C-09/C-11–C-13/C-15/C-17/C-18: extend the live driver with controlled response loss after creation and request, Stop, concurrent explicit replay, Web/SQL restart and independent remote counts. Exercise unavailable lookup, ambiguity and definitive absence without manufacturing evidence.

**Done when:** Local + planned `npm run test:ubuntu -- --live-request` (Flows 1–3; A-01–A-10/A-12–A-14) correlate pending then one exact link and one configured request through M-13 observations. Uncertain absence prevents retry; stopped stays stopped, handoff and revoked authority cannot write, and pending request is not approval.

### M-15 · Confirm a live merge after bounded recovery

**Depends on:** M-11, M-14.

**Owns:** Live files.

**Work:** First verify suitable real CI/review failure states, changed-head evidence, merge permissions and operator availability before consuming a mergeable head. C-01–C-06/C-08/C-09/C-11–C-13/C-15/C-17/C-18: reuse live interruption and correlation for distinct recoverable failures, third-attempt wait, operator-only review and lost merge response. Use separate existing scratch cases where outcomes are mutually exclusive. Recheck gates, never rely on historical PR #3 approval.

**Done when:** Local + planned `npm run test:ubuntu -- --live-merge` (Flows 1–3; A-01–A-10/A-12–A-14) show durable counts across restart, no fourth repair, no merge on stale/failing/unknown required gates or requested changes. Alice's passing test, one approval and up-to-date head permit explicit merge; GitHub confirms one merged result matching the tested head and recovered Edge/HTTP/SQL state. Missing real negatives or cleanup evidence leave the run incomplete.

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
