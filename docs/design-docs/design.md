# Archon-Lite arena c4 design — v0.24

## Scope and assumptions

Alice explicitly saves a note from OAuth Sessions, then revises it after Bob takes the turn. Bob can read both revisions, but cannot edit Alice’s note. If Alice saves from a stale revision, nothing is overwritten. If the save response disappears, she checks that exact attempt instead of sending it again. This puts humans in control of Memory before any model can use it.

Alice lists her entries without typing a search. If Memory cannot safely answer, she gets unavailable, not an apparently empty list.

### Decisions

- **v0.24 starts from controlled `48f77f43ea5d6746236c51670aece3f4bafa968f`.** Human-only [target §3 query](../target/design-v1.0.md#3-functional-design), without model, regex or SQL tools. [v0.23 evidence](../exec-plans/active/memory-saves.md#progress-log) demonstrates controlled saves, not structured queries.
- **Start from controlled v0.22 `79b1f8ef19f7570c450bbd6cd200fe80faf14a71`.** The [v0.22 record](../exec-plans/active/workspace-memory.md#progress-log) demonstrates isolated offline installation and controlled read behavior on its recorded candidate, not writes or live acceptance. Preserve flows 1–22 and the [immutable target](../target/README.md).
- **Explicit human create and original-author revise.** Verify the numeric account with existing local authority and actual workspace membership under the shared writer through commit; never use the turn holder. Reuse immutable attributed revisions and expected-revision conflicts. [Released v0.6](../versions/report.md#v06--shared-attributed-notes) demonstrated these note semantics in the earlier mode, not OAuth write authority.
- **Reuse isolated storage where possible.** Keep raw UTF-8 note checks bounded, refuse secret-shaped text before durable storage, and reconcile by exact author and client request ID. No automatic replay or raw note values in writer errors or logs. No deletes, agent tools, provider or dispatch effects, mode fallback, existing grant/profile reuse for proof, live activity or PRs. Require synthetic proof in the [controlled environments](../../AGENTS.md#environments).
- **Keep fixed execution unchanged.** [Released one-shot](../versions/design-v0.14.md#14-test-copilot-access-for-this-author) and [fixed queue](fixed-oauth-validation.md#15-queue-fixed-copilot-validation-and-check-its-status) retain exact source, account/generation and server bindings, pinned SDK/CLI/protocol and separate legacy dispatch. [One-shot live evidence](../versions/report.md#v014--live-per-author-copilot-access) and [queue controlled evidence](../exec-plans/active/oauth-validation.md#progress-log) are separate. The [queue live gate](../exec-plans/active/oauth-validation.md#t-24--separate-limited-live-release-gate) remains deferred; pending dispatch stays off.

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
| C-01 | chat-ui | `src/web/` | Browser | OAuth detail keeps existing controls. On Sessions home, Memory adds explicit create, author-only revise and manual reconciliation to inert, transient reads, including structured list. |
| C-02 | local-web | `src/server/` | chat-ui | Existing OAuth gates; private, no-store Memory reads, writes and reconciliation. Validates list selectors. No legacy write route reuse. |
| C-03 | conversation | `src/conversation/` | local-web | Released queue and controls, unchanged. |
| C-04 | model-adapter | `src/model/` | conversation | Released restricted execution, unchanged. |
| C-05 | workspace-store | `src/conversation/` | conversation, transcript-import, local-web, oauth-admission, oauth-provision | Released workspace/search; no fixture persistence. Memory verifies isolated storage, projects safe reads before filtering and applies conditional immutable saves under the shared writer. |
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

1. **Upgrade offline.** Verify the exact installed v0.22 catalog and object-bound marker. Add only a nullable request UUID to revisions, unique per author for Revise, retaining the existing Create key. Update and verify the exact v0.23 catalog and object-bound marker in the same transaction. No backfill, old row byte changes, automatic migration or repair. The [v0.22 store](../../src/conversation/note-store.ts) shows the Create key and lack of a revision key; the upgrade remains to be demonstrated.
2. **Explicit edit.** A verified member chooses Create. Only the original author gets Revise on the current detail; peer reads and old revisions are unchanged. Server authority decides. Use separate OAuth-only `create`, `revise` and `reconcile` JSON POSTs under the Memory prefix with flow 22’s HTTP boundaries. Detail may carry a requester-relative edit flag, never a request ID.
3. **Validate before writing.** Accept exact keys, including a client request UUID; Revise also takes note ID and expected revision. Reject malformed UTF-8, duplicate/extra fields, lone surrogates, NUL, blank or out-of-bound text, and existing secret shapes before durable storage. Preserve accepted bytes without trimming, normalization or truncation. Keep 5–120 title and 1–4,096 body code points, capped at 480 and 16,384 UTF-8 bytes; cap raw JSON at 32 KiB.
4. **Authorize and commit.** Derive actor from the verified numeric account. On the existing serialized writer, verify isolated storage, lock and verify actual workspace membership and exact active grant/recovery, and recheck local binding, roster, proof, expiry and cancellation after waits and immediately before commit. Hold database authority locks through commit. No Session or turn lookup. Create saves attributed revision 1. Original-author Revise requires the expected head, appends the immutable attributed revision and advances the head atomically. Stale or duplicate attempts never append or overwrite. Cap at 1,000 notes per workspace and 50 revisions per note.
5. **Confirm or check.** Report success only after confirmed commit and fresh disclosure authorization. Unknown commit or lost response is not proof of failure. Explicit read-only reconciliation under current authority matches exact workspace, original numeric author, operation and request ID, then compares submitted bytes and, for Revise, note ID and expected revision. Return only a minimal confirmed receipt, mismatch or not confirmed. Never infer success from the current head or identical text. No automatic retry or replay; review stale edits against the current head before a new explicit save. Keep one attempt in page memory only; clear on authority loss or leaving Memory. Never persist browser drafts or IDs.
6. **Keep diagnostics private.** Use parameterized SQL and generic errors without raw input, selectors or driver details. Before binding note text, verify the effective PostgreSQL diagnostic settings on the scoped writer suppress bind values and row details, including on errors. Require bounded exact-candidate tests of settings, synthetic writer failures and their emitted diagnostics; application redaction alone is insufficient. Do not modify host policy or unrelated writer behavior. Fail closed if diagnostic privacy cannot be established.

### 24. Query OAuth Workspace Memory

1. **Apply explicitly.** Use flow 22’s protected POST and both authority checks. UI offers All entries (default) or My entries, never arbitrary actor IDs as selectors. Server derives `me` from the verified numeric account, not Claim. No peer-directory lookup.
2. **Keep API compatibility.** Accept only optional `author` (`all`/`me`), legacy exact canonical `creator` (null means unset), `text` and `before` (exclusive positive int32, null starts over). Reject requests containing both `author` and `creator`. Cap JSON at 2 KiB and text at 64 code points/256 UTF-8 bytes. Reject malformed UTF-8, duplicate/unknown fields, blank supplied text, NUL, lone surrogates and existing secret shapes. Keep selectors out of URLs, storage, diagnostics and errors; never bind search text to SQL.
3. **Validate, match, then page.** Within existing deadlines, read ≤1,001 heads in the verified read-only snapshot. Overflow (>1,000), any unsafe projected head or incomplete validation makes the whole list unavailable before either selector, text, cursor or counting. Text is a case-sensitive literal substring of current title OR body, without normalization, ANDed with creator scope. Otherwise preserve default list semantics: descending creation ID, ≤20 results, one matching lookahead, no totals. Next uses the last returned ID and unchanged filters; changes restart and suppress late results. Separate snapshots: higher IDs require restart; revisions may change later matches.

## Architecture invariants

Keep released [A-01–A-09](../versions/design-v0.9.md#architecture-invariants) and [A-10–A-13](../versions/design-v0.12.md#architecture-invariants).

- **A-14 — Current OAuth authorization.** Protected browser calls require roster (at most ten numeric IDs), membership, unambiguous binding and proof under five minutes. Flows 17–20 and 22–24 do not refresh proof. Worker proof is separate. Only flows 14 and 15 send to the model in OAuth mode; flow 21 governs their shared boundary.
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

## Open questions and risks

- **Recovery lifetime and diagnostic proof.** Losing the page loses the browser’s attempt; there is no persistent receipt inbox. Effective diagnostic privacy remains unproven until the bounded checks in flow 23 pass.
- **Refusal tradeoff.** Secret-shape detection is not a guarantee of absence, and one unsafe item can block a page. No skipped rows, leaked match positions or partial bytes.
- **Query cost.** Full validation repeats per page; capacity within existing deadlines remains unproven.
- **Prior risks remain.** Retained filesystem fences can block both fixed paths after restart even with clear SQL; no manual unfence. Pending free-text execution requires separate approval and proof of no retention or retries; fixed prompts, controlled doubles and scratch deletion are not proof. Wider structured queries, target redaction/tools, v0.16 live observation and the v0.15 live gate remain outstanding. [Released simulation risks](../versions/design-v0.10.md#open-questions-and-risks) still apply.
