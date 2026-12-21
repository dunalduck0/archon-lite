# Archon-Lite arena c4 design

## Scope and assumptions

Alice starts a fixed Copilot access test while Bob has queued fixed validation, or vice versa. Both use the same execution boundary. If the other entry still owns the slot, the fixed-queue marker is unconfirmed, or safety cannot be established, the next runtime does not start. Pending Session requests remain record-only.

### Decisions

- **v0.21 starts from the proxy-supplied controlled checkpoint `04b8c79a2dfa8290b70b9c112a24ac26afebf950`.** The [v0.20 record](../exec-plans/active/request-controls.md#progress-log) demonstrates undispatched controls, restart and protected readback, not dispatch. Keep earlier contracts and the [immutable target](../target/README.md).
- **Fence the two existing fixed entry points only.** Preserve the fixed queue's durable `send_intent` / `retirement_unconfirmed` marker and existing filesystem ownership. The one-shot must check the same marker under shared ownership before the runner starts. Keep ownership through local retirement and, for the fixed queue, settlement. No new prompt types or pending-lane dependency; pending execution stays off. The pinned real runtime's non-retention and no-retry behavior for free text is not established.
- **Keep the fixed execution contracts.** Keep SDK `2.0.13-preview.3`, CLI `1.0.129`, protocol `4`, exact credential-source proof and separate legacy dispatch. [Released v0.14](../versions/report.md#v014--live-per-author-copilot-access) demonstrates two real authors and fixed sends with local retirement. [v0.15 `51bd0f6`](../exec-plans/active/oauth-validation.md#progress-log) demonstrates controlled queued validation, not the strengthened boundary, free text or live queued execution. The [v0.15 live gate](../exec-plans/active/oauth-validation.md#t-24--separate-limited-live-release-gate) remains deferred and unaccepted.
- **Preserve fixed queue binding.** Alice `51274745`: `dunalduck0/archon-lite-arena` (`1504639944`); Bob `371530974`: `dunalduck2/archon-lite-arena-bob` (`1504658988`). Keep the exact recorded generation and fresh numeric account proof regardless of browser or holder; repository binding is attribution only. No new scopes, permission claims or saved entitlement.
- **Controlled milestone only.** No live provider, consent, Git or release activity, or change to Windows localhost, existing CI or the [no-PR workflow](../pr-workflow.md). No synthetic result counts as live evidence. This save changes only this design and the map.

### Assumptions and boundaries

Preserve [released trust boundaries](../versions/design-v0.13.md#assumptions-and-boundaries) and [runtime and consent policy](../versions/decisions.md#v014). Retain bounded same-browser recovery for 24-hour continuity, subject to provider/recovery expiry, not a longer eight-hour app session or restoration after logout. Future device flow requires a real GitHub HTTP 401 or named target scenario and advance coordinator warning. Browser input, names and ambient credentials prove nothing. Account proof alone proves neither Copilot access nor credential source.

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
  node-validation
  worktree-validation
```

## Components and contracts

Same-origin browser edge. Fixtures are injected, never imported from `tests/` by product code. The [v0.14 contracts](../versions/design-v0.14.md#components-and-contracts) remain the released baseline.

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | chat-ui | `src/web/` | Browser | OAuth detail: member status, private author controls and reconciliation. |
| C-02 | local-web | `src/server/` | chat-ui | OAuth gates; private, non-cacheable results in flows 16–21. |
| C-03 | conversation | `src/conversation/` | local-web | Released queue and controls, unchanged. |
| C-04 | model-adapter | `src/model/` | conversation | Released restricted execution, unchanged. |
| C-05 | workspace-store | `src/conversation/` | conversation, transcript-import, local-web | Released PostgreSQL workspace and bounded search snapshot; no fixture persistence. |
| C-06 | transcript-import | `src/conversation/` | Operator | Released offline import. |
| C-07 | identity-gate | `src/server/` | local-web | Released fixture admission and actor/session mapping. |
| C-08 | provider-fixture | `tests/` | identity-gate by injection; harness | Synthetic sign-in only. |
| C-09 | delivery-fixture | `tests/`; interface in `src/server/` | local-web by injection; harness | Synthetic evidence and receipt inputs only. |
| C-10 | node-validation | `tests/` | Operator | Fixed workload and exact cleanup. |
| C-11 | worktree-validation | `tests/` | Operator | Fixed target, replacement and teardown. |
| C-12 | oauth-admission | `src/server/` | local-web | Browser authority and one-shot; server selects bindings. No credential disclosure. |
| C-13 | oauth-grant-store | `src/conversation/` | oauth-admission, oauth-validation-queue, oauth-pending-requests, oauth-validation-store | Exact grant generation, hashed recovery records and shared fenced writer. |
| C-14 | copilot-access | `src/model/` | oauth-validation-slot | Fixed restricted runner; redacted result, per-attempt filesystem fence and local retirement proof. |
| C-15 | oauth-validation-queue | `src/server/` | local-web | Fixed submission and FIFO worker; exact original authority, confirmed pre-send intent and settlement by the same attempt. |
| C-16 | oauth-repository-metadata | `src/server/` | oauth-admission | One bounded authenticated metadata GET; flow 16 only. |
| C-17 | oauth-pending-requests | `src/server/` | oauth-admission | Record-only submission, controls and status. No worker access. |
| C-18 | oauth-validation-slot | `src/server/oauth-validation-slot.ts` | oauth-admission, oauth-validation-queue | Owns cross-entry admission and release; fails closed on a busy or fenced slot or unprovable admission or retirement. |
| C-19 | oauth-validation-store | `src/server/oauth-validation-store.ts` | local-web, oauth-validation-queue, oauth-validation-slot | Fixed-queue records, redacted status and durable marker. **Proposal:** narrowly expose a positive marker-clear check to the slot via the existing writer. |

### Why these boundaries

Browser actions do not call the runner directly. The worker uses persisted original bindings; metadata proof is not an execution prerequisite. Neither fixed entry accepts arbitrary text.

**Feasibility (source inspection, not proof):** Hosted [startup](../../src/server/start-oauth.ts) already shares one [filesystem slot](../../src/server/oauth-validation-slot.ts) and one [fixed validation store](../../src/server/oauth-validation-store.ts). The store checks the existing marker on queue selection and intent; the one-shot does not. The slot can release as soon as the runner returns, while the [queue](../../src/server/oauth-validation-queue.ts) still awaits a possibly late intent and settles it outside ownership.

**Proposal:** Extend the existing slot to check the store after acquiring filesystem ownership and to cover the queue's post-run settlement. Reuse the store's short `validationTransaction` calls on the existing fenced grant writer; do not hold a database transaction across runtime work. No second writer, new schema or separate one-shot row is needed for this design.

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

1. Both fixed entries take the existing shared filesystem slot before invoking the runner. While holding it, require a confirmed clear read of the fixed queue's durable marker. An existing ownership fence, either unconfirmed marker state, or an unreadable or uncertain check prevents runtime start. A pre-run refusal does not clear a preexisting fence or modify the queue marker.
2. The admitted one-shot holds ownership through positive local retirement (SDK disposal, owned process-group retirement and scratch cleanup when applicable). The fixed queue keeps its existing conditional durable intent before send; an ambiguous intent does not authorize sending. It holds ownership through retirement and settlement, including resolution of an intent still in flight when the runner returns. Only the original confirmed attempt can settle; an uncertain attempt cannot be replayed.
3. If runtime never started and there is no intent in flight or uncertainty from this attempt, the attempt need not leave a new ownership fence. After entry into the runner, release requires proof of no runtime start or positive local retirement, and no outstanding, unconfirmed or unsettled intent from the attempt. Unknown retirement or settlement keeps the boundary closed; neither restart, writer loss, browser disconnect, elapsed time nor scratch replacement proves safety. Local retirement is not remote cancellation.
4. Preserve existing fixed prompts, authority rechecks, redacted outcomes and browser/status contracts. Do not report completion without the existing reply and retirement evidence and, for the queue, confirmed settlement. Pending controls and reads never enter or wake the fixed slot.

## Architecture invariants

Keep released [A-01–A-09](../versions/design-v0.9.md#architecture-invariants) and [A-10–A-13](../versions/design-v0.12.md#architecture-invariants).

- **A-14 — Current OAuth authorization.** Protected browser calls require roster (at most ten numeric IDs), membership, unambiguous binding and proof no older than five minutes. Flows 17–20 do not refresh proof. Worker proof is separate. Only flows 14 and 15 send to the model in OAuth mode; flow 21 governs their shared boundary.
- **A-15 — Live admission proof stays separate.** Preserve [v0.13 paired criteria](../versions/design-v0.13.md#architecture-invariants).
- **A-16 — Released one-shot proof stays separate.** Preserve [v0.14 account, source, reply and retirement criteria](../versions/design-v0.14.md#architecture-invariants).
- **A-17 — Durable execution and shared status.** Keep fixed-validation proof separate; demonstrate exact binding, lost acknowledgment, authority changes, restart/no replay and no overlap on the exact candidate.
- **A-18 — Live gate stays deferred.** Existing limited Alice-only send allowance is historical, not permission for v0.21. No live access now.
- **A-19 — Metadata stays explicit and private.** Only flow 16 can make the repository GET; metadata never feeds execution.
- **A-20 — Search stays local and read-only.** No provider, persistence or query/excerpt logging.
- **A-21 — Undispatched controls stay local and author-bound.** Demonstrate stale-version refusal, handoff, same-account readback and uncertainty without replay. No control request calls a provider or runner.
- **A-22 — Fixed runtime admission and retirement share a fence.** Demonstrate both entry orders without overlap; durable marker refusal before runner start even without an existing ownership directory; and blocking across late intent, uncertain settlement or retirement, writer loss and restart. Demonstrate release after safe retirement and confirmed settlement when required, without replay or changing pending controls. Use the controlled [environments](../../AGENTS.md#environments); this is not live proof.

## Open questions and risks

- **Fail-closed recovery:** The reuse proposal is feasible from source inspection, but the boundary is not proved yet. A retained filesystem fence can block both fixed paths after restart, even if the database is clear. No manual unfence procedure is defined here.
- **Future work — pending dispatch (not implemented or approved):** The previous opt-in proposal for original-author free-text dispatch, claim ordering and status-only settlement does not ship in v0.21. A fixed-prompt pass or controlled double does not show that the pinned SDK/CLI avoids retaining free text or replies in scratch or diagnostics, or avoids internal retries. Private scratch and post-run deletion are not proof. Revisit only with evidence for non-retention and no retry, and a separate design decision; pending execution remains off.
- Structured Query, Memory, target redaction/tools, v0.16 live observation and the v0.15 live gate stay outstanding. [Released simulation risks](../versions/design-v0.10.md#open-questions-and-risks) still apply.
