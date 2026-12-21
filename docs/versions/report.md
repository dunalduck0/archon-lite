# Arena c4 release evidence

## v0.1 — Windows localhost chat

- **Window:** 2026-12-20 00:35:24–00:59:17 PST (UTC−08:00).
- **Artifacts:** [Design](design-v0.1.md) (1,252 whitespace-delimited words), [plan](plan-v0.1.md) (1,536 words).
- **Adds:** One in-memory conversation with installed Copilot through the SDK, loopback browser access, full replies, pending reload, a deadline, and explicit recovery without replay.
- **Verification:** On Windows Node 26.13, `npm run gate`, `npm run test:edge`, `npm run verify:restrictions`, and `npm run verify:live` passed. The real app returned a complete synthetic first reply and a contextual follow-up in disposable headless Edge 159.0.4402.72. Copilot CLI 1.0.129 and official SDK 2.0.13-preview.3 negotiated protocol 4; the production gate confirmed zero model-available tools and configured/active MCP servers, manual permission posture without auto-approval, and an isolated non-Git workspace. The callback denied a direct test; no CLI-originated permission event was observed. Isolated Linux Node 24 offline gate also passed; this was not hosted CI.
- **Deferred:** Hosted access, durable history, browser identity, repository automation, artifacts, and production operations. The CLI wrote the synthetic conversation to its disposable local event log, which the runner removed; service retention remains unverified.
- **Blockers:** The original stable SDK negotiated only protocol 3. Using the official successor SDK resolved it without changing the installed CLI. The named production CI/review gates are not claimed as arena evidence.

## v0.2 — Ubuntu HTTPS and disk history

- **Window:** 2026-12-20 00:59:17–01:29:11 PST (UTC−08:00).
- **Artifacts:** [Design](design-v0.2.md) (2,084 words), [plan](plan-v0.2.md) (3,051 words).
- **Adds:** Single-operator LAN HTTPS, private atomic disk snapshots, restart recovery without replay, and a real restricted Ubuntu CLI path. Windows localhost remains in-memory.
- **Verification:** The matching Windows/Ubuntu candidate passed both offline gates, Windows Edge regression, Ubuntu HTTPS/storage/crash tests, and authenticated Linux restriction checks. Pinned disposable Edge sent two real contextual Copilot turns directly to Ubuntu. After the backend restarted, the old cookie could neither read nor submit; reauthentication restored ordered history and showed that model context had not been restored. Independent inspection found byte-identical persisted history and no runtime opened at startup. The final supervised filesystem trace observed no successful mutating operations on absolute home/tmp/var paths outside the arena. The scoped synthetic CLI logs and listener were removed, and port 4434 was idle.
- **Deferred:** PostgreSQL, trusted TLS, dedicated scoped production login, per-user credentials, and repository automation. Copilot service retention is unknown; local synthetic CLI event logs were observed in disposable scratch.
- **Blockers overcome:** The explicitly selected official in-place `gh` provider worked where the isolated and Copilot-index credentials failed. No app token handling. A stalled HTTPS shutdown was fixed by closing owned sockets, including unfinished TLS handshakes. The final supervisor invoked Node directly to avoid off-arena npm cache/log writes observed during an earlier run.

## v0.3 — Private PostgreSQL

- **Window:** 2026-12-20 01:29:11–01:41:30 PST (UTC−08:00).
- **Artifacts:** [Design](design-v0.3.md) (2,367 words), [plan](plan-v0.3.md) (2,527 words).
- **Adds:** PostgreSQL-only hosted persistence with advisory writer ownership, fail-closed interruption and uncertain commits, and an explicit transactional, idempotent disk import without changing the source.
- **Verification:** The matching Windows and Ubuntu candidate passed offline gates; Windows passed disposable Edge and live Copilot regression. Actual Ubuntu PostgreSQL passed isolated HTTPS, credential refusal, storage faults, writer contention, lost acknowledgement, migration and restart tests. Rootless PostgreSQL 17 used an authenticated loopback port, private volume and effective 512 MiB cap. Direct pinned Edge sent two real contextual Copilot turns; the supervisor independently checked the four committed messages across database and app restarts. Reauthentication restored the same history without replay. The final supervised process trace observed no successful mutating operations on absolute home/tmp/var paths outside the arena. Both ports were idle and the disposable database, volume, and scratch were removed.
- **Deferred:** Shared sessions, per-user identity and dedicated scoped production login, trusted TLS, repository automation and production operations. Scoped CLI event logs were observed; service retention remains unknown.
- **Blockers:** None for arena acceptance. PostgreSQL rejects unrepresentable imported text instead of rewriting it; production CI and independent reviews were not claimed.

## v0.4 — Shared Sessions and author-bound chat

- **Window:** 2026-12-20 01:41:30–02:05:37 PST (UTC−08:00).
- **Artifacts:** [Design](design-v0.4.md) (2,153 words), [plan](plan-v0.4.md) (3,483 words).
- **Adds:** Shared Sessions with independent browser sign-in, opaque links, claims, author-bound model contexts and relational PostgreSQL cutover from the singleton with an explicitly selected owner.
- **Verification:** Matching Windows/Ubuntu gates passed; Ubuntu actual PostgreSQL/HTTPS passed 14 tests covering migration, membership, immutable author after claims and logout, separate synthetic providers, capacity/eviction, lost acknowledgements and pending recovery. Windows disposable Edge and live regression passed. Two disposable Edge profiles verified real contextual Alice replies and Bob reading and claiming but unable to send. Independent SQL verified only two new completed Alice turns and preserved imported history. Both cookies became stale at app/database restart; reauthentication restored ordered history and claimant without replay. The final supervised process trace observed no successful mutating operations on absolute home/tmp/var paths outside the arena. Both ports and owned fixtures were released.
- **Deferred:** Durable queue and Stop/Resume, live GitHub OAuth and independently scoped per-user production credentials, trusted TLS, repository automation and production operations. Scoped CLI event logs were observed; service retention remains unknown.
- **Blockers:** None for arena acceptance. The old browser runner was fixture-only; the live run exercises the normal Ubuntu app entry point and validates persisted author and outcomes separately. Production CI and independent reviews were not claimed.

## v0.5 — Durable queue and author controls

- **Window:** 2026-12-20 02:05:37–03:02:52 PST (UTC−08:00).
- **Artifacts:** [Design](design-v0.5.md) (2,486 words), [plan](plan-v0.5.md) (5,947 words).
- **Adds:** Durable FIFO prose runs, exact request-key retries, fenced single-slot execution, original-author Stop/Resume, explicit schema upgrade, and fail-closed restart on uncertain CLI retirement.
- **Verification:** Matching Windows and Ubuntu gates passed (12 and 14 tests), plus 30 actual Ubuntu PostgreSQL/HTTPS tests. Controlled two-profile Edge proved author controls after claims, lost submit response handling, bounded polling, no replay and durable blocking after failed retirement. Real Windows loopback and direct pinned Ubuntu Edge completed contextual Copilot turns; Bob could read and claim but not send. App and DB restart independently preserved upgraded history, keys, authors and claimant, invalidated both cookies and did not replay. A supervised trace observed zero successful absolute mutable calls under home/tmp/var outside the arena. Scoped CLI event logs were removed, and both ports and owned fixtures were released.
- **Deferred:** Real GitHub OAuth, separately scoped per-user production credentials, trusted TLS, repository automation, artifacts, shared memory and production operations. Copilot service retention is not known.
- **Blockers handled:** A new app cannot prove prior CLI retirement from the DB lock or old process evidence alone. The server blocks ambiguous executions until protected operator confirmation; it never replays uncertain sends. Production CI and independent reviews were not claimed.

## v0.6 — Shared attributed notes

- **Window:** 2026-12-20 03:05–03:21 PST (UTC−08:00).
- **Artifacts:** [Design](design-v0.6.md) (3,122 words), [plan](plan-v0.6.md) (1,823 words).
- **Adds:** Sessions notes with original-author edits, stable literal search, explicit create reconciliation, and paged attributed revision history. Explicit PostgreSQL v3 migration preserves the queue and retirement journal. Notes stay out of model context.
- **Verification:** The same 54-input digest passed Windows and Ubuntu gates (12 and 14 tests), 32 real Ubuntu PostgreSQL/HTTPS tests, and controlled pinned two-profile Edge. The controlled run proved a lost create response, stale edits, both caps, denied Bob edits, and all 50 revisions across app and database restarts. Separate live Windows and Ubuntu/Edge runs completed contextual replies and preserved upgraded chat history, keys, authors and claimant without replay; Bob could claim but not send. Both hosted live runners exited zero. Scoped CLI event logs were retired and both ports released. The owned process trace found no successful mutable calls targeting off-arena absolute paths under `/home`, `/tmp` or `/var`.
- **Deferred:** Model access to notes, shared artifacts, GitHub OAuth, separately scoped production credentials, trusted TLS, repository automation and production operations. The note filter does not guarantee comprehensive secret detection or erasure; remote Copilot retention and cancellation are unverified.
- **Blockers handled:** Staged and verified the missing released Ubuntu baseline. The controlled lost-receipt fixture now uses the pinned browser request, not an unpinned Node fetch. No unresolved arena acceptance blocker; no hosted CI or independent reviews claimed.

## v0.7 — Immutable session text artifacts

- **Window:** 2026-12-20 03:21–03:45 PST (UTC−08:00).
- **Artifacts:** [Design](design-v0.7.md) (2,707 words), [plan](plan-v0.7.md) (1,713 words).
- **Adds:** Immutable, attributed plain-text artifacts scoped to Sessions, with literal previews, bounded pagination, and explicit lost-save reconciliation. The writer-locked v3-to-v4 upgrade preserves note bytes, queue keys, and retirement fences.
- **Verification:** The same 58-input candidate passed Windows and Ubuntu gates (12 and 14 tests), 38 real Ubuntu PostgreSQL/HTTPS tests, and controlled pinned two-profile Edge. The controlled pair proved denial for nonmembers, revoked cookies and wrong session, both caps, lost-receipt resend and discard, inert rendering, and unchanged rows and keys across app and database restart. Separate live runs passed Windows and Ubuntu Copilot contextual reply and hosted restart checks; Bob could claim but not send. Both hosted live runners exited zero; scoped logs and disposable resources were cleaned, and the trace found no successful mutable calls targeting scoped off-arena absolute paths.
- **Deferred:** Model access to notes or artifacts, artifact files and downloads, GitHub OAuth, separately scoped production credentials, trusted TLS, repository automation and production operations. Remote Copilot retention and cancellation are unverified.
- **Blockers handled:** Browser checks now measure the affected chat control and request specifically, avoiding ambiguity with artifact controls. No unresolved arena acceptance blocker; no named hosted CI or independent review claimed.

## v0.8 — Browser-bound fixture sign-in

- **Window:** 2026-12-20 03:45–04:05 PST (UTC−08:00).
- **Artifacts:** [Design](design-v0.8.md) (2,195 words), [plan](plan-v0.8.md) (1,609 words).
- **Adds:** Explicitly selected, local OAuth-shaped fixture mode with stable roster mapping, browser-bound one-time callbacks, session rotation and logout. No schema migration. No GitHub connection, provider tokens, or fallback to arena credentials.
- **Verification:** The same 64-input candidate passed Windows and Ubuntu gates (17 and 19 tests), 39 real Ubuntu PostgreSQL/HTTPS tests, and separate fixture and prior-mode controlled Edge pairs. Fixture acceptance proved rotation, replay/cross-browser denial, expiry, logout during exchange, timeout fencing, both caps and restart rejection of stale sessions and pending returns. Workspace rows, attribution, keys and fences survived same-volume restart. Separate authenticated Windows and Ubuntu/Edge arena-mode regressions passed: Alice received contextual replies; Bob could claim but not send; persisted history and controls survived restart without replay. The owned trace found no successful mutable calls targeting scoped off-arena absolute paths; disposable fixtures were cleaned and both ports released.
- **Deferred:** Real GitHub OAuth compatibility, independently scoped per-user production credentials, trusted TLS, repository automation, artifact files and production operations. Remote Copilot retention and cancellation remain unverified.
- **Blockers handled:** Pinned Edge requires a same-origin policy on the clean form document to carry exact Origin; start and callback still use no-referrer. No unresolved arena gate; no named hosted CI or independent review claimed.

## v0.9 — Read-only delivery status fixture

- **Window:** 2026-12-20 04:05–04:19 PST (UTC−08:00).
- **Artifacts:** [Design](design-v0.9.md) (2,710 words), [plan](plan-v0.9.md) (1,685 words).
- **Adds:** Session-scoped synthetic PR and check status in fixture mode, with explicit manual refresh and distinct empty and unavailable results. No schema change, GitHub calls, automatic actions, or model tools.
- **Verification:** The same 68-input candidate passed Windows and Ubuntu gates (19 and 21 tests), 39 real Ubuntu PostgreSQL integration tests, and pinned two-profile Edge. Controlled acceptance verified refresh counts, Session isolation, stale-access denial, inert status and unchanged workspace data after restart. Separate authenticated Windows and Ubuntu live Edge runs passed contextual chat and restart without replay, with Bob able to claim but not send. Explicit arena mode exposed no fixture status. The owned trace found no successful mutable calls targeting scoped off-arena absolute paths; fixtures were cleaned and both ports released.
- **Deferred:** Real GitHub OAuth and PR integration, separately scoped per-user production credentials, trusted TLS, repository worktrees, isolated execution and production operations. Remote Copilot retention and cancellation remain unverified.
- **Blockers handled:** A fresh offline cache lacked locked dependencies; standard lockfile installs with private caches succeeded on both hosts. No unresolved arena gate; no named hosted CI or independent review claimed.

## v0.10 — Explicit delivery simulation

- **Window:** 2026-12-20 04:19–04:35 PST (UTC−08:00).
- **Artifacts:** [Design](design-v0.10.md) (1,551 words), [plan](plan-v0.10.md) (1,598 words).
- **Adds:** Fixture-only owner confirmation of an exact checked synthetic head; one process-local result and explicit read-back after uncertainty. No actual PR changes, GitHub calls, model tools or PostgreSQL writes from the simulation.
- **Verification:** The same 68-input candidate passed Windows and Ubuntu gates (21 and 23 tests), 39 actual Ubuntu PostgreSQL integration tests, and pinned two-profile Edge. The controlled pair proved cancel, stale-head denial, lost-response read-back without replay, Bob's read-only access, and cleared receipts at restart with unchanged workspace SQL. Separate live Windows and Ubuntu runs passed authenticated contextual chat and restart without replay; Bob could claim but not send. Explicit arena mode had no simulation. Owned traces found no successful mutable calls targeting scoped off-arena absolute paths; logs and fixtures were removed and both ports released.
- **Deferred:** v1.0 target parity, including production identity and scoped credentials, trusted TLS, real GitHub integration, worktree execution isolation and production operations. The fixture cannot establish the previous process's outcome after restart; Copilot remote retention and cancellation remain unverified.
- **Blockers handled:** Used Edge-native response interception to keep controlled loss on the pinned browser transport. No unresolved arena gate; no named hosted CI or independent review claimed.

## v0.11 — Fixed rootless Node validation

- **Window:** 2026-12-20 04:35–05:01 PST (UTC−08:00).
- **Artifacts:** [Design](design-v0.11.md) (2,560 words), [plan](plan-v0.11.md) (2,210 words).
- **Adds:** An operator-only check for a fixed synthetic Node smoke, build and artifact test in an owned rootless Ubuntu Docker container. No product or model execution feature.
- **Verification:** The same 76-input candidate passed Windows and Ubuntu gates (21 and 23 tests), six policy fixtures, 39 real Ubuntu PostgreSQL tests, and the pinned two-profile controlled Edge pair. Actual Docker verified pinned image selection, nonroot identity, limits, loopback isolation, read-only root and scratch; all three fixed stages passed. A real deadline and a Windows SSH disconnect each produced a failed result and confirmed removal of the exact owned container. Separate live Windows and Ubuntu/Edge runs passed authenticated contextual chat and restart without replay; Bob could claim but not send. Scoped logs and fixtures were removed and both ports released.
- **Deferred:** Worktree lifecycle, arbitrary repository builds and tests, production isolation, real OAuth and GitHub effects, scoped production credentials, trusted TLS and production operations. The validation makes no claim about hostile workloads or Docker escape resistance.
- **Blockers handled:** Docker's container record reports the index in `Image` and the selected child and platform in `ImageManifestDescriptor`. Both exact values are required before start. No unresolved arena gate; no named hosted CI or independent review claimed.

## v0.12 — Retained worktree validation

- **Window:** 2026-12-20 09:39–09:52 PST (UTC−08:00).
- **Artifacts:** [Design](design-v0.12.md) (2,955 words), [plan](plan-v0.12.md) (1,491 words).
- **Adds:** Credential-free, read-only acquisition of a reviewed real scratch repository revision. Its own tests run in isolated rootless containers on two independent detached worktrees. A tracked edit survives container replacement, and removing one worktree leaves the other intact.
- **Verification:** Windows and Ubuntu matched the same [83-input candidate digest](plan-v0.12.md#progress-log) before and after the proof. Actual Ubuntu `node tests/c4-worktree-validation.ts` passed repository tests in three distinct containers and confirmed exact cleanup. The 11 Ubuntu policy and integration tests passed; the new and released Windows SSH disconnect runs proved exact teardown. Windows and Ubuntu gates passed (21 and 23), as did 39 actual Ubuntu PostgreSQL tests, Windows localhost Edge and the two-profile direct SPKI-pinned Edge fixture lifecycle and restart. Both ports were released and the private staging roots removed.
- **Deferred:** Per-user GitHub OAuth and Copilot binding, Sessions execution and delivery, arbitrary or hostile workload qualification, and independent v1.0 review. The previous authenticated run was not repeated using the now-disallowed operator login. The fixture regression remains controlled evidence only.
- **Blockers handled:** Used exact-candidate arena gates instead of an unconfigured hosted CI job. Fixed bind-source readability and isolated npm config without weakening container constraints. A fixture launch missing inputs was refused and rerun with the required explicit configuration.

## v0.13 — Live GitHub sign-in

- **Window:** 2026-12-20 09:52–10:31 PST (UTC−08:00).
- **Artifacts:** [Design](design-v0.13.md) (2,789 words), [plan](plan-v0.13.md) (2,381 words).
- **Adds:** Real GitHub device sign-in for Alice and Bob, separate encrypted grants in private PostgreSQL, and explicit same-browser recovery. The OAuth-only workspace exposes one shared, read-only Session.
- **Verification:** Windows and Ubuntu matched the same [96-input candidate](plan-v0.13.md#progress-log). Package gates passed (28 Windows, 30 Ubuntu), as did Windows localhost Edge and 49 actual PostgreSQL tests. Separate pinned direct HTTPS Edge pairs passed controlled OAuth, released fixture regression, and real GitHub admission. GitHub authenticated `/user` confirmed the two expected numeric IDs, whose public handles were independently verified as `dunalduck0` and `dunalduck2`. Live grants survived the app/database restart; both browsers recovered without repeat consent, and local logout left the grants intact. Both ports were released, disposable staging was removed, and the stopped private PostgreSQL state was retained on Ubuntu.
- **Deferred:** Per-author Copilot entitlement and SDK isolation, repository permissions and delivery, and independent v1.0 review. The previous operator-login model regression was not rerun or claimed.
- **Blockers handled:** Received explicit two-account readiness before issuing either code. Used exact-candidate local gates instead of the unconfigured named CI job. Corrected the controlled runner's numeric ordering and checkpoint reconciliation.

## v0.14 — Live per-author Copilot access

- **Window:** 2026-12-20, approximately 10:31–11:37 PST (UTC−08:00), from the v0.13 release through live acceptance.
- **Artifacts:** [Design](design-v0.14.md) (1,851 words), [plan](plan-v0.14.md) (4,139 words).
- **Adds:** An explicit OAuth Session action that checks the current author's grant and sends one fixed prompt using only that author's Copilot credentials. The workspace sees a redacted result, not the reply.
- **Verification:** Windows and Ubuntu matched the same [103-input candidate](plan-v0.14.md#progress-log). Package gates passed (30 Windows, 32 Ubuntu), as did Windows localhost Edge, 25 focused Ubuntu tests, 39 released PostgreSQL tests, and both controlled pinned-HTTPS Edge pairs. The credential-free product supervisor negotiated the pinned CLI/SDK under a process-local network denial. In the separate live pair, GitHub admission and browser recovery passed across an app and same-volume database restart. Alice (`51274745`) and Bob (`371530974`) each passed the exact-account and explicit-source gates, completed one live prompt in order, and retired locally. The live supervisor and Windows Edge runner passed; the disposable profiles and staging were removed, ports 4434 and 4435 were free, and the encrypted grants were retained in stopped private PostgreSQL.
- **Deferred:** General author-bound runs, repository permissions and delivery, and independent v1.0 review. No hosted CI or server-side cancellation proof is claimed.
- **Blockers handled:** Qualified the native runtime against the actual Ubuntu supervisor after namespace and Alpine incompatibilities. Kept zero process core limits and recorded the accepted Apport residual risk without modifying host policy. The controlled database checks were rerun serially after port contention.

## v0.18 — OAuth Session turn handoff (controlled checkpoint)

- **Window:** 2026-12-21, ending approximately 02:29 PST (UTC−08:00). The exact start time was not recorded.
- **Artifacts:** [Flow 18](../design-docs/design.md#18-claim-an-oauth-session) and [M-18](../exec-plans/active/session-claim.md); release snapshots deferred.
- **Adds:** Explicit OAuth Session Claim and protected readback. The last committed claim transfers the turn without changing accepted authors or work. Lost acknowledgment is reconciled by reading the holder, not repeating Claim.
- **Verification:** The [111-input candidate](../exec-plans/active/session-claim.md#progress-log) passed both package gates, Windows localhost Edge, 39 hosted and 24 OAuth Ubuntu PostgreSQL tests, and the controlled pinned Edge pair. Real COMMIT acknowledgment loss fenced the writer without replay; browser response loss used readback without another POST. Claim made no provider or execution calls. Disposable resources were removed.
- **Deferred:** Live acceptance, independent review, holder-gated task admission and original-author run controls. This checkpoint does not change the last live-accepted release.

## v0.19 — Holder-gated task admission (controlled checkpoint)

- **Window:** 2026-12-21, approximately 02:29–02:54 PST (UTC−08:00).
- **Artifacts:** [Design](../design-docs/design.md#19-record-a-pending-oauth-session-request) (2,898 words) and [M-19](../exec-plans/active/pending-requests.md) (1,822 words); release snapshots deferred.
- **Adds:** The current holder can record a pending task bound to its original author and server-selected repository. Members can read bounded pending status; only the author can reconcile a lost acknowledgment. No dispatch or external calls.
- **Verification:** The [113-input candidate](../exec-plans/active/pending-requests.md#progress-log) passed both package gates, Windows localhost Edge, 39 hosted and 27 OAuth Ubuntu PostgreSQL tests, migration/startup checks and pinned two-profile Edge. Migration preserved existing fences; a real lost COMMIT acknowledgment left one durable task, and the original author read it back after restart without resubmitting. Disposable resources were removed.
- **Deferred:** Execution, run controls, live acceptance and independent review. This is not a release.

## v0.20 — Original-author controls (controlled checkpoint)

- **Window:** 2026-12-21, approximately 02:54–03:18 PST (UTC−08:00).
- **Artifacts:** [Design](../design-docs/design.md#20-stop-or-resume-an-undispatched-oauth-request) (2,474 words) and [M-20](../exec-plans/active/request-controls.md) (1,726 words); release snapshots deferred.
- **Adds:** The original author can Stop or Resume an undispatched task after handoff. Versioned transitions reject stale controls; protected readback handles unknown outcomes without replay. No provider cancellation or dispatch.
- **Verification:** The [114-input candidate](../exec-plans/active/request-controls.md#progress-log) passed both package gates, Windows localhost Edge, 39 hosted and 30 migration/OAuth Ubuntu PostgreSQL tests, and pinned two-profile Edge. Actual PostgreSQL COMMIT acknowledgment loss and restart preserved the correct state; a separately authorized browser for the same account could read and act without shared cookies. Disposable resources were removed.
- **Deferred:** Execution, live acceptance and independent review. This is not a release.

## v0.21 — Shared fixed Copilot fencing (controlled checkpoint)

- **Window:** 2026-12-21, approximately 03:18–03:45 PST (UTC−08:00).
- **Artifacts:** [Design](../design-docs/design.md#21-fence-the-fixed-one-shot-and-fixed-queue) (2,144 words) and [M-21](../exec-plans/active/fixed-fence.md) (1,726 words); release snapshots deferred.
- **Adds:** Both existing fixed Copilot paths check durable clearance while owning the shared slot. Queue ownership now spans retirement, late intent and settlement; uncertain settlement keeps both paths fenced. Pending tasks still do not dispatch.
- **Verification:** The [114-input candidate](../exec-plans/active/fixed-fence.md#progress-log) passed both package gates, Windows localhost Edge and the actual Ubuntu hosted (39), serial OAuth (35) and runner (12) checks. The first pinned Edge pair timed out at readiness; the unchanged bounded rerun passed on both hosts. Disposable resources were removed. No live provider activity.
- **Deferred:** Free-text runtime dispatch, live acceptance and independent review. Fixed prompts and controlled edges do not establish free-text non-retention or no-retry behavior in the real runtime.

## v0.22 — OAuth Workspace Memory reads (controlled checkpoint)

- **Window:** 2026-12-21, approximately 03:45–04:11 PST (UTC−08:00).
- **Artifacts:** [Design](../design-docs/design.md#22-read-oauth-workspace-memory) (2,593 words) and [M-22](../exec-plans/active/workspace-memory.md) (1,662 words); release snapshots deferred.
- **Adds:** Current OAuth workspace members can list shared notes and read current and historical revisions regardless of who holds the turn. An explicit offline command installs empty storage; the application does not adopt legacy notes.
- **Verification:** The [115-input candidate](../exec-plans/active/workspace-memory.md#progress-log) passed real Ubuntu PostgreSQL and HTTPS checks for installation refusal, bounded reads, unsafe-field refusal and mid-read authority loss. Two disposable pinned Windows Edge profiles showed matching reads across Claim handoff. Regression suites passed; owned resources were cleaned up.
- **Deferred:** Product Memory writes, model-facing Memory, live acceptance and independent review.

## v0.23 — Attributed OAuth Memory saves (controlled checkpoint)

- **Window:** 2026-12-21, approximately 04:11–04:46 PST (UTC−08:00).
- **Artifacts:** [Design](../design-docs/design.md#23-create-or-revise-an-oauth-workspace-memory-note) (2,682 words) and [M-23](../exec-plans/active/memory-saves.md) (1,807 words); release snapshots deferred.
- **Adds:** Workspace members can create notes and original authors can append immutable revisions after handoff. Expected heads prevent stale edits; private exact receipts support reconciliation without replay.
- **Verification:** The [115-input candidate](../exec-plans/active/memory-saves.md#progress-log) passed package and regression gates, actual Ubuntu PostgreSQL migration, authority, diagnostics and lost-COMMIT checks, plus pinned two-profile Windows Edge. No live provider or host configuration changes; disposable resources were removed.
- **Deferred:** Model-facing Memory, live acceptance and independent review.

## v0.24 — Structured OAuth Memory query (controlled checkpoint)

- **Window:** 2026-12-21, approximately 04:46–05:22 PST (UTC−08:00).
- **Artifacts:** [Design](../design-docs/design.md#24-query-oauth-workspace-memory) (2,981 words) and [M-24](../exec-plans/active/memory-query.md) (2,147 words); release snapshots deferred.
- **Adds:** Workspace members can filter current notes by All/My and optional literal text. The existing creator API stays compatible. The app validates the bounded snapshot before filtering or paging and refuses unsafe or incomplete results.
- **Verification:** The [115-input candidate](../exec-plans/active/memory-query.md#progress-log) passed both package gates and actual Ubuntu PostgreSQL tests, including 1,000 maximum-byte heads with 50 revisions each, overflow and deadline refusal. The bounded pinned Windows Edge pair passed after two test-harness corrections; disposable resources were removed. No live provider calls.
- **Deferred:** Model-facing queries, hosted CI evidence, independent review and live acceptance.

## v0.25 — Structured OAuth Sessions query (controlled checkpoint)

- **Window:** 2026-12-21, approximately 05:22–05:45 PST (UTC−08:00).
- **Artifacts:** [Design](../design-docs/design.md#25-query-retained-oauth-sessions) (2,957 words) and [M-25](../exec-plans/active/session-query.md) (1,750 words); release snapshots deferred.
- **Adds:** Explicit All Sessions and Held by me filters, separate from literal search. Results use the currently recorded holder; filtering does not restrict members' right to open a shared Session. No inferred repository, date or run status.
- **Verification:** The [115-input candidate](../exec-plans/active/session-query.md#progress-log) passed both package gates, actual Ubuntu PostgreSQL regressions and two-profile pinned Windows Edge. The pair covered Claim handoff, protected nonholder navigation, and suppression of stale results. Disposable resources were removed; pre-existing resources were left alone.
- **Deferred:** Repository/date/status queries, model-facing queries, hosted CI evidence, independent review and live acceptance.

## v0.26 — OAuth Session artifact reads (controlled checkpoint)

- **Window:** 2026-12-21, approximately 05:45–06:40 PST (UTC−08:00).
- **Artifacts:** [Design](../design-docs/design.md#26-list-and-preview-oauth-session-artifacts) (2,847 words) and [M-26](../exec-plans/active/oauth-artifacts.md) (2,373 words); release snapshots deferred.
- **Adds:** Current Session members can list and preview immutable text artifacts regardless of turn ownership. Preview renders literal text only. An explicit offline command installs isolated empty storage; there is no product artifact write or legacy import.
- **Verification:** The [117-input candidate](../exec-plans/active/oauth-artifacts.md#progress-log) passed both package gates, actual Ubuntu PostgreSQL and HTTPS artifact suites, and the bounded pinned Edge pair on unchanged retry. Controlled checks covered Session isolation, authority loss, restart, stale browser response clearing and absent read side effects. Disposable resources were removed. No live provider activity.
- **Deferred:** Artifact creation, target UI conformance, independent review and live acceptance.

## v0.27 — Single application send and volatile runtime (controlled checkpoint)

- **Window:** 2026-12-21, approximately 06:40–07:27 PST (UTC−08:00).
- **Artifacts:** [Design](../design-docs/design.md#27-qualify-one-app-send-and-volatile-runtime) and [M-27](../exec-plans/active/runner.md) (2,081 words); release snapshots deferred.
- **Adds:** An opt-in runner can issue one prompt-bearing application RPC after admission, with no replay and a positively verified volatile, swap-blocked scratch boundary. Fixed execution is unchanged. Free-text queue dispatch is not connected yet.
- **Verification:** The [126-input candidate](../exec-plans/active/runner.md#progress-log) passed actual no-network rootless Ubuntu CLI qualification and both package gates. The fixture reproduced a provider retry after one RPC, verified no application resend after ambiguity and showed fresh empty scratch after SIGKILL. Unknown retirement blocked new admission. No real provider or credential use.
- **Deferred:** Durable pending dispatch integration, live Copilot behavior and independent review. The controlled adapter does not prove provider exactly-once delivery or remote non-retention.

## v0.28 — Pending dispatch groundwork (partial checkpoint)

- **Artifacts:** [Design](../design-docs/design.md#28-execute-a-newly-eligible-oauth-session-request), [M-28 controlled evidence](../exec-plans/active/pending-dispatch.md#progress-log), and the [interim target conformance matrix](conformance.md).
- **Adds:** Durable eligibility, original-author binding, shared fencing, claim/intent, settlement and protected status. Production rejects attempts to enable the incomplete path at startup; normal OAuth remains record-only for pending requests.
- **Evidence:** Actual PostgreSQL lost-intent-ack and lost-settlement-ack cases demonstrated that unresolved work holds the shared fence across restart without replay. The controlled pinned Windows Edge pair read back redacted claimed and ambiguous states; those rows were seeded, not executed via the browser. The real isolated runner qualification remains offline BYOK only.
- **Blocker:** The LAN app cannot itself pass the loopback-only author runner guard. It needs a separately owned launcher/runner transport and positive CAPI credential-source, authorized egress and retirement proof. No provider, GitHub effect, or live acceptance is claimed.

## v0.29 — OAuth theme and responsive shell (controlled checkpoint)

- **Artifacts:** [Design](../design-docs/design.md#29-choose-a-theme-and-navigate-sessions) and [M-29](../exec-plans/active/oauth-shell.md#progress-log).
- **Adds:** System, Light and Dark modes before and after sign-in, same-browser synchronization and prepaint application. The OAuth workspace gains a collapsible desktop rail and single-column phone layout without changing protected navigation.
- **Verification:** Windows and Ubuntu package gates and actual pinned Edge passed on the 134-input candidate. Two tabs of one disposable profile proved synchronization; the first-paint check rejected an intentional late theme. Minimum measured text contrast was 6.64:1 at 1280 and 360 CSS px.
- **Deferred:** Full target UI, including PR and file views, and independent review.

## v0.30 — Read-only GitHub PR observation (controlled checkpoint)

- **Artifacts:** [Design](../design-docs/design.md#30-observe-pull-request-delivery) and [M-30](../exec-plans/active/pr-observation.md#progress-log).
- **Adds:** An explicit OAuth Session action checks one PR number in the requester's bound repository. After fresh numeric account proof it makes one bounded GET; verified results show only a known status and canonical link. No persistence, shared association, CI inference or repository mutation.
- **Verification:** Both package gates and actual Ubuntu PostgreSQL/direct pinned Windows Edge passed on the 135-input candidate with synthetic upstream transport. Failed account proof made no PR request; logout and navigation withheld obsolete responses; database and write counters stayed unchanged.
- **Deferred:** Live provider observation, run-to-PR binding, CI/review/merge lifecycle and independent review.

## v0.31 — Joined hosted worker and offline runner (partial controlled checkpoint)

- **Window:** 2026-12-21, implementation underway by 09:43 PST; joined proof completed by 10:01 PST (UTC−08:00).
- **Artifacts:** [Flow 28.4 and A-29](../design-docs/design.md#28-execute-a-newly-eligible-oauth-session-request) (2,870 words) and [M-31](../exec-plans/active/joined-runner.md#progress-log) (2,018 words); release snapshots deferred.
- **Adds:** The real hosted worker can prepare a separately isolated runner with an attempt ID but no prompt. It sends once only after the durable intent and fresh exact author checks; only positive retirement and same-attempt settlement release ownership.
- **Evidence:** On the [138-input candidate](../exec-plans/active/joined-runner.md#progress-log), real Ubuntu PostgreSQL, the actual offline SDK/CLI and two pinned disposable Windows Edge profiles showed `complete` and a separate lost-ACK `ambiguous`, with protected readback and no replay after restart. Separate exact-input package, runner, PostgreSQL, fixed OAuth and localhost checks passed.
- **Blocker:** Three ordinary paired regressions did not finish, and a fresh unchanged baseline also failed at a different checkpoint. The full ordinary browser regression is not qualified.
- **Deferred:** Lost PostgreSQL settlement ACK and interrupted retirement-observation proof composed with the real joined child; production CAPI source, author credential and permitted egress qualification; independent review and live acceptance. Production pending dispatch still refuses activation. Alice’s separate diagnostic recovery window logged no outcome; no new consent or model send.

## v0.32 — Partial check runs for the observed PR head (controlled checkpoint)

- **Window:** 2026-12-21, approximately 10:07–10:27 PST (UTC−08:00).
- **Artifacts:** [Flow 30](../design-docs/design.md#30-observe-pull-request-delivery) (2,990 words) and [M-32](../exec-plans/active/pr-check-runs.md#progress-log) (1,751 words); release snapshots deferred.
- **Adds:** At most one extra read in the bound repository, using the verified PR head SHA. The authenticated requester sees bounded check-run counts labeled partial and possibly stale; no aggregate CI verdict. Expired grants are denied using an atomic read-only check, while ordinary sign-in recovery keeps its existing behavior.
- **Evidence:** The [138-input candidate](../exec-plans/active/pr-check-runs.md#progress-log) passed both package gates and targeted pinned Edge/HTTPS with actual Ubuntu PostgreSQL: eight proofs, eight PR GETs, five check-run GETs, and two logout withholdings. The expired-grant regression reproduced an unintended write before the fix and verified zero writes and upstream calls afterward, preserving the ordinary recovery update.
- **Deferred:** Live GitHub reads, run association, automated delivery, formal independent review and CI evidence. The ordinary M-31 browser gate remains open.

## v0.33 — Durable recovery of a stand-in PR open (controlled checkpoint)

- **Window:** 2026-12-21, approximately 10:28–10:44 PST (UTC−08:00).
- **Artifacts:** [Flow 31](../design-docs/design.md#31-recover-a-controlled-runs-unconfirmed-pr-open) (2,959 words) and [M-33](../exec-plans/active/pr-recovery.md#progress-log) (1,592 words); release snapshots deferred.
- **Adds:** In the test harness only, persist the exact synthetic run’s original open intent before one possible call. Reconciliation claims its sole lookup durably, settles only an exact, uniquely correlated stand-in result, and reads committed state locally after a lost settlement acknowledgment. It never reconnects to production startup, the runner or browser.
- **Evidence:** Actual PostgreSQL 17 passed 22 cases, including lost transaction acknowledgments, held and aborted transactions, competing callers, three crash cuts and restart without replay. Both package gates and the unchanged Windows localhost Edge regression passed on the [142-input candidate](../exec-plans/active/pr-recovery.md#progress-log).
- **Deferred:** Real provider correlation/completeness, production execution/tool/author authority, real build/test/push evidence, UI and formal review/CI. Ordinary M-31 paired regression remains open.

## GitHub quota cooldown

- **Audit:** In the 17:48–18:48 UTC window on 2026-12-21, the only c4 live diagnostic ran until 17:56:29 UTC. Its revision had no PR, checks or metadata API calls; health checks and the browser device-status poll made no GitHub API calls. The diagnostic logged no recovery, probe or validation outcome. The `/user` calls for device completion, browser recovery, stale proof, an explicit probe or a queued job were not metered, so their exact historical counts cannot be reconstructed. Code review found no automatic GitHub loop that explains the shared quota exhaustion.
- **Fix:** Share a bounded process-local per-grant cooldown across hosted GitHub identity, repository and PR reads. Honor exhausted quota resets and `Retry-After`, default to a 60-second pause for a headerless 429, and make no automatic retry. Throttling is unavailability, not proof of revocation. Synthetic tests only; OAuth device traffic and Copilot SDK traffic are separate.
