# Archon-Lite arena c4 v0.8 design

## Scope and assumptions

Alice and Bob sign into the same hosted workspace from separate browsers using a clearly labelled local sign-in fixture. Each returns to the arena as their existing member identity; neither can choose who they become. An abandoned or rejected return gives no new access: start again. Their shared Sessions, notes, artifacts and original authorship survive a restart; their sign-ins do not.

### Decisions

- **Extend released v0.7 (`f633937`), which built on v0.6 (`fe899a7`).** Keep the [released decisions](../versions/design-v0.7.md#decisions) except for the explicit hosted mode split below. [v0.7 evidence](../versions/report.md#v07--immutable-session-text-artifacts) demonstrates artifact persistence, restart and separate live chat on matching inputs, not the new sign-in lifecycle. Leave snapshots and targets untouched; Windows localhost chat is unchanged.
- **Artifacts are explicit member-authored text, not files or model output.** Borrow session-local browsing from the [target UI](../target/ui-v1.0.md#files), not its file tree, SDK files or active rendering. No file upload/download; no host, repository or model files, credentials or binaries; no path or URL fetching, clickable external links, model context, tools, access or automation. No edit or delete.
- **Hosted modes are exclusive and explicitly selected at startup.** Provider fixture mode exercises a GitHub OAuth-shaped redirect and server exchange, not GitHub authentication. No live OAuth app, provider website or provider credentials. The previous arena mode alone retains the v0.7 browser fixture password path and original Alice live provider exception. Neither mode exposes the other's sign-in routes or acts as fallback; no live model binding in provider fixture mode. **Proposal:** refuse absent, unknown or conflicting mode configuration rather than select a default.
- **Two admitted identities, one shared workspace.** Map only immutable fixture subjects on an explicit Alice/Bob roster to existing actor IDs. A display name, claim or browser input never selects identity or model binding. Membership remains a separate check. Keep direct HTTPS at `192.168.1.55:4434`, exact authority and applicable Origin checks, no forwarding or plaintext fallback.
- **The original author owns model execution.** Keep the [released author-binding and arena exception](../versions/design-v0.7.md#decisions) only as applicable to the selected mode. Never copy or export the arena login; never use it for Bob or as a fallback. Synthetic model bindings, if used in controlled tests, are independent and keyed by stored author, not provider subject or label.
- **Claims govern only new submissions.** Keep one global active slot. Queue accepted prose turns durably in per-session FIFO order, choose across sessions deterministically, and safely refuse overflow. A later claim cannot transfer authorship, reorder or cancel work. Acknowledge only after commit. Keep full replies, the 60-second execution deadline and no automatic POST retry.
- **Run control belongs to the original author.** Stop queued or running work, fence stale results and abort local/CLI work. Release capacity only after bounded, confirmed retirement; otherwise block. A send with an unknown outcome is not replayed. Resume requires confirmation of a separate fresh attempt using the same stored input, with visible context loss.
- **Actual PostgreSQL only.** Reuse released v0.7 membership, actor IDs and stored authors without new identity rows or schema changes. Keep schema validation, exclusive writer and queue/recovery fences. No SQLite, fallback, implicit upgrade or durable SDK context. Keep LAN, auth and confinement boundaries in the [repository map](../../AGENTS.md#environments).
- **No erasure or retention guarantee.** Preserve full attributed note revisions and secret-shaped refusal. Apply that precaution to artifacts, not as a guarantee.

### Assumptions and boundaries

Trust the operator, app account and isolated test harness, not LAN traffic, browser input or model output. Browser admission, membership, model authentication and database access are distinct. No credential issuance, membership edits, provider grant changes or revocation while active, live OAuth, model tools or GitHub writes. Keep the released confinement and diagnostic boundaries; never record callback parameters or cookie values. The arena login is not a scoped production credential.

## Component dependency diagram

```mermaid
flowchart TD
  chat-ui --> local-web
  local-web --> identity-gate
  identity-gate --> provider-fixture
  local-web --> conversation
  local-web --> workspace-store
  conversation --> model-adapter
  conversation --> workspace-store
  transcript-import --> workspace-store
```

## Components and contracts

The browser edge is same-origin HTTP over the configured transport. The fixture edge is an injected runtime dependency, not a product source import from `tests/`. Windows retains `GET /api/conversation` and `POST /api/turn` with its existing snapshot and error contract.

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | chat-ui | `src/web/` | Browser; no source importer | Sessions list, create/title, link, transcript, claimant and run status. Author-only Stop and confirmed Resume controls. Bounded reads; no automatic POST retry. Distinguish saved history from live context. Show notes and session artifacts as DOM text only. |
| C-02 | local-web | `src/server/` | chat-ui (same-origin requests only) | Mode-specific sign-in and existing workspace operations. Validate transport, authority, applicable Origin, browser session and input. Check membership before fixture session issuance and on protected operations; recheck caller after body read and before delayed protected responses. Return coarse errors without echoing rejected input. |
| C-03 | conversation | `src/conversation/` | local-web | Authorizes queue admission and run control, dispatches independently of reads, fences current attempts and owns abort and retirement. |
| C-04 | model-adapter | `src/model/` | conversation | Opens a restricted context for the original author's explicit binding; sends only the current input, returns a complete reply or coarse failure, and confirms or fails local/CLI retirement. No transcript, browser secret or tool interface crosses this boundary. |
| C-05 | workspace-store | `src/conversation/` | conversation, transcript-import, local-web (membership, notes and artifacts) | Private versioned PostgreSQL: membership, claims, transcript, queue order, idempotency, run/attempt state and execution fences. Atomic conditional writes, exclusive writer, no SDK IDs, context or credentials. Notes retain member reads and author-only updates; artifacts retain session-scoped member reads and immutable keyed inserts. |
| C-06 | transcript-import | `src/conversation/` | Operator only; no runtime importer | Released offline migration only; v0.8 adds none. |
| C-07 | identity-gate | `src/server/` | local-web | Starts, consumes and expires browser-bound challenges; exchanges codes and maps allowlisted subjects to existing actor IDs. Issues, rotates, validates and revokes opaque browser sessions. Previous mode instead validates the released fixture secrets. No membership grant or model login. |
| C-08 | provider-fixture | `tests/` (proposal) | identity-gate (injected fixture interface); isolated test harness (setup only) | Fixed callback, synthetic authorization result and bounded server-side code exchange returning only an immutable fixture subject or failure. No network endpoint selection, browser tokens or registration controls on product routes. |

### Why these boundaries

The gate owns browser identity; the stand-in owns synthetic code issuance and exchange. Neither controls model access. Conversation owns run lifetime, the store owns durable changes, and only the adapter handles model authentication and CLI/SDK restrictions. The UI displays committed state, not SDK internals.

## End-to-end flows

### 1. Sign in and share a session

1. **Proposal:** Use an in-process stand-in installed by a controlled launcher. The harness scripts the next synthetic authorization outside HTTP; the browser sees “GitHub sign-in fixture — no GitHub connection.” Exact-origin POST starts sign-in with no identity, endpoint or return URL input. Redirect only to `https://192.168.1.55:4434/auth/fixture/callback`. This models a provider round trip without a provider page, real credentials or external traffic.
2. **Proposal:** Issue independent 256-bit opaque state and host-only Secure, HttpOnly, SameSite=Lax correlation cookies, separate from the authenticated cookie. Allow one current challenge per correlation, five minutes and at most 16 outstanding or exchanging challenges combined; refuse excess without eviction. Only the fixed top-level GET callback may use correlation to consume state. Reject duplicate, unexpected or oversized fields. Unmatched browsers get no access and cannot consume the rightful browser's challenge. Consume a matched challenge before exchange; replace it on a new start. Purge expiry and fence stale completions.
3. **Proposal:** Exchange the one-use code server-side, bound to that authorization and exact callback, with a two-second deadline, no retries, and no late session issuance. Bound fixture codes by the same challenge lifetime and capacity. Accept only a mapped subject with existing membership. Abort, mismatch, timeout, expiry, replay, unknown subject or capacity failure yields a generic sign-in failure with no new session. Use no-store and no-referrer; redirect to a clean same-origin page, never echo code or state. The browser receives no access or refresh token.
4. **Proposal:** On success replace any presented session with a fresh host-only Secure, HttpOnly, SameSite=Strict opaque session and clear correlation. Keep the eight-hour lifetime and 16-session cap. Exact-origin logout revokes the presented session, clears both cookies and cancels its pending or exchanging sign-in; late completion cannot restore it. A clean app restart invalidates all pending challenges, fixture codes and browser sessions. Durable workspace state is unchanged.
5. Previous mode keeps [released password sign-in](../versions/design-v0.7.md#1-sign-in-and-share-a-session). In either mode, members share and address Sessions under the same released rules. A copied link grants no access by itself.

### 2. Submit, claim and dispatch

Preserve [released submission, claim and dispatch](../versions/design-v0.6.md#2-submit-claim-and-dispatch): author-bound execution, keyed admission, durable FIFO, and a committed send-intent fence.

### 3. Stop, recover and resume

Preserve [released Stop, recovery and Resume](../versions/design-v0.7.md#3-stop-recover-and-resume), including retirement fences and no replay of unknown sends.

### 4. Upgrade the released workspace (v0.4 to v0.5)

Preserve the [released v0.4-to-v0.5 upgrade](../versions/design-v0.6.md#4-upgrade-the-released-workspace-v04-to-v05) as historical.

### 5. Share a workspace note in Sessions

Preserve the [released notes flow](../versions/design-v0.6.md#5-share-a-workspace-note-in-sessions): member reads, server attribution, author-only revision-checked edits, full history, keyed create/reconciliation, bounded literal search and generic secret refusal on input and projection. Its v0.5 upgrade is historical.

### 6. Share a session artifact

Preserve the [released artifact flow](../versions/design-v0.7.md#6-share-a-session-artifact): session-scoped immutable text, original attribution, bounded reads, literal preview and explicit save reconciliation.

### 7. Upgrade released v0.6 to v0.7

The [released v0.6-to-v0.7 upgrade](../versions/design-v0.7.md#7-upgrade-released-v06-to-v07) is historical. v0.8 starts directly on the released v0.7 schema.

## Architecture invariants

- **A-01 — No model tools or writes.** Independently read back the qualified Ubuntu catalog, active/configured MCP, permission posture and non-repo context; exercise the denial callback directly. Check missing or wrong provider and local write confinement separately from reply evidence. No repository or GitHub writes.
- **A-02 — Durable FIFO, original author and fenced execution.** With distinct controlled Alice/Bob clients, verify stable order, both bounds, key collisions and duplicates, claim/admission races, original-author control and provider resolution, stale callbacks and Stop/settle races, retirement failure and fresh Resume at the tail. Verify context isolation and no provider open on reads, rejected submissions or as a substitute for a missing binding.
- **A-03 — Browser and membership boundary.** Reject unexpected or duplicate Host/Origin, missing POST Origin and forwarded authority. Block framing and caching; render text inertly. Verify independent login/logout, shared link and list/create/title, and unauthenticated/nonmember denial, including direct requests for a known session ID. No browser diagnostics or credential leakage.
- **A-04 — Separate live and controlled evidence.** Keep Windows regressions. On Ubuntu with actual PostgreSQL, use two disposable Edge profiles, direct LAN HTTPS and only the test certificate's SPKI pin. Show Alice's live contextual reply path, Bob's shared read/claim and no-binding refusal, and reauthentication after app/database restart with committed history and no replay. Exercise browser queue and controls and force timing races with a controlled fake, not by assuming a live response window. Synthetic prompts; no repo or GitHub writes.
- **A-05 — Private, atomic PostgreSQL state.** **Proposal:** Keep short serialized transactions on the advisory-lock-owning connection, no model calls inside them. On actual PostgreSQL verify migration preservation/refusal/retry, writer contention/loss, lost commit acknowledgments, and app/container restarts with queued, stopped and uncertain sends. Verify private bind, ownership, memory cap and cleanup.
- **A-06 — Notes stay in Sessions.** On actual Ubuntu Node/PostgreSQL, use two controlled Edge profiles for create/update/filter/read/full attributed history across restart. Verify lost create acknowledgment, duplicate/conflicting keys, stale edits, caps, direct Bob update denial, stale sessions, literal search, inert text and generic synthetic secret refusal. Rerun live v0.5 on the same candidate.
- **A-07 — Artifact scope and persistence.** In controlled Alice/Bob Edge, verify member create/read, stable attribution after claim, wrong-session IDs/cursors, unauthenticated/nonmember and revoked-session denial, caps, lost acknowledgment reconciliation, and literal markup/URL/path previews without fetches or model calls. Check generic refusal with synthetic secret shapes. Verify migration preservation and app/database restart persistence with reauthentication and no replay. Separately rerun real prior live behavior on the matching candidate digest.
- **A-08 — Fixture-only lifecycle.** In two fresh pinned Edge profiles with actual PostgreSQL, prove independent Alice/Bob admission, shared reads with original attribution, rotation and logout; aborted, expired, replayed and cross-browser callbacks grant no access. Verify logout during exchange, timeout, unknown subject, caps and app restart with pending callbacks and active sessions, including preserved workspace after app/database restart and fresh sign-in. Check fixed destinations, no external provider calls, no browser provider tokens, and inactive-mode route denial. Run the released live v0.7 regression separately in previous mode on the same candidate digest; fixture evidence proves no GitHub or live Copilot integration.

## Open questions and risks

- Earlier queue proposals are historical; retain the [released v0.5 decisions](../versions/decisions.md#v05). The [release evidence](../versions/report.md#v05--durable-queue-and-author-controls) demonstrates fail-closed retirement recovery, not automatic proof after app death. No guarantee about remote cancellation or service retention.
- Note and artifact secret matching recognizes shapes, not all secrets; it cannot prove absence or erase persisted copies. v0.8 acceptance is unproven. The same-origin stand-in does not establish real cross-site provider behavior or production readiness.
