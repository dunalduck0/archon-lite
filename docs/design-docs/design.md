# Archon-Lite arena c4 design

## Scope and assumptions

In v0.17, an authorized arena OAuth member explicitly searches retained shared Session titles and history to find an earlier passage. They get short excerpts and protected Session links, or no results if nothing visible matches. If authority or the read cannot be confirmed, no results are disclosed. The v0.16 requester-only **Check repository metadata** action and both Copilot actions remain separate.

In v0.18, a current OAuth Session member can explicitly **Claim** that Session. Members see its current holder; an uncertain claim calls for readback, not resubmission.

### Decisions

- **Start from published v0.14 `572d146`.** Its [release evidence](../versions/report.md#v014--live-per-author-copilot-access) demonstrates two real authors, exact credential-source proof, one fixed reply per author and confirmed local retirement, not durable queued OAuth validation. Preserve the one-shot behavior, legacy hosted queue, Windows localhost, existing CI, targets and released snapshots.
- **One new explicit action.** Add a Session-scoped same-origin submission for queued validation and redacted shared status on the existing OAuth detail. Persist before acknowledgment in the OAuth-only private PostgreSQL provision. Reuse durable admission, reconciliation and retirement principles from the [released legacy queue](../versions/design-v0.5.md#architecture-invariants), not its dispatcher or schema. The two OAuth actions share one execution slot.
- **Keep the fixed v0.15 bindings.** Alice `51274745` maps to `dunalduck0/archon-lite-arena` (repository ID `1504639944`); Bob `371530974` maps to `dunalduck2/archon-lite-arena-bob` (repository ID `1504658988`). The supplied unauthenticated lookup confirmed identifiers only, not grant permissions. For [v0.15](../versions/decisions.md#v015) these remain attribution only: no repository I/O, content, checkout, worktree, tools, GitHub writes, new scopes, permission claim, credential fallback or browser authority bypass. No free text, raw reply or persisted entitlement. Keep SDK `2.0.13-preview.3`, CLI `1.0.129` and protocol `4`.
- **Add only the flow 16 metadata check.** It uses the exact current grant and fixed repository, with no new scopes or consent, credential fallback, raw upstream output, persistence, SDK use, queue effects, content access, permission inference, GitHub mutation or stand-in product features.
- **v0.17 starts from `6604219`; done means a controlled checkpoint only.** The [v0.16 record](../exec-plans/active/repository-metadata.md#progress-log) demonstrates controlled metadata behavior, not live GitHub behavior or search. Add only explicit OAuth Session search, not a home redesign or [target agent tools](../target/design-v1.0.md). No outreach, code, Git or PR work is authorized by this save; the target stays immutable.
- **v0.18 starts from exactly `f8ab5fd`.** The [v0.17 record](../exec-plans/active/session-search.md#progress-log) demonstrates controlled search, not OAuth Claim or live acceptance. Keep separate live gates unchanged; this save authorizes no implementation, planning, Git, PR, live sign-in or outreach.
- **Do not promote the baseline.** The [v0.15 checkpoint record](../exec-plans/active/oauth-validation.md#progress-log) documents controlled proof for checkpoint `51bd0f6`, not live acceptance or a release. The [live gate](../exec-plans/active/oauth-validation.md#t-24--separate-limited-live-release-gate) is deferred and unaccepted. Keep [targets](../target/README.md), acceptance gates and prior behavior unchanged.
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
  oauth-admission --> oauth-repository-metadata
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
| C-01 | chat-ui | `src/web/` | Browser; no source importer | Keeps the one-shot action, queued validation, shared status and author reconciliation. Adds one explicit metadata button on authorized OAuth Session detail; renders the result only to the requester. Offers separate explicit OAuth Session search (flow 17). Shows the holder and Claim (flow 18). |
| C-02 | local-web | `src/server/` | chat-ui (same origin) | Keeps existing gates and one-shot POST. Checks current browser authority and Session membership on submission, reconciliation and status reads. Adds a Session-scoped same-origin POST for metadata with no client-supplied repository or grant selector; rejects unauthorized requests and returns only a private, non-cacheable result. Also serves flow 17’s bounded same-origin POST and private, non-cacheable projection. Serves flow 18’s Claim and protected readback. |
| C-03 | conversation | `src/conversation/` | local-web | Released queue, dispatch and run control; unchanged. |
| C-04 | model-adapter | `src/model/` | conversation | Released restricted author-bound execution and retirement; unchanged. |
| C-05 | workspace-store | `src/conversation/` | conversation, transcript-import, local-web | Released PostgreSQL contracts; delivery uses only existing Session/member lookup. No fixture rows, evidence or receipts in storage. Search reuses the private reader snapshot for bounded, membership-scoped reads. |
| C-06 | transcript-import | `src/conversation/` | Operator only | Released offline migration; unchanged. |
| C-07 | identity-gate | `src/server/` | local-web | Released admission, actor mapping and browser session lifecycle; unchanged. |
| C-08 | provider-fixture | `tests/` (released proposal) | identity-gate by injection; isolated test harness (setup) | Released local synthetic sign-in stand-in; unchanged. |
| C-09 | delivery-fixture | `tests/`; interface in `src/server/` | local-web by injection; isolated test harness | Released synthetic Session evidence and receipt inputs; unchanged. |
| C-10 | node-validation | `tests/` | Operator only; no source importers | Released fixed workload, isolation and exact cleanup checks; unchanged. |
| C-11 | worktree-validation | `tests/` | Operator only; no product importers | Released fixed worktree target, replacement and teardown; unchanged. |
| C-12 | oauth-admission | `src/server/` | local-web | Keeps device authorization, app sessions, recovery and browser-bound one-shot. For flow 16 selects and verifies the exact current grant and fixed repository; rechecks authority before returning a result. Flow 17 checks existing authority read-only. Never returns credentials to the browser. |
| C-13 | oauth-grant-store | `src/conversation/` | oauth-admission, oauth-validation-queue | Encrypted grants and hashed browser recovery records; queued execution can use only the recorded current grant generation, never a newer or alternative grant. Search checks the active generation and expiry without mutation. Claim reuses the single writer. |
| C-14 | copilot-access | `src/model/` | oauth-admission, oauth-validation-queue | Fresh isolated client, exact account and explicit credential-source proof before the fixed send. Returns completion and confirmed local retirement or redacted failure; both OAuth paths share a serial execution slot. |
| C-15 | oauth-validation-queue | **Proposal:** `src/server/`, with OAuth-only persistence | local-web | Accepts a server-bound request and acknowledges only after durable commit. Provides read-only redacted status and original-author reconciliation. Dispatches only eligible work; blocks unsafe uncertainty. |
| C-16 | oauth-repository-metadata | **Proposal:** `src/server/` | oauth-admission | Takes the account-verified grant token and server-selected repository binding. Makes one bounded authenticated metadata GET and returns only the flow 16 outcome, never the upstream response. |

### Why these boundaries

Keep the two Copilot actions outside legacy dispatch so neither inherits its credentials, tools or writes. Browser admission is separate from durable execution. The queue records bindings, not credentials; shared status excludes replies and private reconciliation data. The metadata check stays outside all dispatch and shared status.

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

Keep the [released admission and shared Session reads](../versions/design-v0.14.md#12-sign-in-with-github-and-read-the-shared-session). The authorized detail also offers flows 15 and 16. The v0.15 [controlled checkpoint](../exec-plans/active/oauth-validation.md#progress-log) retains **Copy code** on the sign-in screen; this is not live recovery proof.

### 13. Recover or sign out of this browser

Keep the [released recovery and sign-out behavior](../versions/design-v0.14.md#13-recover-or-sign-out-of-this-browser). Use valid same-browser recovery for the 24-hour continuity window, including after app-session expiry. Do not recover a logged-out or expired browser. Follow the device-flow restrictions in Decisions.

### 14. Test Copilot access for this author

Keep the [released v0.14 one-shot flow](../versions/design-v0.14.md#14-test-copilot-access-for-this-author), including browser-loss handling and redacted results. It shares the serial slot with flow 15. Apply the current consent policy in Decisions rather than repeating the historical live sign-in.

### 15. Queue fixed Copilot validation and check its status

1. A currently admitted member explicitly submits one fixed validation with a request ID. Derive the author numeric ID, current grant generation and fixed repository record server-side. Atomically save the Session, binding and exact request content before acknowledging. If storage is uncertain, do not report acceptance.
2. If the acknowledgment is lost, the original author uses the same ID and exact content to reconcile under current browser authority. Matching content returns the already accepted record without a new send; conflicting content under the same ID is rejected and cannot overwrite it. A missing or unreadable record is not proof of acceptance or permission to replay. Status reads never enqueue or dispatch.
3. Accepted work does not depend on the browser connection or session. Disconnect or browser logout after acceptance does not cancel it, but a logged-out browser cannot read status, reconcile or submit. Before dispatch, recheck current roster, Session membership and the exact recorded grant generation and repository binding. A replaced, expired, disabled or unprovable grant does not authorize a send. Verify the numeric account with the exact token and prove explicit-only runtime credential use as in flow 14. Do not access the recorded repository.
4. Take the shared serial slot before starting. Durably fence the send before contacting Copilot. After a crash or other uncertain outcome, never replay a request that may have sent. Block dispatch when safe retirement cannot be proved; restart, elapsed time and a lost acknowledgment are not retirement proof. Only work proved never sent may advance once the slot is safe.
5. Record a redacted outcome; completion requires an actual reply and confirmed local retirement. Current members see redacted status on the Session detail, not reply text, credentials, grant generations, request IDs of peers or raw diagnostics. Local retirement does not establish remote cancellation.

### 16. Check repository metadata

1. A currently authorized OAuth Session member clicks **Check repository metadata**. The server checks browser authority, roster and membership, selects the exact current author and grant generation plus the fixed repository from Decisions, and verifies the numeric account via `GET https://api.github.com/user` using that exact grant token. If authority or account proof fails, do not call the repository endpoint.
2. With the same token, make one authenticated `GET https://api.github.com/repos/{owner}/{name}` from the fixed binding, with bounded time and response size, no redirects and no retry. Require both the numeric repository ID and owner/name to match.
3. Return only one redacted outcome: **Matching metadata visible**; **Matching metadata visible; GitHub reports pull permission** only for literal boolean `permissions.pull=true`; **Not verified** for not found or an identity mismatch; **Unavailable** for rate limits, lost transport, malformed repository metadata or another provider failure. Missing, false or malformed permission never makes the pull outcome affirmative; ignore write flags. Provider-reported pull is not proof of content access or write permission.
4. Before returning any result, recheck current browser authority, roster, Session membership and the exact grant generation. If they cannot be confirmed, withhold the result. Return it only to the requester in this action response; do not save or share it.

### 17. Search retained Sessions

1. A member explicitly submits nonempty text in a bounded same-origin body, not the URL. Before reading and again before responding, check the exact browser session and account, roster, membership, recent account proof and active grant generation read-only. Deny stale, expired, changed or unprovable authority. Never refresh with the provider or disable an expired grant for search.
2. Use the existing [private repeatable-read snapshot](../../src/conversation/workspace-store.ts) for visible retained Session titles, prompts and replies. Deny row overflow above 32 Sessions or 512 turns total; never return partial results on overflow. Withhold fields over 8 KiB. Apply the existing [conservative secret refusal](../../src/conversation/note-store.ts) to each whole remaining field before literal, case-sensitive substring matching. Withheld fields contribute no text, hits or derived signals.
3. Return at most 20 results ordered by Session ID, then title before turns, then turn position and prompt before reply. Each has a plain-text excerpt of at most 160 characters and a link only to its visible protected Session. Return only the projection to the requester; deny invalid input or failed reads without disclosing retained text.

### 18. Claim an OAuth Session

1. A bodyless same-origin authenticated POST claims only the addressed Session for the server-derived actor. Reuse recent local proof; recheck current browser/session, roster, membership and exact recorded grant generation and recovery at every lock boundary, before commit and before disclosure. Deny stale or unprovable authority.
2. With the existing schema and writer, change only claimant. Last committed explicit claim wins; same holder is a no-op. Never change the original accepted author or add repository, queue or model capability.
3. Use protected read-only holder readback on uncertain commit; never resubmit automatically. Readback shows current state, not proof of which request committed. Neither path contacts a provider.

## Architecture invariants

Keep [A-01–A-09](../versions/design-v0.9.md#architecture-invariants) and [A-10–A-13](../versions/design-v0.12.md#architecture-invariants) for released behavior. Status GETs remain read-only; the only fixture write remains the process-local receipt.

- **A-14 — OAuth authorization stays current.** Every protected browser request checks the current roster of at most ten verified numeric IDs and workspace membership, failing closed. Provider proof for admission is at most five minutes old; refresh it if older except in flows 17 and 18, which deny stale proof. Reject ambiguous or stale browser bindings. Structurally verify that only flows 14 and 15 send to the model, with no tool dispatch, repository access, GitHub writes, legacy queue writes or workspace writes in those flows.
- **A-15 — Live OAuth proof is separate.** Preserve the [released v0.13 paired acceptance](../versions/design-v0.13.md#architecture-invariants) for distinct accounts, shared reads, restart recovery and local logout. Controlled negative cases and legacy fixture regressions are separate from live proof.
- **A-16 — Preserve the released one-shot proof.** Keep the [v0.14 account, source, reply and retirement criteria](../versions/design-v0.14.md#architecture-invariants) for the one-shot; do not treat that released evidence as proof of the new queue.
- **A-17 — Prove durable execution and shared status.** On the exact candidate, use controlled proof for both authors: admission and peer reads, fixed binding, acknowledgment loss and content conflict, logout and disconnect after acceptance, grant and membership changes, restart and uncertain sends, and no overlap with the probe. Use applicable actual Ubuntu and Windows environments in [the repository map](../../AGENTS.md#environments); keep released regressions, controlled proof and live evidence distinct.
- **A-18 — Limit initial live proof.** At most one Alice queued prompt. Bob participates in shared read and peer checks only if already authorized; no Bob queued prompt or new consent in this round. Mark every unperformed live check outstanding, including Bob's queued execution. Controlled results do not fill live gaps or establish v1.0 readiness.
- **A-19 — Metadata check stays explicit and private.** Verify that only flow 16 can make the repository GET; ordinary pages, recovery, status and Copilot actions do not. Verify exact binding and account proof, response classification and suppression after authority loss. No metadata result enters persistence, shared status, SDK or queue paths.
- **A-20 — Search stays local and read-only.** No provider, model or GitHub calls, storage writes, search persistence or query/excerpt logging. Controlled proof must cover bounds, refusal before matching, protected links and suppression after authority loss.

## Open questions and risks

- No open product decisions. v0.18 Claim is not yet demonstrated. Structured Query, Memory, v1.0 redaction, the target tool interface and outstanding prior live proofs remain open, including v0.16 live observation and the v0.15 live gate. No new consent or credential substitution. Unproved retirement blocks dispatch.
- The [released simulation risks](../versions/design-v0.10.md#open-questions-and-risks) still apply: restart loses receipts, and neither the fixture nor separate live chat establishes GitHub integration or production readiness.
