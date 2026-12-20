# Archon-Lite arena c4 v0.12 design

## Scope and assumptions

An arena operator prepares a real Git worktree and tests a reviewed local edit in a disposable container, then replaces the container and tests the same edit again. Unverified inputs, isolation or cleanup block the run; nothing executes on the host as a fallback. OAuth integration is a later slice. Alice and Bob see no product or browser changes.

### Decisions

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

### Why these boundaries

Retain the [released separation](../versions/design-v0.9.md#why-these-boundaries). The fixture knows only the verified Session ID and supplies synthetic facts. The server alone decides authorization, projects validated evidence, and records the receipt. The browser cannot select a source, assert evidence or write a result on a read.

Both operator boundaries are independent of the product and browser regressions; neither exposes execution hooks to the app.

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

### 10. Validate fixed Node work in a rootless container

1. **Proposal:** Record the exact candidate digest using the existing manifest. Confirm the local daemon is rootless and the required controls are supported before running. Resolve `docker.io/library/node@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f` locally for explicit `linux/amd64`. Before create, require the selected platform image ID to match the independently verified official metadata: `sha256:315dfd2667ee8871f17e3ff68ceb3712a85c42f50356853103d1d341e7b5fb70`. Create with that exact index reference, `--platform=linux/amd64` and `--pull=never`, not the platform ID or a tag. **Proposal:** Create a fresh c4-scoped container and capture its exact ID and ownership. Refuse a collision; never adopt or clean up by name pattern.
2. Before start, use `docker container inspect` on the exact recorded owned container. Require `.Image` to equal the pinned OCI index digest from step 1, `.ImageManifestDescriptor.digest` to equal the independently verified child digest from step 1, `.ImageManifestDescriptor.platform.os` to equal `linux`, and `.ImageManifestDescriptor.platform.architecture` to equal `amd64`. If any value is missing, unverifiable or mismatched, fail without starting; remove only the recorded owned container and verify removal. **Proposal:** Also before start, check the exact container's effective config: dedicated numeric nonzero UID/GID, read-only root, network mode `none`, no published ports, no credential environment or inputs, no host bind mounts, volumes, devices or sockets, no host namespace sharing, no privileged mode, no extra capabilities and no privilege escalation. Allow only necessary Docker-managed system mounts and bounded in-memory scratch, including bounded shared memory. Use a fixed Node entrypoint and only known-safe environment settings; never forward the operator environment.
3. **Proposal:** Inside the container, prove nonroot UID/GID and read back effective resource limits; verify a root write is refused and scratch is writable with the configured capacity. Confirm only loopback is present and no external route exists through local namespace observations, without external DNS or traffic. Then run fixed embedded Node source: a smoke assertion, a deterministic tiny build that writes a known artifact only to scratch, and a test of that artifact. No package install, shell payload or repository input.
4. **Proposal:** Start with one CPU, 256 MiB memory (no additional swap allowance), 64 PIDs, 16 MiB workload scratch, 16 MiB shared memory and a 30-second workload deadline. Require an Ubuntu-side deadline and cleanup that do not depend on the SSH session staying open. On error, timeout or disconnect, stop and remove only the recorded owned ID and verify removal. Report incomplete cleanup as a failure; keep only bounded sanitized evidence, not raw environment or daemon dumps.
5. On the same candidate digest, separately rerun the released controlled fixture and authenticated Ubuntu/Windows Edge regressions in their existing modes. Credential use in the released live app regression is not allowed in the container check. Neither regression can substitute for the container proof.

### 11. Prepare and test a real worktree

1. **Proposal:** Pin a reviewed full commit ID and require the fixed HTTPS remote's `main` and the fetched commit to match it. Use private per-run Git state under `~/arena/c4` and a detached worktree. Isolate Git from ambient credentials and configuration; disable prompts, redirects, hooks, external filters and submodule recursion. Review the exact tree; reject links, submodules, surprise lifecycle scripts or dependencies. Require `test` to be exactly `node --test`; apply only the reviewed benign tracked edit. No install.
2. **Proposal:** Reuse flow 10's pinned image, pre-start descriptor checks, nonroot identity, denied network, limits and SSH-independent deadline. Bind only the run's worktree read-only, with its `.git` pointer masked and all administrative Git data outside the mount. Verify effective mounts and isolation before testing. Run only `npm test` with a clean credential-free environment, bounded output and actual exit status; no repo-defined container settings.
3. **Proposal:** Remove the first exact owned container, verify it is gone, then verify the tracked diff and rerun in a fresh container against the same worktree. Prefer a second independent run with a distinct marker to prove mutual nonvisibility; if unavailable, report the evidence gap. Fail closed on mismatch, timeout or disconnect. Keep the worktree across container removal; explicit final teardown removes only verified owned run state and confirms absence. Report incomplete cleanup.

Flow 10 is historical; its authenticated regression does not authorize `copilot-dev` chat in Round 2.

## Architecture invariants

Keep [A-01–A-09](../versions/design-v0.9.md#architecture-invariants) for released behavior; A-09 still requires read-only status GETs. The only fixture write is the new process-local receipt.

- **A-10 — Exact synthetic proof and authority.** **Proposal:** Demonstrate stale head between read and confirm; missing, mismatched and nonpassing evidence; anonymous, expired, revoked, nonmember, nonowner and wrong-Session refusal; and loss of storage eligibility. Neither a claim nor a copied reference grants authority. Denied calls record nothing.
- **A-11 — One result and honest recovery.** **Proposal:** In the pinned two-profile setup, prove cancel sends nothing, Alice's explicit confirmation records once, Bob can read but not confirm, duplicate confirmations share the same receipt, and a harness-dropped acknowledgment reconciles by read without a second POST. Prove process restart clears receipts without replay or SQL changes. Confirm no background delivery traffic, external calls, model opens or active controls/routes in previous arena mode. Keep controlled evidence separate from the parent’s same-candidate live arena regression.
- **A-12 — Fixed execution, enforced isolation.** Require the locally selected platform image ID check before create and exact index, child digest, OS and architecture readback on the owned container before start, as specified in flow 10. **Proposal:** Structurally verify there is no product caller, variable workload, credential transfer, fetch or host fallback. Require actual daemon and container readback, local namespace observations, all three workload stage results and exact-object cleanup for a pass. Unsupported limits, missing or mismatched image proof, ownership conflict, timeout or incomplete evidence fail closed.
- **A-13 — Exact source and per-run scope.** **Proposal:** Require actual Git and Docker evidence for the pinned main commit, read-only mount, exact cleanup and retained edit across replacement. Test results are not admission, grant or Sessions evidence.

## Open questions and risks

- No open product decisions for this slice. Exact arena commit, stated package shape, effective mount masking and two-run proof are unverified. Missing prerequisites block affected evidence without weakening controls. Record any authenticated gate blocked by Round 2 policy; do not substitute a fixture for it.
- The [released simulation risks](../versions/design-v0.10.md#open-questions-and-risks) still apply: restart loses receipts, and neither the fixture nor separate live chat establishes GitHub integration or production readiness.
