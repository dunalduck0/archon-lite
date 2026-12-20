# Archon-Lite arena c4 v0.10 design

## Scope and assumptions

Alice and Bob can still read v0.9 synthetic status in a shared Session. If Alice owns a ready synthetic row, she can review the exact head and explicitly confirm one simulated delivery. Bob can read the result but cannot confirm Alice's row, even if he claims the Session. If the head changes, the app refuses the old confirmation. If the response is lost, Alice reads the outcome before deciding whether to confirm again. No actual PR is updated.

### Decisions

- **Extend published v0.9 (`c2684ec`), not v1.0 target parity.** Keep the [released decisions](../versions/design-v0.9.md#decisions) except for this fixture-only action. The [v0.9 release report](../versions/report.md#v09--read-only-delivery-status-fixture) demonstrates isolated status reads, pinned paired acceptance and separate live arena behavior; it does not demonstrate simulated delivery. Snapshots, targets, production behavior and Windows localhost stay unchanged.
- **Only an explicit human confirmation may record an in-memory result.** Require current browser admission, Session membership and the synthetic owner on every mutation. Confirm the requested head only against the latest checked head, successful checks, approval and clean threads for that same head. Refuse stale, unverified, unavailable or wrong-Session input. No automatic retry or repair.
- **Keep delivery entirely local to the fixture.** No actual repository or PR updates, GitHub traffic/API/tools, git, arbitrary repos or paths, file source, checkout, execution, credentials, model access, background actions or database schema changes. The only new browser traffic is same-origin and user-driven; the released initial status read stays.
- **Proposal — one terminal result per synthetic row per app process.** Bind each confirmation to the Session, row, head and current evidence version. Duplicate valid confirmations return the same receipt without another write. Use harness-only changes to show a head moving or an acknowledgment lost after recording. Process restart clears receipts and invalidates outstanding confirmation references; it does not change PostgreSQL.

### Assumptions and boundaries

Keep the [released trust and confinement boundaries](../versions/design-v0.9.md#assumptions-and-boundaries). Trust the isolated harness to set synthetic evidence; never trust browser assertions of readiness, identity or ownership. Membership and synthetic ownership are independent of claims and model bindings. The separate parent live arena regression is not part of simulation and cannot supply evidence of real PR integration.

## Component dependency diagram

```mermaid
flowchart TD
  chat-ui --> local-web
  local-web --> identity-gate
  identity-gate --> provider-fixture
  local-web --> conversation
  local-web --> workspace-store
  local-web --> delivery-fixture
  conversation --> model-adapter
  conversation --> workspace-store
  transcript-import --> workspace-store
```

## Components and contracts

The browser edge remains same-origin. The fixture remains injected, never imported from `tests/` by product code. Unchanged interfaces and errors are defined in the [released contracts](../versions/design-v0.9.md#components-and-contracts).

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | chat-ui | `src/web/` | Browser; no source importer | Released UI plus explicit fixture-only confirmation, literal evidence and result, and manual reconciliation. |
| C-02 | local-web | `src/server/` | chat-ui (same origin) | Released HTTP and mode/auth gates. **Proposal:** status GET projects readiness and receipt; separate confirmation POST accepts only a bounded row ID, head and server-issued evidence reference in an exact JSON object. Keep a bounded in-memory receipt per configured Session/row, never in workspace storage. |
| C-03 | conversation | `src/conversation/` | local-web | Released queue, dispatch and run control; unchanged. |
| C-04 | model-adapter | `src/model/` | conversation | Released restricted author-bound execution and retirement; unchanged. |
| C-05 | workspace-store | `src/conversation/` | conversation, transcript-import, local-web | Released PostgreSQL contracts; delivery uses only existing Session/member lookup. No fixture rows, evidence or receipts in storage. |
| C-06 | transcript-import | `src/conversation/` | Operator only | Released offline migration; unchanged. |
| C-07 | identity-gate | `src/server/` | local-web | Released admission, actor mapping and browser session lifecycle; unchanged. |
| C-08 | provider-fixture | `tests/` (released proposal) | identity-gate by injection; isolated test harness (setup) | Released local synthetic sign-in stand-in; unchanged. |
| C-09 | delivery-fixture | `tests/`; interface in `src/server/` | local-web by injection; isolated test harness | Released bounded read-only snapshot keyed by verified Session ID. **Proposal:** optional typed evidence on existing rows: owner from the admitted actor roster, bounded `demo-head-` plus 1–8 digits, a bounded evidence generation, and separate head-tagged check, approval and thread summaries. Use fixed enums, no arbitrary text or extra fields. No mutation or fault controls over HTTP. |

### Why these boundaries

Retain the [released separation](../versions/design-v0.9.md#why-these-boundaries). The fixture knows only the verified Session ID and supplies synthetic facts. The server alone decides authorization, projects validated evidence, and records the receipt. The browser cannot select a source, assert evidence or write a result on a read.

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

Keep the [released status flow](../versions/design-v0.9.md#8-read-synthetic-delivery-status): no-store `GET /api/sessions/:id/delivery-status`, one initial read in fixture detail and manual refresh only, existing authorization and clear empty versus unavailable states. **Proposal:** project valid evidence, viewer eligibility and any recorded receipt in the same read. Status-only rows remain readable but cannot be confirmed; invalid snapshots fail closed without stale evidence. Only a ready owner receives a confirmation reference. Both admitted members may read the receipt for that Session. Label the recorded head explicitly if it differs from the current head.

### 9. Confirm simulated delivery and reconcile

1. **Proposal:** For an open row, readiness requires both `build` and `test` passed on the current head, approval for that head and explicitly clean threads for that head. Missing, pending, mismatched or unverified evidence is not ready. The reference is bounded and server-bound to process lifetime, immutable Session ID, row, head and evidence generation; generations are not reused for changed evidence. No reference is issued for an already recorded row.
2. **Proposal:** From that status read Alice clicks “Simulate delivery,” then confirms the specific Session, row and head in a prompt that says “No actual PR updated.” Only that confirmation sends one `POST /api/sessions/:id/delivery-simulation` with the exact tuple fields from C-02. Cancel sends nothing. Clear eligibility on failed reads, navigation or uncertain mutation outcomes; ignore late results for a different view.
3. **Proposal:** Deny inactive mode before lookup. Enforce exact authority and Origin, bounded input with no query or extra fields, current browser session and joint Session/member lookup. Unknown Session and nonmember get the same coarse denial. After any await, recheck admission and storage before accessing the fixture. Check fixture owner against the admitted actor, resolve the reference only within the requested Session/row, and independently reread and validate the latest evidence against the requested head and reference. Revalidation and conditional receipt insertion happen synchronously with no intervening await. No receipt on refusal and no diagnostic or rejected-input echo.
4. **Proposal:** A valid confirmation records one deterministic receipt identifying the Session, row and head: “Simulated delivery recorded — no actual PR updated.” Concurrent or later identical confirmations that still pass all guards return that receipt; a stale request is refused even if it once succeeded. A different eligible head cannot replace an existing receipt. No synthetic PR status or workspace state changes. Receipt slots are bounded by the configured fixture rows, with no eviction that would permit reuse.
5. **Proposal:** On stale refusal or missing acknowledgment, show the outcome as refused or unknown respectively, not success. Disable confirmation until a fresh, explicit status read. A receipt resolves the uncertainty for its exact head; if none is recorded and current evidence is ready, show a new confirmation, never replay the POST. After app restart, disclose that earlier receipts cannot be recovered; fresh sign-in and evidence support only a new explicit simulation for that process.

## Architecture invariants

Keep [A-01–A-09](../versions/design-v0.9.md#architecture-invariants) for released behavior; A-09 still requires read-only status GETs. The only fixture write is the new process-local receipt.

- **A-10 — Exact synthetic proof and authority.** **Proposal:** Demonstrate stale head between read and confirm; missing, mismatched and nonpassing evidence; anonymous, expired, revoked, nonmember, nonowner and wrong-Session refusal; and loss of storage eligibility. Neither a claim nor a copied reference grants authority. Denied calls record nothing.
- **A-11 — One result and honest recovery.** **Proposal:** In the pinned two-profile setup, prove cancel sends nothing, Alice's explicit confirmation records once, Bob can read but not confirm, duplicate confirmations share the same receipt, and a harness-dropped acknowledgment reconciles by read without a second POST. Prove process restart clears receipts without replay or SQL changes. Confirm no background delivery traffic, external calls, model opens or active controls/routes in previous arena mode. Keep controlled evidence separate from the parent’s same-candidate live arena regression.

## Open questions and risks

- No open product decisions. v0.10 acceptance is unproven. Restart loses all receipts; a read after restart cannot establish the previous process's outcome. Neither the fixture nor separate live chat regression establishes GitHub integration or production readiness. [Released risks](../versions/design-v0.9.md#open-questions-and-risks) still apply.
