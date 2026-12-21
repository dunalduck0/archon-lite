# Archon-Lite arena c4 design — v0.25

## Scope and assumptions

Alice wants to find the shared Sessions whose turn she currently holds, without remembering any words from them. Bob can query the same workspace without holding a turn. An unsafe or incomplete read is unavailable, not an empty result.

### Decisions

- **v0.25 starts from supplied `a4653567a0de21412c4d929a95a845eca96ee2ea`.** Human browser only, toward [target §3](../target/design-v1.0.md#3-functional-design), not full target coverage. Independent of literal search: no text selector, model, tools, provider, mutations or new live auth. Use only retained authoritative Session facts and [controlled synthetic proof](../../AGENTS.md#environments). Preserve flows 1–24.
- **Proposal: All Sessions / Held by me.** Current holder is a mandatory workspace-member relation, not authorship or read authority. [Schema and seed](../../src/conversation/workspace-store.ts#L212-L274) establish no unclaimed state or Session repository, status or creation date. [Claim evidence](../exec-plans/active/session-claim.md#progress-log) demonstrates the stored holder changes on a committed handoff, not query behavior. [Pending requests](../../src/server/oauth-pending-requests.ts#L74) and [fixed validation](../../src/server/oauth-validation-store.ts#L8) carry request/run bindings and state, not Session metadata. Do not infer a date from IDs, ordinals or activity, or join historical bindings or pending requests for this slice.
- Preserve [v0.22 isolated Memory reads](../exec-plans/active/workspace-memory.md#progress-log), [v0.23 human saves and diagnostics](../exec-plans/active/memory-saves.md#progress-log) and [v0.24 Memory query](../exec-plans/active/memory-query.md#progress-log). These demonstrate their recorded controlled behaviors, not v0.25 or live acceptance. [Released v0.6](../versions/report.md#v06--shared-attributed-notes) demonstrated note semantics in the earlier mode only. Keep the [target](../target/README.md) immutable.
- **Keep fixed execution unchanged.** Preserve exact source, account/generation and server bindings, SDK/CLI/protocol pins and separate legacy dispatch. [One-shot live](../versions/report.md#v014--live-per-author-copilot-access) and [queue controlled](../exec-plans/active/oauth-validation.md#progress-log) evidence remain separate. The [queue live gate](../exec-plans/active/oauth-validation.md#t-24--separate-limited-live-release-gate) remains deferred; pending dispatch stays off.

### Assumptions and boundaries

Preserve [released trust boundaries](../versions/design-v0.13.md#assumptions-and-boundaries) and [runtime and consent policy](../versions/decisions.md#v014). Retain bounded same-browser recovery for 24-hour continuity, subject to provider/recovery expiry, not a longer eight-hour app session or restoration after logout. Future device flow requires a real GitHub HTTP 401 or named target scenario and advance coordinator warning. Browser input, names and ambient credentials prove nothing. Account proof alone proves neither Copilot access nor credential source.

Memory trusts only a verified OAuth provision and its workspace scope. Retained note text and attribution are data, not instructions or authority; table names alone do not prove provenance.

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
| C-01 | chat-ui | `src/web/` | Browser | Existing detail and Memory controls. Proposal: independent, explicit Sessions query on OAuth home; inert, transient results. |
| C-02 | local-web | `src/server/` | chat-ui | Existing protected OAuth routes. Proposal: validate the Sessions query and reauthorize before private, no-store disclosure. |
| C-03 | conversation | `src/conversation/` | local-web | Released queue and controls, unchanged. |
| C-04 | model-adapter | `src/model/` | conversation | Released restricted execution, unchanged. |
| C-05 | workspace-store | `src/conversation/` | conversation, transcript-import, local-web, oauth-admission, oauth-provision | Existing workspace/search and isolated Memory contracts; no fixture persistence. Proposal: use the protected read-only snapshot for screened Session summaries. |
| C-06 | transcript-import | `src/conversation/` | Operator | Released offline import. |
| C-07 | identity-gate | `src/server/` | local-web | Released fixture admission and actor/session mapping. |
| C-08 | provider-fixture | `tests/` | identity-gate by injection; harness | Synthetic sign-in only. |
| C-09 | delivery-fixture | `tests/`; interface in `src/server/` | local-web by injection; harness | Synthetic evidence and receipt inputs only. |
| C-10 | node-validation | `tests/` | Operator | Fixed workload and exact cleanup. |
| C-11 | worktree-validation | `tests/` | Operator | Fixed target, replacement and teardown. |
| C-12 | oauth-admission | `src/server/` | local-web | Browser authority and one-shot; server selects bindings. Memory reuses local-only numeric account proof, never refreshes or discloses credentials. |
| C-13 | oauth-grant-store | `src/conversation/` | oauth-admission, oauth-validation-queue, oauth-pending-requests, oauth-validation-store | Exact grant generation, hashed recovery records and shared fenced writer. |
| C-14 | copilot-access | `src/model/` | oauth-validation-slot | Fixed restricted runner; redacted result, per-attempt filesystem fence and local retirement proof. |
| C-15 | oauth-validation-queue | `src/server/` | local-web | Fixed submission and FIFO worker; exact original authority, confirmed pre-send intent and settlement by the same attempt. |
| C-16 | oauth-repository-metadata | `src/server/` | oauth-admission | One bounded authenticated metadata GET; flow 16 only. |
| C-17 | oauth-pending-requests | `src/server/` | oauth-admission | Record-only submission, controls and status. No worker access. |
| C-18 | oauth-validation-slot | `src/server/oauth-validation-slot.ts` | oauth-admission, oauth-validation-queue | Owns cross-entry admission and release; fails closed on a busy or fenced slot or unprovable admission or retirement. |
| C-19 | oauth-validation-store | `src/server/oauth-validation-store.ts` | local-web, oauth-validation-queue, oauth-validation-slot | Fixed-queue records, redacted status and positive marker-clear check via the existing writer; see flow 21. |
| C-20 | oauth-provision | `src/server/oauth-provision.ts` | Operator | Explicit offline Memory install and v0.23 receipt upgrade; refuses unverified or conflicting storage. No runtime entry. |

### Why these boundaries

The [fixed fence](../exec-plans/active/fixed-fence.md#m-21--fence-the-fixed-one-shot-and-fixed-queue) retains short transactions on the existing fenced grant writer, never across runtime work. Neither fixed entry accepts arbitrary text; metadata proof is not required for execution.

Use [local OAuth authority](../../src/server/oauth-admission.ts), the [shared writer](../../src/conversation/oauth-grant-store.ts) and the [isolated note store](../../src/conversation/note-store.ts), not legacy note execution or provider refresh. Authority derives `github-<id>` from the verified numeric account; only workspace storage knows the note’s creator and head. SQL failures cross the writer boundary only as generic outcomes.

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

Preserve the [v0.22 installation, authority and projection contract](../exec-plans/active/workspace-memory.md#m-22--read-oauth-workspace-memory) including its [catalog and lookahead decisions](../exec-plans/active/workspace-memory.md#progress-log).

1. **Install offline.** Verify OAuth provision and membership, then install empty private `c4_oauth_memory` tables with the exact catalog and object-bound marker. No legacy adoption, repair, public marker or unrelated version/state change.
2. **Read explicitly.** Sessions home only; same-origin bounded JSON `POST /api/oauth/memory/{list,detail,history}` (read-only, selectors out of URLs). Strict Host, Origin and cookies; no forwarding, query, extra fields, Session selector, polling or prefetch. Private, no-store results.
3. **Authorize twice.** Check local browser/session/recovery binding, roster, fresh proof, exact active generation and workspace membership in the short verified read-only snapshot and again outside it before disclosure, including missing. Neither Claim nor authorship grants read access.
4. **Project safely.** List follows flow 24. Detail uses a positive 32-bit ID; history descends by revision with an exclusive cursor, fetch ≤21, return ≤20 and no totals. Validate whole fields and attribution/time, including lookahead; refuse unsafe results without excerpts or diagnostic values. Preserve inert display, transient state, distinct empty/missing/unavailable and clearing on denial, error, logout, navigation or late response. No request IDs in member reads.

### 23. Create or revise an OAuth Workspace Memory note

Keep the [controlled save contract](../exec-plans/active/memory-saves.md#m-23--create-or-revise-an-oauth-workspace-memory-note) and its [demonstrated boundaries](../exec-plans/active/memory-saves.md#progress-log).

1. **Upgrade offline.** Atomically verify/replace the exact catalog and object-bound marker. Add only nullable revision request UUID, unique per author for Revise; retain Create key. No backfill, changed old bytes, automatic migration or repair.
2. **Explicit edit.** Members Create; only the original author Revises. Preserve peer reads and immutable history. Separate OAuth-only `create`, `revise`, `reconcile` JSON POSTs under flow 22’s boundary. Detail can show edit eligibility, never request ID.
3. **Validate before storage.** Exact keys, request UUID; Revise adds note ID and expected revision. Refuse malformed UTF-8, duplicate/extra keys, lone surrogates, NUL, blank, oversize and secret shapes. Preserve bytes as submitted. Title 5–120 code points/480 bytes, body 1–4,096/16,384 bytes, JSON ≤32 KiB.
4. **Authorize and commit.** Verify isolated storage and hold actual membership and exact grant/recovery locks on the shared writer through commit. Recheck local binding, roster, proof, expiry and cancellation after waits and before commit. No holder check. Create starts at revision 1; Revise atomically appends and advances expected head. No stale or duplicate append. Cap 1,000 notes and 50 revisions each.
5. **Confirm or check.** Require confirmed commit and fresh disclosure authority. Lost response or uncertain commit requires explicit protected reconciliation by exact workspace, author, operation, UUID, bytes and, for Revise, note ID and expected revision. Minimal receipt, mismatch or not confirmed; no head inference or retry. Review stale edits against current head. Keep one page-only attempt; clear on exit or authority loss.
6. **Diagnostics.** Parameterize, redact and verify effective scoped PostgreSQL settings before binding text. Fail closed without bounded proof from actual synthetic writer errors, including binds and row details. No host policy or unrelated writer changes.

### 24. Query OAuth Workspace Memory

1. **Apply explicitly.** Use flow 22’s protected POST and both authority checks. UI offers All entries (default) or My entries, never arbitrary actor IDs as selectors. Server derives `me` from the verified numeric account, not Claim. No peer-directory lookup.
2. **Keep API compatibility.** Accept only optional `author` (`all`/`me`), legacy exact canonical `creator` (null means unset), `text` and `before` (exclusive positive int32, null starts over). Reject requests containing both `author` and `creator`. Cap JSON at 2 KiB and text at 64 code points/256 UTF-8 bytes. Reject malformed UTF-8, duplicate/unknown fields, blank supplied text, NUL, lone surrogates and existing secret shapes. Keep selectors out of URLs, storage, diagnostics and errors; never bind search text to SQL.
3. **Validate, match, then page.** Within existing deadlines, read ≤1,001 heads in the verified read-only snapshot. Overflow (>1,000), any unsafe projected head or incomplete validation makes the whole list unavailable before either selector, text, cursor or counting. Text is a case-sensitive literal substring of current title OR body, without normalization, ANDed with creator scope. Otherwise preserve default list semantics: descending creation ID, ≤20 results, one matching lookahead, no totals. Next uses the last returned ID and unchanged filters; changes restart and suppress late results. Separate snapshots: higher IDs require restart; revisions may change later matches.

### 25. Query retained OAuth Sessions

**Proposed contract.** Reuse the [demonstrated Memory authority pattern](../exec-plans/active/memory-query.md#progress-log), not its route or data.

1. **Apply explicitly.** Separate OAuth Sessions home panel; exact `POST /api/oauth/sessions/query` with flow 22 transport and cookies. Require single length and JSON content type, no transfer/content encoding. Accept ≤128 bytes of strict UTF-8 JSON, exactly one `holder` key (`all` or `me`); no duplicates. No selector URLs, implicit fetch, replay or persistence. Literal search is unchanged.
2. **Authorize twice.** Verify OAuth provision, workspace membership, browser binding, roster, fresh proof, recovery and exact grant generation in a repeatable-read, read-only snapshot and independently before disclosure, including empty. Require unchanged binding, actor and generation, current authority, existing deadlines and disconnect cancellation. No writer or refresh.
3. **Screen, then filter.** From the workspace fetch at most 33 Session IDs, titles and holder relations. Unavailable on >32, timeout, invalid data or incomplete screening. Check canonical member holder against the requester without exposing identities. Bound titles at source (≤480 UTF-8 bytes); validate nonblank titles (≤120 code points) and canonical opaque IDs, and secret-screen both whole fields before either filter. Return only title and protected `/sessions/<id>` link in bytewise ID order. No counts, previews, cursors or run/request/provider joins.
4. **Show the difference.** Private, no-store responses; inert titles and links. No value logging or exposed diagnostics. Distinguish empty from denied or unavailable. Clear on filter change, error, close, navigation or logout; discard obsolete replies. Holder is snapshot-relative. Result links retain normal detail authorization.

## Architecture invariants

Keep released [A-01–A-09](../versions/design-v0.9.md#architecture-invariants) and [A-10–A-13](../versions/design-v0.12.md#architecture-invariants).

- **A-14 — Current OAuth authorization.** Protected browser calls require roster (at most ten numeric IDs), membership, unambiguous binding and proof under five minutes. Flows 17–20 and 22–25 do not refresh proof. Worker proof is separate. Only flows 14 and 15 send to the model in OAuth mode; flow 21 governs their shared boundary.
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
- **A-26 — Proposed Sessions query boundary.** Holder is a filter, not permission. No text matching, writes, execution, network provider calls or private row disclosure. Prove isolation, refusal and current disclosure authority in the [controlled environments](../../AGENTS.md#environments).

## Open questions and risks

- **Tradeoff.** Holder filtering is useful now but cannot answer when, where or how a Session ran. The 32-row cap avoids pagination and incomplete matches but can block either filter, as can one unsafe nonmatch. Secret screening is not a guarantee. Bound and disclosure behavior for v0.25 remain unproven.
- **Prior risks.** Leaving Memory loses the page-only save attempt. The [v0.23 diagnostic proof](../exec-plans/active/memory-saves.md#progress-log) is scoped; [v0.24 timings](../exec-plans/active/memory-query.md#progress-log) do not predict v0.25. Retained filesystem fences can block after restart; no manual unfence. Pending free-text execution needs separate approval and proof of no retention or retries. Target redaction/tools, broader queries and live gates remain outstanding. [Released simulation risks](../versions/design-v0.10.md#open-questions-and-risks) still apply.
