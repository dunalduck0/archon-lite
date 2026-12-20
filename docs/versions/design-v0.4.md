# Archon-Lite v0.4 design

## Scope and assumptions

Alice returns after a restart to answer her task’s question. Bob has claimed the turn and queued work. Alice can instead stop her task to let Bob’s start, then resume when the Session is free.

### Decisions

- Admit only a roster of ten distinct GitHub account IDs, not display names. All admitted members can read all Sessions. Only the current turn holder can submit new work.
- Follow the [target lifecycle](../target/design-v1.0.md) for text tasks. Only the author can answer, Stop or Resume, regardless of holder. Keep one exclusive PostgreSQL worker but run two distinct Sessions concurrently, FIFO within each. The [v0.3 log](../versions/plan-v0.3.md#progress-log) demonstrated shared handoff and serial recovery, not concurrent execution or fencing.
- Keep Sessions responsive in Edge. The [target lifecycle](../target/design-v1.0.md) and [UI](../target/ui-v1.0.md) are guidance. The [Edge probe](edge-ssh-probe.md) demonstrated synthetic rendering only.
- Shared mode requires explicitly selected deterministic OAuth and per-author SDK stand-ins. Never use live OAuth, another account or host credentials there. Keep the v0.2 single-user real SDK smoke separate.

### Assumptions and boundaries

Trust the operator, not LAN clients, websites or generated text. The LAN header grants no account identity. Only the separate live smoke may send text to Copilot. Defer repository and PR work, including CI and review waits.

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
| C-02 | Sessions | `src/sessions/` | Web | Check admission for list, history, claim, submission (request ID, optional Session ID, text) and run controls (run, observed version, question ID and answer where applicable). Reject missing targets, unauthorized or stale writes and conflicting IDs. Schedule only while exclusive. |
| C-03 | Store | `src/store/` | Sessions | Acquire exclusive ownership or refuse startup. Atomically check rights and state on writes. Persist creator, holder, ordered authored turns, queue, execution fences, questions, answers and outcomes. Never acknowledge uncertain commits. |
| C-04 | Model | `src/model/` | Sessions | Saved author, successful context, task and saved answers yield a reply, safe error or explicit shared SDK test fixture question. Support cancellation. Missing author credentials fail closed without substitution. |

### Why these boundaries

Web handles browser safety, Sessions owns ordering, Store isolates durability and Model keeps SDK permissions and credentials out of the UI.

Store holds a PostgreSQL session advisory lock on a dedicated connection and serializes mutations there, not model calls. On loss stop serving and dispatching, cancel local execution, discard late results and require fresh startup.

Proposal: use a monotonically increasing PostgreSQL run version for both controls and execution fencing. Atomically compare run, expected state and version, advancing the version on every transition. Check before dispatch and on every callback; a mismatch permits neither writes nor further actions, even if the same run is running again.

## End-to-end flows

### 1. Sign in and find a Session

1. Resolve the sign-in through the OAuth stand-in. Check roster membership at sign-in and on every protected request. Deny unknown or signed-out users without exposing history. Sign-out invalidates browser access and clears displayed data without canceling accepted work.
2. Show New task above linked Sessions with creator, holder, status and last activity. Sort by title, creation or activity either way, newest activity first by default. Combine creator and participant filters with AND in the URL so reload and Back restore the selection. Only accepted prompt authors count as participants.
3. Offer system, light and dark themes. Keep the list, history and turn controls usable on narrow and wide screens.

### 2. Create, claim and follow up

1. Save the creator as initial holder with the first prompt and queued run. Show immutable authorship in history. Poll for updates; reconnect from committed records.
2. Any admitted member can claim the turn. Transfer only permission to submit. Reject a stale holder’s new submission; never reassign, cancel or reorder queued or running work.
3. For an admitted author retrying the same request ID, original session input and text, return the saved run even after handoff. Reject changed input or a different author reusing that ID. A deliberate new attempt needs a fresh ID and the turn.

### 3. Execute and recover

1. Show the active run separately from its visible FIFO queue. Fill two slots from distinct eligible Sessions. Waiting and blocked runs hold their Session but no slot. Commit running with a fresh fence before generation. Use the saved author and full successful context at execution time.
2. Finish by saving reply and success together or recording a specific failure with next action. Identify unavailable Copilot access without exposing credentials. Either outcome releases the Session.
3. Acquire ownership before recovery. A competitor exits without mutation. Restore queues, unanswered waits and accepted continuations. Preserve IDs, authors, completed outcomes, stopped and blocked runs. Convert uncertain running work to blocked once, never replay it automatically. Show last confirmed step, reason and next action: Stop to release, then Resume deliberately when free.

Proposal: convert legacy interrupted rows to blocked without displacing newer active work; historical blockers remain detached until stopped. Prefer the oldest eligible queue head across Sessions to prevent starvation.

### 4. Answer, Stop and Resume

1. Only an explicitly enabled shared SDK test fixture produces a structured question, never a prompt keyword or ordinary reply. Persist question, unique ID and waiting state together. Release the model request and slot. Show the pending question to all, with answer controls only for the author.
2. Commit one nonblank author answer against the current wait and make that run ready ahead of later tasks. Continue automatically when capacity returns, even after restart. Retain question and answer in history. Reject stale or duplicate answers without scheduling twice.
3. Offer Stop only to the author while running, waiting or blocked. Commit invalidation of execution and pending waits immediately, cancel outstanding work and release the Session. Late answers and callbacks cannot advance it. Start the next queued task in order.
4. Resume only a stopped run, by its author, when no active or queued work occupies the Session. Preserve run ID, task, author and confirmed progress. Re-enter scheduling under a new fence; never revive a canceled question ID.

Proposal: keep an answered wait in waiting with “Answer saved; awaiting capacity” until dispatch, so Stop still works. On Resume reissue any unanswered question with a fresh ID.

## Architecture invariants

- **A-01 — Isolation (structural and behavioral).** Only Model imports the SDK. Disable tools and deny permission requests. Fail closed if denial cannot be enforced or required stand-ins are absent.
- **A-02 — Ordering (behavioral).** One owner, one active head per Session, at most two running Sessions. Identical submission retries return the original run. PostgreSQL fences every execution; superseded work cannot write or trigger another action.
- **A-03 — Identity (behavioral).** Creator and accepted author IDs never change. Claims, sign-out and recovery cannot redirect execution to another account.

## Open questions and risks

- **SDK:** Stand-ins do not prove live multi-account authorization. Keep the 16 KiB serialized input limit. Report unavailable access or oversized history rather than changing modes or dropping turns.
- **Ownership loss:** Fencing cannot retract a dispatched SDK call. Concurrent recovery and cancellation races still need demonstration; do not assume exactly-once external generation.
