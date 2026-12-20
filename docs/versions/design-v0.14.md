# Archon-Lite arena c4 design

## Scope and assumptions

Alice and Bob use their own GitHub accounts to read the same Session in the OAuth-only deployment. Each can explicitly select **Test Copilot access** on the open Session to find out whether their own GitHub grant works for one fixed Copilot request. If the attempt cannot be proved successful, they see a redacted failure, not model output. Unverified identity, authorization or storage still never unlocks Sessions.

### Decisions

- **Start from published v0.13 `8679aa7`.** Its [release evidence](../versions/report.md#v013--live-github-sign-in) demonstrates real two-account admission, shared reads, explicit restart recovery and browser-local logout, not Copilot access or credential-source isolation. Keep the separate, explicitly marked OAuth-only private PostgreSQL provision and existing read behavior. Windows localhost, legacy hosted modes, existing CI, snapshots, targets and the no-PR workflow stay unchanged.
- **Make one explicit exception.** Add exactly one authenticated **Test Copilot access** button to the existing OAuth-only shared Session detail. It sends a same-origin POST scoped to the open Session; the caller supplies no author, prompt or model. No tools, free text, repository context or writes, GitHub content writes, queue or workspace writes, raw model output or entitlement persistence. Sign-in, recovery, reads and restart never send a model request.
- **Use the author's exact grant or stop.** Pin SDK `2.0.13-preview.3`, CLI `1.0.129` and protocol `4`. No ambient fallback, scope broadening or stand-in, including if either no-scope grant fails. Round 2 never uses `copilot-dev` for product chat. Both authors must pass for release; a pass applies only to that attempt.
- Released [v0.10 simulation](../versions/design-v0.10.md#decisions), [v0.11 fixed Node validation](../versions/design-v0.11.md#decisions) and [v0.12 retained worktree validation](../versions/design-v0.12.md#decisions) stay unchanged. Their release records demonstrate [fixture confirmation](../versions/report.md#v010--explicit-delivery-simulation), [fixed-workload isolation](../versions/report.md#v011--fixed-rootless-node-validation) and [retained worktree isolation](../versions/report.md#v012--retained-worktree-validation), respectively, not OAuth Copilot access.

### Assumptions and boundaries

Keep the [released trust and confinement boundaries](../versions/design-v0.13.md#assumptions-and-boundaries). OAuth trusts fixed GitHub HTTPS endpoints for account proof and the private provision for current roster and membership. Browser input, display names and ambient credentials are not proof. A retained grant is not browser authority, and account proof is not proof of Copilot access or of the runtime's credential source.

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
  oauth-admission --> oauth-grant-store
  oauth-admission --> copilot-access
  conversation --> model-adapter
  conversation --> workspace-store
  transcript-import --> workspace-store
  node-validation
  worktree-validation
```

## Components and contracts

The browser edge remains same-origin. Fixtures remain injected, never imported from `tests/` by product code. The [v0.13 contracts](../versions/design-v0.13.md#components-and-contracts) describe the released baseline; only the explicit access-test path changes.

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | chat-ui | `src/web/` | Browser; no source importer | Released UI plus the single authenticated OAuth Session detail button and redacted result. |
| C-02 | local-web | `src/server/` | chat-ui (same origin) | Released HTTP and mode/auth gates plus the explicit Session-scoped access-test POST. Recheck current membership; no new read behavior. |
| C-03 | conversation | `src/conversation/` | local-web | Released queue, dispatch and run control; unchanged. |
| C-04 | model-adapter | `src/model/` | conversation | Released restricted author-bound execution and retirement; unchanged. |
| C-05 | workspace-store | `src/conversation/` | conversation, transcript-import, local-web | Released PostgreSQL contracts; delivery uses only existing Session/member lookup. No fixture rows, evidence or receipts in storage. |
| C-06 | transcript-import | `src/conversation/` | Operator only | Released offline migration; unchanged. |
| C-07 | identity-gate | `src/server/` | local-web | Released admission, actor mapping and browser session lifecycle; unchanged. |
| C-08 | provider-fixture | `tests/` (released proposal) | identity-gate by injection; isolated test harness (setup) | Released local synthetic sign-in stand-in; unchanged. |
| C-09 | delivery-fixture | `tests/`; interface in `src/server/` | local-web by injection; isolated test harness | Released synthetic Session evidence and receipt inputs; unchanged. |
| C-10 | node-validation | `tests/` | Operator only; no source importers | Released fixed workload, isolation and exact cleanup checks; unchanged. |
| C-11 | worktree-validation | `tests/` | Operator only; no product importers | Released fixed worktree target, replacement and teardown; unchanged. |
| C-12 | oauth-admission | `src/server/` | local-web | Released device authorization, app sessions and recovery. **Proposal:** keep grant selection and attempt-specific account proof here; invoke the isolated runtime only for the authorized POST and never return credentials to the caller. |
| C-13 | oauth-grant-store | `src/conversation/` | oauth-admission | Released per-account encrypted grants and hashed browser recovery records; unchanged. |
| C-14 | copilot-access | **Proposal:** `src/model/` | **Proposal:** oauth-admission only | Fresh isolated client for the exact author grant, with explicit credential-source proof before send. One fixed harmless prompt; returns only completion and confirmed local retirement or a redacted failure. |

### Why these boundaries

Retain the [released separation](../versions/design-v0.13.md#why-these-boundaries). **Proposal:** keep the access test outside conversation and queue dispatch so it cannot inherit their credentials, tools or write paths. OAuth admission owns browser and grant binding; the workspace boundary still owns membership. Only the grant boundary persists provider credentials; the test does not persist entitlement or expose credentials or replies.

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
3. Check current roster and workspace membership, then atomically commit the encrypted account grant and the browser's hashed recovery record before issuing an eight-hour in-memory app session and a separate seven-day opaque recovery cookie. Both users can list and open the one provisioned shared Session. Reads are unchanged; the only new action is flow 14.

### 13. Recover or sign out of this browser

1. After an app or database restart, require explicit recovery from the same browser and revalidate the stored grant with GitHub before issuing a new app session, without duplicate consent. A fresh profile cannot recover by username or ambient credentials.
2. Definitive provider rejection or expiry disables only the affected grant generation. An outage or unreadable storage is unavailability, not revocation; it does not mint a session or authorize stale reads. Logout clears only this browser's session and recovery cookies and invalidates its recovery record; it does not revoke the GitHub account grant.

### 14. Test Copilot access for this author

1. The disposable v0.13 browsers were deliberately logged out; retained grants cannot authorize a browser. Use ordinary existing authorization or recovery when present. If browser authority is absent, obtain fresh consent through the coordinator: notify once after both profiles are ready, and start neither device code until the user confirms readiness. No operator shortcut.
2. The admitted author selects the button. On the same-origin POST, recheck the browser session, grant generation, current roster and current membership of the open Session. Derive the author and grant server-side. Independently verify GitHub `GET /user` using the exact token sent to the SDK; it must return the expected numeric ID: Alice `51274745`, Bob `371530974`.
3. Open a fresh isolated client for exactly that grant. Separately prove the pinned runtime used only explicit `github.token` with `useLoggedInUser: false`. `authType` or an authenticated flag alone does not establish source. If account binding or runtime source is unproven, stop before model send.
4. In the coordinated live run, send one fixed harmless prompt per author, serially with no overlap. Do not retry automatically after timeout, lost response or restart. Loss of browser authority retires the local runtime and suppresses late success; local retirement does not prove remote cancellation. Unconfirmed retirement blocks further attempts.
5. Report success only after an actual completed reply and confirmed local retirement while browser authority is still current. Do not return reply content. Return a stable redacted failure otherwise; distinguish quota or authentication rejection only when verified.

## Architecture invariants

Keep [A-01–A-09](../versions/design-v0.9.md#architecture-invariants) and [A-10–A-13](../versions/design-v0.12.md#architecture-invariants) for released behavior. Status GETs remain read-only; the only fixture write remains the process-local receipt.

- **A-14 — OAuth authorization stays current.** Every protected request checks the current roster of at most ten verified numeric IDs and workspace membership, failing closed. Provider proof for admission is at most five minutes old; refresh it if older. Reject ambiguous or stale browser bindings. Structurally verify that flow 14 is the only OAuth model-send path and that OAuth mode cannot dispatch tools or write to repositories, GitHub content, queues or the workspace.
- **A-15 — Live OAuth proof is separate.** Preserve the [released v0.13 paired acceptance](../versions/design-v0.13.md#architecture-invariants) for distinct accounts, shared reads, restart recovery and local logout. Controlled negative cases and legacy fixture regressions are separate from live proof.
- **A-16 — Both authors pass on the same candidate.** Require separate evidence of the exact token's account identity and the runtime's explicit-only credential source, plus a completed reply and confirmed local retirement for each author. Use the live environment in [the repository map](../../AGENTS.md#environments); controlled denials and regressions are not live proof. Check that unauthorized requests cannot send, that ambiguous outcomes cannot trigger replay, and that loss of authority cannot surface a late success.

## Open questions and risks

- No open product decisions. Whether either no-scope grant works with the pinned runtime and whether explicit-only source can be proved are unverified. Missing proof or a failed author blocks release without broadening scope or substituting another credential. Unconfirmed local retirement blocks further attempts.
- The [released simulation risks](../versions/design-v0.10.md#open-questions-and-risks) still apply: restart loses receipts, and neither the fixture nor separate live chat establishes GitHub integration or production readiness.
