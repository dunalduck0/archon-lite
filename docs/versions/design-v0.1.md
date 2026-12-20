# Archon-Lite v0.1 design

## Scope and assumptions

One person starts a text task in Sessions, closes the browser and returns to the saved reply or a clear failure. A follow-up continues the conversation. This first slice proves continuity before repository automation.

### Decisions

- Keep history on disk and execute one task at a time across all sessions. The browser can leave without stopping work. The [target lifecycle](../target/design-v1.0.md) and [UI](../target/ui-v1.0.md) guide this choice, not proof it works. The [Edge probe](edge-ssh-probe.md) demonstrated synthetic rendering only.
- Use real local Copilot SDK text generation and an explicitly selected deterministic test adapter. Deny all tools and GitHub writes so a prompt cannot initiate repository work.

### Assumptions and boundaries

Trust the local account, not other websites or generated text. Local SDK use may send conversation text to Copilot. Shared access, repository actions and Stop/Resume are deferred. The following implementation choices are proposals.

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
| C-02 | Sessions | `src/sessions/` | Web | Read history or accept request ID, optional session ID and text. Return saved run or reject missing session or conflicting ID. Own the serial queue. |
| C-03 | Store | `src/store/` | Sessions | SQLite transactions save ordered turns and run states. Return committed records; surface disk errors without acknowledging unsaved work. |
| C-04 | Model | `src/model/` | Sessions | Prior successful turns plus current prompt yield text or a safe error. Default to SDK; never substitute test replies on failure. |

### Why these boundaries

Web handles browser safety, Sessions owns ordering, Store isolates durability and Model keeps SDK permissions and credentials out of the UI.

## End-to-end flows

### 1. New task and return

1. Show New task above recent sessions with linked titles, status and last activity. Save the prompt and queued run together before opening its history.
2. Start the oldest queued run when idle. Save running, then reply and finished status together on success, or a failure with next action. Poll while open; reopening reloads disk history.

### 2. Follow-up and recovery

1. Append a follow-up to the same session. Build context at execution time so earlier replies are included.
2. After restart, mark unfinished running work interrupted without replaying it. Continue queued work. Let the user submit a fresh turn deliberately.

## Architecture invariants

- **A-01 — Isolation (structural and behavioral).** Only Model imports the SDK. Disable tools and deny permission requests. Fail closed if denial cannot be enforced.
- **A-02 — Ordering (behavioral).** At most one active run. Identical submission retries return the original run; late results cannot overwrite terminal states.

## Open questions and risks

- **SDK:** Tool denial and context limits remain unproven. Report unavailable access or oversized history rather than silently changing modes or dropping turns.
