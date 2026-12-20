# Archon-Lite arena c4 design

## Scope and assumptions

In v0.15, Alice or Bob can explicitly queue a fixed, harmless Copilot validation from their shared OAuth Session detail. Once saved, the validation does not depend on the submitting browser staying connected or signed in. Both currently authorized members can see redacted status. If the acknowledgment is lost, the author can check what was saved without sending another prompt. The existing **Test Copilot access** one-shot remains separate.

### Decisions

- **Start from published v0.14 `572d146`.** Its [release evidence](../versions/report.md#v014--live-per-author-copilot-access) demonstrates two real authors, exact credential-source proof, one fixed reply per author and confirmed local retirement, not durable queued OAuth validation. Preserve the one-shot behavior, legacy hosted queue, Windows localhost, existing CI, targets and released snapshots.
- **One new explicit action.** Add a Session-scoped same-origin submission for queued validation and redacted shared status on the existing OAuth detail. Persist before acknowledgment in the OAuth-only private PostgreSQL provision. Reuse durable admission, reconciliation and retirement principles from the [released legacy queue](../versions/design-v0.5.md#architecture-invariants), not its dispatcher or schema. The two OAuth actions share one execution slot.
- **Bind the exact author, grant generation and recorded repository.** Alice `51274745` maps to `dunalduck0/archon-lite-arena` (repository ID `1504639944`); Bob `371530974` maps to `dunalduck2/archon-lite-arena-bob` (repository ID `1504658988`). The supplied unauthenticated lookup confirmed these identifiers; they are fixed attribution metadata, not permission evidence or runtime inputs to Copilot. No repository fetch or lookup at runtime, content, checkout, worktree, tools, GitHub writes, new scopes, permission claim, credential fallback or browser authority bypass. No free text, raw reply or persisted entitlement. Keep SDK `2.0.13-preview.3`, CLI `1.0.129` and protocol `4`.
- **Preserve browser continuity without consent churn.** The v0.14 live profiles logged out; retained grants alone cannot admit a browser. Preserve valid grants and existing browser recovery, and keep authorized browsers usable for 24 hours through valid same-browser recovery when needed, bounded by provider and recovery expiry. This is continuity, not an extension of the eight-hour app session or restoration of logged-out authority. No new consent now. A future device flow requires a real GitHub HTTP 401 or a named target scenario that explicitly needs fresh sign-in, with advance coordinator warning before any private device dialog. The [v0.14 proxy decisions](../versions/decisions.md#v014) record the consent policy, not new continuity proof.
- **Keep the [no-PR workflow](../pr-workflow.md).** No product PRs; one eventual release commit by the contestant under that workflow. This design does not authorize implementation, publication or a v1.0 claim.
- Released [v0.10 simulation](../versions/design-v0.10.md#decisions), [v0.11 fixed Node validation](../versions/design-v0.11.md#decisions) and [v0.12 retained worktree validation](../versions/design-v0.12.md#decisions) stay unchanged. Their release records demonstrate [fixture confirmation](../versions/report.md#v010--explicit-delivery-simulation), [fixed-workload isolation](../versions/report.md#v011--fixed-rootless-node-validation) and [retained worktree isolation](../versions/report.md#v012--retained-worktree-validation), respectively, not OAuth Copilot access.

### Assumptions and boundaries

Keep the [released trust and confinement boundaries](../versions/design-v0.13.md#assumptions-and-boundaries) and [v0.14 runtime safeguards](../versions/decisions.md#v014). OAuth trusts fixed GitHub HTTPS endpoints for account proof and the private provision for current roster and membership. Browser input, display names and ambient credentials are not proof. A retained grant is not browser authority. Account proof is not proof of Copilot access, repository permission or the runtime's credential source.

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
| C-01 | chat-ui | `src/web/` | Browser; no source importer | Retains the one-shot action; adds explicit queued validation, redacted shared status and author reconciliation on the OAuth detail. |
| C-02 | local-web | `src/server/` | chat-ui (same origin) | Retains released gates and one-shot POST. Checks current browser authority and Session membership on every new submission, reconciliation and status read. Derives the binding server-side; rejects unauthorized requests. |
| C-03 | conversation | `src/conversation/` | local-web | Released queue, dispatch and run control; unchanged. |
| C-04 | model-adapter | `src/model/` | conversation | Released restricted author-bound execution and retirement; unchanged. |
| C-05 | workspace-store | `src/conversation/` | conversation, transcript-import, local-web | Released PostgreSQL contracts; delivery uses only existing Session/member lookup. No fixture rows, evidence or receipts in storage. |
| C-06 | transcript-import | `src/conversation/` | Operator only | Released offline migration; unchanged. |
| C-07 | identity-gate | `src/server/` | local-web | Released admission, actor mapping and browser session lifecycle; unchanged. |
| C-08 | provider-fixture | `tests/` (released proposal) | identity-gate by injection; isolated test harness (setup) | Released local synthetic sign-in stand-in; unchanged. |
| C-09 | delivery-fixture | `tests/`; interface in `src/server/` | local-web by injection; isolated test harness | Released synthetic Session evidence and receipt inputs; unchanged. |
| C-10 | node-validation | `tests/` | Operator only; no source importers | Released fixed workload, isolation and exact cleanup checks; unchanged. |
| C-11 | worktree-validation | `tests/` | Operator only; no product importers | Released fixed worktree target, replacement and teardown; unchanged. |
| C-12 | oauth-admission | `src/server/` | local-web | Released device authorization, app sessions, recovery and browser-bound one-shot; preserves exact grant selection and account proof. Never returns credentials to the browser. |
| C-13 | oauth-grant-store | `src/conversation/` | oauth-admission, oauth-validation-queue | Encrypted grants and hashed browser recovery records; queued execution can use only the recorded current grant generation, never a newer or alternative grant. |
| C-14 | copilot-access | `src/model/` | oauth-admission, oauth-validation-queue | Fresh isolated client, exact account and explicit credential-source proof before the fixed send. Returns completion and confirmed local retirement or redacted failure; both OAuth paths share a serial execution slot. |
| C-15 | oauth-validation-queue | **Proposal:** `src/server/`, with OAuth-only persistence | local-web | Accepts a server-bound request and acknowledges only after durable commit. Provides read-only redacted status and original-author reconciliation. Dispatches only eligible work; blocks unsafe uncertainty. |

### Why these boundaries

Keep both OAuth actions outside legacy conversation dispatch so neither can inherit its credentials, tools or write paths. Browser admission remains separate from durable execution authority. The queue records the binding, not the credential; only the grant boundary persists provider credentials. Shared status does not expose credentials, replies or private reconciliation data.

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

Keep the [historical upgrade](../versions/design-v0.9.md#7-upgrade-released-v06-to-v07); v0.10 uses the existing schema.

### 8. Read synthetic delivery status

Keep the [released status and receipt projection](../versions/design-v0.10.md#8-read-synthetic-delivery-status).

### 9. Confirm simulated delivery and reconcile

Keep the [full historical flow in the immutable v0.12 snapshot](../versions/design-v0.12.md#9-confirm-simulated-delivery-and-reconcile).

### 10. Validate fixed Node work in a rootless container

Keep the [full historical flow in the immutable v0.12 snapshot](../versions/design-v0.12.md#10-validate-fixed-node-work-in-a-rootless-container).

### 11. Prepare and test a real worktree

Keep the [full historical flow in the immutable v0.12 snapshot](../versions/design-v0.12.md#11-prepare-and-test-a-real-worktree). Flow 10's historical authenticated regression does not authorize `copilot-dev` chat in Round 2.

### 12. Sign in with GitHub and read the shared Session

1. A same-origin browser POST starts device authorization with client ID `Ov23lir7EqEd0valI9UY` and no requested scope. Use only `https://github.com/login/device/code`, `https://github.com/login/oauth/access_token`, `https://github.com/login/device` for the user's code entry, and `https://api.github.com/user` for account proof; never follow redirects in server requests. Only after the POST show the user code. The device code stays server-side, bound to an opaque Secure, HttpOnly cookie. Never log codes, tokens or cookies.
2. Allow one live attempt per browser and at most 16 globally. Honor provider interval and `slow_down`, and back off on transport failure. Time out bounded attempts and fence late results after timeout, replacement, logout or restart so they cannot grant admission. Reject any broader grant; `/user` must verify the authoritative numeric ID before admission.
3. Check current roster and workspace membership, then atomically commit the encrypted account grant and the browser's hashed recovery record before issuing an eight-hour in-memory app session and a separate seven-day opaque recovery cookie. Both users can list and open the one provisioned shared Session. The detail adds only the queued validation and its status in flow 15.

### 13. Recover or sign out of this browser

1. After an app or database restart, require explicit recovery from the same browser and revalidate the stored grant with GitHub before issuing a new app session, without duplicate consent. A fresh profile cannot recover by username or ambient credentials.
2. Definitive provider rejection or expiry disables only the affected grant generation. An outage or unreadable storage is unavailability, not revocation; it does not mint a session or authorize stale reads. Logout clears only this browser's session and recovery cookies and invalidates its recovery record; it does not revoke the GitHub account grant.
3. Use valid same-browser recovery for the 24-hour continuity window, including after app-session expiry. Do not recover a logged-out or expired browser. Follow the device-flow restrictions in Decisions before any fresh sign-in.

### 14. Test Copilot access for this author

Keep the [released v0.14 one-shot flow](../versions/design-v0.14.md#14-test-copilot-access-for-this-author), including browser-loss handling and redacted results. It shares the serial slot with flow 15. Apply the current consent policy in Decisions rather than repeating the historical live sign-in.

### 15. Queue fixed Copilot validation and check its status

1. A currently admitted member explicitly submits one fixed validation with a request ID. Derive the author numeric ID, current grant generation and fixed repository record server-side. Atomically save the Session, binding and exact request content before acknowledging. If storage is uncertain, do not report acceptance.
2. If the acknowledgment is lost, the original author uses the same ID and exact content to reconcile under current browser authority. Matching content returns the already accepted record without a new send; conflicting content under the same ID is rejected and cannot overwrite it. A missing or unreadable record is not proof of acceptance or permission to replay. Status reads never enqueue or dispatch.
3. Accepted work does not depend on the browser connection or session. Disconnect or browser logout after acceptance does not cancel it, but a logged-out browser cannot read status, reconcile or submit. Before dispatch, recheck current roster, Session membership and the exact recorded grant generation and repository binding. A replaced, expired, disabled or unprovable grant does not authorize a send. Verify the numeric account with the exact token and prove explicit-only runtime credential use as in flow 14. Do not access the recorded repository.
4. Take the shared serial slot before starting. Durably fence the send before contacting Copilot. After a crash or other uncertain outcome, never replay a request that may have sent. Block dispatch when safe retirement cannot be proved; restart, elapsed time and a lost acknowledgment are not retirement proof. Only work proved never sent may advance once the slot is safe.
5. Record a redacted outcome; completion requires an actual reply and confirmed local retirement. Current members see redacted status on the Session detail, not reply text, credentials, grant generations, request IDs of peers or raw diagnostics. Local retirement does not establish remote cancellation.

## Architecture invariants

Keep [A-01–A-09](../versions/design-v0.9.md#architecture-invariants) and [A-10–A-13](../versions/design-v0.12.md#architecture-invariants) for released behavior. Status GETs remain read-only; the only fixture write remains the process-local receipt.

- **A-14 — OAuth authorization stays current.** Every protected browser request checks the current roster of at most ten verified numeric IDs and workspace membership, failing closed. Provider proof for admission is at most five minutes old; refresh it if older. Reject ambiguous or stale browser bindings. Structurally verify that only flows 14 and 15 send to the model, with no tool dispatch, repository access, GitHub writes, legacy queue writes or workspace writes.
- **A-15 — Live OAuth proof is separate.** Preserve the [released v0.13 paired acceptance](../versions/design-v0.13.md#architecture-invariants) for distinct accounts, shared reads, restart recovery and local logout. Controlled negative cases and legacy fixture regressions are separate from live proof.
- **A-16 — Preserve the released one-shot proof.** Keep the [v0.14 account, source, reply and retirement criteria](../versions/design-v0.14.md#architecture-invariants) for the one-shot; do not treat that released evidence as proof of the new queue.
- **A-17 — Prove durable execution and shared status.** On the exact candidate, use controlled proof for both authors: admission and peer reads, fixed binding, acknowledgment loss and content conflict, logout and disconnect after acceptance, grant and membership changes, restart and uncertain sends, and no overlap with the probe. Use applicable actual Ubuntu and Windows environments in [the repository map](../../AGENTS.md#environments); keep released regressions, controlled proof and live evidence distinct.
- **A-18 — Limit initial live proof.** At most one Alice queued prompt. Bob participates in shared read and peer checks only if already authorized; no Bob queued prompt or new consent in this round. Mark every unperformed live check outstanding, including Bob's queued execution. Controlled results do not fill live gaps or establish v1.0 readiness.

## Open questions and risks

- No open product decisions in the supplied approval. v0.15 queue proof is outstanding. If valid browser authority is unavailable, leave the affected live check outstanding; no new consent or credential substitution. Unproved retirement blocks dispatch.
- The [released simulation risks](../versions/design-v0.10.md#open-questions-and-risks) still apply: restart loses receipts, and neither the fixture nor separate live chat establishes GitHub integration or production readiness.
