# Archon-Lite arena c4 v0.13 design

## Scope and assumptions

Alice and Bob each sign in to a separate OAuth-only deployment with their own GitHub account and read the same provisioned Session. An admitted browser can explicitly recover after an app or database restart without another consent. Unverified identity, authorization or storage never unlocks Sessions.

### Decisions

- **Start from published v0.12 `ceb4cda`.** The [v0.12 report](../versions/report.md#v012--retained-worktree-validation) demonstrates real worktree isolation and controlled fixture regression, not live OAuth or authenticated model use. Round 2 still forbids using `copilot-dev` for product chat. Windows localhost, legacy hosted modes, CI, snapshots and the no-PR workflow are unchanged.
- **Provision explicitly and separately.** Use a fresh, marked OAuth-only private PostgreSQL provision with one shared Session and distinct account actors for Alice (`51274745`, `dunalduck0`) and Bob (`371530974`, `dunalduck2`). Admit by verified numeric ID, never by login name, fixture alias or fallback. Reuse only existing Sessions reads. No model or tool access, workspace mutations, repository writes or GitHub content writes.

The following decisions describe released v0.12 operator validation, not OAuth evidence.

- **Continue Round 2 from published `3e3ac18` toward actual v1.0, in the same no-PR cycle.** The [v0.11 report](../versions/report.md#v011--fixed-rootless-node-validation) demonstrates fixed-workload isolation and exact cleanup, not real repository execution or conformance. The [v1.0 target](../target/design-v1.0.md) remains immutable. No new stand-ins; author/grant and Sessions integration remain, and no Bob/private-repo work before the grant.
- **Allow only the real public `dunalduck0/archon-lite-arena` at a verified exact main commit.** Credential-free, read-only remote Git preparation; no arbitrary repos or commands, remote writes, model access or offensive/security workloads. Only the operator can invoke it. Snapshots stay immutable. Preserve applicable gates and released controlled cases on the exact candidate; no `copilot-dev` login for Round 2 product chat.

The following v0.11 decisions describe released engineering validation, not v0.12 conformance evidence.

- **Extend verified v0.10 (`1a1289d`) with an operator-only harness, not v1.0 target parity.** The [v0.10 report](../versions/report.md#v010--explicit-delivery-simulation) demonstrates the controlled fixture and separate authenticated browser baseline, not isolated Node execution. Rerun both on the exact v0.11 candidate. No browser, product, API, model tool, schema, CI or release workflow changes; earlier snapshots and targets stay read-only.
- **Run only predefined first-party Node input inside the exact owned c4 container.** No arbitrary command, checkout, repository, files or model/user code; no GitHub or agent actions. Use actual Ubuntu rootless Docker with no sudo or forwarding and strict host verification when using SSH. No credentials or retained credential material, host mounts or sockets, private networks or host fallback. Use a read-only root, size-bounded scratch and bounded CPU, memory, PIDs and time. Show disabled networking by configuration, readback and a harmless local namespace probe, never by contacting shared services.
- **Create from the exact official Node OCI index digest with explicit `linux/amd64` and `--pull=never`.** The immutable index binds the platform child. Keep the pre-create comparison of the locally selected platform image ID against independently verified official metadata. Before start, require all four exact values on the owned container as specified in flow 10: the index, child digest, OS and architecture. The [local Docker preflight and create probe](../exec-plans/active/node-validation.md#progress-log) demonstrated local platform selection, creation with the pinned index, and `.Image` reporting the index rather than the child; the child ID was not usable as a direct local reference. A subsequent operator-reported Docker 29 probe on an owned container, removed without starting, demonstrated the complete index, child digest and platform readback, not runtime isolation. If any required value is missing, unverifiable or mismatched, stop. No tag fallback or pull; registry fetch is a separate explicit operator decision, never a retry or fallback.

The remaining decisions in this section describe the released v0.10 behavior; its proposals are historical, not new v0.11 work.

- **Extend published v0.9 (`c2684ec`), not v1.0 target parity.** Keep the [released decisions](../versions/design-v0.9.md#decisions) except for this fixture-only action. The [v0.9 release report](../versions/report.md#v09--read-only-delivery-status-fixture) demonstrates isolated status reads, pinned paired acceptance and separate live arena behavior; it does not demonstrate simulated delivery. Snapshots, targets, production behavior and Windows localhost stay unchanged.
- **Only an explicit human confirmation may record an in-memory result.** Require current browser admission, Session membership and the synthetic owner on every mutation. Confirm the requested head only against the latest checked head, successful checks, approval and clean threads for that same head. Refuse stale, unverified, unavailable or wrong-Session input. No automatic retry or repair.
- **Keep delivery entirely local to the fixture.** No actual repository or PR updates, GitHub traffic/API/tools, git, arbitrary repos or paths, file source, checkout, execution, credentials, model access, background actions or database schema changes. The only new browser traffic is same-origin and user-driven; the released initial status read stays.
- **Proposal — one terminal result per synthetic row per app process.** Bind each confirmation to the Session, row, head and current evidence version. Duplicate valid confirmations return the same receipt without another write. Use harness-only changes to show a head moving or an acknowledgment lost after recording. Process restart clears receipts and invalidates outstanding confirmation references; it does not change PostgreSQL.

### Assumptions and boundaries

Keep the [released trust and confinement boundaries](../versions/design-v0.9.md#assumptions-and-boundaries). Trust the isolated harness to set synthetic evidence; never trust browser assertions of readiness, identity or ownership. Membership and synthetic ownership are independent of claims and model bindings. The separate parent live arena regression is not part of simulation and cannot supply evidence of real PR integration.

The operator boundaries trust reviewed source and edit, the operator, local rootless daemon, Ubuntu kernel and pinned image provenance. They do not qualify arbitrary or hostile code or production isolation. No container receives the daemon socket.

OAuth trusts the fixed GitHub HTTPS endpoints for account proof and the private provision for local membership. Browser input, display names and ambient credentials are not identity proof. The provider grant authorizes identity checks, not Copilot or repository access.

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
  conversation --> model-adapter
  conversation --> workspace-store
  transcript-import --> workspace-store
  node-validation
  worktree-validation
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
| C-10 | node-validation | **Proposal:** `tests/`, included by the existing candidate manifest | Operator only; no source importers | Fixed run with no workload or target arguments. Emits bounded sanitized stage results, candidate and image identities, isolation and cleanup outcomes. Any missing proof or failed cleanup makes the run fail; no host execution or substitution. |
| C-11 | worktree-validation | **Proposal:** `tests/`, covered by candidate manifest | Operator only; no product importers | Fixed target and test; accepts only owned run identity for replacement or cleanup. Reports bounded candidate, commit, test and cleanup outcomes; refuses unverified inputs. |
| C-12 | oauth-admission | **Proposal:** `src/server/` | local-web | OAuth-only device attempts, account proof, app sessions and explicit recovery. Returns a verified account actor or denial/unavailable; never returns provider credentials. |
| C-13 | oauth-grant-store | **Proposal:** `src/conversation/` | oauth-admission | Stores one encrypted grant per account and hashed browser recovery records. Commits grant and recovery together; separates definitive invalidity from unreadability. |

### Why these boundaries

Retain the [released separation](../versions/design-v0.9.md#why-these-boundaries). The fixture knows only the verified Session ID and supplies synthetic facts. The server alone decides authorization, projects validated evidence, and records the receipt. The browser cannot select a source, assert evidence or write a result on a read.

Both operator boundaries are independent of the product and browser regressions; neither exposes execution hooks to the app.

OAuth admission owns provider exchanges and browser binding. Only the grant boundary handles persistence using standard-library AEAD and a server-only key outside PostgreSQL. The workspace read boundary still owns membership checks.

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

Keep the [full historical flow in the immutable v0.12 snapshot](../versions/design-v0.12.md#9-confirm-simulated-delivery-and-reconcile).

### 10. Validate fixed Node work in a rootless container

Keep the [full historical flow in the immutable v0.12 snapshot](../versions/design-v0.12.md#10-validate-fixed-node-work-in-a-rootless-container).

### 11. Prepare and test a real worktree

1. **Proposal:** Pin a reviewed full commit ID and require the fixed HTTPS remote's `main` and the fetched commit to match it. Use private per-run Git state under `~/arena/c4` and a detached worktree. Isolate Git from ambient credentials and configuration; disable prompts, redirects, hooks, external filters and submodule recursion. Review the exact tree; reject links, submodules, surprise lifecycle scripts or dependencies. Require `test` to be exactly `node --test`; apply only the reviewed benign tracked edit. No install.
2. **Proposal:** Reuse flow 10's pinned image, pre-start descriptor checks, nonroot identity, denied network, limits and SSH-independent deadline. Bind only the run's worktree read-only, with its `.git` pointer masked and all administrative Git data outside the mount. Verify effective mounts and isolation before testing. Run only `npm test` with a clean credential-free environment, bounded output and actual exit status; no repo-defined container settings.
3. **Proposal:** Remove the first exact owned container, verify it is gone, then verify the tracked diff and rerun in a fresh container against the same worktree. Prefer a second independent run with a distinct marker to prove mutual nonvisibility; if unavailable, report the evidence gap. Fail closed on mismatch, timeout or disconnect. Keep the worktree across container removal; explicit final teardown removes only verified owned run state and confirms absence. Report incomplete cleanup.

Flow 10 is historical; its authenticated regression does not authorize `copilot-dev` chat in Round 2.

### 12. Sign in with GitHub and read the shared Session

1. A same-origin browser POST starts device authorization with client ID `Ov23lir7EqEd0valI9UY` and no requested scope. Use only `https://github.com/login/device/code`, `https://github.com/login/oauth/access_token`, `https://github.com/login/device` for the user's code entry, and `https://api.github.com/user` for account proof; never follow redirects in server requests. Only after the POST show the user code. The device code stays server-side, bound to an opaque Secure, HttpOnly cookie. Never log codes, tokens or cookies.
2. Allow one live attempt per browser and at most 16 globally. Honor provider interval and `slow_down`, and back off on transport failure. Time out bounded attempts and fence late results after timeout, replacement, logout or restart so they cannot grant admission. Reject any broader grant; `/user` must verify the authoritative numeric ID before admission.
3. Check current roster and workspace membership, then atomically commit the encrypted account grant and the browser's hashed recovery record before issuing an eight-hour in-memory app session and a separate seven-day opaque recovery cookie. Both users can list and open the one provisioned shared Session, without edit or execution controls.

### 13. Recover or sign out of this browser

1. After an app or database restart, require explicit recovery from the same browser and revalidate the stored grant with GitHub before issuing a new app session, without duplicate consent. A fresh profile cannot recover by username or ambient credentials.
2. Definitive provider rejection or expiry disables only the affected grant generation. An outage or unreadable storage is unavailability, not revocation; it does not mint a session or authorize stale reads. Logout clears only this browser's session and recovery cookies and invalidates its recovery record; it does not revoke the GitHub account grant.

## Architecture invariants

Keep [A-01–A-09](../versions/design-v0.9.md#architecture-invariants) for released behavior; A-09 still requires read-only status GETs. The only fixture write is the new process-local receipt.

- **A-10 — Exact synthetic proof and authority.** **Proposal:** Demonstrate stale head between read and confirm; missing, mismatched and nonpassing evidence; anonymous, expired, revoked, nonmember, nonowner and wrong-Session refusal; and loss of storage eligibility. Neither a claim nor a copied reference grants authority. Denied calls record nothing.
- **A-11 — One result and honest recovery.** **Proposal:** In the pinned two-profile setup, prove cancel sends nothing, Alice's explicit confirmation records once, Bob can read but not confirm, duplicate confirmations share the same receipt, and a harness-dropped acknowledgment reconciles by read without a second POST. Prove process restart clears receipts without replay or SQL changes. Confirm no background delivery traffic, external calls, model opens or active controls/routes in previous arena mode. Keep controlled evidence separate from the parent’s same-candidate live arena regression.
- **A-12 — Fixed execution, enforced isolation.** Require the locally selected platform image ID check before create and exact index, child digest, OS and architecture readback on the owned container before start, as specified in flow 10. **Proposal:** Structurally verify there is no product caller, variable workload, credential transfer, fetch or host fallback. Require actual daemon and container readback, local namespace observations, all three workload stage results and exact-object cleanup for a pass. Unsupported limits, missing or mismatched image proof, ownership conflict, timeout or incomplete evidence fail closed.
- **A-13 — Exact source and per-run scope.** **Proposal:** Require actual Git and Docker evidence for the pinned main commit, read-only mount, exact cleanup and retained edit across replacement. Test results are not admission, grant or Sessions evidence.
- **A-14 — OAuth authorization stays current.** Every protected request checks the current roster of at most ten verified numeric IDs and workspace membership, failing closed. Provider proof is at most five minutes old; refresh before granting access if older. Reject ambiguous or stale browser bindings. Structurally verify OAuth mode cannot dispatch model, tool, repository, GitHub content or workspace writes.
- **A-15 — Live proof is separate.** In two fresh disposable Edge profiles on the same candidate, prove real distinct GitHub accounts, shared read-only Sessions, restart recovery and browser-local logout. Run negative cases and the legacy fixture regression separately. Neither substitutes for live OAuth, and no authenticated model evidence is claimed.

## Open questions and risks

- No open product decisions. Live device-flow enablement, scope refusal and same-browser recovery are not yet demonstrated. Missing prerequisites block the affected evidence without weakening controls. The previous authenticated model gate is prohibited by Round 2 and is not claimed.
- The [released simulation risks](../versions/design-v0.10.md#open-questions-and-risks) still apply: restart loses receipts, and neither the fixture nor separate live chat establishes GitHub integration or production readiness.
