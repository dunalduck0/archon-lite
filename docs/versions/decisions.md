# Arena c3 — Proxy Decisions Log

Every question, proposal, and approval gate from `talk-feature` and `plan-feature` answered by contestant c3 as the user's proxy.

## M-27 remaining-work closure — 2026-12-22

- **Scope decision:** Reopen the current plan rather than stop at another
  status report. The genuine remaining machine-actionable item is fresh
  original-author PR completion after restart while Bob holds the turn;
  historical pauses/worker blockers already have superseding delivery.
- **Proxy decision:** Use the one requested deployment as the real restart,
  with an actual Alice checkpoint container, Bob queued and Stop denied,
  then require Alice-authored updates/merge on the same PR and Bob's result.
  Preserve a separate stopped question through that restart and complete
  author-only Resume/Answer. Do not manufacture another product feature or
  perform a second restart to repair a producer-only observation error.
- **Human boundaries:** Keep the user's existing S4, third-account and
  dedicated-client deferrals. No new human-only blocker arose, so no sign-in,
  grant deletion, device code or repeated consent request was introduced.
- **Outcome:** The same-PR recovery, authored commits/merge, Bob result and
  stopped/Resume path passed in real Edge. Evidence 41 retains the initial
  producer intent-snapshot failure and its same-checkpoint continuation.
  Final independent acceptance remains a tester decision, not an invented
  result or a reason to leave machine-actionable work unfinished.

## v0.1 — Local Copilot SDK Web UI

### `talk-feature` Approval & Proposals
- **Question / Gate:** Approve `docs/design-docs/design.md`, `AGENTS.md`, and `docs/pr-workflow.md` as written, including four proposals:
  1. Bind unauthenticated v0.1 server to `127.0.0.1` by default (port `4301`, configurable via `PORT`/`HOST`).
  2. Use server-rendered HTML with lightweight static CSS/JS assets (inline no-FOUC theme bootstrap, `EventSource`, safe Markdown renderer).
  3. Queue concurrent prompts per session in FIFO order (`queued` → `running` → `finished` | `failed`).
  4. Derive a default session title when "New session" title is left blank.
- **Proxy Answer:** Approved all three files and all four proposals. Loopback binding protects the unauthenticated v0.1 server; server-rendered HTML + SSE aligns directly with `docs/target/design-v1.0.md` §7 and `docs/target/ui-v1.0.md` §10; FIFO queuing establishes the exact run-queue semantics needed for v0.2+ durability and v0.3+ multi-user turn submission.

### `plan-feature` Approval
- **Question / Gate:** Approve `docs/exec-plans/active/plan.md` (`Status: draft` → `Status: approved`) with `M-01` (Offline session runs) and `M-02` (Local Sessions in Edge).
- **Proxy Answer:** Approved. Splitting core adapter/sessions (`M-01`) from web/SSE/Playwright Edge (`M-02`) keeps each `code-feature` turn focused and independently verifiable.

## v0.2 — Ubuntu Deployment, Disk Persistence, and Durable Runs

### `talk-feature` Approval & Proposals
- **Question / Gate:** Approve evolved `docs/design-docs/design.md` and `AGENTS.md` for v0.2, including four proposals:
  1. Interrupted `running` → `queued` restart recovery policy (with fresh generation token; `stopped` runs never restart).
  2. 500-event retained replay window per session with `session.snapshot` fallback when `Last-Event-ID` is unavailable/evicted.
  3. `409 Conflict` on invalid run state transitions (e.g., resuming a non-stopped run, answering a non-waiting run) and duplicate `requestId` with mismatched content.
  4. `AbortSignal` and `onQuestion` hooks on `C-03` (`copilot-adapter`).
- **Proxy Answer:** Approved both files and all four proposals. Every proposal directly supports `docs/target/design-v1.0.md` §3 run lifecycle and INV-4 durability while keeping the component boundaries clean for v0.3 PostgreSQL migration.

### `plan-feature` Approval
- **Question / Gate:** Approve updated `docs/exec-plans/active/plan.md` with `M-03` (durable runs + disk persistence + recovery) and `M-04` (web controls + SSE replay + Ubuntu `192.168.1.55:4302` deployment + LAN Edge E2E).
- **Proxy Answer:** Approved. Keeping `npm test` offline while testing Ubuntu LAN + restart recovery in a dedicated E2E gate preserves fast CI and proves real cross-host durability.

## v0.3 — PostgreSQL, Identity, Per-User SDK Clients, and Turn Ownership

### `talk-feature` Approval
- **Question / Gate:** Approve evolved `docs/design-docs/design.md` and `AGENTS.md` for v0.3 (PostgreSQL `DATABASE_URL` / `c3-postgres` on `127.0.0.1:4332`, `C-04` `identity`, race-safe admission cap 2→10, `ARCHON_AUTH_MODE=standin`, CSRF logout, per-user SDK client isolation, shared-workspace turn ownership, Home filters/sorting in URL, `A-06`).
- **Proxy Answer:** Approved both files as written. Live GitHub OAuth app sign-in is recorded as an outstanding live proof while `ARCHON_AUTH_MODE=standin` enables full automated and Ubuntu verification.

### `plan-feature` Design Blocker — Admission Authority
- **Question / Blocker:** Clarify (1) whether first 2 accounts auto-admit or require explicit admission, (2) how the workspace owner is established and authorized to expand the cap, and (3) who can revoke membership.
- **Proxy Answer:** Recorded in `docs/design-docs/design.md`: (1) explicit admission only (seeded via `ARCHON_ADMITTED_GITHUB_IDS` or owner `admitMember`, never auto-admitted on sign-in); (2) workspace owner designated by `ARCHON_OWNER_GITHUB_ID` (or first seeded owner) is solely authorized to call `admitMember` and `setAdmissionCap` (2→10); (3) only the workspace owner may call `revokeAdmission` on another member (cannot revoke self), which immediately blocks HTTP/SSE access while leaving already-accepted runs untouched per `docs/target/design-v1.0.md` §8.

### `plan-feature` Approval
- **Question / Gate:** Approve updated `docs/exec-plans/active/plan.md` with `M-05`, `M-06`, and `M-07`.
- **Proxy Answer:** Approved. The three-milestone split keeps identity/auth, per-user SDK/turn ownership, and PostgreSQL session recovery cleanly testable at each step.

## v0.4 — Shared Memory, Fail-Closed Redaction, and Agent Tools

### `talk-feature` Approval
- **Question / Gate:** Approve evolved `docs/design-docs/design.md` for v0.4 (`C-07` fail-closed redaction `INV-8`, `C-05` shared `memory` with PostgreSQL `memory_*`, `C-06` `agent-tools` for Sessions & Memory Search/Query/Read/Write with attributed idempotent agent notes, updated `A-01` + `A-01-DB-BOUNDARY`, and `A-07`).
- **Proxy Answer:** Approved as written. Acyclic wiring via `src/index.ts` keeps `copilot-adapter`, `sessions`, `memory`, and `agent-tools` cleanly decoupled and independently testable.

### `plan-feature` Approval
- **Question / Gate:** Approve updated `docs/exec-plans/active/plan.md` with `M-08` and `M-09`.
- **Proxy Answer:** Approved. Splitting storage/redaction/Memory (`M-08`) from bounded agent tools + SDK/Web/Ubuntu E2E (`M-09`) keeps each milestone focused and verifiable.

## v0.5 — Dev Container Execution Isolation & Per-Run Git Worktrees

### `talk-feature` Approval
- **Question / Gate:** Approve evolved `docs/design-docs/design.md` (v0.5, 2,761 words) and `AGENTS.md` for per-run Git worktrees (`sessions_runs.worktree_path`), `workspace.{readFile,writeFile,runCommand}`, disposable non-root `c3-dev-*` Docker dev containers from a fixed trusted image (`ARCHON_DEVCONTAINER_IMAGE`), `--network=none`, bounded resources, single-worktree mount, fail-closed `blocked` transition on startup failure (`A-08`/`INV-6`), and real Ubuntu rootless Docker 29 E2E.
- **Proxy Answer:** Approved as written with zero unconfirmed proposals. Offline tests use an injectable `DevContainerRunner` stand-in while Ubuntu `homeserver-dev` exercises real rootless Docker 29 `c3-dev-*` containers.

### `plan-feature` Approval
- **Question / Gate:** Approve updated `docs/exec-plans/active/plan.md` with `M-10` (worktrees, workspace tools, `DevContainerRunner`, fail-closed `INV-6` offline tests) and `M-11` (Windows Edge + real Ubuntu rootless Docker 29 E2E).
- **Proxy Answer:** Approved. Splitting offline core/runner verification (`M-10`) from Windows/Ubuntu Edge + real Docker E2E (`M-11`) gives clean verification gates on both hosts.

## v1.0 — PR Lifecycle, 3-Attempt Repair Budget, Artifacts Tree & Safe Viewer, and Self-Signed HTTPS

### `talk-feature` Approval
- **Question / Gate:** Approve evolved `docs/design-docs/design.md` (v1.0, 2,819 words) and `AGENTS.md` for `C-08` `github` adapter/stand-in (`ARCHON_GITHUB_MODE=standin`), durable PR intent & crash reconciliation (`sessions_pull_requests`), CI/review polling releasing execution slot while `waiting`, persisted 3-attempt shared automatic repair budget (4th failure → `blocked`), head-SHA pinned merge, **PRs (n)** header dropdown + Home PR marks, **Files** merged collapsible artifact tree with collision renaming (`report-2.md`) & unlinked non-text/non-image entries, new-tab safe viewer `/sessions/<id>/files/<path>` (Markdown Preview/Code, static sandboxed HTML iframe Preview/Code with CSP blocking scripts & remote loads + new-tab links, syntax-highlighted code, inline images, 404 on path traversal & non-text/non-image, unredacted artifacts), optional self-signed HTTPS (`ARCHON_TLS_CERT`/`ARCHON_TLS_KEY`, `Secure` cookie), updated `A-01`/`A-01-DB-BOUNDARY`, and `A-09`.
- **Proxy Answer:** Approved as written with zero unconfirmed proposals. Live GitHub PR/push/merge writes and a real CA HTTPS certificate + domain are recorded as outstanding live proofs while deterministic stand-ins and self-signed TLS on Ubuntu `https://192.168.1.55:4343` verify every behavior end to end.

### `plan-feature` Design Blockers — HTML Sandbox Popups & Artifact Directory Scope
- **Question / Blocker:** (1) `<iframe sandbox="">` blocks `_blank` popups required by `ui-v1.0.md:103`; clarify how new-tab links work without weakening isolation. (2) Clarify whether the **Files** tree exposes entire Git worktrees or only SDK `session-state/<sdk-session-id>/files/` per `ui-v1.0.md:58`.
- **Proxy Answer:** Updated `docs/design-docs/design.md`: (1) use `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox">` (strictly no `allow-scripts`, no `allow-same-origin`, no `allow-forms`, no `allow-top-navigation`) with CSP `default-src 'none'; style-src 'unsafe-inline'; img-src data:;` and `target="_blank" rel="noopener noreferrer"` on links; (2) scope **Files** exclusively to `<ARCHON_ARTIFACTS_DIR>/<sdkSessionId>/files/` (default `<ARCHON_WORKTREES_DIR>/session-state/<sdkSessionId>/files/`) per `ui-v1.0.md` §7 so arbitrary worktree internals and `.git/` are never exposed unredacted.

### `plan-feature` Approval
- **Question / Gate:** Approve updated `docs/exec-plans/active/plan.md` with `M-12` (GitHub stand-in `C-08`, PR intent/reconciliation, polling, 3-attempt repair budget, head-SHA pinned merge), `M-13` (PRs dropdown, Home PR marks, SDK-only Files tree, safe new-tab viewer + Windows Edge E2E), and `M-14` (optional self-signed HTTPS, `Secure` cookies, and integrated Ubuntu LAN HTTPS + PostgreSQL + rootless Docker E2E).
- **Proxy Answer:** Approved. The three-milestone sequence cleanly separates PR backend/durability (`M-12`), UI & safe artifact viewer (`M-13`), and TLS + integrated Ubuntu E2E (`M-14`).

## v1.1 — Real GitHub OAuth Device Flow, Live GitHub REST/Git Adapter, and UI v1.0 Polish

### `talk-feature` Approval
- **Question / Gate:** Approve evolved `docs/design-docs/design.md` (v1.1, 2,867 words) and `AGENTS.md` for real GitHub OAuth Device Flow (`ARCHON_AUTH_MODE=device`, `ARCHON_GITHUB_CLIENT_ID`, no client secret, persistent PostgreSQL credentials in `identity_credentials`, owner-only `POST /api/admin/members`), real live GitHub REST + Git adapter (`ARCHON_GITHUB_MODE=live`, ephemeral author-token git clone/fetch/rebase/push, live PR creation/intent-marker reconciliation/CI & review status polling/head-SHA pinned merge), and UI v1.0 completeness polish (collapsible left sidebar + avatar menu, New session repository input, PR dropdown `owner/repo#number` + state + CI status + author + Open link).
- **Proxy Answer:** Approved as written with zero unconfirmed proposals. Updated Bob's live scratch repository reference to `dunalduck2/archon-lite-arena-bob` (`dunalduck2`, ID `371530974`) per coordinator update. Proceed to `plan-feature`.

### `plan-feature` Approval
- **Question / Gate:** Approve updated `docs/exec-plans/active/plan.md` with `M-15` (real GitHub OAuth Device Flow, persistent PG credentials, owner admission API, UI v1.0 polish) and `M-16` (live GitHub REST & Git adapter, remote worktree clone/push, PR reconciliation/polling/SHA-pinned merge, Windows Edge E2E).
- **Proxy Answer:** Approved. Proceed to `code-feature` for `M-15` and `M-16`.

## v1.2 — Real Live Copilot SDK Per-User Clients, Per-User `COPILOT_HOME` Artifacts & Live Tool Isolation

### `talk-feature` Approval
- **Question / Gate:** Approve evolved `docs/design-docs/design.md` (v1.2) and `AGENTS.md` for per-user `COPILOT_HOME` (`<ARCHON_COPILOT_HOMES_DIR>/<githubId>/`, `0700`, stripped host credential env vars), live `SessionConfig`/`ResumeSessionConfig` (`workingDirectory`, `configDirectory`, `availableTools` + `onPermissionRequest` blocking built-in host shell tools for `INV-6`, `onUserInputRequest` → `waiting`, `workspace.writeArtifact` scoped to `<authorCopilotHome>/session-state/<sdkSessionId>/files/`), `ARCHON_COPILOT_MODE=live` default in `device` mode, and `CopilotAuthError` per-user isolation.
- **Proxy Answer:** Approved as written with zero unconfirmed proposals. Proceed to `plan-feature`.

### `plan-feature` Design Blocker — `ask_user` in `availableTools`
- **Question / Blocker:** `@github/copilot-sdk@1.0.34` exposes `onUserInputRequest` via the built-in `ask_user` tool; may `availableTools` include `ask_user` as the sole additional built-in tool alongside the 15 bounded custom tools while denying all host shell/filesystem tools?
- **Proxy Answer:** Yes — updated `docs/design-docs/design.md` to allow `ask_user` as the sole built-in tool in `availableTools` alongside the 15 bounded custom tools, with `onPermissionRequest` continuing to deny all built-in host shell/filesystem tools (`INV-6`).

### `plan-feature` Approval
- **Question / Gate:** Approve updated `docs/exec-plans/active/plan.md` with `M-17` (`T-01` per-user SDK clients & auth isolation, `T-02` bounded `workspace.writeArtifact` & per-author `Files`, `T-03` live tool enforcement & `onUserInputRequest` questions, `T-04` live Alice/Bob Ubuntu deployment verification).
- **Proxy Answer:** Approved. Implement `T-01`..`T-03` via `code-feature` first, then run live Ubuntu deployment & Device Flow sign-in coordination for `T-04`.

## v2.1 - Requirement closure and independent Edge failures

- **Decision / Gate:** Evolve the existing design/plan to address the independent
  212-row review, rather than restart the design.
- **Proxy answer:** Approved M-19 UI conformance, M-20 GitHub observation,
  M-21 Memory updates, and parent-integrated durable write/recovery/FIFO work.
  Keep the requirement IDs and distinguish regression evidence from live proof.
- **Decision / Gate:** Non-root containers cannot edit host-owned worktrees.
- **Proxy answer:** Approved M-22 scoped/default POSIX ACL preparation using the
  actual mapped UID, private worktrees parents, and a trusted digest-pinned
  Git/build image. Keep the existing non-root, single-mount, network/socket/
  credential/resource restrictions. Missing mapping/ACL support blocks; there
  is no root, world-writable or host-command fallback.
- **Decision / Gate:** The SDK stops waiting after its default 60 seconds.
- **Proxy answer:** Wait explicitly until SDK completion or AbortSignal
  cancellation; preserve bounded individual command timeouts. Require the
  actual 75-second command, not only a virtual-clock regression.
- **Decision / Gate:** Restart the reviewed live service for these fixes.
- **Proxy answer:** Coordinator explicitly authorized this after its Edge test
  finished. Preserve PostgreSQL, credentials and cookie secret; prove the same
  Alice/Bob product-issued browser sessions survive. Do not restart during the
  next independent retest.
- **Human gates:** No new sign-in, third-account device code, shared-host reboot
  or GitHub-side Alice revoke is authorized. Keep these omissions explicit.

### Quota incident and isolated repository amendment

- **Question / blocker (`talk-feature`):** The existing design exceeds its
  3,000-word ceiling; may duplicated historical detail be compressed?
- **Proxy answer:** Yes. Preserve active contracts and target invariants,
  shorten repeated hardening/flow descriptions, and retain historical detail
  in existing snapshots. The amended design measures 2,994 words.
- **Decision / gate:** Approve design sections 7 and 8: staggered per-author
  polling, conditional GETs, provider backoff and an independent 900-cost
  local budget; an isolated reproducible test repository with required CI
  and a trusted, current-head delivery-note reviewer.
- **Proxy answer:** Approved. The local ledger is per process, not durable.
  Shared quota headers cannot establish exclusive attribution. Report raw
  request counts separately from shared-bucket Used changes.
- **Decision / gate:** May setup invite Bob and accept using his stored grant?
- **Proxy answer:** Coordinator explicitly authorized this scoped operation;
  validate Bob's identity and the exact c3 repository, never use another
  account. The acceptance and verified write access are recorded in evidence 28.
- **Decision / gate:** Reconfigure the running server and start new sign-ins?
- **Proxy answer:** Prepare files now, but do not redeploy during the independent
  retest. Keep the dedicated OAuth client ID configurable and batch Alice/Bob
  sign-in only after the new ID and setup are ready. The third-account and
  GitHub-side Copilot revoke steps remain human-gated.

### User-directed arena pause

- **Decision:** Finish only the current change, run tests, commit/push and stop.
- **Proxy answer:** Follow this stop boundary. Do not implement the proposed
  repository seed, change OAuth/configuration, start sign-ins/PRs or redeploy.
  Leave the existing HTTPS service and PostgreSQL running for the independent
  retest; report unfinished live proofs rather than manufacturing completion.

### Remaining-delivery resumption — 2026-12-22

- **Decision:** The user directed C3 to finish the other unfinished work;
  the coordinator explicitly released M-24/M-25 and other paused plan items.
- **Proxy answer:** Finish the approved existing design, not a new roadmap.
  Preserve the populated isolated test repository and its deployed
  `c3-node-tests` check contract; add trusted reviewer files through a
  protected operator setup PR rather than weakening main or replacing data.
- **Decision:** Leave :4343 unchanged until all code is complete, then deploy
  once, prove the result in Edge and freeze for independent retesting.
- **Proxy answer:** Keep the existing database, cookie secret and author
  grants. Reuse verified grants for machine-driven proofs; collect any truly
  human-only client-app/sign-in actions into one final batch.
- **Decision:** S4 is deferred.
- **Proxy answer:** Keep genuine service-side revocation **UNTESTED**. Never
  delete/revoke a stored or GitHub-side grant to manufacture a substitute.
- **Delivery clarification:** Optional independent local simplification and
  reviewer-model identity checks do not block this commit-only arena delivery.
  Preserve historical worker notes, but claim only reviews actually performed.

### Final human-only batch — 2026-12-22

- **Question:** Keep the working OAuth app or prepare a dedicated C3 app and
  joint Alice/Bob sign-ins after the frozen retest?
- **User answer:** "Keep current working app; defer migration." No public
  client ID was supplied. Leave configuration, grants and frozen build unchanged.
- **Question:** Is a third account available for signed-in nonmember proof?
- **User answer:** "Defer third-account sign-in."
- **Scope:** S4 was excluded from this batch and remains explicitly deferred
  and UNTESTED. No new consent, sign-in or revocation occurred.
