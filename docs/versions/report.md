# c5 arena report

The branch is `arena/c5-mai`, based on `origin/arena/base`. The read-only destination is `docs/target/design-v1.0.md` and `docs/target/ui-v1.0.md`.

## Independent v1 checkpoint: test-only stand-ins and SDK resume

- Independent 97f3045 review: corrected 15 over-claims; Ubuntu 26.04.1 LTS was independently verified by strict SSH and committed verbatim. The current conformance is 95 real / 34 stand-in / 22 missing; live GitHub and human-gated rows remain separate.
- M-35: explicit Stop/Resume and durable author-answer continuation reuse the latest registered SDK ID under the original author; registry failure or a known ID rejection never falls back to a new session. Ordinary active crash remains interrupted. The installed SDK 1.0.34 reopened the exact ID across clients without a model call or GitHub sign-in.
- Fixture agent, synthetic OAuth/roster and test server now live under `test/`; production rejects fixture and stand-in configuration and removes global host-token fallback. CI now runs disposable Edge and the grant-free SDK lifecycle in addition to offline tests.
- Evidence: [offline](evidence/offline.log), [Edge cross-session link](evidence/edge.log), [SDK lifecycle](evidence/sdk-lifecycle.log), [Ubuntu host](evidence/ubuntu-26-host.log). Offline: 161 passed/1 optional local Docker skip. Real disposable Edge passed; real owned Ubuntu PostgreSQL `--store-only` passed; `npm run typecheck` and whitespace passed. No fresh GitHub sign-in or live write was invoked.
- M-36: original-author Stop now accepts blocked runs, cancels/fences stale callbacks and preserves explicit Resume. The blocked state itself was fixture input; product HTTP and disposable Edge controls were exercised. CI Edge installation was changed from Playwright’s unsupported Ubuntu 26 ffmpeg dependency to direct Microsoft Edge apt setup; CI [50802893733](https://github.com/dunalduck0/archon-lite/actions/runs/50802893733) passed including Edge.
- M-37: SDK completion no longer imposes 60 seconds. The installed SDK 1.0.34 supports an unbounded timer through `Infinity`; explicit Stop still aborts and fences it. Global measured concurrency remains missing.
- M-38: fixed `worktree_commit` commits explicit retained paths under the verified original GitHub author; `worktree_push` uses that author’s grant, a clean exact tested HEAD and a `c5/` scratch branch only. A real local Git commit and injected Git push prove gating; no live GitHub write occurred. Push intent/outcome is not yet in the durable PR ledger.
- M-39: `pr_repair` accepts bounded model-selected edits for known CI/review failures, applies them to the original worktree, commits/tests and pushes the same branch; retries replay the same digest. The focused test injects the worktree; automatic feedback-to-model dispatch and live repair remain unproven.
- The intermittent T-17 fixture timing failure was stabilized by awaiting the terminal callback’s committed promise instead of polling disk state every 10ms. Full offline: 165 passed/1 optional local Docker skip; typecheck and whitespace passed.
- M-40: disk and PostgreSQL recovery preserve ordinary active runs only when their original author’s SDK ID is durable; Sessions resumes that exact ID with a reconciliation prompt. Unregistered runs remain interrupted. The focused SDK test is injected; owned Ubuntu PostgreSQL independently verifies registration and exact-ID restart without an authenticated model continuation.
- M-41: global scheduler measures available CPU parallelism and free memory (256 MiB per run), keeps excess work queued, and releases queued sessions after Stop/terminal/question/follow capacity release. Focused injected scheduler proves cross-session behavior; no live model load claim.
- M-42: shared production defaults to HTTPS and rejects HTTP; standalone and injected OAuth keep HTTP. Existing live process is untouched.
- M-43: operator backup/restore copies protected grant key, retained worktrees and SDK homes; PostgreSQL custom dump/restore is real on owned Ubuntu. Integrity is verified before restore and existing targets are refused.
- M-44: durable fixed verification events prevent a model’s final success from overriding failed/unverified worktree tests or pending/blocked GitHub merge. Passing tests and confirmed merge permit completion.
- M-45: Git push records pending/confirmed intent in durable replay and reconciles a lost response with exact remote branch head before retry; PR repair shares the same path. No live GitHub write is claimed.
- M-46: known CI failure or changes-requested feedback resumes the original SDK under the original author, once per blocker/head and at most three times; it keeps model scope active through bounded edits, exact-commit testing and same-branch push. The same repair request reconciles a lost push without re-editing or re-committing. Review text is bounded and redacted; it is untrusted data, not tool authorization. Offline: 176 passed/1 optional local Docker skip; typecheck/whitespace passed. Real owned Ubuntu PostgreSQL independently verified durable dispatch/replay and the FIFO race without assuming submission invocation order. [Offline](evidence/offline.log), [Ubuntu SQL](evidence/ubuntu-feedback.log). Live GitHub/SDK continuation remains unproven.
- M-47: `pr_repair` can answer linked PR questions without edits or consuming a repair attempt; comments are bounded/redacted, durable pending/confirmed and reconciled by exact original author/body. The real GitHub adapter is exercised with controlled HTTP and real owned Ubuntu PostgreSQL verifies stopped-run recovery. Offline 179 passed/1 optional Docker skip; no live GitHub write is claimed.
- M-48: a retained worktree author mismatch or a GitHub comment response naming another author durably suspends new admissions and GitHub writes, including Git push; reads and existing admissions remain available. No automatic reset; operator verification is required. Offline: 182 passed/1 optional Docker skip; real owned PostgreSQL separately proves durable suspension. [Offline](evidence/offline.log), [Ubuntu SQL](evidence/ubuntu-feedback.log).
- M-49: explicit refresh/expiry is supported only when GitHub supplies it; historical classic grants ignore self-imposed 8h expiry. Read-only GitHub `/user` returned 200 for Alice/Bob and real per-author SDK returned `LIVE` for both without new sign-in; Alice #3 remains open, CI passing, branch gate unknown. Read-only M-20 preflight found no eligible candidate: Bob has no `c5/` heads; Alice’s two are consumed (#3 and #5). [Grant probe](evidence/grant-probe.log), [live outputs](evidence/live-grants-sdk.log). Operator repository policy now admits generic configured members and opt-in automatic merge; protected Windows routes work from hidden checkout paths. Real owned Ubuntu PostgreSQL proved dump/restore with protected key and retained Git edit, restore fence held until zero-outstanding reconciliation, measured 8 CPU slots, queued cross-session release, and real Docker actor mismatch → SQL `isolation` → 503 HTTP test wrapper and 200 protected product read → new-Store restart. [Per-check host evidence](evidence/ubuntu-host-proof.log). No live write; end-to-end follow/merge remains unproven.
- M-50: real Alice/Bob SDKs authored disposable edits through the product, tested in real Ubuntu Docker, committed and pushed exact SHAs, and opened [dunalduck0/archon-lite-arena#24](https://github.com/dunalduck0/archon-lite-arena/pull/24) and [dunalduck2/archon-lite-arena-bob#3](https://github.com/dunalduck2/archon-lite-arena-bob/pull/3). Both follow and cross-author protected readers were real. Alice’s intentional CI-only failure `e78d206f036107862ab17aa06523cc2fdc70884b` triggered feedback; the original SDK `1efa03da-74ec-4d51-86d4-19434fc4b009` resumed through process restarts, repaired the same PR and pushed `f7ff1b325d92639da5ab0c943ec47e6acc2a426a`; GitHub’s exact required `test` passed. Bob’s SHA `afa46e42d45e33ea3aa4ee90ab64e0f05fd090c8` waits with configured CI unknown. A followed recovery stale scope and an overlong auto-merge request ID were fixed; the raw output preserves failed attempts. Eligible reviewer/merge remains separate. [Verbatim product proof](evidence/live-product.log).
- M-51: original Alice SDK repaired linked Copilot review feedback and replied/resolved through product `pr_repair`, including an explicit continuation of the same third repair episode. Final SHA `997502cf68c6b7a7aab3e888a62306d503f3a7f6` passed required GitHub `test` and scratch arena approval; product durable follow automatically merged [dunalduck0/archon-lite-arena#24](https://github.com/dunalduck0/archon-lite-arena/pull/24) at `8b25cfc8ec8ac616a28bc7d6246f6d262104a128`. Bob’s protected reader observed exact SHA and durable `merged`; optional Copilot check was still pending at merge, not a required gate. Bob #3’s explicit scratch CI setup changed its head and correctly blocked it; fresh real Bob SDK [dunalduck2/archon-lite-arena-bob#4](https://github.com/dunalduck2/archon-lite-arena-bob/pull/4) retained SHA `8c2389bc921a398c52be848244b8e5f5ec866570`; Alice’s protected reader saw `ci:passing`, `follow:waiting`, no blocker, and Bob’s auto-merge remains false. Bob’s owner grant enabled Actions approval for the scratch repo, and the arena workflow approved #4. Followed completed runs now restore waiting only while their durable follow is still open; merged follow remains terminal. Offline 194 passed/1 optional local Docker skip; typecheck/whitespace passed. [Final repair/reply/resolve](evidence/live-thread-main.log), [Alice merge/reader](evidence/live-merge.log), [Bob SDK/open](evidence/live-bob.log), [Bob protected convergence](evidence/live-bob-observe.log).
- M-52: real Bob #4 original SDK used three distinct failing local repair attempts and then was durably denied its fourth (`attempt_limit / attempt 3`). Bob #5 original SDK opened GitHub PR #5 at `5e3247c69ad05277c0623ee837eaa18d4a9f0dbc`; the real 201 response was dropped after PostgreSQL `pending / dispatched:true`, and the identical retry found exactly one remote PR. The same SDK later explicitly merged Bob #5: real GitHub 200 / merge SHA `0f6648a847cdb2d8970e1a32df8b8cfa0c265f78` was dropped after pending dispatch, and identical retry confirmed the same SHA once. Real Alice/Bob shared question/answer, Bob queued while Alice was active, Bob Stop returned 403, explicit Alice Stop/Resume and note/Memory retry, plus distinct simultaneous Alice/Bob runs were recorded. Real SDK-authored Markdown was read by Bob through protected HTTP and disposable Edge. Bob #4/#6/#7 opened as three real GitHub tabs from Edge; #7’s original GitHub `test` failed and product auto-repaired it; the latest menu was red/blocked due #4 branch conflict and #7 changes requested. Offline: 195 passed/1 optional local Docker skip. [Fourth](evidence/live-fourth.log), [lost open](evidence/live-loss.log), [lost merge](evidence/live-loss-merge.log), [shared SDK](evidence/live-other.log), [capacity](evidence/live-capacity.log), [menu](evidence/live-menu-observe.log), [menu Edge](evidence/live-menu-edge.log), [file Edge](evidence/live-files-edge.log).
- M-52 also `SIGKILL`ed the owned product while real Alice awaited an unanswered question and Bob was stopped; restart preserved Bob `stopped`, Alice `waiting`, and her explicit answer resumed exact SDK `1d36718a-8fb4-49e3-9d88-ad67e6f1c2e9` to completion. Bob #7’s original SDK resumed after its prior owned Docker container was removed and tested retained Git HEAD `3bee23f770d540c4c25005b42d2c93994f24cdd2` in a new container, code 0. Bob’s original-author Stop/Resume retained the real GitHub changes-requested blocker. [Crash](evidence/live-crash.log), [restart](evidence/live-crash-recover.log), [retained Docker](evidence/live-container.log), [blocked controls](evidence/live-blocked-control.log).

## Version 0.1

- Start: 2026-12-20 00:35 Pacific (session start).
- End: 2026-12-20 01:01 Pacific.
- Status: implemented and verified; commit/push follows.
- Approach: local browser + disk-backed durable runs; Ubuntu disk deployment next, then PostgreSQL and shared identity.
- Environment evidence: Windows Node 26.13, npm 11.20, Edge 159 and authenticated `gh`; Ubuntu `homeserver-dev` returned `SSH_OK ubuntu`, Node 24.24, npm 11.21 and rootless Docker 29.1.3. Fresh SSH nonce: `0d5678af-66eb-4c97-a6ad-fd77c8ab7e63`.
- Design: 1,390 whitespace-delimited words; plan: 972 including execution history; both were authored by their required agents and approved by the user proxy.
- Verification: `npm test` 7/7 on Windows and isolated Ubuntu Node 24; `npm run typecheck` passed; `npm run test:browser` passed real disposable headless Edge navigation, polling, Stop, restart and failure handling; `npm run smoke:sdk` returned `sdk/completed`, result `hello`, no fixture; forced browser failure exited nonzero and verified cleanup.
- Added: real Express HTTP, durable disk-backed sessions/runs, session links, task submission, Stop, restart recovery, real SDK adapter and explicitly labeled fixture.
- Deferred: Ubuntu application hosting (next), PostgreSQL, identity/admission, shared memory, artifacts and live GitHub writes. No PRs opened.
- Blockers: none for v0.1. No live GitHub application write is claimed.
- Remote CI: GitHub Actions run `50605029984` completed successfully on `bc561f7353f5cf3954678ba00cdd00e4169c2203`.

## Version 0.2

- Start: 2026-12-20 01:01 Pacific.
- End: 2026-12-20 01:28 Pacific.
- Status: implemented and verified; commit/push follows.
- Adds: same real app on Ubuntu disk, LAN access, independent Edge-to-Ubuntu nonce correlation, restart and cleanup.
- Design: 2,182 whitespace-delimited words; plan: 1,668 including prior and current history.
- Verification: `npm test` 7/7, `npm run typecheck`, `npm run test:browser`, `npm run test:ubuntu` passed. Independent Windows Edge nonce `c5-bd39ee783728465e96a31ae94e55770e`, session `0ca8b500-760a-4f9e-a447-d838b6f9888e`, run `1c0d7c43-17e0-4915-91f1-9a68672849b4`: SSH disk and backend matched; restart, Stop, fixture failure and owned cleanup passed. Forced failure exited 1 and independently verified no remaining listener/staging. Deployment manual start/status/stop passed.
- Deferred: PostgreSQL, identity/admission, shared memory, artifacts and GitHub writes.
- Outstanding live proof: Ubuntu bundled SDK runtime starts, but usable credentials were not found; SDK result on Ubuntu remains unproven. Fixture is explicitly separate. Remote CI for v0.2 is pending publication.
- Remote CI: GitHub Actions run `50607731653` completed successfully on `f482ff06726593255e7612de4d4a4cd98f5203f8`.

## Version 0.3

- Start: 2026-12-20 01:29 Pacific.
- Status: design in progress.
- Adds: PostgreSQL durable sessions/runs on Ubuntu in rootless Docker; preserve local disk mode and v0.2 LAN behavior.
- Design: 2,751 whitespace-delimited words; plan: 2,173 before implementation history. The proxy approved both.
- T-01 verified: real rootless PostgreSQL 17 Alpine lifecycle, authenticated SQL, wrong-password rejection, same-volume restart durability, conflict and ownership checks, and cleanup after forced failure. Preserved v0.2 disk command also passed. Optional reviewer identity blocker was waived by parent proxy; version CI remains parent-owned.
- T-02 verified: real pg 8.16.3 Store and Sessions integration; independent database clients, request deduplication/dispatch, active conflicts, SQL uniqueness and event sequence, rollback, outage/503, late Stop and restart recovery. Windows 9/9 tests and local Edge passed.
- End: 2026-12-20 02:39 Pacific.
- Status: implemented and verified; commit/push follows.
- Design: 2,751 whitespace-delimited words; plan: 2,551 including preserved history. Natural word counts: design 2,867; plan 2,785.
- T-03 verification: `npm ci`, `npm test` 9/9, `npm run typecheck`, `npm run test:browser`, `npm run test:ubuntu` all passed. Default PostgreSQL flow independently matched nonce `c5-fc520bf788a64c40b4a3e7cf44a8cfe6`, session `da61a204-f203-46a3-870f-12f4a71b5ad3`, run `783a6477-de38-4561-aeb5-b8879b1e96b1` across Edge POST, Ubuntu HTTP and independent PostgreSQL SQL. Web/database restarts, Stop, failure, interruption, same-ID retries and cleanup passed. Forced failure exited 1 and independently verified container/volume/listeners/staging removal. Explicit disk flow also passed.
- Deferred: identity/admission, shared memory, artifacts, dev containers and PR delivery. Ubuntu real SDK authentication remains outstanding; no credentials were transferred. Remote CI for this SHA is pending publication.
- Remote CI: GitHub Actions run `50614481885` completed successfully on `1edf9c9752838b868beccea91a70b1f3984cfa91`.

## Version 0.4

- Start: 2026-12-20 02:39 Pacific.
- Status: design in progress.
- Adds: GitHub sign-in/admission stand-ins, shared roster, authenticated actor and original run authorship.
- Design: 2,582 whitespace-delimited words; plan starts below design with prior history retained. The proxy approved both.
- T-04 verified: 12 offline tests, local disposable Edge, and real Ubuntu PostgreSQL identity checks; opaque hashed cookies, stable account IDs, browser-only logout, OAuth state/PKCE failures, origin checks, roster cap races and revoked polling passed.
- T-05 verified: 15 offline tests, standalone/shared local Edge, and real PostgreSQL concurrency; FIFO, immutable authors, author-only Stop/Resume, stale generation guards, queued recovery and per-author SDK isolation passed.
- End: 2026-12-20 03:55 Pacific.
- Status: implemented and verified; commit/push follows.
- Design: 2,582 whitespace-delimited words; plan: 1,379 (prior append-only history linked from v0.3 snapshot). Natural word counts: design 2,689; plan 1,540.
- T-06 verification: `npm ci`, `npm test` 15/15, `npm run typecheck`, `npm run test:browser`, default `npm run test:ubuntu` and expected forced failure passed. Parent independently reran shared default: nonce `c5-1a83e65f592c4a088cef47d5b9bd3a70`, session `26e0d306-2987-42f7-bbe1-cb9daed08ac2`, run `1f5fc19b-b650-4aa7-b941-87ed0caf9f88`; three disposable Edge profiles, independent Ubuntu HTTP and session-ID-only SSH SQL matched. Alice/Bob admission, claims/FIFO, forbidden controls, sign-out during execution, reopen, retries and Web/DB restarts passed. Forced failure and explicit standalone disk passed; no owned listener/staging remained.
- Outstanding live proof: GitHub OAuth app/operator setup, real HTTPS certificate and Ubuntu SDK authentication. No live GitHub application write or credential transfer. Remote CI for this SHA is pending publication.
- Remote CI: GitHub Actions run `50621888032` completed successfully on `4b38a807e9cc8c890adc00e8aa7a185e76d34c95`.
- Deferred: memory, artifacts, dev containers and PR delivery.

## Version 0.5

- Start: 2026-12-20 03:56 Pacific.
- Status: design and plan approved; implementation in progress.
- Adds: shared PostgreSQL Memory and agent tools with minimal UI search/list.
- Design: 2,771 whitespace-delimited words; plan: 1,143 before implementation history. The proxy approved both.
- T-07: Windows 19/19 tests, typecheck, disposable local Edge and real Ubuntu PostgreSQL/Edge passed; independent nonce `c5-cf182c05677d4e54adc8a53a6f8a93e0`. Redaction protects disk/SQL/legacy/HTTP/SDK split deltas and fail-closed 503; differing raw retries that sanitize alike conflict.
- T-08: Windows 22/22, typecheck, disposable Edge and real Ubuntu PostgreSQL/Edge passed. Protected search, Creator/Participant/Me/status/date filters, all six sorts and URL back/refresh restoration were implemented.
- T-09: local 26/26 tests, typecheck and disposable Edge passed; scope-bound agent tools and current-session notes, attributed/idempotent writes, stale/revoked denial and inert browser notes. Parent started real Ubuntu verification.
- T-09 real Ubuntu verification passed independently: nonce `c5-482ce91b89534c3ba873f6a097b2b49b`, session `8933c3fa-849d-4f06-af3e-2293d0319586`, run `83c1425b-217c-4bc8-9d02-d7b9ac5beed1`.
- T-10: shared PostgreSQL Memory, attributed/idempotent create/update and search/query/read through scoped agent tools; standalone/disk never register Memory. Local 30/30 tests, typecheck and disposable Edge passed.
- T-11: full real shared Edge/HTTP/PostgreSQL: nonce `c5-9a5cdb2ca9494cfbbe18854e6fcf00fe`, session `e78f2d75-e72c-463d-9b3e-994077df6e66`, run `3632c100-99b5-4257-98b2-2117d49e1e2e`; independent SQL, notes/Memory attribution and retries, Bob reads after Web/database restarts, home filters and cleanup passed. Forced failure after live Edge submission exited 1 and cleanup independently verified no resources; database-only timeout/cleanup passed. Final Windows 31/31 tests, typecheck and disposable Edge passed.
- End: 2026-12-20 06:35 Pacific.
- Status: implemented and verified; commit/push follows.
- Final counts: design 2,771 whitespace/2,933 natural; plan 2,507 whitespace/2,772 natural (append-only v0.5 task history).
- Deferred: artifact rendering, PR delivery, dev containers, live OAuth/operator setup, real HTTPS and Ubuntu SDK authentication. No live GitHub application write or credential transfer.
- Remote CI: GitHub Actions run `50637779790` completed successfully on `5736c5657205918f83e32ac6ae4da3910e747e44`.

## Version 0.6

- Start: 2026-12-20 06:37 Pacific.
- Status: design in progress.
- Adds: bounded session artifact lifecycle, inert Markdown/JSON and attributed/idempotent agent writes.
- Design: 2,742 whitespace-delimited words; plan starts below design and is approved.
- T-12: scoped artifact tools, typed immutable IDs and idempotent replay, recursive redaction and standalone disk; local 38/38 tests, typecheck and Edge passed.
- T-13: shared PostgreSQL artifacts, transactional replay/actor/generation guards and independently scoped reads; local 42/42 Node 24 tests, typecheck and Edge passed, plus parent real Ubuntu PostgreSQL store gate passed.
- T-14: protected ordinary artifact list/read routes and inert Markdown/JSON; standalone disk Stop/restart/Resume same-ID replay in Edge. Local Node 24 46/46 tests, typecheck and disposable Edge passed.
- T-15: full real Ubuntu shared Edge/HTTP/SQL artifacts, safe UI, same-run replay across Web and PostgreSQL restarts, forced cleanup and database timeout passed; Node 24 47/47, typecheck and disposable Edge passed. Agent nonce `c5-afc7fe4a5bcb47029024f418a1b19dd3`.
- End: 2026-12-20 08:28 Pacific.
- Status: implemented and independently verified; commit/push follows.
- Final counts: design 2,742 whitespace/2,970 natural; plan 2,312 whitespace/2,579 natural (append-only v0.6 task history).
- Parent real gate: nonce `c5-46fb6d5522464516a636d83106d51a78`, artifact session `5c027357-3bb7-4166-bdc4-762e1616f3b9`, Alice run `c1446c47-faa0-4e2f-99d1-f50f233ab04f`, Bob run `e21d03cb-c41e-4d61-adb8-e576b77e6099`, immutable IDs `9eee0814-d48f-4e9d-9443-b37a61936920`, `4e097e73-1738-4d20-8fe7-67ca3222ade9`; independent Bob HTTP/SSH SQL and no duplicate/Memory.
- Deferred: PR delivery, artifact tree/HTML/images/downloads, dev containers, live OAuth/operator setup, real HTTPS and Ubuntu SDK authentication. No live GitHub application write or credential transfer.
- Remote CI: GitHub Actions run `50650326361` completed successfully on `8507d3bd1888bf254c7a83b0303154a80a654019`.

## Version 0.7

- Start: 2026-12-20 08:29 Pacific.
- Status: design in progress.
- Adds: bounded GitHub PR delivery/intent stand-in and per-run association.
- Design approved; planning in progress.
- Plan approved; T-16 durable standalone PR ledger and lost-response reconciliation implemented. Local Node 24 57/57 and typecheck passed.
- T-17: explicit exact-SHA PR observation invalidates prior CI on head change; stale generations fenced. Local Node 24 62/62 and typecheck passed.
- Round 2: real production GitHubPR and GitHub DEVICE grants; encrypted per-author PostgreSQL credentials, protected PR metadata/UI and exact-SHA observation.
- Live: Alice `dunalduck0` and Bob `dunalduck2` DEVICE grants persisted; each stored grant was independently re-read and `GET /user` returned the matching login. Bob's real Ubuntu per-author SDK returned `LIVE`.
- Live Alice SDK called `pr_open` on scratch branch `c5/v07-live-489d90eb` and created https://github.com/dunalduck0/archon-lite-arena/pull/3, exact head `d95a8b0abfcdd45d1154de1ee00b5a71e7d7b375`, session `7eb25228-dc78-42c7-92b1-19ba98f51045`. Independent public GitHub GET confirmed open/base `main`/same SHA. Real protected HTTP returned 200 to Alice and Bob for that same linked PR. SQL integration separately verified pending/lost-response reconciliation, one association and independent reader.
- Local: disposable Edge verifies shared pending → linked rendering and safe new-tab URL; offline Node 68/68 and typecheck passed separately.
- Design/plan: 2,815 / 1,837 whitespace-delimited words at the Round 2 revision.
- Deferred: automatic repair/merge, dev containers, full v1 UI, HTTPS, and reviewer/operator approval of live scratch PR; v0.7 is not v1 conformance.
- End: 2026-12-20 10:05 Pacific; status: core implemented and live-verified; parent owns final arena commit/push/CI.
- Commit `1b589abe9cefc066102c654d9a59980347fedc84`; GitHub Actions `50661013288` succeeded on Linux Node 24.
- Live scratch PR #3: `test` completed `SUCCESS`; operator reviewer workflow `50661155114` succeeded and `github-actions` approved; merge state `CLEAN`. Product automatic merge remains deferred.

## Version 0.8

- Start: 2026-12-20 after v0.7; design and plan approved by the parent proxy.
- End: 2026-12-20 11:35 Pacific; design/plan: 3,048 / 2,877 whitespace-delimited words (working snapshots).
- Scope: exact-SHA PR status, configured reviewer requests, gated explicit merge, durable bounded repair and safe menu; no dev containers, branch pushes or code edits.
- Status: implemented and verified for offline behavior, real PostgreSQL and live independent reader correlation; M-14/M-15 live reviewer request, merge and repair writes remain outstanding.
- M-08: real exact-SHA status and linked-author observation; offline 72/72, typecheck, and owned real Ubuntu PostgreSQL `--pr-sql` passed (lost response, one association, independent reader, revocation and changed-head reopening).
- M-08 live Bob SDK: `dunalduck2` called `pr_status` in Alice's linked session `7eb25228-dc78-42c7-92b1-19ba98f51045`; scratch PR #3 `open`, `passing`, `COMMENTED,APPROVED`, no blockers, SHA `d95a8b0abfcdd45d1154de1ee00b5a71e7d7b375`. The owned stale Alice process recovered without losing the PR; Bob's queued task completed.
- M-12: safe stored PR menu, worst-state dot and inert linked/check/review/request/blocker text; protected HTTP 1/1, combined 14/14, disposable Edge, syntax and whitespace passed. Legacy full-suite tool-list expectation is handled with M-09 registration.
- M-09: durable configured reviewer requests, one replay, remote reconciliation, original actor/run/generation and waiting FIFO/Stop/Resume; focused 5/5 passed independently. Alice scratch collaborator inventory contains Alice only; operator GitHub Actions bot is separate from request eligibility.
- M-13 live: separate Windows disposable Edge profiles signed in through real Ubuntu DEVICE UI; protected `/api/identity` independently returned Alice `dunalduck0` ID `51274745` and Bob `dunalduck2` ID `371530974`.
- M-09 real SQL: owned Ubuntu PostgreSQL confirmed one configured request across competing Stores, loss/restart reconciliation and no duplicate POST; original actor and interrupted run state independently verified.
- M-10: exact-SHA gated merge, lost-response reconciliation, competing calls and Stop/generation fencing; focused 6/6 plus M-09 5/5 passed together. Live merge remains separately gated; no merge has been dispatched for this version.
- M-10 real PostgreSQL: owned Ubuntu SQL verified pending→confirmed after lost external reply/restart, exact PR identity and merged SHA, with one simulated external POST. No live GitHub merge claimed.
- M-11: explicit repair with three durable attempts, replay/no-spend, lost reviewer/merge reconciliation and fourth dispatch block; focused 4/4 plus merge 6/6 passed together. M-13 live-runner flags and safe SQL/HTTP focused 2/2 passed.
- M-11 real PostgreSQL: competing Stores dispatched distinct attempts 1/2/3, persisted a fourth blocked without spending, replayed attempt 1 without a row or attempt increase, and independently queried `c5_pull_requests`; owned real Ubuntu SQL passed.
- M-13 live runner passed: fresh Alice `02CB-4836` and Bob `768F-53BF` DEVICE codes in separate disposable Windows Edge profiles; authenticated Ubuntu HTTP, independent SSH SQL and GitHub matched exact linked PR #3 and SHA `d95a8b0abfcdd45d1154de1ee00b5a71e7d7b375`. Session `7eb25228-dc78-42c7-92b1-19ba98f51045`; real SDK runs `6b6f4af8-0cc7-4bec-9291-9842d9f73036,1add337f-9f50-4d36-a50c-5d12727ab754`; intent `dec40201-4932-4cad-b9e6-bdfcf90729c3`; nonce `c5-03c350175f2f40cc9fa4acb18137ed72`. Alice's PR remained open; Bob's reader role and no-CI `unknown` were verified. Focused harness 4/4 and offline selection passed; full offline 91/91, typecheck and disposable Edge passed. Runner cleanup stopped only its owned Web and retained the supplied PostgreSQL/grants.
- Final offline rerun: 91/91, typecheck, disposable Edge and whitespace passed after replacing two tight 10ms polling loops with bounded 70ms waits. M-14 live reviewer eligibility remains unverified (Alice collaborator inventory showed Alice only); M-15 live merge/repair and independent v1 conformance remain deferred.

## Version 0.9 checkpoint

- Start: 2026-12-20 after v0.8; checkpoint: 2026-12-20 13:15 Pacific.
- Status: M-16–M-19 implemented and locally/SQL verified; M-20–M-22 live preflight/Bob/Alice follow proof not started. The user requested a commit/push checkpoint before restarting Windows.
- Scope: opt-in durable wait and 30-second PostgreSQL background polling, bounded failure backoff, stored follow menu and author controls, and Alice-only gated automatic merge sharing the explicit merge ledger.
- Verification: offline 104/104, typecheck, disposable standalone/shared Edge and whitespace passed; owned Ubuntu real PostgreSQL `--pr-sql` passed for M-18 protected HTTP projection/controls and M-17 polling; optional M-19 real PostgreSQL race/restart passed (1/1), including explicit/automatic dedupe and lost-response recovery. Independent quality and security reviews approved.
- Live v0.8 evidence retained separately: scratch PR #5 was explicitly merged through the real adapter at tested head `ad9e4da647b53b043d0da3a315a10863dc025f5d` and GitHub-confirmed result `74027ddcca88f44d0f3179334e17dbb91ff10bdd`; not an end-to-end SDK automatic follow/merge proof.
- Deferred: M-20 existing disposable head preflight, M-21 Bob live follow and M-22 Alice unattended end-to-end merge. No new DEVICE sign-in was requested; stored grants were reused.

## M-20 continuation

- 2026-12-21: implemented read-only follow preflight, exact head/PR inventory and sanitized per-account stored grant expiry. Offline 112/112, typecheck and whitespace passed; independent quality/security review approved, including the grant-expiry race fix.
- Real owned Ubuntu PostgreSQL preflight returned `grant_unavailable` (expected exit 1), `ready: true`, preserved volume `c5-postgres-c5-78dc4bdcc6094e38b08bc9308f4ac5b0-data`, and both stored grant expiries; no GitHub mutation or sign-in was issued. Bob manual sign-in queued for morning; Alice remains blocked at the token limit.

## Independent v1 continuation

- 2026-12-21: T-21 grant-free follow runner passed protected local HTTP and real Sessions/Store with stand-in SDK/GitHub for Bob and Alice; `65683ef` published, CI `50775748471` green.
- M-23–M-25: durable SDK registry, merged admitted file tree, stable collision names and static Markdown/HTML/image handling; explicit legacy typed artifacts remain separate/redacted. Real owned Ubuntu PostgreSQL passed registry immutability, competing Stores and Bob reader scope. Disposable Edge opened SDK Markdown/HTML/images, exercised Preview/Code and verified inert rendering, safe links and unredacted source.
- M-26–M-27: System/Light/Dark synchronized before first paint, across two tabs and OS changes; AA palettes, responsive keyboard-accessible rail, account/logout and stored PR indicators passed disposable Edge.
- M-28–M-29: original run repository binding and isolated retained worktrees; fixed commands use non-root `node:24-bookworm`, no network, credentials or Docker socket. Real owned Ubuntu Docker verified Alice/Bob separate disposable Git fixtures, Bob retained edits across new worktree instance/container, fixed status/diff/test/build/typecheck and UID `1000:1000`. No GitHub write or grant. Offline 133/134 passed (one Windows Docker skip); typecheck and disposable Edge passed. A subsequent Windows rerun exposed transient `EPERM` replacement failures in T-21 Bob; disk atomic rename now bounds retries for `EPERM`/`EBUSY`, preserving persistent failures.
- Deferred: M-21 Bob live sign-in and M-22 Alice live merge remain human-gated; no fresh DEVICE sign-in was issued. Independent full-target v1 conformance remains unclaimed.

## M-30–M-32 continuation

- M-30: durable original-author questions and idempotent answers, FIFO release and Stop/Resume fencing; committed reconnect deltas with explicit full-reload fallback. Real owned Ubuntu PostgreSQL proved JSONB question persistence, competing Stores, reader replay and ordinary waiting recovery; fixed JSONB array serialization and NULL blocker handling.
- M-31: explicit cert/key HTTPS mode, HTTP default retained, secure cookies/HSTS and CSRF protection. Disposable Edge HTTPS protected navigation passed; owned Ubuntu focused TLS 3/3 and combined `--store-only --https` passed.
- M-32: bounded tracked update/delete and regular-file creation in the retained author repository; symlink/path/size, generation and fixed-operation fencing. Real owned Ubuntu Docker verified Bob edit through `worktree.edit`, retained across instance/container restart, fixed status/diff/test/build/typecheck, UID `1000:1000` and separate Alice/Bob sources. No GitHub operation or live grant.
- M-21 Bob manual sign-in remains queued; M-22 Alice remains at GitHub's token limit. Independent full-target v1 conformance is not claimed.
- Published `a192c71d7e79301371882427c65bbc0ba1055d3f`; Linux CI `50784138657` green, offline 145 passed/1 local Docker skip.

## M-33 continuation

- Proposal: home and session discovery expose stored `waiting` and `blocked` states, including combined filters, without inferring a run state from a blocked PR follow. M-21/M-22 remain human-gated; no fresh sign-in or GitHub write.
- Completed: shared disk/PostgreSQL any-run filters and deterministic summary, URL-backed browser options and human-readable Waiting/Blocked; real owned PostgreSQL, disposable Edge, offline 148 passed/1 local Docker skip, typecheck and whitespace passed. M-34 is designed behind M-33.
- Published `f43f848004dbb65fb183e20a81c1946b306d8568`; Linux CI `50787987408` green. M-34 follows for stored-run repository filtering.

## M-34 continuation

- Added case-insensitive exact repository filters across any stored run, combined before pagination, in home URL and scoped `session_query`; malformed values fail safely and legacy/empty sessions do not infer a repository.
- Real owned Ubuntu PostgreSQL passed; offline 151 passed/1 local Docker skip; disposable Edge, typecheck and whitespace passed. No live GitHub writes or sign-in. M-21 Bob and M-22 Alice remain human-gated.

## Conformance and morning operators

- Baseline `cb43d39ef170d79e1f57119ac22df148f0e6d7c4`; added [151-row target conformance](conformance.md): 108 real, 20 stand-in and 23 missing, including explicit human gates and non-goals.
- Closed non-human UI gaps: native nested collapsible Files directories, hover/accessible actor and timestamp, light/dark syntax colors and safe conversation Markdown; public sign-in/denied/DEVICE pages now have the responsive rail. Legacy explicit artifacts remain separate and redacted.
- Added one-action morning operators for Bob/Alice sign-in, read-only preflight, M-14 original-run reviewer request plus explicit author wait, M-15 same-run explicit merge, M-21/M-22 durable follow and the separate Alice operator review workflow. They retain the existing database/grant key, use distinct persistent morning browser profiles and capture only sanitized evidence; DEVICE codes are printed, never logged.
- Verification: 153 offline tests passed/1 local Docker skip, typecheck and whitespace passed, disposable Edge passed, and real owned disposable Ubuntu PostgreSQL `--store-only` passed. No live GitHub write, new DEVICE code or operator approval was invoked.
- Remaining live steps: Bob sign-in queued for the operator; Alice steps assume a fresh grant after the shared OAuth limit reset. M-14/M-15/M-21/M-22 live evidence and full-target independent review remain unclaimed.
