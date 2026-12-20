# Archon-Lite v0.2 design

## Scope and assumptions

One person starts a text task in Sessions over private LAN HTTPS, disconnects and returns to the saved reply or a clear failure. A follow-up continues the conversation. The same experience must survive service restarts.

### Decisions

- Replace SQLite with persistent PostgreSQL. Start fresh with synthetic data; do not import or modify old history. Require one exclusive worker across sessions and processes so a second start cannot interrupt active work.
- Keep the Sessions UX. The [target lifecycle](../target/design-v1.0.md) and [UI](../target/ui-v1.0.md) are guidance. The [Edge probe](edge-ssh-probe.md) demonstrated synthetic rendering only; the [v0.1 progress log](../versions/plan-v0.1.md#progress-log) records local continuity, not remote PostgreSQL recovery.
- Use real Copilot SDK text generation and an explicitly selected deterministic test adapter. Deny all tools and GitHub writes so a prompt cannot initiate repository work.

### Assumptions and boundaries

Trust the operator, not other LAN clients, websites or generated text. SSH controls deployment only. For test runs pin a temporary certificate and deliver a random per-run access header over trusted SSH. Require it on every LAN request. SDK use may send conversation text to Copilot. Shared access, repository actions and Stop/Resume are deferred.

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
| C-01 | Web | `src/web/` | Entry point | Serve list, detail and submission. Reject foreign hosts, cross-origin writes and blank text. Render text literally. |
| C-02 | Sessions | `src/sessions/` | Web | Read history or accept request ID, optional session ID and text. Return saved run or reject missing session or conflicting ID. Recover and drain the serial queue only while exclusive. |
| C-03 | Store | `src/store/` | Sessions | Acquire exclusive ownership or refuse startup. PostgreSQL transactions save ordered turns and run states. Return committed records; never acknowledge an uncertain commit. |
| C-04 | Model | `src/model/` | Sessions | Prior successful turns plus current prompt yield text or a safe error. Default to SDK; never substitute test replies on failure. |

### Why these boundaries

Web handles browser safety, Sessions owns ordering, Store isolates durability and Model keeps SDK permissions and credentials out of the UI.

Proposal: Store holds a PostgreSQL session advisory lock on a dedicated connection and serializes all mutations there. This ties write authority to the lock. On connection loss stop serving and claiming, discard late results and require fresh startup rather than silently reconnecting.

## End-to-end flows

### 1. New task and return

1. Show New task above recent sessions with linked titles, status and last activity. Save the prompt and queued run together before opening its history.
2. Start the oldest queued run when idle. Save running, then reply and finished status together on success, or a failure with next action. Poll while open; closing Edge does not stop work. Reconnecting reloads committed history.

### 2. Follow-up and recovery

1. Append a follow-up to the same session. Build context at execution time so earlier replies are included.
2. On restart acquire ownership before recovery. A competing instance exits without touching runs. Mark unfinished running work interrupted once without replaying it. Continue queued work oldest first. Let the user submit a fresh turn deliberately.
3. Require restart proof with the same persistent database: completed turns and request IDs survive, interrupted work stays interrupted, queued work finishes once and a new follow-up uses the saved successful context.

## Architecture invariants

- **A-01 — Isolation (structural and behavioral).** Only Model imports the SDK. Disable tools and deny permission requests. Fail closed if denial cannot be enforced.
- **A-02 — Ordering (behavioral).** Only one worker may recover, claim or finalize runs. At most one active run. Identical submission retries return the original run; late results cannot overwrite terminal states.

## Open questions and risks

- **SDK:** Deployment authentication is unproven. Keep the 16 KiB serialized input limit. Report unavailable access or oversized history rather than silently changing modes or dropping turns.
- **Ownership loss:** A database lock cannot cancel an already dispatched SDK call. Exclusive durable writes and restart behavior still need demonstration; do not assume exactly-once external generation.
