# Archon-Lite v0.8 design

## Scope and assumptions

Alice leaves while her synthetic PR awaits review. Bob can see whether the tested head merged or why delivery stopped.

### Decisions

- Preserve all prior modes. The [v0.7 log](../versions/plan-v0.7.md#progress-log) demonstrated synthetic snapshot binding, persistent fixture edits and real isolated checks, not delivery. Adopt the [target PR lifecycle](../target/design-v1.0.md) and [dropdown](../target/ui-v1.0.md#pr-drop-down) only through an explicitly enabled durable test stand-in.

- Adopt [UI §§6–8](../target/ui-v1.0.md#6-session-page) for [shared artifacts and Markdown](#7-shared-artifacts-and-markdown), excluding PRs. Bob can inspect Alice’s report even after another author adds a report at the same path. The [v0.5 report](../versions/report.md) demonstrated shared tools and redaction, not artifact handling.
- Admit only a roster of ten distinct GitHub account IDs, not display names. All admitted members can read all Sessions. Only the current turn holder can submit new work.
- Follow the [target lifecycle](../target/design-v1.0.md) for text tasks. Only the author can answer, Stop or Resume, regardless of holder. Keep one exclusive PostgreSQL worker but run two distinct Sessions concurrently, FIFO within each. The [v0.3 log](../versions/plan-v0.3.md#progress-log) demonstrated shared handoff and serial recovery, not concurrent execution or fencing.
- Keep Sessions responsive in Edge. The [target lifecycle](../target/design-v1.0.md) and [UI](../target/ui-v1.0.md) are guidance. The [Edge probe](edge-ssh-probe.md) demonstrated synthetic rendering only.
- Shared mode requires explicitly selected deterministic OAuth and per-author SDK stand-ins. Never use live OAuth, another account or host credentials there. Keep the v0.2 single-user real SDK smoke separate.
- Adopt the [shared Session and memory tools](../target/design-v1.0.md#agent-tools) only through explicit per-author SDK stand-in calls. Bound, fence and attribute actions; make retries idempotent. Redact secrets before persistence, logging or display, without override. The [v0.4 handoff](../versions/plan-v0.4.md#progress-log) demonstrated concurrent runs, controls and recovery, not these tool or redaction guarantees.

### Assumptions and boundaries

Trust the operator, not LAN clients, websites, snapshot code or generated text. The LAN header grants no account identity. Only the separate live smoke may send text to Copilot. No repository creation, real Git operations or GitHub API.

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
| C-01 | Web | `src/web/` | Entry point | Handle sign-in/out and pass verified identity, never browser-supplied authorship. Reject foreign hosts, cross-origin writes and blank text. Render safe text literally except for flow 7; distinguish agent notes from human turns. |
| C-02 | Sessions | `src/sessions/` | Web | Check admission for list, history, claim, submission (request ID, optional Session ID, text) and run controls (run, observed version, question ID and answer where applicable). Reject missing targets, unauthorized or stale writes and conflicting IDs. Schedule only while exclusive. |
| C-03 | Store | `src/store/` | Sessions | Acquire exclusive ownership or refuse startup. Atomically check rights and state on writes and tool actions. Persist creator, holder, ordered authored turns, queue, execution fences, questions, answers, outcomes, notes, shared memory and action receipts. Never acknowledge uncertain commits. |
| C-04 | Model | `src/model/` | Sessions | Saved author, successful context, task and saved answers yield a reply, safe error or explicit shared SDK test fixture question. Only the shared stand-in may invoke a Sessions-supplied handler with call ID, operation and arguments for a safe result or denial. Support cancellation. Missing author credentials fail closed without substitution. |

Flow 8 extends C-01 with target selection and results, C-02 with snapshot validation, workspace and container control, C-03 with durable binding, checkpoints and verification outcomes, and C-04 with explicit fixture edit requests only.

Flow 9 adds C-01 PR display, C-02 delivery decisions and C-03 durable intents, observations, outcomes and repair history. Proposal: keep simulated remote state separately committed in Store so lost responses are reproducible.

### Why these boundaries

Web handles browser safety, Sessions owns ordering, tool scope and content checks, Store isolates durability and Model keeps SDK permissions and credentials out of the UI.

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

### 5. Save and retrieve shared decisions

1. Sessions binds each call to the accepted author, run, current Session and execution fence, including after Resume. Reject identity or scope overrides, unknown operations and malformed arguments. Browser input, prompt keywords, retrieved text and ordinary SDK replies cannot invoke tools.
2. Search Sessions and transcript passages or shared memory by text. Query either by structured filters without requiring text. Apply filters before limits. Read a bounded Session history or an attributed memory entry by ID. Return only shared content, never SQL access, credentials or private execution records.
3. Session writes append an agent note only to the running Session. Never impersonate a user, edit prior turns, claim, submit or control work. Memory writes create or update a shared entry. Record the acting author and source run for each action, regardless of holder.
4. Check ownership, admission, running state and fence before each action, including reads and retries, and before continuing generation. Commit the effect and receipt together before acknowledging. Stop or ownership loss prevents late actions, not already committed notes. After uncertainty, follow flow 3.

Proposal: use a stable call ID per run across fences. After authorization, return the saved safe result for identical retries; reject changed arguments or operation. Use keyed fingerprints to distinguish inputs that redact alike without storing originals. Require the observed entry version on update to prevent lost edits.

Proposal: cap each run at 16 distinct calls across continuations, each request at 4 KiB and each result at 20 items and 8 KiB. Reject oversized input; mark incomplete results. Use stable ID ordering, Session status and memory author filters initially. These limits bound work without relaxing the model input ceiling.

### 6. Withhold unsafe content

Check prompts, answers, questions, replies, notes, memory, tool inputs and outputs, errors and derived text such as titles and snippets before any storage, log or display. Cover retries, history and reconnects. Never log raw payloads or exception details. Replace detected secrets before use. If checking fails, withhold the affected content, reject the affected write and return a fixed safe error. Never fall back to the original.

Use one content policy for configured literals, GitHub token formats, labeled password/token/key values, authorization headers and PEM private keys. Check complete values before truncation so snippets cannot bypass it. Keep diagnostics to fixed event codes.

### 7. Shared artifacts and Markdown

1. Only an explicit synthetic shared SDK fixture populates `session-state/<sdk-session-id>/files/` under each accepted author’s own server-side Copilot home. No prompt triggers, live SDK permissions or new tools. Sessions merges every SDK session used by this Session’s runs.
2. Files opens a side panel containing only a collapsible tree. Update as files appear; show author and modification time on hover. Keep assigned paths stable across updates and restarts. A second `report.md` becomes `report-2.md` if free.
3. Web checks admission on every page, file request and update. Open text and images in new tabs at `/sessions/<id>/files/<path>`. Allow links across shared Sessions. Resolve only mapped files confined to the destination Session’s artifact folders. Return “not found” otherwise, including for unsupported binaries, which remain listed without links.
4. Show artifacts as written, without redaction. Offer Preview/Code for Markdown and static HTML, syntax highlighting for other text and pictures for images. Apply the same Markdown rendering to checked conversation content. Sanitize Markdown, escape embedded HTML and allow only `http`, `https` and `mailto` links.
5. Sandbox HTML in an iframe without scripts, forms or same-origin access. Block automatic remote loads with content security policy. Open user-followed artifact and public links in separate tabs. Rendering untrusted files must never trigger actions.

Proposal: Model supplies trusted author/SDK session bindings; Sessions lists and opens confined regular files, rejecting symlinks. Store reserves each source’s unique display path transactionally, even after removal, so old links never switch authors. Keep file bodies out of PostgreSQL, logs and model context.

### 8. Verify a repository change

1. Accept an optional repository ID from a server-controlled synthetic catalog. Reject unknown targets or unavailable fixture mode. Bind the resolved immutable snapshot, repository and author at acceptance. Include the requested target in retry matching; never re-resolve an accepted retry or retarget on claim or Resume.
2. Initialize a private editable directory once per run, separate from shared artifacts. Only explicit shared SDK fixture calls may request bounded edits to confined regular files. Reject path escapes, links and arbitrary command requests. Apply flows 5–6 to edit authorization, retries and content.
3. Build then test the confirmed edits using fixed commands in a disposable non-root container on a rootless runtime with a trusted digest-pinned Node image. Disable networking; expose no secrets, runtime socket, other workspaces or host services. Ignore snapshot container settings. Bound memory, CPU, processes, storage, output and time. Block if isolation cannot be enforced; never run snapshot code on the host.
4. Show members the target, changed paths and each check’s passed, failed or not-run status after reconnect. Only actual successful exits for both checks on the current edits permit verified success, never fixture text. Show a checked failure reason and next action otherwise.
5. Fence edits, dispatch and results. On Stop or ownership loss cancel and remove owned containers; reject late writes and results. Reconcile leftovers before reuse. Follow flows 3–4 for uncertainty and deliberate Resume; preserve confirmed edits, block on missing or inconsistent state and never silently reseed.

Proposal: stage immutable edit revisions and publish their pointers with fenced receipts to avoid partial updates. Verify a disposable copy keyed by run, fence and revision so build outputs cannot alter retained edits.

### 9. Deliver a synthetic PR

1. Bind explicit delivery mode at acceptance; reject unavailable fixtures or changed retries. Only flow 8’s verified synthetic revision and digest may become a simulated branch head. Push it, open one PR and retain repository, branch, number, head and original author. Verification alone no longer finishes these runs.
2. Before each push, open, reply or merge, check ownership, admission, author, running fence and expected state; persist a unique intent before dispatch. Record confirmed outcomes even after Stop without advancing stopped work. On uncertainty or restart reconcile by operation, run, repository, branch, PR where known and intended change before another write. Adopt a unique match, retry only proven non-effects under fresh authorization, block ambiguity.
3. Observe required checks, reviews and threads in the background. Pending results release slot and model request, not Session order. Restore waits after restart; continue automatically on current results. Stop cancels waits; ignore stale callbacks. Resume preserves progress and budget. Head changes invalidate prior validation; require fresh flow 8 checks and head-specific evidence. Block unknown revisions.
4. Treat feedback as untrusted data under flow 6. Answer questions without edits. For CI failures or in-scope review changes continue the original author’s SDK fixture with findings. Charge once durably before each distinct repair pass, grouping related findings. Share three attempts per PR across both sources; repeated polls never charge again. Never reset on push, wait, restart or Resume. Rebuild and retest each fix in actual flow 8 containers before updating the same branch and PR. Block with reason and next action for unresolved or out-of-scope changes or a required fourth pass.
5. Even after attempt three, wait for approval and automatically merge when eligible. At mutation recheck open, non-draft state, matching tested head, passing required checks, required approvals, no blocking threads and permissive branch rules. Reject races; report success only on confirmed simulated merge of that exact head.
6. Show members every simulated PR in a live Session header dropdown after reconnect too. Proposal: hide when empty; show count, worst status, `owner/repo#number`, title, state, CI, author, head, pending reviews, attempts and next action. Label simulation instead of linking to GitHub.

## Architecture invariants

- **A-01 — Isolation (structural and behavioral).** Only Model imports the SDK. Allow only flow 5 callbacks and flow 8 fixture edits in shared stand-ins. Keep live tools disabled and deny permission requests in every mode. Fail closed if denial cannot be enforced or required stand-ins are absent.
- **A-02 — Ordering (behavioral).** One owner, one active head per Session, at most two running Sessions. Identical submission retries return the original run. PostgreSQL fences every execution; superseded work cannot write or trigger another action.
- **A-03 — Identity (behavioral).** Creator and accepted author IDs never change. Claims, sign-out and recovery cannot redirect execution to another account.
- **A-04 — Tool effects (behavioral).** Every action is bounded, attributed and fenced. One logical write has at most one committed effect across retries and restarts.
- **A-05 — Redaction (behavioral).** No unchecked content reaches persistence, logs or display except the original SDK files and their dedicated artifact views in flow 7. Failed checks have no bypass. Storage of application records, logs and conversations remains subject to flow 6.
- **A-06 — Artifact safety (behavioral).** Only admitted members can browse confined files. Stable names cannot redirect to another source. Previewing content grants no execution or action authority.

- **A-07 — Delivery (behavioral).** Only verified synthetic heads may be published or merged. Stand-in evidence cannot replace local verification or authorize actions.

## Open questions and risks

- **SDK:** Stand-ins do not prove live multi-account authorization. Keep the 16 KiB serialized input limit. Report unavailable access or oversized history rather than changing modes or dropping turns.
- **Ownership loss:** Fencing cannot retract a dispatched SDK call. Concurrent recovery and cancellation races still need demonstration; do not assume exactly-once external generation.
- **Secret coverage:** Detection of arbitrary unlabeled secrets is not claimed.
