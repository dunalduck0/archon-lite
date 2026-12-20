# Archon-Lite arena c4 v0.7 design

## Scope and assumptions

Alice deliberately saves a synthetic plain-text example in a session so Bob can read it there with its original attribution. A claim changes neither authorship nor access. If the save is unconfirmed, Alice can check the committed list or explicitly reconcile her submission without creating a duplicate. Shared notes and queued chat keep their released behavior.

### Decisions

- **Extend released v0.6 (`fe899a7`).** Keep its [decisions](../versions/design-v0.6.md#decisions), TypeScript/Node, vanilla browser and unchanged Windows localhost chat. [v0.6 evidence](../versions/report.md#v06--shared-attributed-notes) demonstrates notes, live chat and restart on matching inputs; it does not demonstrate v0.7. Leave snapshots and target documents untouched.
- **Artifacts are explicit member-authored text, not files or model output.** Borrow session-local browsing from the [target UI](../target/ui-v1.0.md#files), not its file tree, SDK files or active rendering. No file upload/download; no host, repository or model files, credentials or binaries; no path or URL fetching, clickable external links, model context, tools, access or automation. No edit or delete.
- **Two admitted identities, one shared workspace.** An operator-only stand-in for GitHub OAuth admits Alice and Bob. It is not GitHub authentication and makes no claim that either label represents a GitHub account. Each browser sign-in is independent; membership, not a link or the right to post, grants read access. Serve only direct HTTPS at `192.168.1.55:4434` with a contest-local self-signed IP certificate, exact Host/Origin and no forwarding or plaintext fallback.
- **The author owns model execution.** Only Alice is bound to the restricted arena provider. It may use `copilot-dev`'s existing Copilot/`gh` login in place under that user via the explicit provider. Never copy, export, print or persist the token elsewhere. Bob has only browser, membership and session metadata unless separately bound to a distinct provider. Resolve any provider only for the original author, never the current claimant or a default account. Verify selected authentication and restrictions before sending; fail closed if absent or unqualified, with no fallback. Keep the qualified CLI `1.0.129` / SDK `2.0.13-preview.3` pair (protocol 4). Deterministic coverage binds independent synthetic clients for both actors; it does not qualify live authentication.
- **Claims govern only new submissions.** Keep one global active slot. Queue accepted prose turns durably in per-session FIFO order, choose across sessions deterministically, and safely refuse overflow. A later claim cannot transfer authorship, reorder or cancel work. Acknowledge only after commit. Keep full replies, the 60-second execution deadline and no automatic POST retry.
- **Run control belongs to the original author.** Stop queued or running work, fence stale results and abort local/CLI work. Release capacity only after bounded, confirmed retirement; otherwise block. A send with an unknown outcome is not replayed. Resume requires confirmation of a separate fresh attempt using the same stored input, with visible context loss.
- **Actual PostgreSQL only.** Explicit additive upgrade from released v0.6 under exclusive writer ownership preserves note bytes and queue/recovery fences. No SQLite, fallback, implicit upgrade or durable SDK context. Keep LAN, auth and confinement boundaries in the [repository map](../../AGENTS.md#environments).
- **No erasure or retention guarantee.** Preserve full attributed note revisions and secret-shaped refusal. Apply that precaution to artifacts, not as a guarantee.

### Assumptions and boundaries

Trust the operator and app account, not the LAN, browser input or model output. Browser admission, membership, model authentication and database access are distinct. No tools or MCP, repo or GitHub writes, new OAuth/users, or raw model diagnostics in the browser. Keep the isolated non-repo runtime and deny-all permissions; confine private inputs, scratch and logs. Do not log prompts, replies or credentials in app/DB diagnostics, browser persistent storage or verification artifacts. Scoped CLI logs are not a recovery source. The arena login is not a scoped production credential. Remote retention remains unknown; local cancellation cannot prove remote cancellation.

## Component dependency diagram

```mermaid
flowchart TD
  chat-ui --> local-web
  local-web --> identity-gate
  local-web --> conversation
  local-web --> workspace-store
  conversation --> model-adapter
  conversation --> workspace-store
  transcript-import --> workspace-store
```

## Components and contracts

The browser edge is same-origin HTTP over the configured transport, not a source import. Windows retains `GET /api/conversation` and `POST /api/turn` with its existing snapshot and error contract.

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | chat-ui | `src/web/` | Browser; no source importer | Sessions list, create/title, link, transcript, claimant and run status. Author-only Stop and confirmed Resume controls. Bounded reads; no automatic POST retry. Distinguish saved history from live context. Show notes and session artifacts as DOM text only. |
| C-02 | local-web | `src/server/` | chat-ui (same-origin requests only) | Existing identity and workspace operations plus keyed artifact create, list and detail. Validate transport, authority, Origin, browser session and input. Recheck caller after body read and before delayed protected responses. Gate notes and artifacts; return coarse errors without echoing rejected text. |
| C-03 | conversation | `src/conversation/` | local-web | Authorizes queue admission and run control, dispatches independently of reads, fences current attempts and owns abort and retirement. |
| C-04 | model-adapter | `src/model/` | conversation | Opens a restricted context for the original author's explicit binding; sends only the current input, returns a complete reply or coarse failure, and confirms or fails local/CLI retirement. No transcript, browser secret or tool interface crosses this boundary. |
| C-05 | workspace-store | `src/conversation/` | conversation, transcript-import, local-web (notes and artifacts) | Private versioned PostgreSQL: membership, claims, transcript, queue order, idempotency, run/attempt state and execution fences. Atomic conditional writes, exclusive writer, no SDK IDs, context or credentials. Notes retain member reads and author-only updates. Artifacts add session-scoped member reads and immutable keyed inserts. |
| C-06 | transcript-import | `src/conversation/` | Operator only; no runtime importer | Explicit offline migration validates the released schema and upgrades it atomically without changing history or guessing attribution. Earlier import remains a separate released operation. |
| C-07 | identity-gate | `src/server/` | local-web | Private operator provisioning maps independent stand-in secrets to server-owned actor IDs. Issues, validates and revokes opaque browser sessions; does not grant membership or resolve model login. |

### Why these boundaries

The gate authenticates browsers; conversation owns run lifetime. The store arbitrates durable state changes. Migration belongs to the offline operator path. Only the adapter handles provider auth and CLI/SDK restrictions. The UI displays committed state, not SDK internals.

## End-to-end flows

### 1. Sign in and share a session

1. The operator provisions separate Alice and Bob stand-in secrets; the hosted app exchanges each via exact-origin POST for an opaque host-only Secure, HttpOnly, SameSite=Strict cookie. No GitHub request, secret in a URL or shared web login. **Proposal:** Use random 256-bit cookie values, in-memory sessions with an eight-hour lifetime and a 16-session cap; refuse excess sign-ins rather than evict another browser. Sign-out revokes only the presented session; restart revokes all.
2. A member lists, creates and titles sessions. Opening a copied link in another authenticated member's browser shows that session, not another session and not any model credentials. Unauthenticated requests cannot read or change state. Authenticated nonmembers cannot list, resolve or mutate sessions; opaque IDs are not permissions.
3. **Proposal:** Give each new session a random URL-safe ID and default title `Untitled` if none was supplied; allow any member to rename it to nonblank plain text of up to 120 characters. The creator starts as claimant. Seed one configured workspace with Alice and Bob as members; no browser provisioning or membership editor. Keep the 64 KiB request body limit.

### 2. Submit, claim and dispatch

Preserve [released submission, claim and dispatch](../versions/design-v0.6.md#2-submit-claim-and-dispatch): author-bound execution, keyed admission, durable FIFO, and a committed send-intent fence.

### 3. Stop, recover and resume

1. Current members may control only runs they authored, even after a claim change. Stop queued work atomically removes it from dispatch and preserves it as stopped. Stop running work commits revocation of the attempt's execution rights before acknowledging Stop, aborts local work/CLI, and shows stopping until retirement is proven. **Proposal:** Finalize as stopped with an unknown-send indicator if intent was recorded. If completion committed first, Stop cannot undo it. Serialize local send initiation with Stop and check the execution gate immediately before sending. Conditional settlement requires the running attempt's unique fence and writer ownership; stale settlement is a no-op. Late work cannot send, publish a reply, warm a context or free another attempt's slot. Fencing cannot unsend an external request already initiated.
2. Keep the global slot during retirement, including any still-opening context. **Proposal:** Allow up to five seconds for positive local retirement confirmation; on failure persist an execution block where possible and keep the slot unavailable. No later callback alone clears the block. Writer loss or uncertain commit blocks work, aborts and retires contexts, and requires explicit restart, not silent reacquisition. Do not serve cached protected data on storage failure.
3. Before recovery dispatch, reacquire ownership, validate schema, and establish that the former local app/CLI execution has retired; writer lock release alone is not proof. If retirement cannot be verified, fail closed. **Proposal:** Recover a running attempt with recorded intent as interrupted with unknown outcome; never replay it. Treat even a running attempt without intent as interrupted (no send recorded), rather than requeue it. Preserve stopped runs, including a committed Stop still retiring, as stopped once retirement is verified. Only already-queued, never-started attempts dispatch automatically, in order and under their stored authors. An interrupted result does not itself block other queued work after safe retirement. Apply the same uncertainty rule to timeouts or model failures after intent.
4. **Proposal:** Resume a stopped or interrupted attempt only after author confirmation that the same input will be sent in a fresh context, that prior context is lost, and, if indicated, that the prior request may have reached the service. Keep the prior outcome; append a distinct linked attempt at the FIFO tail, subject to ordinary capacity and author binding but not claim. Allow one successor per source attempt; duplicate confirmation returns the committed successor. Retire any warm context for that session before the fresh send. Resume does not clear an execution block or revive legacy rows.
5. **Proposal:** Show queued, running, stopping, stopped, interrupted, blocked and terminal outcomes with coarse reasons, and show queue/active status on the list. Poll independently of controls with one in-flight read, five seconds per request, at most once per second for up to 65 seconds per viewing cycle; offer manual refresh. On an unconfirmed submit, show saved status and allow explicit resend of the same ID/input while held in page memory. Reload reads committed state; no POST retry or model open on read.

### 4. Upgrade the released workspace (v0.4 to v0.5)

Preserve the [released v0.4-to-v0.5 upgrade](../versions/design-v0.6.md#4-upgrade-the-released-workspace-v04-to-v05) as historical. The v0.7 upgrade starts from released v0.6.

### 5. Share a workspace note in Sessions

Preserve the [released notes flow](../versions/design-v0.6.md#5-share-a-workspace-note-in-sessions): member reads, server attribution, author-only revision-checked edits, full history, keyed create/reconciliation, bounded literal search and generic secret refusal on input and projection. Its v0.5 upgrade is historical.

### 6. Share a session artifact

1. Alice opens a session and explicitly saves a title and synthetic text. Derive author from browser identity and verify membership and the linked session inside the writer transaction; claimant and model binding are irrelevant. Recheck the browser session after body read, before queued work and before protected response. Reject unexpected fields; no alternate import, edit or attachment route.
2. **Proposal:** Same-origin JSON POST create/list/detail under the existing 64 KiB request cap. Require the released 24-character session ID format and canonical lowercase UUIDv4 artifact IDs and create keys. Generate artifact IDs server-side. Accept well-formed nonblank text, up to 120 UTF-8 bytes for title and 8,192 for body, allowing only body tab and newline among control characters. Preserve accepted bytes exactly. Reuse note secret-shaped checks on title/body and projected fields; refuse generically without echo or partial results.
3. **Proposal:** Use a workspace-wide key namespace per author. Atomically insert the artifact and key before acknowledging; resolve an existing key before capacity. Exact session/title/body match returns the original receipt; a mismatch conflicts without overwrite. Same key under another author is independent. Cap at 50 per session and 1,000 per workspace, no eviction. On uncertainty, hold the exact submission only in page memory; offer an explicit resend and discard, and let reload read committed state without sending writes.
4. **Proposal:** Show 20 metadata rows per page (ID, session, original author, title), newest first by immutable insertion order, with an optional `before` artifact UUID resolved only within the same session. Reject invalid or off-session anchors; bind detail to both session and artifact ID, returning not found for mismatches. Apply bounded parameterized queries and coarse unavailable errors. Show the bounded body via DOM text only; markup, URLs and paths stay literal. No artifact text in URLs, logs, browser persistence or model inputs.

### 7. Upgrade released v0.6 to v0.7

Stop the old app/CLI, back up and explicitly select the private database. Under the existing exclusive writer lock validate the released schema, markers and state. Atomically add artifact storage, constraints and upgrade marker with the version change. Do not rewrite existing data: preserve note revisions and bytes, session IDs, claims, turns, keys, FIFO, attempts and retirement fences. **Proposal:** After lost acknowledgment, reacquire ownership and validate the same upgrade token, schema and state; a verified repeat is a no-op. Refuse partial, unknown, conflicting or old runtime schemas; no implicit init or old writer. Roll back only by explicit backup restore. Keep flow 3 recovery unchanged.

## Architecture invariants

- **A-01 — No model tools or writes.** Independently read back the qualified Ubuntu catalog, active/configured MCP, permission posture and non-repo context; exercise the denial callback directly. Check missing or wrong provider and local write confinement separately from reply evidence. No repository or GitHub writes.
- **A-02 — Durable FIFO, original author and fenced execution.** With distinct controlled Alice/Bob clients, verify stable order, both bounds, key collisions and duplicates, claim/admission races, original-author control and provider resolution, stale callbacks and Stop/settle races, retirement failure and fresh Resume at the tail. Verify context isolation and no provider open on reads, rejected submissions or as a substitute for a missing binding.
- **A-03 — Browser and membership boundary.** Reject unexpected or duplicate Host/Origin, missing POST Origin and forwarded authority. Block framing and caching; render text inertly. Verify independent login/logout, shared link and list/create/title, and unauthenticated/nonmember denial, including direct requests for a known session ID. No browser diagnostics or credential leakage.
- **A-04 — Separate live and controlled evidence.** Keep Windows regressions. On Ubuntu with actual PostgreSQL, use two disposable Edge profiles, direct LAN HTTPS and only the test certificate's SPKI pin. Show Alice's live contextual reply path, Bob's shared read/claim and no-binding refusal, and reauthentication after app/database restart with committed history and no replay. Exercise browser queue and controls and force timing races with a controlled fake, not by assuming a live response window. Synthetic prompts; no repo or GitHub writes.
- **A-05 — Private, atomic PostgreSQL state.** **Proposal:** Keep short serialized transactions on the advisory-lock-owning connection, no model calls inside them. On actual PostgreSQL verify migration preservation/refusal/retry, writer contention/loss, lost commit acknowledgments, and app/container restarts with queued, stopped and uncertain sends. Verify private bind, ownership, memory cap and cleanup.
- **A-06 — Notes stay in Sessions.** On actual Ubuntu Node/PostgreSQL, use two controlled Edge profiles for create/update/filter/read/full attributed history across restart. Verify lost create acknowledgment, duplicate/conflicting keys, stale edits, caps, direct Bob update denial, stale sessions, literal search, inert text and generic synthetic secret refusal. Rerun live v0.5 on the same candidate.
- **A-07 — Artifact scope and persistence.** In controlled Alice/Bob Edge, verify member create/read, stable attribution after claim, wrong-session IDs/cursors, unauthenticated/nonmember and revoked-session denial, caps, lost acknowledgment reconciliation, and literal markup/URL/path previews without fetches or model calls. Check generic refusal with synthetic secret shapes. Verify migration preservation and app/database restart persistence with reauthentication and no replay. Separately rerun real prior live behavior on the matching candidate digest.

## Open questions and risks

- Earlier queue proposals are historical; retain the [released v0.5 decisions](../versions/decisions.md#v05). The [release evidence](../versions/report.md#v05--durable-queue-and-author-controls) demonstrates fail-closed retirement recovery, not automatic proof after app death. No guarantee about remote cancellation or service retention.
- Note and artifact secret matching recognizes shapes, not all secrets; it cannot prove absence or erase persisted copies. v0.7 acceptance remains unproven.
