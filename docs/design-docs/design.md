# Archon-Lite arena c4 design — v0.32

## Scope and assumptions

In disposable hosted OAuth, Alice submits newly eligible work. The app proves her authority and dispatches once to a real offline runner. Alice sees redacted status; uncertainty never triggers replay. Her private PR observation now includes partial check-run evidence when available.

### Decisions

- **v0.31 starts from `7d8bdea0a738d1a30509c10ed4358ac5af774817`.** Join the actual disposable hosted browser, PostgreSQL and offline runner; no runner double. Preserve other flows, fixed sources, bindings, pins and separate legacy dispatch. No live use, new sign-in or consent, product PR, hosted writes outside the disposable fixture, sudo or shared host changes.
- **v0.30 observes only:** no permission, association, CI, writes or execution. The [metadata code](../../src/server/oauth-repository-metadata.ts) demonstrates a separate read, not PR observation.
- **v0.29 presents only:** theme and responsive OAuth sign-in/list/detail. [Target UI](../target/ui-v1.0.md#2-visual-reference) guides visuals, not copied assets or wider scope. [Markup](../../src/web/oauth.html) shows controls, not shell conformance.
- **v0.28 started from `b0df558e3b9d5a43b8d737d1d157cb686c951dd5`.** Strict author-bound opt-in, fresh marker, distinct CAPI profile. [Live one-shot](../versions/report.md#v014--live-per-author-copilot-access) is separate from [controlled queue evidence](../exec-plans/active/oauth-validation.md#progress-log); [queue live gate](../exec-plans/active/oauth-validation.md#t-24--separate-limited-live-release-gate) deferred.
- **v0.27 BYOK stays offline.** [M-27](../exec-plans/active/runner.md#progress-log) demonstrated one app send, correlation, volatility and retirement, not CAPI or durable integration. Equivalent device proof only at the volatile boundary, never the [fixed resolver](../../src/model/copilot-access-linux.ts).

### Assumptions and boundaries

Keep [released trust](../versions/design-v0.13.md#assumptions-and-boundaries) and [runtime/consent policy](../versions/decisions.md#v014): bounded same-browser 24-hour recovery subject to expiry, not a longer eight-hour app session or restoration after logout. Future device flow needs a real GitHub HTTP 401 or named target scenario and advance coordinator warning. Account proof alone proves neither Copilot access nor credential source. Browser input and stored text are data, not authority.

### Offline investigation

The [offline investigation and subsequent run](../exec-plans/active/runner.md#progress-log) support an app-send guarantee, not provider exactly-once: `sendAndWait` retried after 503; timeout did not cancel a late reply. Empty config and logging off still left prompt/reply journal state. Deletion or graceful shutdown alone is not crash-safe confinement.

## Component dependency diagram

```mermaid
flowchart TD
  chat-ui-->local-web
  local-web-->identity-gate
  identity-gate-->provider-fixture
  local-web-->conversation
  local-web-->workspace-store
  local-web-->delivery-fixture
  local-web-->oauth-admission
  local-web-->oauth-validation-queue
  local-web-->oauth-validation-store
  oauth-admission-->oauth-grant-store
  oauth-admission-->oauth-validation-slot
  oauth-admission-->oauth-repository-metadata
  oauth-admission-->oauth-pending-requests
  oauth-admission-->workspace-store
  oauth-pending-requests-->oauth-grant-store
  oauth-pending-dispatch-->oauth-grant-store
  oauth-pending-dispatch-->oauth-validation-slot
  oauth-pending-dispatch-->oauth-validation-store
  oauth-pending-dispatch-->attempt-launcher
  attempt-launcher-->offline-runner
  offline-runner-->copilot-access
  oauth-provision-->oauth-grant-store
  oauth-validation-queue-->oauth-grant-store
  oauth-validation-queue-->oauth-validation-slot
  oauth-validation-queue-->oauth-validation-store
  oauth-validation-slot-->oauth-validation-store
  oauth-validation-slot-->copilot-access
  oauth-validation-store-->oauth-grant-store
  conversation-->model-adapter
  conversation-->workspace-store
  transcript-import-->workspace-store
  oauth-provision-->workspace-store
  node-validation
  worktree-validation
```

## Components and contracts

Same-origin browser edge. Fixtures are injected, never imported from `tests/` by product code. The [v0.14 contracts](../versions/design-v0.14.md#components-and-contracts) remain the released baseline.

|Contract ID|Component|Owning file / path|Callers (allowed importers)|Public interface, inputs/outputs, and error behavior|
|---|---|---|---|---|
|C-01|chat-ui|`src/web/`|Browser|Existing OAuth controls, theme and responsive shell; explicit, transient PR observation. Proposal: explicit Session artifact list and inert, transient preview.|
|C-02|local-web|`src/server/`|chat-ui|Protected OAuth routes and private, no-store PR observation. Proposal: validate artifact selectors and reauthorize before private, no-store disclosure.|
|C-03|conversation|`src/conversation/`|local-web|Released queue and controls, unchanged.|
|C-04|model-adapter|`src/model/`|conversation|Released restricted execution, unchanged.|
|C-05|workspace-store|`src/conversation/`|conversation, transcript-import, local-web, oauth-admission, oauth-provision|Existing workspace, search, query and Memory; no fixture persistence. Proposal: verify isolated artifact storage and project bounded rows in a protected read-only snapshot.|
|C-06|transcript-import|`src/conversation/`|Operator|Released offline import.|
|C-07|identity-gate|`src/server/`|local-web|Released fixture admission and actor/session mapping.|
|C-08|provider-fixture|`tests/`|identity-gate by injection; harness|Synthetic sign-in only.|
|C-09|delivery-fixture|`tests/`; interface in `src/server/`|local-web by injection; harness|Synthetic evidence and receipt inputs only.|
|C-10|node-validation|`tests/`|Operator|Fixed workload and exact cleanup.|
|C-11|worktree-validation|`tests/`|Operator|Fixed target, replacement and teardown.|
|C-12|oauth-admission|`src/server/`|local-web|Browser authority and one-shot; server selects bindings. Protected reads reuse local numeric account proof without refresh or credential disclosure.|
|C-13|oauth-grant-store|`src/conversation/`|oauth-admission, oauth-validation-queue, oauth-pending-requests, oauth-validation-store, oauth-provision, oauth-pending-dispatch|Exact grant generation, hashed recovery records and shared fenced writer.|
|C-14|copilot-access|`src/model/`|oauth-validation-slot, offline-runner|Fixed runner unchanged; offline BYOK distinct from restricted CAPI. Redacted outcome only; runner status is not external retirement proof.|
|C-15|oauth-validation-queue|`src/server/`|local-web|Fixed submission and FIFO worker; exact original authority, confirmed pre-send intent and settlement by the same attempt.|
|C-16|oauth-repository-metadata|`src/server/`|oauth-admission|One bounded authenticated metadata GET; flow 16 only.|
|C-17|oauth-pending-requests|`src/server/`|oauth-admission|Submission and preclaim controls; mark only newly eligible rows. Protected redacted status; no runner calls.|
|C-18|oauth-validation-slot|`src/server/oauth-validation-slot.ts`|oauth-admission, oauth-validation-queue, oauth-pending-dispatch|Shared admission and release for all three entries; fail closed on busy, fenced or unproven state.|
|C-19|oauth-validation-store|`src/server/oauth-validation-store.ts`|local-web, oauth-validation-queue, oauth-validation-slot, oauth-pending-dispatch|Existing fixed records and redacted status; common durable marker clearance, intent and settlement via the fenced writer.|
|C-20|oauth-provision|`src/server/oauth-provision.ts`|Operator|Offline Memory install and receipt upgrade. Proposal: separate empty artifact install; refuse unverified or conflicting storage. No runtime entry.|
|C-21|oauth-pending-dispatch|`src/server/`|Hosted OAuth worker entry|New eligible claims only; exact authority, shared slot, same-attempt intent and settlement. No replay.|
|C-22|attempt-launcher|Disposable harness|oauth-pending-dispatch|Owns private stdio and exact child lifecycle; supplies independent retirement verdict, never authority or store access.|
|C-23|offline-runner|`src/model/runner/`|attempt-launcher|Actual isolated runner; preflight before prompt when feasible, one send, redacted status only.|

### Why these boundaries

The [fixed fence](../exec-plans/active/fixed-fence.md#m-21--fence-the-fixed-one-shot-and-fixed-queue) keeps transactions outside runtime work; fixed sends still need neither arbitrary text nor metadata. [Admission](../../src/server/oauth-admission.ts) derives `github-<id>`; storage owns membership and provenance. Proposal (artifacts): reuse the protected reader and offline provision, never the legacy writer or provider refresh. SQL errors stay generic.

## End-to-end flows

### 1. Sign in and share a session

[Released sign-in, isolation and restart](../versions/design-v0.9.md#1-sign-in-and-share-a-session).

### 2. Submit, claim and dispatch

[Released author-bound queue](../versions/design-v0.9.md#2-submit-claim-and-dispatch).

### 3. Stop, recover and resume

[Released run controls and recovery](../versions/design-v0.9.md#3-stop-recover-and-resume); not OAuth active abort.

### 4. Upgrade the released workspace (v0.4 to v0.5)

[Historical upgrade](../versions/design-v0.9.md#4-upgrade-the-released-workspace-v04-to-v05).

### 5. Share a workspace note in Sessions

[Released notes](../versions/design-v0.9.md#5-share-a-workspace-note-in-sessions).

### 6. Share a session artifact

[Released artifacts](../versions/design-v0.9.md#6-share-a-session-artifact).

### 7. Upgrade released v0.6 to v0.7

[Historical upgrade](../versions/design-v0.9.md#7-upgrade-released-v06-to-v07); v0.10 uses the existing schema.

### 8. Read synthetic delivery status

[Released status and receipts](../versions/design-v0.10.md#8-read-synthetic-delivery-status).

### 9. Confirm simulated delivery and reconcile

[Released simulation](../versions/design-v0.12.md#9-confirm-simulated-delivery-and-reconcile).

### 10. Validate fixed Node work in a rootless container

[Released fixed validation](../versions/design-v0.12.md#10-validate-fixed-node-work-in-a-rootless-container).

### 11. Prepare and test a real worktree

[Released worktree flow](../versions/design-v0.12.md#11-prepare-and-test-a-real-worktree); no `copilot-dev` chat in Round 2.

### 12. Sign in with GitHub and read the shared Session

[Released admission](../versions/design-v0.14.md#12-sign-in-with-github-and-read-the-shared-session); **Copy code** checkpoint was [controlled only](../exec-plans/active/oauth-validation.md#progress-log).

### 13. Recover or sign out of this browser

[Released recovery and sign-out](../versions/design-v0.14.md#13-recover-or-sign-out-of-this-browser); apply current continuity policy.

### 14. Test Copilot access for this author

[Released one-shot](../versions/design-v0.14.md#14-test-copilot-access-for-this-author); apply the shared boundary in flow 21.

### 15. Queue fixed Copilot validation and check its status

[Full fixed validation contract](fixed-oauth-validation.md#15-queue-fixed-copilot-validation-and-check-its-status); apply the shared boundary in flow 21.

### 16. Check repository metadata

[Controlled contract and evidence](../exec-plans/active/repository-metadata.md#milestones). Explicit requester-only GET after fresh exact account/binding proof. Recheck before disclosure; metadata or reported pull is not content or write authority. No persistence or execution.

### 17. Search retained Sessions

[Controlled contract and evidence](../exec-plans/active/session-search.md#milestones). Bounded private snapshot, literal matching, whole-field refusal and requester-only excerpts after authority recheck. No provider or writes.

### 18. Claim an OAuth Session

[Controlled contract and evidence](../exec-plans/active/session-claim.md#milestones). Explicit local authority and shared writer at every lock, commit and disclosure boundary. Last committed Claim wins; read back the current holder on uncertainty. No change to original request authorship.

### 19. Record a pending OAuth Session request

[Controlled contract and evidence](../exec-plans/active/pending-requests.md#milestones). Current holder only, fixed server binding, unique per-author UUID, exact 1–512 UTF-8 bytes with existing secret refusal. Check holder under the Claim writer; acknowledge confirmed commits only. Bounded member list and protected author reconciliation by Session, ID and exact content. No overwrite or replay. Previously recorded rows remain undispatched.

### 20. Stop or Resume an undispatched OAuth request

[Controlled contract and evidence](../exec-plans/active/request-controls.md#milestones). Same-origin conditional state/version change, original authorized author only, including a separately authorized same-account browser after handoff. Preserve identity, bytes and ordinal; Resume restores pending, never creates a row. Lost or stale response requires protected read-only status by Session and ID before another explicit action; no replay, attribution or inference from the list. Clear private data on authority loss. Peers never receive control IDs or versions. Preserve the v0.19 additive upgrade. Controls end at claim-to-execute, not at the first provider response.

### 21. Fence the fixed one-shot and fixed queue

[Full controlled fence contract](../exec-plans/active/fixed-fence.md#m-21--fence-the-fixed-one-shot-and-fixed-queue) and [recorded evidence](../exec-plans/active/fixed-fence.md#progress-log). Both entries require the shared slot and confirmed clear durable marker before runtime. Hold through proven retirement and original-attempt settlement, including late intent; uncertainty keeps the fence, never authorizes a send or replay, and is not repaired by restart. Preserve reply, redaction and completion rules; pending controls and Memory never enter or wake the slot.

### 22. Read OAuth Workspace Memory

Keep the [v0.22 installation, authority and projection contract](../exec-plans/active/workspace-memory.md#m-22--read-oauth-workspace-memory) and its [demonstrated catalog and lookahead decisions](../exec-plans/active/workspace-memory.md#progress-log). Explicit offline empty install; protected workspace-only list/detail/history, double authorization including missing, screened projections and transient display. List follows flow 24.

### 23. Create or revise an OAuth Workspace Memory note

[Controlled save contract](../exec-plans/active/memory-saves.md#m-23--create-or-revise-an-oauth-workspace-memory-note) and [evidence](../exec-plans/active/memory-saves.md#progress-log): offline receipt upgrade, exact member Create and original-author Revise, immutable history, private diagnostics and exact reconciliation without replay. Title 5–120 code points/480 bytes, body 1–4,096/16,384 bytes, JSON ≤32 KiB; 1,000 notes and 50 revisions each. Navigation loses an unconfirmed attempt, not necessarily the save.

### 24. Query OAuth Workspace Memory

[Controlled query contract](../exec-plans/active/memory-query.md#m-24--query-oauth-workspace-memory) and [evidence](../exec-plans/active/memory-query.md#progress-log): All/My, literal case-sensitive current text, exact legacy `creator` (not with `author`), whole-workspace validation before filtering, no text in SQL. Refuse unsafe heads or >1,000; fetch ≤1,001. Descending exclusive pages ≤20, no totals; `before` positive int32 or null. JSON ≤2 KiB; nonblank supplied text ≤64 code points/256 UTF-8 bytes, unnormalized. Filter changes restart; matches can change across snapshots.

### 25. Query retained OAuth Sessions

[v0.25 contract](../exec-plans/active/session-query.md#m-25--query-retained-oauth-sessions) and [controlled evidence](../exec-plans/active/session-query.md#progress-log): explicit All/Held by me, not search. Double authorization and whole-workspace screening before filtering. Titles nonblank, ≤120 code points/480 UTF-8 bytes. Snapshot holder is not read authority. Inert title and protected link only; no counts, previews, cursors, date/repository/status inference, joins, persistence or replay. Clear obsolete results.

### 26. List and preview OAuth Session artifacts

Preserve the [install, protected read and display contract](../exec-plans/active/oauth-artifacts.md#m-26--list-and-preview-oauth-session-artifacts) and its [partial controlled evidence](../exec-plans/active/oauth-artifacts.md#progress-log); [v0.7](../versions/design-v0.7.md#6-share-a-session-artifact) proves legacy only. Targets inform discovery, not SDK files, trees or tabs.

1. Exclusive offline empty install; no adoption, repair, startup migration or product writes. Reject public v4 storage.
2. Verify membership, catalog and exact Session twice, including empty or missing. No refresh, holder or author gate.
3. **Proposal — Bounded projection.** `before` stays in Session; next is the last returned ID only with lookahead. Body-free `id`, `author`, `title` list; secret-screen full projected fields, including lookahead. Require well-formed nonblank text; reject C0/C1 and DEL except body tab and LF. Refuse unsafe, overflowing or unverified projections wholesale.
4. **Proposal — Inert display.** Whitespace-preserving text only; no markup, autolinks, embeds or downloads. Explicit List, Next and Preview, no polling or retries. Clear obsolete or private results per linked contract; no artifact data in URLs, persisted browser state, diagnostics or model inputs.

### 27. Qualify one app send and volatile runtime

1. [Offline contract and evidence](../exec-plans/active/runner.md#m-27--qualify-one-app-send-and-volatile-runtime): subscribe before the single `session.send`, after confirmed intent and current original-author check. Require correlated reply and completion within deadline. Pre-send refusal sends nothing; lost acknowledgment, missing correlation or timeout is ambiguity, not cancellation. Ignore late events; never replay. v0.27 exercises the adapter, not durable integration.
2. Before admitting free text, verify runtime writable roots are private and volatile: kernel `noswap` tmpfs or runtime-scoped private tmpfs with dedicated cgroup zero swap. Keep Landlock, core limits and app fences. Refuse unverifiable confinement; require confirmed retirement before release. Deletion or graceful shutdown alone proves neither.
3. [Authoritative opt-in volatile device verification](../exec-plans/active/runner.md#milestones).

### 28. Execute a newly eligible OAuth Session request

[M-28 contract](../exec-plans/active/pending-dispatch.md#m-28--execute-a-newly-eligible-oauth-session-request); [partial evidence](../exec-plans/active/pending-dispatch.md#progress-log) used a substitute and did not join the hosted worker to the isolated runner. [Current startup](../../src/server/start-oauth.ts) refuses production opt-in; keep refusing pending separately authorized live CAPI transport and explicit-only source proof. Restricted CAPI remains distinct, with no fallback.

1. Recheck opt-in and fresh verified install marker at admission; only new holder submissions qualify. Preserve exact request/original author; no promotion or transfer. Through flow 21's slot and durable clearance, confirm exact claim; Stop/Resume ends there.
2. The launcher owns private per-attempt stdio to the separate `network=none`, zero-swap runner. No app Docker socket, process takeover, new listener or shared socket. Control plane, OAuth grants and database stay outside. Only controlled account and loopback BYOK fixtures with synthetic credentials; preserve pins, device and confinement validation.
3. Qualify before prompt when feasible. The app rechecks exact original authority and binding and confirms durable intent before the only prompt-bearing frame. Bridge copies are memory-only; existing request storage is unchanged. No raw stdout/stderr, reply, grant or prompt diagnostics; only redacted statuses and bounded control metadata.
4. **Proposal — framing:** versioned fixed header (type, fresh 128-bit attempt ID bound to claim and exact child, byte length), strict phase order, bounded deadlines and lengths (prompt ≤512 UTF-8 bytes). Reject wrong identity, duplicate, malformed, oversized or truncated frames; no resynchronization or retransmission. Runner rechecks confinement before its single send.
5. Lost or uncertain ACK never replays; possible send is ambiguous. Launcher independently verifies the exact child and descendants retired; runner ACK, EOF or timeout cannot prove retirement. Unproven retirement or settlement keeps the fence across restart. Release only after positive retirement and confirmed same-attempt settlement; disclose authorized redacted status only.

### 29. Choose a theme and navigate Sessions

System (default), Light and Dark are available before and after sign-in. Remember the choice per browser, synchronize tabs, and follow OS changes in System without reload or wrong-theme flash.

**Proposal:** Use a collapsible desktop rail and single-column phone layout with a keyboard-accessible toggle. Keep native links and existing controls reachable; unavailable preferences fall back to System.

### 30. Observe pull request delivery

**v0.32 (from `2f90d96`).** Extend the [demonstrated v0.30 read](../exec-plans/active/pr-observation.md#progress-log). Keep the explicit PR-number-only POST, exact browser/Session membership, configured repository ID/name, requester grant generation/token and one fresh matching numeric account proof. Recheck exact authority before each GET and disclosure; cancellation or authority loss withholds everything. Fixtures use synthetic responses without live auth or GitHub traffic.

1. Verify PR number, base repository and state/merged consistency. Keep Open/Closed/Merged and the canonical link, otherwise Unavailable without a link. Only a verified lowercase 40-hex `head.sha` addresses `/repos/{owner}/{repo}/commits/{sha}/check-runs?filter=all&per_page=20` on `api.github.com`, in the bound repository, never the fork.
2. Share eight seconds through both bodies; ≤64 KiB/body, strict UTF-8/JSON. No redirects, retries, pagination or fallback. Require nonnegative safe-integer `total_count` and exactly `min(total_count,20)` rows; larger totals are valid. Reject inconsistencies, duplicate IDs, wrong row SHAs or invalid status/conclusion pairs.
3. If evidence is absent or unavailable, return only the existing PR result while authorized. Otherwise add SHA and first-page counts: pending, completed-success, completed-other. Zero means no runs returned. No check names, provider URLs or raw diagnostics.
4. Label **Partial check runs for observed head; head may have changed**. No second PR read. Omit external status contexts, reviews and rules; never infer green or merge-ready. Clear obsolete results on replacement, authority loss or navigation; ignore late responses.

## Architecture invariants

Keep released [A-01–A-09](../versions/design-v0.9.md#architecture-invariants) and [A-10–A-13](../versions/design-v0.12.md#architecture-invariants).

- **A-14 — Current OAuth authorization.** Protected browser calls require roster (at most ten numeric IDs), membership, unambiguous binding and proof under five minutes. Flows 17–20 and 22–26 do not refresh proof. Worker proof is separate. Only 14, 15 and the gated lane 28 may send, under the shared flow 21 boundary.
- **A-15 — Live admission proof stays separate.** Preserve [v0.13 paired criteria](../versions/design-v0.13.md#architecture-invariants).
- **A-16 — Released one-shot proof stays separate.** Preserve [v0.14 account, source, reply and retirement criteria](../versions/design-v0.14.md#architecture-invariants).
- **A-17 — Durable execution and shared status.** Keep fixed-validation proof separate; demonstrate exact binding, lost acknowledgment, authority changes, restart/no replay and no overlap on the exact candidate.
- **A-18 — Live gate stays deferred.** Existing limited Alice-only send allowance is historical, not permission for this increment. No live access now.
- **A-19 — Metadata stays explicit and private.** Only flow 16 can make the repository GET; metadata never feeds execution.
- **A-20 — Search stays local and read-only.** No provider, persistence or query/excerpt logging.
- **A-21 — Undispatched controls stay local and author-bound.** Demonstrate stale-version refusal, handoff, same-account readback and uncertainty without replay. No control request calls a provider or runner.
- **A-22 — Fixed runtime admission and retirement share a fence.** Preserve the [controlled proof requirements](../exec-plans/active/fixed-fence.md#m-21--fence-the-fixed-one-shot-and-fixed-queue), including both entry orders, durable marker refusal, late intent and uncertain retirement/settlement without replay.
- **A-23 — Memory reads and install stay isolated.** Preserve the [controlled proof requirements](../exec-plans/active/workspace-memory.md#m-22--read-oauth-workspace-memory): exact empty offline install, incompatible storage refusal, bounded reads without writes, mid-read authority loss, no fallback or external effects.
- **A-24 — Only authorized, exact human saves change Memory.** Preserve [controlled proof](../exec-plans/active/memory-saves.md#m-23--create-or-revise-an-oauth-workspace-memory-note), unrelated state and isolated side effects; no live or CI credit.
- **A-25 — Query is read-only.** No schema/state changes, writes, refresh, provider or dispatch. Prove refusal, paging and disclosure boundaries in the [controlled environments](../../AGENTS.md#environments).
- **A-26 — Sessions query boundary.** Holder is a filter, not permission. No text matching, writes, execution, provider calls or private row disclosure; see [controlled proof](../exec-plans/active/session-query.md#progress-log).
- **A-27 — Proposal: artifact isolation and inert disclosure.** Structurally exclude artifact writer, legacy fallback and active rendering paths. Use [controlled environments](../../AGENTS.md#environments) to demonstrate exact empty install, tamper refusal, scope and both authority checks, immutable bounded reads across restart, literal display and no side effects on the exact candidate.
- **A-28 — Local guarantee only.** Require exact-candidate proof; no CAPI delivery count, remote retention or cancellation guarantee.
- **A-29 — Joined offline proof.** On one exact candidate join real hosted worker, browser, PostgreSQL and offline runner under controlled egress; prove send ordering, privacy, retirement and durable fencing. Earlier split proofs do not count. No live source, credit or CAPI proof. See [Environments](../../AGENTS.md#environments).
- **A-30 — Presentation is not authority.** Persist only theme; retain literal rendering and existing requests, authorization and dispatch restrictions. Text meets WCAG AA contrast in both themes.
- **A-31 — Observation is not delivery authority.** No automatic fetch, backfill, repairs, persistence, dispatch, or repository writes. Status and link prove neither permission, association with a Session or request, nor CI or merge readiness.

## Open questions and risks

- **Shell behavior unverified:** first paint, cross-tab updates and narrow keyboard navigation need browser evidence.
- **Composition unverified:** preflight must not consume a prompt; if the runner cannot separate qualification from prompt intake without weakening guards, report the blocker. Launcher uncertainty costs availability, not a bypass.
- **Live activation unproven and out of scope.** Requires separate authorization, actual positive preflight for the exact candidate in a permitted rootless runtime, and already-admitted exact authority with actual explicit-only source proof. No mocks, policy changes, new profiles or consent to fill gaps. Uncertain fences can block across restart; no manual unfence.
- **Retained risks.** Artifact screening is not a guarantee; no ingestion outside approved synthetic seeding. [Memory diagnostics](../exec-plans/active/memory-saves.md#progress-log) and [query timings](../exec-plans/active/memory-query.md#progress-log) do not prove artifact behavior. Target redaction/tools, broader queries, live gates and [simulation risks](../versions/design-v0.10.md#open-questions-and-risks) remain.
