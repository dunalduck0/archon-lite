# Archon-Lite arena c4 design

## Scope and assumptions

Alice records a pending OAuth Session request, then Bob claims the Session. In v0.20 Alice can still **Stop** or **Resume** her undispatched request; Bob can see its status but cannot control it. If the Stop response disappears, Alice checks the saved status rather than sending Stop again.

### Decisions

- **v0.20 starts from `ed2d519535a9b26f83b7a35f1628bed8f21a2c55`, as supplied by the proxy.** The [v0.19 record](../exec-plans/active/pending-requests.md#progress-log) demonstrates controlled migration, submission and author reconciliation after handoff, not Stop/Resume or live acceptance. Add only flow 20, toward the immutable [v1.0 target](../target/README.md), without dispatch or provider cancellation.
- **Preserve prior behavior and proof boundaries.** The [v0.14 release at `572d146`](../versions/report.md#v014--live-per-author-copilot-access) demonstrates two real authors, exact credential source, fixed replies and local retirement, not queued validation. The [v0.15 checkpoint `51bd0f6`](../exec-plans/active/oauth-validation.md#progress-log), [metadata](../exec-plans/active/repository-metadata.md#progress-log), [search](../exec-plans/active/session-search.md#progress-log) and [Claim](../exec-plans/active/session-claim.md#progress-log) records demonstrate their controlled behavior only. Keep the [v0.15 live gate](../exec-plans/active/oauth-validation.md#t-24--separate-limited-live-release-gate) deferred and unaccepted.
- **Keep fixed bindings.** Alice `51274745`: `dunalduck0/archon-lite-arena` (`1504639944`); Bob `371530974`: `dunalduck2/archon-lite-arena-bob` (`1504658988`). Lookup confirmed identifiers only. [v0.15](../versions/decisions.md#v015) uses attribution only: no repository I/O, tools, writes, scopes, permission claims, credential fallback, authority bypass, free text, raw replies or persisted entitlement. Keep SDK `2.0.13-preview.3`, CLI `1.0.129`, protocol `4`, one shared slot and separate legacy dispatch/schema.
- **Keep browser continuity and consent rules.** The v0.14 profiles logged out. Preserve valid grants and existing same-browser recovery for 24-hour continuity, bounded by provider/recovery expiry, not a longer eight-hour app session or restored logged-out authority. No new consent now. Future device flow needs a real GitHub HTTP 401 or a named target scenario requiring fresh sign-in, with advance coordinator warning before a private device dialog. The [proxy decisions](../versions/decisions.md#v014) record policy, not new continuity proof.
- **Design save only.** Preserve legacy modes, localhost, CI, targets, released snapshots and the [no-PR workflow](../pr-workflow.md). No planning, implementation, Git, PR, outreach or live checks. Earlier [release evidence](../versions/report.md) establishes released behavior only.

### Assumptions and boundaries

Keep the [released trust boundaries](../versions/design-v0.13.md#assumptions-and-boundaries) and [runtime safeguards](../versions/decisions.md#v014). Trust fixed GitHub HTTPS for account proof and the private provision for roster and membership. Browser input, names, ambient credentials and retained grants alone do not authorize a browser. Account proof does not establish Copilot access, repository permissions or runtime credential source.

## Component dependency diagram

```mermaid
flowchart TD
  chat-ui --> local-web
  local-web --> identity-gate
  identity-gate --> provider-fixture
  local-web --> conversation
  local-web --> workspace-store
  local-web --> delivery-fixture
  local-web --> oauth-admission
  local-web --> oauth-validation-queue
  oauth-admission --> oauth-grant-store
  oauth-admission --> copilot-access
  oauth-admission --> oauth-repository-metadata
  oauth-admission --> oauth-pending-requests
  oauth-pending-requests --> oauth-grant-store
  oauth-validation-queue --> oauth-grant-store
  oauth-validation-queue --> copilot-access
  conversation --> model-adapter
  conversation --> workspace-store
  transcript-import --> workspace-store
  node-validation
  worktree-validation
```

## Components and contracts

The browser edge remains same-origin. Fixtures remain injected, never imported from `tests/` by product code. The [v0.14 contracts](../versions/design-v0.14.md#components-and-contracts) are the released baseline.

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | chat-ui | `src/web/` | Browser; no source importer | Keeps separate flows 14–19; shows flow 20 status and author-only controls on authorized OAuth detail. |
| C-02 | local-web | `src/server/` | chat-ui (same origin) | Keeps OAuth gates; checks current authority and membership for protected actions and reads. Serves flows 14–20, with private, non-cacheable results in flows 16–20. |
| C-03 | conversation | `src/conversation/` | local-web | Released queue, dispatch and run control; unchanged. |
| C-04 | model-adapter | `src/model/` | conversation | Released restricted author-bound execution and retirement; unchanged. |
| C-05 | workspace-store | `src/conversation/` | conversation, transcript-import, local-web | Released PostgreSQL contracts. Delivery only looks up Session/member; no fixture persistence. Search uses the bounded private snapshot. |
| C-06 | transcript-import | `src/conversation/` | Operator only | Released offline migration; unchanged. |
| C-07 | identity-gate | `src/server/` | local-web | Released admission, actor mapping and browser session lifecycle; unchanged. |
| C-08 | provider-fixture | `tests/` (released proposal) | identity-gate by injection; isolated test harness (setup) | Released local synthetic sign-in stand-in; unchanged. |
| C-09 | delivery-fixture | `tests/`; interface in `src/server/` | local-web by injection; isolated test harness | Released synthetic Session evidence and receipt inputs; unchanged. |
| C-10 | node-validation | `tests/` | Operator only; no source importers | Released fixed workload, isolation and exact cleanup checks; unchanged. |
| C-11 | worktree-validation | `tests/` | Operator only; no product importers | Released fixed worktree target, replacement and teardown; unchanged. |
| C-12 | oauth-admission | `src/server/` | local-web | Device authorization, app sessions, recovery and browser-bound one-shot. Selects exact grant and binding for metadata; uses existing local authority for flows 17–20. Never exposes credentials. |
| C-13 | oauth-grant-store | `src/conversation/` | oauth-admission, oauth-validation-queue, oauth-pending-requests | Encrypted grants and hashed recovery records. Execution requires the exact recorded generation. Search checks generation/expiry read-only. Claim and request mutations share one writer. |
| C-14 | copilot-access | `src/model/` | oauth-admission, oauth-validation-queue | Isolated client; exact account/source proof before fixed send. Redacted failure or completion with confirmed local retirement; shared serial slot. |
| C-15 | oauth-validation-queue | **Proposal:** `src/server/`, OAuth-only persistence | local-web | Durable server-bound admission, redacted status and author reconciliation; dispatch only eligible work, block unsafe uncertainty. |
| C-16 | oauth-repository-metadata | `src/server/` | oauth-admission | One bounded authenticated metadata GET with verified token and fixed binding; flow 16 outcome only. |
| C-17 | oauth-pending-requests | `src/server/`, OAuth-only persistence | oauth-admission | Durable submission and author-only conditional controls, bounded member status and protected author readback. No dispatch. |

### Why these boundaries

Browser admission, metadata and pending controls stay separate from execution. The validation queue records bindings, not credentials; shared status excludes replies and private reconciliation data. OAuth execution never inherits legacy credentials, tools or writes.

## End-to-end flows

### 1. Sign in and share a session

Keep the [released sign-in, isolation and restart flow](../versions/design-v0.9.md#1-sign-in-and-share-a-session).

### 2. Submit, claim and dispatch

Keep the [released author-bound queue flow](../versions/design-v0.9.md#2-submit-claim-and-dispatch).

### 3. Stop, recover and resume

Keep the [released run control and recovery flow](../versions/design-v0.9.md#3-stop-recover-and-resume).

### 4. Upgrade the released workspace (v0.4 to v0.5)

Keep the [historical upgrade](../versions/design-v0.9.md#4-upgrade-the-released-workspace-v04-to-v05).

### 5. Share a workspace note in Sessions

Keep the [released notes flow](../versions/design-v0.9.md#5-share-a-workspace-note-in-sessions).

### 6. Share a session artifact

Keep the [released artifacts flow](../versions/design-v0.9.md#6-share-a-session-artifact).

### 7. Upgrade released v0.6 to v0.7

[Historical upgrade](../versions/design-v0.9.md#7-upgrade-released-v06-to-v07); v0.10 uses the existing schema.

### 8. Read synthetic delivery status

Keep the [released status and receipt projection](../versions/design-v0.10.md#8-read-synthetic-delivery-status).

### 9. Confirm simulated delivery and reconcile

[Released simulation](../versions/design-v0.12.md#9-confirm-simulated-delivery-and-reconcile).

### 10. Validate fixed Node work in a rootless container

[Released fixed validation](../versions/design-v0.12.md#10-validate-fixed-node-work-in-a-rootless-container).

### 11. Prepare and test a real worktree

[Released worktree flow](../versions/design-v0.12.md#11-prepare-and-test-a-real-worktree). Flow 10's regression does not authorize `copilot-dev` chat in Round 2.

### 12. Sign in with GitHub and read the shared Session

[Released admission and reads](../versions/design-v0.14.md#12-sign-in-with-github-and-read-the-shared-session). Retain **Copy code** per the [controlled checkpoint](../exec-plans/active/oauth-validation.md#progress-log), not live recovery proof.

### 13. Recover or sign out of this browser

[Released recovery and sign-out](../versions/design-v0.14.md#13-recover-or-sign-out-of-this-browser). Apply Decisions on continuity after app-session expiry and consent; no recovery after logout or recovery expiry.

### 14. Test Copilot access for this author

[Released one-shot](../versions/design-v0.14.md#14-test-copilot-access-for-this-author), including browser loss and redaction. Share flow 15's serial slot; apply current consent rules.

### 15. Queue fixed Copilot validation and check its status

Keep the [full v0.15 contract](fixed-oauth-validation.md#15-queue-fixed-copilot-validation-and-check-its-status).

### 16. Check repository metadata

1. On explicit **Check repository metadata**, verify current browser, roster, membership and exact grant generation. Use that grant for fresh numeric account proof at `GET https://api.github.com/user`; no repository call without proof and current authority.
2. With the same token and server-selected binding only, make one bounded authenticated `GET https://api.github.com/repos/{owner}/{name}`; no redirect or retry. Match numeric ID and owner/name.
3. Return **Matching metadata visible**; **Matching metadata visible; GitHub reports pull permission** only for boolean `permissions.pull=true`; **Not verified** for not found or mismatch; **Unavailable** for transport loss, throttling, malformed metadata or other provider failure. Ignore write flags; reported pull proves neither content access nor write permission.
4. Recheck all authority before disclosure; withhold if unconfirmed. Requester only, no raw response, persistence, SDK, queue effects, new scopes, consent, fallback, content or mutation. See [flow 16 bounds and controlled evidence](../exec-plans/active/repository-metadata.md#milestones).

### 17. Search retained Sessions

1. Explicit nonempty search text in a bounded same-origin body, not URL. Before reading and disclosure, check exact browser/session, account, roster, membership, recent proof and active grant read-only. Deny stale, expired, changed or unprovable authority; no refresh or grant disable.
2. Use the [private repeatable-read snapshot](../../src/conversation/workspace-store.ts) of visible titles, prompts and replies. Over 32 Sessions or 512 turns total: deny without partial results. Withhold fields over 8 KiB or failing whole-field [secret refusal](../../src/conversation/note-store.ts), including all derived signals. Match literal, case-sensitive substrings.
3. Requester only: at most 20 results with plain-text excerpts up to 160 characters and protected visible Session links, ordered by Session ID, title before turns, turn position, prompt before reply. Invalid input or read failure discloses nothing.

### 18. Claim an OAuth Session

1. A bodyless same-origin authenticated POST claims only the addressed Session for the server-derived actor. Reuse recent local proof; recheck current browser/session, roster, membership and exact recorded grant generation and recovery at every lock boundary, before commit and before disclosure. Deny stale or unprovable authority.
2. With the existing schema and writer, change only claimant. Last committed explicit claim wins; same holder is a no-op. Never change the original accepted author or add repository, queue or model capability.
3. Use protected read-only holder readback on uncertain commit; never resubmit automatically. Readback shows current state, not proof of which request committed. Neither path contacts a provider.

### 19. Record a pending OAuth Session request

1. Only the current holder explicitly submits on the addressed Session, same-origin. Require the [note UUID format and secret filter](../../src/conversation/note-store.ts) and 1–512 UTF-8 bytes of valid text. Reject invalid or refused inputs without echo.
2. Serialize with Claim and reuse its exact current authority checks, including at lock boundaries, precommit and disclosure. Check holder under lock; derive author and fixed repository server-side. Store exact content as pending with a per-author unique request ID. Acknowledge only confirmed commit.
3. Current members see a bounded read-only list without peer request IDs. The authorized original author reconciles by Session, ID and exact content even after handoff or a state change. Conflict, absence or uncertainty never permits replay or overwrite.
4. No dispatch, execution, model calls or external effects. Leave earlier modes and records unchanged.

### 20. Stop or Resume an undispatched OAuth request

1. On OAuth Session detail, members see **Pending — not dispatched** or **Stopped — not dispatched** in the existing order. Only the currently authorized original author gets the row's control data and **Stop** on pending or **Resume** on stopped; peers (including a new holder) see status but no request ID or version. Keep holder-only recording separate. No control for dispatched work or promise of provider cancellation.
2. Use separate explicit same-origin actions. Derive the numeric author from current local verified authority, not a browser or holder ID. An already authorized different browser for the same account can read and act using its own current app session and recovery binding. Reuse flow 18's authority fences; no provider refresh, sign-in or transfer of authority.
3. Conditionally update the addressed author's row only when both expected state and version match. Stop changes pending to stopped; Resume changes stopped to pending. Advance version on each committed transition. Stale, duplicate, wrong-state and unauthorized controls never mutate, even after state cycles. Acknowledge only confirmed commits. Retain row identity, author, repository, exact content and request order; Resume never enqueues.
4. On conflict or lost response, disable controls based on the old version and offer **Check request status**. Protected, read-only author lookup by Session and request ID works independently of the shared list and returns current state/version, not which action committed. No replay or inferred success from shared status. After successful readback, any further change requires a fresh explicit action. Clear protected data on authority loss and ignore late responses.
5. Explicit additive OAuth-only migration accepts verified v0.19 storage; preserve existing rows as pending with an initial version, without changing identity, data or order. Refuse missing or incompatible schema without runtime repair.

## Architecture invariants

Keep [A-01–A-09](../versions/design-v0.9.md#architecture-invariants) and [A-10–A-13](../versions/design-v0.12.md#architecture-invariants) for released behavior. Status GETs remain read-only; the only fixture write remains the process-local receipt.

- **A-14 — OAuth authorization stays current.** Protected requests check roster (at most ten verified numeric IDs), membership and unambiguous browser binding. Admission proof is at most five minutes old; flows 17–20 deny stale proof without refresh. Only flows 14–15 send to the model; neither uses tools, repository access, GitHub writes, legacy queue or workspace writes.
- **A-15 — Live OAuth proof is separate.** Preserve the [released v0.13 paired acceptance](../versions/design-v0.13.md#architecture-invariants) for distinct accounts, shared reads, restart recovery and local logout. Controlled negative cases and legacy fixture regressions are separate from live proof.
- **A-16 — Preserve the released one-shot proof.** Keep the [v0.14 account, source, reply and retirement criteria](../versions/design-v0.14.md#architecture-invariants) for the one-shot; do not treat that released evidence as proof of the new queue.
- **A-17 — Prove durable execution and shared status.** On the exact candidate, use controlled proof for both authors: admission and peer reads, fixed binding, acknowledgment loss and content conflict, logout and disconnect after acceptance, grant and membership changes, restart and uncertain sends, and no overlap with the probe. Use applicable actual Ubuntu and Windows environments in [the repository map](../../AGENTS.md#environments); keep released regressions, controlled proof and live evidence distinct.
- **A-18 — Limit initial live proof.** At most one Alice queued prompt. Bob participates in shared read and peer checks only if already authorized; no Bob queued prompt or new consent in this round. Mark every unperformed live check outstanding, including Bob's queued execution. Controlled results do not fill live gaps or establish v1.0 readiness.
- **A-19 — Metadata check stays explicit and private.** Verify that only flow 16 can make the repository GET; ordinary pages, recovery, status and Copilot actions do not. Verify exact binding and account proof, response classification and suppression after authority loss. No metadata result enters persistence, shared status, SDK or queue paths.
- **A-20 — Search stays local and read-only.** No provider, model or GitHub calls, storage writes, search persistence or query/excerpt logging. Controlled proof must cover bounds, refusal before matching, protected links and suppression after authority loss.
- **A-21 — Undispatched controls stay local and author-bound.** Demonstrate migration and restart durability, holder/author separation, same-account browser readback, authority-loss denial and stale-version refusal across a Stop/Resume cycle. Change state/version atomically; never acknowledge an uncertain commit. No provider, repository, model, execution, queue or other side effects.

## Open questions and risks

- No open product decisions. Flow 20 is not demonstrated. Structured Query, Memory, target redaction and tools, v0.16 live observation and the v0.15 live gate remain outstanding. No new consent or credential substitution; unproved retirement blocks dispatch.
- The [released simulation risks](../versions/design-v0.10.md#open-questions-and-risks) still apply: restart loses receipts, and neither the fixture nor separate live chat establishes GitHub integration or production readiness.
