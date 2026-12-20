# Archon-Lite arena c4 v0.5 design

## Scope and assumptions

Alice sends a message in **Sessions** while another reply is running. Once saved, she can close Edge without losing her place. Bob sees the queued work and can claim the session, but cannot stop Alice's run or change whose model it uses. If a crash leaves a send uncertain, Alice sees what was saved and can explicitly request a fresh attempt, not an apparently restored conversation.

### Decisions

- **Extend released v0.4 (`9499bfa`).** Take only the queue, run controls, idempotency and stale execution fencing from the [v1.0 Sessions direction](../target/design-v1.0.md#run-lifecycle-and-recovery), not its repository workflows or concurrent sessions. Keep TypeScript/Node, the vanilla browser and unchanged Windows localhost chat: loopback HTTP, ports 4400–4499 (prefer 4401), in-memory transcript and empty restart. Leave release snapshots and target documents untouched. The [v0.4 evidence](../versions/report.md#v04--shared-sessions-and-author-bound-chat) demonstrates shared author-bound chat, direct pinned Edge, PostgreSQL cutover/recovery and Windows regression, not the new queue, run controls or fencing.
- **Two admitted identities, one shared workspace.** An operator-only stand-in for GitHub OAuth admits Alice and Bob. It is not GitHub authentication and makes no claim that either label represents a GitHub account. Each browser sign-in is independent; membership, not a link or the right to post, grants read access. Serve only direct HTTPS at `192.168.1.55:4434` with a contest-local self-signed IP certificate, exact Host/Origin and no forwarding or plaintext fallback.
- **The author owns model execution.** Only Alice is bound to the restricted arena provider. It may use `copilot-dev`'s existing Copilot/`gh` login in place under that user via the explicit provider. Never copy, export, print or persist the token elsewhere. Bob has only browser, membership and session metadata unless separately bound to a distinct provider. Resolve any provider only for the original author, never the current claimant or a default account. Verify selected authentication and restrictions before sending; fail closed if absent or unqualified, with no fallback. Keep the qualified CLI `1.0.129` / SDK `2.0.13-preview.3` pair (protocol 4). Deterministic coverage binds independent synthetic clients for both actors; it does not qualify live authentication.
- **Claims govern only new submissions.** Keep one global active slot. Queue accepted prose turns durably in per-session FIFO order, choose across sessions deterministically, and safely refuse overflow. A later claim cannot transfer authorship, reorder or cancel work. Acknowledge only after commit. Keep full replies, the 60-second execution deadline and no automatic POST retry.
- **Run control belongs to the original author.** Stop queued or running work, fence stale results and abort local/CLI work. Release capacity only after bounded, confirmed retirement; otherwise block. A send with an unknown outcome is not replayed. Resume requires confirmation of a separate fresh attempt using the same stored input, with visible context loss.
- **Actual PostgreSQL only.** Explicit additive migration from v0.4 under exclusive writer ownership preserves existing attribution without guessing. No SQLite, fallback, implicit upgrade or durable SDK context. Keep existing LAN, auth and confinement boundaries in the [repository map](../../AGENTS.md#environments).

### Assumptions and boundaries

Trust the operator and app account, not the LAN, browser input or model output. Browser admission, membership, model authentication and database access are distinct. No tools or MCP, repo or GitHub writes, new OAuth/users, or raw model diagnostics in the browser. Keep the isolated non-repo runtime and deny-all permissions; confine private inputs, scratch and logs. Do not log prompts, replies or credentials in app/DB diagnostics, browser persistent storage or verification artifacts. Scoped CLI logs are not a recovery source. The arena login is not a scoped production credential. Remote retention remains unknown; local cancellation cannot prove remote cancellation.

## Component dependency diagram

```mermaid
flowchart TD
  chat-ui --> local-web
  local-web --> identity-gate
  local-web --> conversation
  conversation --> model-adapter
  conversation --> workspace-store
  transcript-import --> workspace-store
```

## Components and contracts

The browser edge is same-origin HTTP over the configured transport, not a source import. Windows retains `GET /api/conversation` and `POST /api/turn` with its existing snapshot and error contract.

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | chat-ui | `src/web/` | Browser; no source importer | Sessions list, create/title, link, transcript, claimant and run status. Author-only Stop and confirmed Resume controls. Bounded reads; no automatic POST retry. Distinguish saved history from live context. |
| C-02 | local-web | `src/server/` | chat-ui (same-origin requests only) | Existing identity and workspace operations plus keyed submit and run-specific Stop/Resume. Validate transport, authority, Origin, browser session and input. Recheck caller after body read and before delayed protected responses. |
| C-03 | conversation | `src/conversation/` | local-web | Authorizes queue admission and run control, dispatches independently of reads, fences current attempts and owns abort and retirement. |
| C-04 | model-adapter | `src/model/` | conversation | Opens a restricted context for the original author's explicit binding; sends only the current input, returns a complete reply or coarse failure, and confirms or fails local/CLI retirement. No transcript, browser secret or tool interface crosses this boundary. |
| C-05 | workspace-store | `src/conversation/` | conversation, transcript-import | Private versioned PostgreSQL: membership, claims, transcript, queue order, idempotency, run/attempt state and execution fences. Atomic conditional writes, exclusive writer, no SDK IDs, context or credentials. |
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

1. **Proposal:** Require a canonical lowercase UUIDv4 request ID. For hosted submissions, decode JSON, trim outer whitespace and validate nonblank well-formed text without NUL; preserve interior characters exactly. Compare and send the exact stored normalized input, with no case folding or Unicode normalization. Old text is not rewritten. With membership verified, look up `(session, actor, request ID)` before checking current claim, binding or capacity. An exact match returns the original run ID and committed state; conflicting input or an unsupported UUID is refused. Old keys remain reserved while their runs are retained.
2. For a new key, check claim, explicit binding and bounds; commit the input, immutable author, key and queued run together before acknowledgment or dispatch. Refusals do not append history or open a model. **Proposal:** Allow up to eight waiting per session and 32 waiting globally, excluding the active slot. Refuse new entries while execution is blocked. Allocate a stable increasing PostgreSQL enqueue ID; when safe and idle choose the lowest eligible head ID globally. No later entry bypasses an earlier queued entry in its session. Dispatch wakes on committed work and startup, not on reads; logout or reload does not cancel work. Recheck binding by stored author at dispatch; if unavailable, fail that attempt without sending or falling back.
3. **Proposal:** Keep the v0.4 in-memory four-context LRU, at most one per session and reusable only by that author in that session. Retire before replacement on an author switch or eviction. Claim alone does not change context. Never feed saved history into a new context. Before an external send, commit a send-intent marker on the current attempt; after intent, a crash may mean the prompt was sent even if no reply was saved.

### 3. Stop, recover and resume

1. Current members may control only runs they authored, even after a claim change. Stop queued work atomically removes it from dispatch and preserves it as stopped. Stop running work commits revocation of the attempt's execution rights before acknowledging Stop, aborts local work/CLI, and shows stopping until retirement is proven. **Proposal:** Finalize as stopped with an unknown-send indicator if intent was recorded. If completion committed first, Stop cannot undo it. Serialize local send initiation with Stop and check the execution gate immediately before sending. Conditional settlement requires the running attempt's unique fence and writer ownership; stale settlement is a no-op. Late work cannot send, publish a reply, warm a context or free another attempt's slot. Fencing cannot unsend an external request already initiated.
2. Keep the global slot during retirement, including any still-opening context. **Proposal:** Allow up to five seconds for positive local retirement confirmation; on failure persist an execution block where possible and keep the slot unavailable. No later callback alone clears the block. Writer loss or uncertain commit blocks work, aborts and retires contexts, and requires explicit restart, not silent reacquisition. Do not serve cached protected data on storage failure.
3. Before recovery dispatch, reacquire ownership, validate schema, and establish that the former local app/CLI execution has retired; writer lock release alone is not proof. If retirement cannot be verified, fail closed. **Proposal:** Recover a running attempt with recorded intent as interrupted with unknown outcome; never replay it. Treat even a running attempt without intent as interrupted (no send recorded), rather than requeue it. Preserve stopped runs, including a committed Stop still retiring, as stopped once retirement is verified. Only already-queued, never-started attempts dispatch automatically, in order and under their stored authors. An interrupted result does not itself block other queued work after safe retirement. Apply the same uncertainty rule to timeouts or model failures after intent.
4. **Proposal:** Resume a stopped or interrupted attempt only after author confirmation that the same input will be sent in a fresh context, that prior context is lost, and, if indicated, that the prior request may have reached the service. Keep the prior outcome; append a distinct linked attempt at the FIFO tail, subject to ordinary capacity and author binding but not claim. Allow one successor per source attempt; duplicate confirmation returns the committed successor. Retire any warm context for that session before the fresh send. Resume does not clear an execution block or revive legacy rows.
5. **Proposal:** Show queued, running, stopping, stopped, interrupted, blocked and terminal outcomes with coarse reasons, and show queue/active status on the list. Poll independently of controls with one in-flight read, five seconds per request, at most once per second for up to 65 seconds per viewing cycle; offer manual refresh. On an unconfirmed submit, show saved status and allow explicit resend of the same ID/input while held in page memory. Reload reads committed state; no POST retry or model open on read.

### 4. Upgrade the released workspace

1. Stop the v0.4 app/CLI and back up its private PostgreSQL database. Explicitly select the database; take the same exclusive writer lock and validate the released schema, version, state and cutover marker. Add versioned queue/attempt state transactionally; preserve session IDs, claims, order, text, statuses, authors and imported attribution. Do not invent request IDs or runnable entries for existing history. **Proposal:** If a v0.4 pending row exists, preserve it and record an interrupted/unknown historical disposition for display, never enqueue it or offer Resume.
2. **Proposal:** Commit the additive schema and upgrade marker together. After lost acknowledgment, reacquire ownership and validate the marker and schema; a verified repeat is a no-op, while partial, conflicting or unknown state is refused. Startup refuses an old or invalid schema; initialize a pristine DB only explicitly. No old writer on migrated storage; rollback is explicit backup restore, losing subsequent v0.5 changes. For earlier sources use the [released v0.4 cutover](../versions/design-v0.4.md#4-cut-over-the-v03-singleton) first.

## Architecture invariants

- **A-01 — No model tools or writes.** Independently read back the qualified Ubuntu catalog, active/configured MCP, permission posture and non-repo context; exercise the denial callback directly. Check missing or wrong provider and local write confinement separately from reply evidence. No repository or GitHub writes.
- **A-02 — Durable FIFO, original author and fenced execution.** With distinct controlled Alice/Bob clients, verify stable order, both bounds, key collisions and duplicates, claim/admission races, original-author control and provider resolution, stale callbacks and Stop/settle races, retirement failure and fresh Resume at the tail. Verify context isolation and no provider open on reads, rejected submissions or as a substitute for a missing binding.
- **A-03 — Browser and membership boundary.** Reject unexpected or duplicate Host/Origin, missing POST Origin and forwarded authority. Block framing and caching; render text inertly. Verify independent login/logout, shared link and list/create/title, and unauthenticated/nonmember denial, including direct requests for a known session ID. No browser diagnostics or credential leakage.
- **A-04 — Separate live and controlled evidence.** Keep Windows regressions. On Ubuntu with actual PostgreSQL, use two disposable Edge profiles, direct LAN HTTPS and only the test certificate's SPKI pin. Show Alice's live contextual reply path, Bob's shared read/claim and no-binding refusal, and reauthentication after app/database restart with committed history and no replay. Exercise browser queue and controls and force timing races with a controlled fake, not by assuming a live response window. Synthetic prompts; no repo or GitHub writes.
- **A-05 — Private, atomic PostgreSQL state.** **Proposal:** Keep short serialized transactions on the advisory-lock-owning connection, no model calls inside them. On actual PostgreSQL verify migration preservation/refusal/retry, writer contention/loss, lost commit acknowledgments, and app/container restarts with queued, stopped and uncertain sends. Verify private bind, ownership, memory cap and cleanup.

## Open questions and risks

- Queue limits, UUID/normalization rules, retirement budget and conservative Resume behavior are proposals. The brief does not set their exact values or say whether stopped, provably unsent work should preserve a warm context; this design always starts fresh.
- Confirm what the existing Ubuntu supervisor can prove about former CLI children after app death. Until proven, fail closed rather than reclaim on writer loss or elapsed time alone. No guarantee about remote cancellation or service retention.
