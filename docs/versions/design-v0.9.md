# Archon-Lite v0.9 design

## Scope and assumptions

Alice signs out during synthetic review. Bob can follow her PR and claim the turn, but his grants cannot rescue her denied merge.

### Decisions

- Preserve prior modes. Adopt [target Identity and lifecycle](../target/design-v1.0.md) with explicit deterministic stand-ins only for shared OAuth, grants, per-author SDK and durable PR service. No real credentials there. Keep v0.2 single-user live text smoke isolated.
- All members, including future members, may read all Sessions and retained repository content without source access. Sharing rights are assumed. Only holders submit; only authors answer, Stop or Resume.
- Keep [Edge UI](../target/ui-v1.0.md) responsive. [Probe](edge-ssh-probe.md) demonstrated synthetic rendering only. [v0.3](../versions/plan-v0.3.md#progress-log) demonstrated handoff and serial recovery; [v0.4](../versions/plan-v0.4.md#progress-log) concurrency, controls and recovery; [v0.5](../versions/report.md) shared tools and redaction; [v0.7](../versions/plan-v0.7.md#progress-log) snapshot binding, retained edits and isolated checks. None proves grant isolation.

### Assumptions and boundaries

Trust the operator, not LAN clients, websites, snapshot code or generated text. The LAN header grants no account identity. Only the separate live smoke may send text to Copilot. No repository creation, real Git operations or GitHub API.

## Component dependency diagram

```mermaid
flowchart TD
  Web --> Sessions
  Web --> Identity
  Sessions --> Identity
  Identity --> Store
  Sessions --> Store
  Sessions --> Model
```

## Components and contracts

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | Web | `src/web/` | Entry point | Handle sign-in/out and pass verified identity, never browser-supplied authorship. Reject foreign hosts, cross-origin writes and blank text. Render safe text literally except for flow 7; distinguish agent notes from human turns. |
| C-02 | Sessions | `src/sessions/` | Web | Check admission for list, history, claim, submission (request ID, optional Session ID, text) and run controls (run, observed version, question ID and answer where applicable). Reject missing targets, unauthorized or stale writes and conflicting IDs. Schedule only while exclusive. |
| C-03 | Store | `src/store/` | Sessions, Identity | Require exclusive ownership. Atomically check rights and state on writes and tools. Persist Identity records, Sessions, ordered authored turns, queues, fences, waits, answers, outcomes, notes, memory and receipts. Never acknowledge uncertain commits. |
| C-04 | Model | `src/model/` | Sessions | Saved author, successful context, task and saved answers yield a reply, safe error or explicit shared SDK test fixture question. Only the shared stand-in may invoke a Sessions-supplied handler with call ID, operation and arguments for a safe result or denial. Support cancellation. Missing author credentials fail closed without substitution. |
| C-05 | Identity | `src/identity/` | Web, Sessions | Exchange fixture sign-in for revocable browser access; verify membership and owner changes. Resolve author, service and scope to current synthetic authority or safe denial. |

Flows 8–9 add Web targets/results/PRs, Sessions snapshot validation, workspace, containers and delivery, Store bindings, checkpoints, verification, intents, observations, outcomes and repairs, Model fixture edits only. Proposal: commit simulated remote state separately in Store to reproduce lost responses.

### Why these boundaries

Web protects browsers, Identity separates admission from grants, Sessions orders and checks work, Store isolates durability and Model owns SDK clients.

Store holds a PostgreSQL session advisory lock on a dedicated connection and serializes mutations there, not model calls. On loss stop serving and dispatching, cancel local execution, discard late results and require fresh startup.

Proposal: atomically compare run, state and monotonic PostgreSQL version for controls and execution. Increment every transition. Mismatch before dispatch or on callbacks forbids writes and actions, even after Resume.

## End-to-end flows

### 1. Sign in and find a Session

1. Label GitHub sign-in as simulated. Check verified ID against roster at sign-in and recheck browser session and membership on every protected request and live update. Deny without history. Cross-site protected sign-out revokes only this browser’s session server-side, clears displayed data across tabs and leaves accepted work running.
2. Show New task above linked Sessions: title, creator, holder, participant avatars, status, activity and state-coloured PR marks. Only accepted prompt authors participate. Combine single Creator and Participant filters (including Me). Sort by title, creation or activity either way, newest activity first. Preserve selections in URL for sharing, reload and Back.
3. Use collapsible left sidebar, compact single-column mobile layout and bottom avatar menu with login, Theme and Sign out. Offer Theme even at sign-in. Remember System (default), Light or Dark per browser; sync tabs, follow OS changes in System and apply before paint. Use AA contrast, monospace technical text and matching syntax palettes.

### 2. Create, claim and follow up

1. Save the creator as initial holder with the first prompt and queued run. Show immutable authorship in history. Poll for updates; reconnect from committed records.
2. Any admitted member can claim the turn. Transfer only permission to submit. Reject a stale holder’s new submission; never reassign, cancel or reorder queued or running work.
3. For an admitted author retrying the same request ID, original session input and text, return the saved run even after handoff. Reject changed input or a different author reusing that ID. A deliberate new attempt needs a fresh ID and the turn.

### 3. Execute and recover

1. Show the active run separately from its visible FIFO queue. Fill two slots from distinct eligible Sessions. Waiting and blocked runs hold their Session but no slot. Commit running with a fresh fence before generation. Use the saved author and full successful context at execution time.
2. Finish by saving reply and success together or recording a specific failure with next action. Identify unavailable Copilot access without exposing credentials. Either outcome releases the Session.
3. Acquire ownership before recovery. A competitor exits without mutation. Restore queues, unanswered waits and accepted continuations. Preserve IDs, authors, completed outcomes, stopped and blocked runs. Convert uncertain running work to blocked once, never replay it automatically. Show last confirmed step, reason and next action: Stop to release, then Resume deliberately when free.

Block legacy interruptions without displacing newer work; keep historical blockers detached until stopped. Prefer oldest eligible head across Sessions.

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

Keep call IDs stable per run across fences. After authorization replay identical safe results; reject changed operations or arguments via keyed fingerprints distinguishing equally redacted inputs without retaining originals. Require current observed version for updates.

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

### 10. Protect author access

1. Start with two distinct verified GitHub account IDs, never names. Only workspace owner approval expands the durable roster. Serialize approval, uniqueness and insertion against the ten-ID ceiling, including concurrent final admissions. Restart neither resets membership nor restores revoked access.
2. Sign-in grants neither service. Check the saved author’s separate Copilot grant before every generation or continuation and repository grant for the relevant repository and operation before direct access, including retries and merge. Retire changed or revoked clients before assigning new work. Never substitute holder, host or another account or prompt speculatively. Missing or rejected authorization stops affected work with a redacted service-specific reason and next action, not browser controls.
3. Verify isolation and attribution before unattended writes. On failure suspend admissions and writes across restart, fence affected execution and deny unverifiable access. Require restored, verified isolation before reopening. Ordinary grant denial alone is not an isolation failure.

## Architecture invariants

- **A-01 — Isolation (structural and behavioral).** Only Model imports the SDK. Allow only flow 5 callbacks and flow 8 fixture edits in shared stand-ins. Keep live tools disabled and deny permission requests in every mode. Fail closed if denial cannot be enforced or required stand-ins are absent.
- **A-02 — Ordering (behavioral).** One owner, one active head per Session, at most two running Sessions. Identical submission retries return the original run. PostgreSQL fences every execution; superseded work cannot write or trigger another action.
- **A-03 — Identity (behavioral).** Creator and accepted author IDs never change. Claims, sign-out, rotation and recovery cannot redirect execution or revive revoked authority.
- **A-04 — Tool effects (behavioral).** Every action is bounded, attributed and fenced. One logical write has at most one committed effect across retries and restarts.
- **A-05 — Redaction (behavioral).** No unchecked content reaches persistence, logs or display except the original SDK files and their dedicated artifact views in flow 7. Failed checks have no bypass. Storage of application records, logs and conversations remains subject to flow 6.
- **A-06 — Artifact safety (behavioral).** Only admitted members can browse confined files. Stable names cannot redirect to another source. Previewing content grants no execution or action authority.

- **A-07 — Delivery (behavioral).** Only verified synthetic heads may be published or merged. Stand-in evidence cannot replace local verification or authorize actions.

## Open questions and risks

- **SDK:** Stand-ins do not prove live multi-account authorization. Keep the 16 KiB serialized input limit. Report unavailable access or oversized history rather than changing modes or dropping turns.
- **Ownership loss:** Fencing cannot retract a dispatched SDK call. Concurrent recovery and cancellation races still need demonstration; do not assume exactly-once external generation.
- **Secret coverage:** Detection of arbitrary unlabeled secrets is not claimed.
