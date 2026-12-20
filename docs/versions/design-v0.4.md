# Archon-Lite arena c4 v0.4 design

## Scope and assumptions

Alice signs in to **Sessions** on the contest LAN, creates and titles a session, and has a contextual Copilot chat. Bob signs in separately and can read that same session. He can claim the right to send the next message, but without his own model binding his submission is refused without changing history or touching Alice's model connection. Other sessions have their own histories and contexts. The operator can carry the v0.3 transcript into the workspace without inferring its owner or replaying a prompt.

### Decisions

- **Extend released v0.3 (`91f1b86`).** Keep TypeScript/Node, the vanilla browser and unchanged Windows localhost chat: loopback HTTP, port range 4400–4499 (prefer 4401), in-memory transcript and empty restart. Leave release snapshots and the [v1.0 target](../target/README.md) untouched. The [v0.3 release evidence](../versions/report.md#v03--private-postgresql) demonstrates Windows regression, direct pinned Edge, authenticated contextual chat, private PostgreSQL fault and restart recovery and the earlier disk import. It does not demonstrate shared sessions or this cutover.
- **Two admitted identities, one shared workspace.** An operator-only stand-in for GitHub OAuth admits Alice and Bob. It is not GitHub authentication and makes no claim that either label represents a GitHub account. Each browser sign-in is independent; membership, not a link or the right to post, grants read access. Serve only direct HTTPS at `192.168.1.55:4434` with a contest-local self-signed IP certificate, exact Host/Origin and no forwarding or plaintext fallback.
- **The author owns model execution.** Only Alice is bound to the restricted arena provider. It may use `copilot-dev`'s existing Copilot/`gh` login in place under that user via the explicit provider. Never copy, export, print or persist the token elsewhere. Bob has only browser, membership and session metadata unless separately bound to a distinct provider. Resolve any provider only for the original author, never the current claimant or a default account. Verify selected authentication and restrictions before sending; fail closed if absent or unqualified, with no fallback. Keep the qualified CLI `1.0.129` / SDK `2.0.13-preview.3` pair (protocol 4). Deterministic coverage binds independent synthetic clients for both actors; it does not qualify live authentication.
- **Claims govern future submissions.** A member can claim a session atomically even while an accepted turn is running. It does not transfer authorship, switch providers, cancel or move that turn. Accept at most one active turn per session and enforce a bounded global cap; reject busy rather than queue. Keep full replies, the 60-second turn deadline and no automatic retry. Defer queue, Stop and Resume.
- **Private relational PostgreSQL and explicit cutover.** Preserve v0.3 history in one shared session assigned to an explicitly configured admitted owner. Cut over transactionally with exclusive writer ownership; never infer ownership or silently migrate, merge, fall back or replay. Committed history survives; SDK context does not. Use actual Ubuntu PostgreSQL and direct Edge for hosted acceptance, retaining the prior runtime and confinement boundaries in the [repository map](../../AGENTS.md#environments).

### Assumptions and boundaries

Trust the operator and app account, not the LAN, browser input or model output. Browser admission, workspace membership, model authentication and database access are distinct. Keep private inputs, app/CLI scratch and logs outside the checkout. No tools or MCP, repo or GitHub writes, or browser access to raw model diagnostics. Keep an isolated non-repo runtime and manual deny-all permissions. Do not log prompts, replies or credentials in app/DB diagnostics, browser persistent storage or verification artifacts. The [v0.3 evidence](../versions/report.md#v03--private-postgresql) observed scoped CLI logs and demonstrated write confinement in its supervised run; recheck on this candidate. The arena exception is not a scoped production login. Remote retention remains unknown.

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
| C-01 | chat-ui | `src/web/` | Browser; no source importer | Hosted Sessions list, create/title, link, transcript, claimant and pending or coarse failure state. Read on load, refresh pending for a bounded time and never resend automatically. Distinguish history from live context. |
| C-02 | local-web | `src/server/` | chat-ui (same-origin requests only) | Validates transport, authority, mutation Origin, browser session and input. Hosted operations: login/logout, list/create, read/rename, claim and submit by opaque session ID. Recheck caller after body read and before returning delayed protected data; no credentials or diagnostics in workspace responses. |
| C-03 | conversation | `src/conversation/` | local-web | Member-scoped reads and mutations. Atomically check admission, reserve capacity and record pending with the immutable author before send. Settle only the current accepted turn; retire uncertain context and ignore late outcomes. |
| C-04 | model-adapter | `src/model/` | conversation | Opens a restricted context through the accepted author's explicit binding, sends only the current prompt, returns a complete reply or classified failure, and retires unusable context. No browser secret, app transcript or tool interface goes to the runtime. |
| C-05 | workspace-store | `src/conversation/` | conversation, transcript-import | Private, versioned relational workspace, membership, sessions and ordered turns. Enforces writer ownership and atomic updates. Stores claimant separately from accepted author, never SDK IDs, context or credentials. Coarse failure only. |
| C-06 | transcript-import | `src/conversation/` | Operator only; no runtime importer | Explicit offline cutover validates source and configured owner; commits the preserved history and cutover marker together or refuses without mutating the source. |
| C-07 | identity-gate | `src/server/` | local-web | Private operator provisioning maps independent stand-in secrets to server-owned actor IDs. Issues, validates and revokes opaque browser sessions; does not grant membership or resolve model login. |

### Why these boundaries

The gate authenticates browsers; conversation authorizes workspace operations and owns turn lifetime. The store serializes claims and admissions and keeps durable history. The importer alone interprets the legacy singleton. Only the model adapter handles provider auth and CLI/SDK restrictions. The UI displays shared state, not SDK internals.

## End-to-end flows

### 1. Sign in and share a session

1. The operator provisions separate Alice and Bob stand-in secrets; the hosted app exchanges each via exact-origin POST for an opaque host-only Secure, HttpOnly, SameSite=Strict cookie. No GitHub request, secret in a URL or shared web login. **Proposal:** Use random 256-bit cookie values, in-memory sessions with an eight-hour lifetime and a 16-session cap; refuse excess sign-ins rather than evict another browser. Sign-out revokes only the presented session; restart revokes all.
2. A member lists, creates and titles sessions. Opening a copied link in another authenticated member's browser shows that session, not another session and not any model credentials. Unauthenticated requests cannot read or change state. Authenticated nonmembers cannot list, resolve or mutate sessions; opaque IDs are not permissions.
3. **Proposal:** Give each new session a random URL-safe ID and default title `Untitled` if none was supplied; allow any member to rename it to nonblank plain text of up to 120 characters. The creator starts as claimant. Seed one configured workspace with Alice and Bob as members; no browser provisioning or membership editor. Keep the 64 KiB request body limit.

### 2. Submit, claim and follow up

1. A member with the current claim submits. Check membership, claim, idle state, capacity and an explicit author binding before accepting. Missing binding, wrong claimant and busy are coarse refusals, with no transcript mutation or model open/send. Serialize the check and pending commit with claims. No send until admission is confirmed. **Proposal:** Set the global active cap to one and hold the slot through settlement; no wait list.
2. Bob can claim while Alice's turn is pending. Alice's turn still settles as Alice's, visible to both after commit. If Bob submits when idle, his lack of a binding is reported safely; nothing touches Alice's provider or context. Alice may claim again before sending. Logout or reload does not cancel accepted work; a reloaded browser reads pending/settled state without resending.
3. **Proposal:** Keep at most one warm context per session, bound to the author who opened it, with a four-context global least-recently-used cap. Reuse only for the same author in that session. On an accepted author change, eviction or uncertain outcome, retire before reuse or replacement and mark retained history as history-only. Claim alone or rejected submission does not change context. Never feed an earlier author's transcript to a new context.

### 3. Failure and recovery

1. On timeout or uncertain model outcome, record a coarse failure, retire context and ignore late results. Never retry, switch provider or send old text. The next explicit submission may open a fresh restricted context only when cleanup is safe.
2. Publish only committed replies. Writer loss or an uncertain storage commit blocks new work and retires contexts, including idle ones. **Proposal:** Return a coarse storage-unavailable response rather than serving cached workspace data while blocked; restore the intended database and restart explicitly. Do not silently reconnect as writer or retry a possibly committed mutation.
3. Acquire exclusive ownership and validate state before serving after restart. Keep saved pending prompts visible, mark them interrupted with unknown outcome and commit recovery before readiness. Show history without implying live context. Neither startup nor reload opens the model or replays prompts.

### 4. Cut over the v0.3 singleton

1. Stop the v0.3 writer; back up the private database. Explicitly select the source database and admitted destination owner. Validate legacy schema, version, snapshot and configured owner before writing. Keep message text and order, failures and any pending prompt. Import as legacy history assigned to that owner, not as independently verified per-message identity.
2. **Proposal:** Use the same database and advisory writer key as v0.3. In one transaction initialize the relational schema and create one shared session with the configured owner as initial claimant, and a marker binding the source state to that owner and destination. Leave the singleton untouched. Use the committed marker to resolve lost acknowledgment after reacquiring ownership; identical retries are no-ops even after new turns, and conflicting sources, owners or initialized destinations are refused. Never serve an unmigrated legacy database as empty. A genuinely pristine DB may start fresh.
3. Normal startup interrupts imported pending work before serving. Never run the old writer against the live cutover database; any rollback is an explicit restore to the preserved pre-cutover point, without later v0.4 turns. No reverse migration. A v0.2 disk source must first use the [released v0.3 import](../versions/design-v0.3.md#5-one-time-import-and-rollback); the new cutover does not read disk transcripts.

## Architecture invariants

- **A-01 — No model tools or writes.** Independently read back the qualified Ubuntu catalog, active/configured MCP, permission posture and non-repo context; exercise the denial callback directly. Check missing or wrong provider and local write confinement separately from reply evidence. No repository or GitHub writes.
- **A-02 — Claims cannot reassign accepted work.** Deterministic Alice/Bob fixtures must prove independent clients and session transcripts/contexts, same-author follow-up, safe author changes, claim/admission races, busy refusal at both bounds, and settlement by the accepted author after a later claim. Test reload, timeout, late results and no replay. Prove unbound Bob makes no provider call and writes no turn.
- **A-03 — Browser and membership boundary.** Reject unexpected or duplicate Host/Origin, missing POST Origin and forwarded authority. Block framing and caching; render text inertly. Verify independent login/logout, shared link and list/create/title, and unauthenticated/nonmember denial, including direct requests for a known session ID. No browser diagnostics or credential leakage.
- **A-04 — Separate real and synthetic evidence.** Keep Windows local and offline regressions. On actual Ubuntu and PostgreSQL, use two isolated disposable Edge profiles, direct LAN HTTPS and only the test certificate's SPKI pin. Alice gets a complete live reply and a contextual follow-up without repeating the context marker. Bob reads that same session, claims and gets a safe no-binding refusal. Restart PostgreSQL and the app; verify old browser sessions fail, then reauthenticate and see committed history with no replay. Fakes do not qualify the live path, and the stand-in does not qualify production GitHub identity or production credentials.
- **A-05 — Private, atomic PostgreSQL state.** **Proposal:** Use a session advisory lock on the committing connection, with short serialized transactions and no model calls inside them. On actual PostgreSQL test writer contention, unavailable DB, failure at admission/settlement and lost acknowledgment; app/container restarts on the same volume with settled and pending state; and cutover preservation, explicit owner validation, abort, retry and conflict refusal. Verify private bind, ownership, memory cap and owned-resource cleanup.

## Open questions and risks

- No conflicting product decisions identified. Requalify the exact candidate on Ubuntu, PostgreSQL and Edge; report blockers rather than substitute wider access, a fake or disk.
- The stand-in and arena login leave production GitHub identity, individually scoped production credentials and service retention unproven. CLI logs must stay confined and never become browser artifacts.
