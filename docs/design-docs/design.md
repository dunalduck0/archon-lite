# Archon-Lite v0.3 design

## Scope and assumptions

One member starts a text task. Another reads the shared history and claims the next turn. The first member can disconnect and return to their saved reply or a clear failure, even after a restart.

### Decisions

- Admit only a roster of ten distinct GitHub account IDs, not display names. All admitted members can read all Sessions. Only the current turn holder can submit new work.
- Retain persistent PostgreSQL and one exclusive worker across sessions and processes. The [v0.2 progress log](../versions/plan-v0.2.md#progress-log) demonstrated recovery and single-user live SDK recall, not shared identity isolation.
- Keep Sessions responsive in Edge. The [target lifecycle](../target/design-v1.0.md) and [UI](../target/ui-v1.0.md) are guidance. The [Edge probe](edge-ssh-probe.md) demonstrated synthetic rendering only.
- Shared mode requires explicitly selected deterministic OAuth and per-author SDK stand-ins. Never use live OAuth, another account or host credentials there. Keep the v0.2 single-user real SDK smoke separate.

### Assumptions and boundaries

Trust the operator, not LAN clients, websites or generated text. The LAN header grants no account identity. Only the separate live smoke may send text to Copilot. Repository actions and Stop/Resume remain deferred.

## Component dependency diagram

```mermaid
flowchart TD
  Web --> Sessions
  Sessions --> Store
  Sessions --> Model
```

## Components and contracts

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | Web | `src/web/` | Entry point | Handle sign-in/out and pass verified identity, never browser-supplied authorship. Reject foreign hosts, cross-origin writes and blank text. Render text literally. |
| C-02 | Sessions | `src/sessions/` | Web | Check admission for list, history, claim and submission. Accept request ID, optional session ID and text; reject missing sessions, unauthorized writes and conflicting IDs. Drain only while exclusive. |
| C-03 | Store | `src/store/` | Sessions | Acquire exclusive ownership or refuse startup. Serialize claims and acceptance atomically with rights checks. Persist creator, holder, ordered authored turns and run states. Never acknowledge uncertain commits. |
| C-04 | Model | `src/model/` | Sessions | Saved author, prior successful turns and prompt yield text or a safe error. Missing author credentials fail closed without substitution. |

### Why these boundaries

Web handles browser safety, Sessions owns ordering, Store isolates durability and Model keeps SDK permissions and credentials out of the UI.

Store holds a PostgreSQL session advisory lock on a dedicated connection and serializes all mutations there. On connection loss stop serving and claiming, discard late results and require fresh startup.

## End-to-end flows

### 1. Sign in and find a Session

1. Resolve the sign-in through the OAuth stand-in. Check roster membership at sign-in and on every protected request. Deny unknown or signed-out users without exposing history. Sign-out invalidates browser access and clears displayed data without canceling accepted work.
2. Show New task above linked Sessions with creator, holder, status and last activity. Sort by newest activity by default. Combine creator and participant filters with AND in the URL so reload and Back restore the selection.
3. Offer system, light and dark themes. Keep the list, history and turn controls usable on narrow and wide screens.

Proposal: Count anyone with an accepted prompt as a participant, not readers or claimants alone, so the filter reflects authorship. Offer oldest activity first as the reverse sort.

### 2. Create, claim and follow up

1. Save the creator as initial holder with the first prompt and queued run. Show immutable authorship in history. Poll for updates; reconnect from committed records.
2. Any admitted member can claim the turn. Transfer only permission to submit. Reject a stale holder’s new submission; never reassign, cancel or reorder queued or running work.
3. For an admitted author retrying the same request ID, original session input and text, return the saved run even after handoff. Reject changed input or a different author reusing that ID. A deliberate new attempt needs a fresh ID and the turn.

### 3. Execute and recover

1. Start the oldest queued run when idle. Commit running before generation. Use the saved author’s stand-in and the full successful context at execution time. Save reply and completion together or record a failure with next action.
2. On restart acquire ownership before recovery. A competing instance exits without touching runs. Mark unfinished running work interrupted once without replaying it. Continue queued work oldest first. Let the user submit a fresh turn deliberately.
3. Require restart proof with the same persistent database: completed turns and request IDs survive, interrupted work stays interrupted, queued work finishes once and a new follow-up uses the saved successful context.

## Architecture invariants

- **A-01 — Isolation (structural and behavioral).** Only Model imports the SDK. Disable tools and deny permission requests. Fail closed if denial cannot be enforced or required stand-ins are absent.
- **A-02 — Ordering (behavioral).** Only one worker may recover, claim or finalize runs. At most one active run. Identical submission retries return the original run; late results cannot overwrite terminal states.
- **A-03 — Identity (behavioral).** Creator and accepted author IDs never change. Claims, sign-out and recovery cannot redirect execution to another account.

## Open questions and risks

- **SDK:** Stand-ins do not prove live multi-account authorization. Keep the 16 KiB serialized input limit. Report unavailable access or oversized history rather than changing modes or dropping turns.
- **Ownership loss:** A database lock cannot cancel an already dispatched SDK call. Shared-mode recovery still needs demonstration; do not assume exactly-once external generation.
