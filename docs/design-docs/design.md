# Archon-Lite arena c4 design — v0.26

## Scope and assumptions

Alice opens a shared OAuth Session and lists its immutable text artifacts. Bob can preview the same text without holding the turn. Markup, links and paths stay literal. An empty list means no artifacts on that page; denied or unsafe reads are not empty.

### Decisions

- **v0.26 starts from supplied `e6bbc2138a695358741901e3dbce1558494d7d16`.** Human browser, read-only OAuth Session list and literal preview. Current Session membership and roster before read and disclosure; no holder gate. No artifact runtime writes, external writes, downloads, tool/model action or cross-mode data. The proxy approved an explicit offline additive empty OAuth-owned install if needed, conservative existing byte bounds and screening, and synthetic seeding only by the approved disposable harness.
- [Released v0.7](../versions/design-v0.7.md#6-share-a-session-artifact) supplies Session scoping, attribution, bounded browsing and literal preview; its [evidence](../versions/report.md#v07--immutable-session-text-artifacts) demonstrated those in legacy mode only. The immutable [target membership rule](../target/design-v1.0.md#4-system-invariants) and [artifact UI](../target/ui-v1.0.md#files) inform discovery, not SDK files, a tree, new tabs or rendered Markdown/HTML in this slice.
- Preserve flows 1–25. The [v0.25 checkpoint](../exec-plans/active/session-query.md#progress-log) demonstrates controlled Sessions query and two-stage authorization, not OAuth artifact reads. Keep exact fixed execution source, bindings, SDK/CLI/protocol pins and separate legacy dispatch. [One-shot live](../versions/report.md#v014--live-per-author-copilot-access) and [queue controlled](../exec-plans/active/oauth-validation.md#progress-log) remain separate; the [live queue gate](../exec-plans/active/oauth-validation.md#t-24--separate-limited-live-release-gate) is deferred and pending dispatch stays off.

### Assumptions and boundaries

Keep [released trust](../versions/design-v0.13.md#assumptions-and-boundaries) and [runtime/consent policy](../versions/decisions.md#v014): bounded same-browser 24-hour recovery subject to expiry, not a longer eight-hour app session or restoration after logout. Future device flow needs a real GitHub HTTP 401 or named target scenario and advance coordinator warning. Account proof alone proves neither Copilot access nor credential source. Browser input and stored text are data, not authority.

**Schema finding.** [OAuth provision and Session schema](../../src/conversation/workspace-store.ts#L212-L286) use workspace/provision version 1 and workspace membership, not a separate Session roster; the Session belongs to that workspace. OAuth readers expose Sessions and separate [Workspace Memory](../../src/conversation/note-store.ts#L84), not artifacts. [Legacy artifact DDL](../../src/conversation/artifact-store.ts#L39-L66) creates public tables, an upgrade marker explicitly rejected by OAuth, and changes the workspace to v4. Do not reuse or adopt them; separate OAuth storage is needed. This is source inspection, not a database or hosted run.

## Component dependency diagram

```mermaid
flowchart TD
  chat-ui --> local-web
  local-web --> identity-gate
  identity-gate --> provider-fixture
  local-web --> conversation
  local-web --> workspace-store
  local-web --> delivery-fixture
  local-web --> oauth-admission
  local-web --> oauth-validation-queue
  local-web --> oauth-validation-store
  oauth-admission --> oauth-grant-store
  oauth-admission --> oauth-validation-slot
  oauth-admission --> oauth-repository-metadata
  oauth-admission --> oauth-pending-requests
  oauth-admission --> workspace-store
  oauth-pending-requests --> oauth-grant-store
  oauth-provision --> oauth-grant-store
  oauth-validation-queue --> oauth-grant-store
  oauth-validation-queue --> oauth-validation-slot
  oauth-validation-queue --> oauth-validation-store
  oauth-validation-slot --> oauth-validation-store
  oauth-validation-slot --> copilot-access
  oauth-validation-store --> oauth-grant-store
  conversation --> model-adapter
  conversation --> workspace-store
  transcript-import --> workspace-store
  oauth-provision --> workspace-store
  node-validation
  worktree-validation
```

## Components and contracts

Same-origin browser edge. Fixtures are injected, never imported from `tests/` by product code. The [v0.14 contracts](../versions/design-v0.14.md#components-and-contracts) remain the released baseline.

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | chat-ui | `src/web/` | Browser | Existing OAuth controls. Proposal: explicit Session artifact list and inert, transient preview. |
| C-02 | local-web | `src/server/` | chat-ui | Existing protected OAuth routes. Proposal: validate artifact selectors and reauthorize before private, no-store disclosure. |
| C-03 | conversation | `src/conversation/` | local-web | Released queue and controls, unchanged. |
| C-04 | model-adapter | `src/model/` | conversation | Released restricted execution, unchanged. |
| C-05 | workspace-store | `src/conversation/` | conversation, transcript-import, local-web, oauth-admission, oauth-provision | Existing workspace, search, query and Memory; no fixture persistence. Proposal: verify isolated artifact storage and project bounded rows in a protected read-only snapshot. |
| C-06 | transcript-import | `src/conversation/` | Operator | Released offline import. |
| C-07 | identity-gate | `src/server/` | local-web | Released fixture admission and actor/session mapping. |
| C-08 | provider-fixture | `tests/` | identity-gate by injection; harness | Synthetic sign-in only. |
| C-09 | delivery-fixture | `tests/`; interface in `src/server/` | local-web by injection; harness | Synthetic evidence and receipt inputs only. |
| C-10 | node-validation | `tests/` | Operator | Fixed workload and exact cleanup. |
| C-11 | worktree-validation | `tests/` | Operator | Fixed target, replacement and teardown. |
| C-12 | oauth-admission | `src/server/` | local-web | Browser authority and one-shot; server selects bindings. Protected reads reuse local numeric account proof without refresh or credential disclosure. |
| C-13 | oauth-grant-store | `src/conversation/` | oauth-admission, oauth-validation-queue, oauth-pending-requests, oauth-validation-store, oauth-provision | Exact grant generation, hashed recovery records and shared fenced writer. |
| C-14 | copilot-access | `src/model/` | oauth-validation-slot | Fixed restricted runner; redacted result, per-attempt filesystem fence and local retirement proof. |
| C-15 | oauth-validation-queue | `src/server/` | local-web | Fixed submission and FIFO worker; exact original authority, confirmed pre-send intent and settlement by the same attempt. |
| C-16 | oauth-repository-metadata | `src/server/` | oauth-admission | One bounded authenticated metadata GET; flow 16 only. |
| C-17 | oauth-pending-requests | `src/server/` | oauth-admission | Record-only submission, controls and status. No worker access. |
| C-18 | oauth-validation-slot | `src/server/oauth-validation-slot.ts` | oauth-admission, oauth-validation-queue | Owns cross-entry admission and release; fails closed on a busy or fenced slot or unprovable admission or retirement. |
| C-19 | oauth-validation-store | `src/server/oauth-validation-store.ts` | local-web, oauth-validation-queue, oauth-validation-slot | Fixed-queue records, redacted status and positive marker-clear check via the existing writer; see flow 21. |
| C-20 | oauth-provision | `src/server/oauth-provision.ts` | Operator | Offline Memory install and receipt upgrade. Proposal: separate empty artifact install; refuse unverified or conflicting storage. No runtime entry. |

### Why these boundaries

The [fixed fence](../exec-plans/active/fixed-fence.md#m-21--fence-the-fixed-one-shot-and-fixed-queue) keeps writer transactions short and outside runtime work; no arbitrary text or metadata prerequisite. [Local admission](../../src/server/oauth-admission.ts) derives `github-<id>`; storage owns membership and row provenance. Proposal: reuse the [protected reader](../../src/conversation/workspace-store.ts#L304-L378) and [offline provision boundary](../../src/server/oauth-provision.ts), not the legacy writer or provider refresh. SQL failures surface only as generic outcomes.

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

Keep the [controlled save contract](../exec-plans/active/memory-saves.md#m-23--create-or-revise-an-oauth-workspace-memory-note) and [demonstrated evidence](../exec-plans/active/memory-saves.md#progress-log): separate offline receipt upgrade, exact-byte member Create and original-author Revise, immutable history, locked current authority, scoped writer diagnostics and explicit exact-attempt reconciliation without replay. Title 5–120 code points/480 bytes, body 1–4,096/16,384 bytes, JSON ≤32 KiB; 1,000 notes and 50 revisions each. Leave the page and the unconfirmed attempt is lost, not necessarily the save.

### 24. Query OAuth Workspace Memory

Keep the [controlled query contract](../exec-plans/active/memory-query.md#m-24--query-oauth-workspace-memory) and [demonstrated evidence](../exec-plans/active/memory-query.md#progress-log): explicit All/My with optional case-sensitive literal current title/body, exact `creator` API compatibility (not with `author`), no SQL text binding, validation of ≤1,001 heads before filtering or paging, refusal on overflow (>1,000) or any unsafe head, descending exclusive pages of ≤20 without totals. JSON ≤2 KiB; text ≤64 code points/256 UTF-8 bytes, no normalization or blank supplied text. `before` is positive int32 or null. Changing filters restarts; later snapshots can change matches.

### 25. Query retained OAuth Sessions

Keep the [v0.25 contract](../exec-plans/active/session-query.md#m-25--query-retained-oauth-sessions) and [controlled evidence](../exec-plans/active/session-query.md#progress-log). Explicit All/Held by me on OAuth home, distinct from literal search. Exact `POST /api/oauth/sessions/query`, strict JSON ≤128 bytes with only `holder: "all" | "me"`. Verify authority twice, including empty. Screen the whole workspace (fetch ≤33, refuse >32), including canonical member holders, opaque IDs and titles (nonblank, ≤120 code points/480 UTF-8 bytes), before filtering. Return only inert title and protected link in bytewise ID order. No counts, previews or cursors. Holder is snapshot-relative, not read authority. No date, repository or status inference or request/run joins. No persistence or replay; clear obsolete results.

### 26. List and preview OAuth Session artifacts

1. **Proposal — Install once, offline.** Stop app, verify private backup and original key, then use an explicit operator command under the exclusive provision writer in one serializable transaction. Verify exact PostgreSQL 17 OAuth catalog, provision, workspace and membership, including existing Memory, and absence of conflicting/legacy storage. Add only private `c4_oauth_artifacts`: an object-bound catalog marker and immutable rows keyed by workspace, Session and canonical UUIDv4, with original member author, unique positive insertion ordinal, title and body. Require scoped foreign keys, text constraints and Session-order index. Verify exact owned objects, no unexpected grants, policies, triggers or rules, and empty rows and untouched sequence before confirmed commit. Refuse partial, substituted or repeated installs; stop on uncertain commit. No migration at startup, repair, copying, version bump or unrelated changes. Uninstalled/incompatible means artifacts unavailable only. Harness seeds synthetic data only after empty proof; no product mutation or import path.
2. **Proposal — Open explicitly and authorize twice.** OAuth Session detail only. Exact JSON POST `/api/oauth/artifacts/{list,detail}`, ≤256 UTF-8 bytes, `sessionId` (existing 24-character ID) with optional exclusive UUIDv4 `before` (null starts) for list, required UUIDv4 `id` for detail. Require exact keys, strict UTF-8, single length and JSON content type, matching Host/Origin, unambiguous browser/session/recovery cookies; reject query strings, forwarding, encoding, duplicate keys and other shapes. Private, no-store including failures. Before artifact access in a repeatable-read read-only snapshot, verify OAuth provision, exact live binding/recovery/grant generation, roster, fresh proof, workspace membership, target Session in that workspace and artifact catalog/marker. Independently recheck current authority and target Session in a fresh read-only snapshot before disclosure, including empty or missing, requiring unchanged binding, actor and generation through serialization. Subject to existing 2.5 s statement, 3 s connection/query and 10 s request limits and disconnect cancellation. No refresh; neither holder nor original author controls access.
3. **Proposal — Bound and screen before returning.** Preserve 50 per Session and 1,000 per workspace ceilings with bounded overflow checks, no totals. List newest first by ordinal, fetch ≤21, return ≤20 metadata rows (`id`, `author`, `title`); read no bodies. Resolve `before` in the same workspace and Session; next is the last returned ID only when there is a lookahead. Scope detail by workspace, Session and ID: return one row with body, or generic missing (also for off-Session ID; off-Session cursor is invalid). Bound at source; require canonical IDs, original OAuth member attribution and well-formed nonblank text, title ≤120 UTF-8 bytes and body ≤8,192. Reject C0/C1 controls and DEL, except body tab and LF. Apply existing whole-field secret-shape checks to each projected field, including list lookahead; an unsafe body refuses preview, not a body-free list. Any unsafe projection, overflow or incomplete check refuses the entire response without excerpts or diagnostics.
4. **Proposal — Show text, not content.** Use DOM text nodes (`textContent`) with whitespace-preserving body; never parse markup, autolink, embed, fetch a path/URL, or offer raw file or download routes. Explicit List, Next and Preview only; no prefetch, polling or retries. Separate empty, missing, denied and unavailable; clear affected private results on error, close, Session change, navigation or logout, and discard obsolete responses. No artifact values in URLs, persistent browser state, diagnostics or model inputs.

## Architecture invariants

Keep released [A-01–A-09](../versions/design-v0.9.md#architecture-invariants) and [A-10–A-13](../versions/design-v0.12.md#architecture-invariants).

- **A-14 — Current OAuth authorization.** Protected browser calls require roster (at most ten numeric IDs), membership, unambiguous binding and proof under five minutes. Flows 17–20 and 22–26 do not refresh proof. Worker proof is separate. Only flows 14 and 15 send to the model in OAuth mode; flow 21 governs their shared boundary.
- **A-15 — Live admission proof stays separate.** Preserve [v0.13 paired criteria](../versions/design-v0.13.md#architecture-invariants).
- **A-16 — Released one-shot proof stays separate.** Preserve [v0.14 account, source, reply and retirement criteria](../versions/design-v0.14.md#architecture-invariants).
- **A-17 — Durable execution and shared status.** Keep fixed-validation proof separate; demonstrate exact binding, lost acknowledgment, authority changes, restart/no replay and no overlap on the exact candidate.
- **A-18 — Live gate stays deferred.** Existing limited Alice-only send allowance is historical, not permission for this increment. No live access now.
- **A-19 — Metadata stays explicit and private.** Only flow 16 can make the repository GET; metadata never feeds execution.
- **A-20 — Search stays local and read-only.** No provider, persistence or query/excerpt logging.
- **A-21 — Undispatched controls stay local and author-bound.** Demonstrate stale-version refusal, handoff, same-account readback and uncertainty without replay. No control request calls a provider or runner.
- **A-22 — Fixed runtime admission and retirement share a fence.** Preserve the [controlled proof requirements](../exec-plans/active/fixed-fence.md#m-21--fence-the-fixed-one-shot-and-fixed-queue), including both entry orders, durable marker refusal, late intent and uncertain retirement/settlement without replay.
- **A-23 — Memory reads and install stay isolated.** Preserve the [controlled proof requirements](../exec-plans/active/workspace-memory.md#m-22--read-oauth-workspace-memory): exact empty offline install, incompatible storage refusal, bounded reads without writes, mid-read authority loss, no fallback or external effects.
- **A-24 — Only authorized, exact human saves change Memory.** Prove original-author and nonholder behavior, denial and authority races, immutable history, stale and duplicate rejection, lost acknowledgment and restart readback without replay, and privacy under actual writer failure. Preserve unrelated schema/state, grants, pending controls and fixed execution. No provider, repository, slot, queue or runner effects. Use [controlled environments](../../AGENTS.md#environments); no live or CI credit.
- **A-25 — Query is read-only.** No schema/state changes, writes, refresh, provider or dispatch. Prove refusal, paging and disclosure boundaries in the [controlled environments](../../AGENTS.md#environments).
- **A-26 — Sessions query boundary.** Holder is a filter, not permission. No text matching, writes, execution, provider calls or private row disclosure; see [controlled proof](../exec-plans/active/session-query.md#progress-log).
- **A-27 — Proposal: artifact isolation and inert disclosure.** Structurally exclude artifact writer, legacy fallback and active rendering paths. Use [controlled environments](../../AGENTS.md#environments) to demonstrate exact empty install, tamper refusal, scope and both authority checks, immutable bounded reads across restart, literal display and no side effects on the exact candidate.

## Open questions and risks

- **v0.26 proof pending.** No OAuth artifact implementation or controlled evidence yet. Secret-shape screening is not a guarantee. No product ingestion is in scope, so a newly installed provision remains empty outside approved fixtures.
- **Retained risks.** Scoped [Memory diagnostics](../exec-plans/active/memory-saves.md#progress-log) and [query timings](../exec-plans/active/memory-query.md#progress-log) do not establish artifact behavior. Fixed fences can block across restart; no manual unfence. Pending free-text execution needs separate approval and proof of no retention or retries. Target redaction/tools, broader queries and live gates remain outstanding. [Released simulation risks](../versions/design-v0.10.md#open-questions-and-risks) still apply.
