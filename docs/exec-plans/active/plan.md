# Archon-Lite Execution Plan

Status: draft

## Enforcement & Execution Summary

- **Current enforcement state:** Designed, not enforced. No application code, architecture linter, structural fixture tests, or CI gate exist yet. Enforcement begins only after `M-01` is implemented, passing locally, and wired into CI.
- **Specifications:** Target architecture, contracts (`C-01`..`C-10`), and invariants (`A-01`..`A-12`) live in `docs/design-docs/design.md`. Exact verification commands and positive/negative cases live in `docs/verification.md`.
- **Gate discipline:** `M-01` builds the executable enforcement harness first. Every subsequent milestone (`M-02`..`M-12`) must run `npm run lint:arch` and `npm run gate` repeatedly as part of its `Done when` criteria.

## Contract & Invariant Traceability

| ID | Milestone(s) |
|---|---|
| `A-01` (Dependency matrix & barrel encapsulation) | `M-01` (enforced on every milestone `M-02`..`M-12`) |
| `A-02` (Zero cloud/K8s SDKs, native addons, `.sh` scripts) | `M-01` (enforced on every milestone `M-02`..`M-12`) |
| `A-03` (Sessions-only scope, zero legacy Archon domains) | `M-01`, `M-09` |
| `A-04` (GitHub App `ghu_` OAuth, <=10 allowlist, CLI loopback guard, per-turn principal) | `M-02` (spike), `M-04` |
| `A-05` (4-role Postgres isolation, safe views, mandatory redaction) | `M-01` (static guard), `M-02` (spike), `M-03` |
| `A-06` (Hardened workspace sandbox, egress proxy, host bare mirror, `git bundle` helper) | `M-01` (static guard), `M-02` (spike), `M-05` |
| `A-07` (SDK `mode: "empty"`, tool allowlist, canonical `session_events` cross-user handoff) | `M-01` (static guard), `M-02` (spike), `M-08` |
| `A-08` (Generation-fenced Stop, async dual-reviewer gate, conditional push reconciliation) | `M-02` (spike), `M-05`, `M-08` |
| `A-09` (Scoped capability IPC for dual local MCPs, candidate-approval shared memory) | `M-01` (static guard), `M-02` (spike), `M-06`, `M-07` |
| `A-10` (Bounded `searchable_messages` unified search, optional versioned `pgvector` fallback) | `M-06`, `M-11` |
| `A-11` (Durable PR clock outbox, per-request ETag cache, shared causal autonomy budget) | `M-10` |
| `A-12` (Hardened single-tab Web UI, race-free SSE, safe `recovery_mode` restore) | `M-01` (static guard), `M-02` (spike), `M-03`, `M-09` |
| `C-01` (`shared-kernel`) | `M-02`, `M-12` (Linux keyfile adapter readiness) |
| `C-02` (`storage-core`) | `M-03` |
| `C-03` (`auth-principal`) | `M-04` |
| `C-04` (`sandbox-broker`) | `M-05`, `M-12` (allowlisted custom container images) |
| `C-05` (`search-memory`) | `M-06`, `M-11` (optional `pgvector` semantic layer) |
| `C-06` (`agent-orchestrator`) | `M-08` |
| `C-07` (`pr-clock`) | `M-10` |
| `C-08` (`mcp-servers`) | `M-07` |
| `C-09` (`http-web-api`) | `M-09`, `M-10` (PR clock strip wiring) |
| `C-10` (`daemon-app`) | `M-09`, `M-10` (PR clock lifecycle), `M-12` (optional ACP boundary) |

## Milestones

### `M-01` — Executable Enforcement Harness, Project Scaffold & CI Gate
- **Depends on:** None
- **Owns:** `package.json`, `tsconfig.json`, `vitest.config.ts`, `docker-compose.yml`, `scripts/arch-lint.ts`, `tests/arch/`, `.github/workflows/ci.yml`
- **Covers:** Static enforcement harness for `A-01`, `A-02`, `A-03` and static AST/config guards for `A-05` (no `pg` outside `src/storage/`), `A-06` (no `/var/run/docker.sock` or host `git` on workspace paths), `A-07` (no SDK init omitting `mode: "empty"`), `A-09` (no raw SQL tool in `src/mcp/`), and `A-12` (no raw HTML bypass in `src/web/`).
- **Work:**
  - Initialize Node.js 24 TypeScript project (`package.json`, `tsconfig.json`, Vitest) using pure-JS `pg` and pinned `@github/copilot-sdk` with zero Azure/cloud or Kubernetes/AKS packages (`@azure/*`, `@kubernetes/client-node`), zero K8s manifests, zero native DB addons, and zero `.sh` scripts.
  - Add `docker-compose.yml` running pinned `pgvector/pgvector:pg16` on an isolated `archon-db` Docker network published exclusively to `127.0.0.1`.
  - Implement `scripts/arch-lint.ts` statically enforcing the exact 10-component dependency matrix & barrel-only imports (`A-01`), forbidden packages/K8s manifests/addons/`.sh` files (`A-02`), forbidden legacy Archon domains (`A-03`), and static security AST/config guards (`A-05`, `A-06`, `A-07`, `A-09`, `A-12`). Diagnostics must print rule ID, file/line, and remediation.
  - Create positive and negative structural fixture tests in `tests/arch/arch-lint.test.ts` proving valid structures pass and every forbidden rule family fails with the expected diagnostic.
  - Wire `npm run lint:arch`, `npm run typecheck`, `npm run test:arch`, and the composite repository gate `npm run gate` plus `.github/workflows/ci.yml`.
- **Done when:**
  - `npm run lint:arch` exits 0 on the repository.
  - `npx vitest run tests/arch/arch-lint.test.ts` passes all positive fixtures and confirms every negative fixture fails with its exact `A-XX` diagnostic, location, and remediation.
  - `npm run gate` passes locally and CI workflow is valid.

### `M-02` — Shared Kernel (`C-01`) & Phase 0 Windows Validation Spikes
- **Depends on:** `M-01`
- **Owns:** `src/shared/`, `tests/unit/shared/`, `tests/spikes/`
- **Covers:** `C-01` and Phase 0 Windows validation spikes for `A-04`, `A-05`, `A-06`, `A-07`, `A-08`, `A-09`, `A-12`.
- **Work:**
  - Implement `src/shared/index.ts` (`C-01`): domain types and runtime boundary schemas, deterministic `redactSensitive()` engine, generation lease & capability token claim types, typed `ArchonError` hierarchy, and `SecretKeyProvider` interface with Windows DPAPI + portable encrypted key escrow implementation (and Linux `0600`/systemd adapter contract).
  - Execute and codify the 4 Phase 0 validation spikes on Windows:
    1. GitHub App `ghu_` OAuth + `@github/copilot-sdk` `mode: "empty"` + `A -> B -> A` cross-user handoff spike.
    2. Docker Desktop WSL2 named-volume sandbox + host bare mirror + read-only `--network=none` helper `git bundle` export + Stop/push race + egress block spike.
    3. Async auto-review + conditional push + SSE replay/approval race spike.
    4. Postgres 4-role isolation + dual-MCP capability IPC + encrypted restore into `recovery_mode` spike.
- **Done when:**
  - `npx vitest run tests/unit/shared/shared-kernel.test.ts` passes positive and negative cases for `C-01`.
  - All 4 Windows validation spikes pass and document any platform quirks in the `Progress log`.
  - `npm run lint:arch` and `npm run gate` pass with zero warnings or bypassed rules.

### `M-03` — Storage Core (`C-02`): 4-Role Postgres, Safe Views, Canonical Event Log & Recovery-Mode Restore (Phase 1 Preview)
- **Depends on:** `M-02`
- **Owns:** `src/storage/`, `db/migrations/`, `tests/integration/storage/`
- **Covers:** `C-02`, `A-05`, `A-12` (`recovery_mode` restore).
- **Work:**
  - Author idempotent SQL migrations creating non-login schema owner, 4 least-privilege roles (`archon_migrator`, `archon_app`, `archon_search_mcp_ro`, `archon_memory_mcp`), revoking `PUBLIC` grants, and creating core tables (`sessions`, `session_events`, `searchable_messages`, `memories`, `memory_revisions`, `user_credentials`, `broker_operations`, `audit_log`, `system_state`, `pr_watches`, `pr_observations`, `pending_session_deliveries`, `wake_timers`, `github_http_cache`) plus explicit safe views excluding `user_credentials` and raw `payload_jsonb`.
  - Enforce append-only triggers/permissions on `memory_revisions` and `audit_log` for runtime roles.
  - Implement `src/storage/index.ts` (`C-02`): role-isolated pure-JS `pg` pools, serialized per-session `seq` event log with mandatory `shared-kernel` redaction and bounded `searchable_messages` materialization, AES-256-GCM credential storage, and encrypted DB+role backup/restore that always boots into `recovery_mode` (disclosing uncommitted workspace volume exclusion unless quiesced volume backup is enabled).
- **Done when:**
  - `npx vitest run tests/integration/storage/role-isolation.test.ts tests/integration/storage/storage-core.test.ts` passes all positive and negative checks for `A-05`, `A-12` (restore), and `C-02`.
  - `npm run lint:arch` and `npm run gate` pass.

### `M-04` — Auth & Principal Engine (`C-03`): GitHub App `ghu_` OAuth, <=10 Allowlist & Scoped Capabilities (Phase 1 Preview)
- **Depends on:** `M-03`
- **Owns:** `src/auth/`, `tests/integration/auth/`
- **Covers:** `C-03`, `A-04`.
- **Work:**
  - Implement GitHub App user-to-server OAuth (`ghu_`) with browser-bound `state`, S256 PKCE, and fail-closed allowlist of <=10 immutable numeric `github_user_id`s.
  - Implement single-flight CAS token refresh over encrypted `user_credentials` (ready for expiring tokens) and hard-refuse `AUTH_MODE=cli` unless bound strictly to `127.0.0.1` in explicit single-user dev mode.
  - Implement per-turn principal resolution with live GitHub repository-access verification and isolated `COPILOT_HOME/<github_user_id>` paths.
  - Implement short-lived audience/operation-scoped daemon capability token issuance, verification, and Stop/handoff revocation `(actor, session_id, generation, audience, expiry)`.
- **Done when:**
  - `npx vitest run tests/integration/auth/auth-principal.test.ts` passes all positive and negative checks for `A-04` and `C-03`.
  - `npm run lint:arch` and `npm run gate` pass.

### `M-05` — Sandboxed Workspace Manager & Host Git/GitHub Broker (`C-04`) (Phase 1 Preview)
- **Depends on:** `M-04`
- **Owns:** `src/sandbox/`, `docker/workspace/`, `tests/integration/sandbox/`
- **Covers:** `C-04`, `A-06`, `A-08` (generation-fenced Stop, conditional push, GitHub write reconciliation).
- **Work:**
  - Author hardened non-root Linux `docker/workspace/Dockerfile` (`sudo` purged, `git` installed, minimal toolchain).
  - Define the small internal `WorkspaceRuntime` interface (`start`, `exec`, `stop`, `exportBundle`, `remove`) inside `src/sandbox/` with `DockerWorkspaceRuntime` as the sole v1 implementation (zero Kubernetes/AKS dependencies; optional runtime injection within `sandbox-broker` for testing and a clean future AKS/Kubernetes plug-in seam while keeping barrel-only exports in `src/sandbox/index.ts`).
  - Implement per-session container lifecycle via `DockerWorkspaceRuntime` enforcing every `A-06` invariant (`--cap-drop=ALL`, `no-new-privileges`, CPU/RAM/PID/disk/timeout limits, zero Docker socket, zero host/DB/GitHub creds or `COPILOT_HOME`, default `--network=none` + opt-in internal network with connect-time validated egress proxy blocking RFC1918, metadata, loopback, and Docker gateway).
  - Implement Docker named-volume standalone Git clone at `/workspace` plus host-owned bare mirror using sanitized Git config and repo-bound credentials.
  - Implement `WorkspaceRuntime.exportBundle` via a read-only `--network=none` helper container emitting `git bundle` + complete changed-file manifest (modes, symlinks, binaries, submodules, LFS), independent validation in an isolated broker staging repo (disclosing excluded files), generation-fenced Stop hard-kill/revocation (`WorkspaceRuntime.stop` / `remove`), feature-ref-only conditional remote-ref push, and `prepared -> dispatched -> confirmed | uncertain` GitHub reconciliation.
- **Done when:**
  - `npx vitest run tests/integration/sandbox/sandbox-broker.test.ts` passes all positive and negative checks for `A-06`, `A-08` (Stop/push reconciliation), and `C-04`, including `WorkspaceRuntime` lifecycle contract verification (`start`, `exec`, `stop`, `exportBundle`, `remove`) with both `DockerWorkspaceRuntime` and an injected mock/stub runtime enforcing `A-06` policies.
  - `npm run lint:arch` and `npm run gate` pass.

### `M-06` — Unified Lexical Search, Candidate-Approval Memory & Capability IPC (`C-05`) (Phase 1 Preview)
- **Depends on:** `M-04`
- **Owns:** `src/search/`, `tests/integration/search/`
- **Covers:** `C-05`, `A-09` (capability IPC & candidate-approval memory), `A-10` (lexical baseline).
- **Work:**
  - Implement daemon-owned unified search over materialized bounded `searchable_messages` and `memories` using weighted `tsvector` + escaped literal/exact-identifier match + `pg_trgm` with parent-session deduplication (querying via `archon_search_mcp_ro` / safe views).
  - Implement shared memory lifecycle via `archon_memory_mcp` / `archon_app`: agent creates/edits enter as `candidate` with append-only `memory_revisions`, excluded from default agent retrieval until 1-click human `approved` (edits reset approval; candidate/archived items remain explicitly inspectable; `archive` is separated from privileged `secret-remediation`).
  - Implement protected daemon IPC server authenticating every request via `auth-principal` capability tokens `(actor, session_id, generation, audience, expiry)` revalidated at commit time.
- **Done when:**
  - `npx vitest run tests/integration/search/unified-search.test.ts tests/integration/search/search-memory.test.ts` passes all positive and negative checks for `A-09`, `A-10` (lexical baseline), and `C-05`.
  - `npm run lint:arch` and `npm run gate` pass.

### `M-07` — Dual Thin Local MCP Servers (`C-08`) (Phase 1 Preview)
- **Depends on:** `M-06`
- **Owns:** `src/mcp/`, `tests/integration/mcp/`
- **Covers:** `C-08`, `A-09`.
- **Work:**
  - Implement thin `archon-postgres-mcp` and `archon-memory-mcp` Node MCP interfaces forwarding structured tool calls over protected daemon IPC to `search-memory` using short-lived capability tokens (never tool args, never raw SQL, never importing `storage-core`).
  - Verify capability revocation immediately takes effect on session Stop, handoff, or expiry.
- **Done when:**
  - `npx vitest run tests/integration/mcp/mcp-capability-memory.test.ts tests/integration/mcp/mcp-servers.test.ts` passes all positive and negative checks for `A-09` and `C-08`.
  - `npm run lint:arch` and `npm run gate` pass.

### `M-08` — Host-Orchestrated SDK Harness & Async Dual-Reviewer Gate (`C-06`) (Phase 1 Preview)
- **Depends on:** `M-05`, `M-06`
- **Owns:** `src/orchestrator/`, `tests/integration/orchestrator/`
- **Covers:** `C-06`, `A-07`, `A-08`.
- **Work:**
  - Implement `@github/copilot-sdk` session lifecycle strictly in `mode: "empty"` with explicit `availableTools` routing workspace commands/files to `sandbox-broker` and search/memory MCPs with per-turn scoped capability tokens.
  - Implement per-turn principal/epoch/checkpoint validation: same-owner resume vs cross-user (`A -> B`) / post-crash fresh SDK session initialized via visible, bounded `session_events` reconstruction.
  - Implement generation-fenced `Stop` coordination, race-free replay/live event stream subscription, and `recovery_mode` mutation gating/reconciliation orchestration.
  - Implement async `publish_changes` (`review_queued`) -> frozen immutable `ReviewManifest` -> parallel read-only `code-reviewer` + `security-reviewer` SDK sessions with strict JSON schema + contradiction checks (fail-closed `incomplete` on truncation/unreadable files/timeout/model fallback), workflow-wide feedback budget (human-reset only), and human-approved (or audited manifest-bound override) conditional publication.
- **Done when:**
  - `npx vitest run tests/integration/orchestrator/sdk-handoff.test.ts tests/integration/orchestrator/review-publish-stop.test.ts tests/integration/orchestrator/agent-orchestrator.test.ts` passes all positive and negative checks for `A-07`, `A-08`, and `C-06`.
  - `npm run lint:arch` and `npm run gate` pass.

### `M-09` — Single-Tab Session Web UI (`C-09`) & Composition Root (`C-10`) (Phase 1 Preview Complete)
- **Depends on:** `M-07`, `M-08`
- **Owns:** `src/web/`, `src/app/`, `tests/integration/web/`, `tests/integration/app/`
- **Covers:** `C-09`, `C-10`, `A-03`, `A-12`.
- **Work:**
  - Implement `src/web/index.ts` (`C-09`): OAuth login routes, Session REST & race-free SSE replay/live handoff endpoints (with bounded replay + resync directive), Unified Search (`All | Sessions | Memories`), Memory Drawer (inspect/approve/edit/archive candidates), inline auto-review cards, approval/override banners, Stop button, and `recovery_mode` banner.
  - Enforce web security hardening: raw HTML disabled, sanitized Markdown/URLs, automatic remote media blocked, strict CSP + `frame-ancestors 'none'`, CSRF + `Host`/`Origin` validation, and LAN HTTPS TLS config.
  - Implement `src/app/index.ts` (`C-10`): CLI/service entrypoints (`daemon`, `migrate`, `backup`, `restore`, `mcp-postgres`, `mcp-memory`) wiring OS key provider, Postgres pools, `recovery_mode` startup checks, capability IPC server, and `http-web-api`.
- **Done when:**
  - `npx vitest run tests/integration/web/web-security-recovery.test.ts tests/integration/web/http-web-api.test.ts tests/integration/app/daemon-app.test.ts` passes all positive and negative checks for `A-03`, `A-12`, `C-09`, and `C-10`.
  - `npm run lint:arch` and `npm run gate` pass.

### `M-10` — Durable PR Progress Clock & Wake Timers (`C-07`) (Phase 2 Feature-Complete v1)
- **Depends on:** `M-09`
- **Owns:** `src/pr-clock/`, `src/web/` (PR clock strip wiring), `src/app/` (scheduler lifecycle), `tests/integration/pr-clock/`
- **Covers:** `C-07`, `A-11`.
- **Work:**
  - Implement `src/pr-clock/index.ts` (`C-07`) over `pr_watches`, `pr_observations`, `pending_session_deliveries` (transactional outbox), `wake_timers`, and per-request `github_http_cache` keyed by `(principal/auth_epoch, endpoint, query, page, api_version)`.
  - Compute full PR readiness states (`pending | blocked | unknown | no_checks_reported | github_reports_ready`) across check runs, legacy commit statuses, required checks, reviews, unresolved threads, draft state, and conflicts.
  - Suppress only broker-posted comment IDs/markers (retaining human and Copilot Code Review comments), default to `notify_only`, enforce explicit revocable principal authorization + shared causal autonomy budget for opt-in autonomous repair and wake timers, and implement Windows sleep/reboot/logout catch-up polling.
  - Wire PR clock strip into `http-web-api` and scheduler startup/recovery gating into `daemon-app`.
- **Done when:**
  - `npx vitest run tests/integration/pr-clock/pr-clock.test.ts` passes all positive and negative checks for `A-11` and `C-07`.
  - `npm run lint:arch` and `npm run gate` pass.

### `M-11` — Optional Versioned `pgvector` Semantic Search Layer (`C-05` Extension) (Phase 2 Feature-Complete v1)
- **Depends on:** `M-10`
- **Owns:** `src/search/` (embedding worker & cosine query), `tests/integration/search/`
- **Covers:** `C-05`, `A-10` (semantic layer & lexical fallback).
- **Work:**
  - Add async local embedding pipeline supporting Ollama (`truncate: false`) and local ONNX with versioned `embedding_profile` metadata and exact cosine similarity search over `pgvector` (deferring HNSW until corpus size requires it).
  - Merge semantic scores with lexical search while preserving parent-session deduplication and guaranteeing graceful lexical fallback with visible freshness status whenever the embedding worker is disabled, lagging, or rejects oversized chunks.
- **Done when:**
  - `npx vitest run tests/integration/search/unified-search.test.ts` passes both lexical and semantic positive/negative cases (including `truncate: false` oversize handling and lexical fallback freshness status) for `A-10` and `C-05`.
  - `npm run lint:arch` and `npm run gate` pass.

### `M-12` — v1 Hardening, Allowlisted Custom Images, Linux v1.1 Key Provider & Optional ACP Boundary
- **Depends on:** `M-11`
- **Owns:** `src/shared/` (Linux keyfile/systemd provider), `src/sandbox/` (allowlisted custom images), `src/app/` (optional ACP adapter boundary hook), `tests/integration/`
- **Covers:** Final end-to-end verification of `C-01`..`C-10` and `A-01`..`A-12`, Linux v1.1 secret-provider readiness, allowlisted custom workspace images, and optional ACP adapter extension point.
- **Work:**
  - Implement and test the Linux `0600` keyfile / systemd `LoadCredential` `SecretKeyProvider` adapter alongside the Windows DPAPI + portable key escrow provider.
  - Add allowlisted custom workspace image configuration in `sandbox-broker` routed through `WorkspaceRuntime` / `DockerWorkspaceRuntime` preserving every `A-06` container hardening invariant (`--cap-drop=ALL`, non-root, no `sudo`, no Docker socket, no creds) and `A-02` (zero K8s/cloud SDKs in v1).
  - Define and test the optional ACP adapter registration hook in `daemon-app` without widening internal component boundaries.
  - Run the complete end-to-end verification matrix across all invariants (`A-01`..`A-12`) and contracts (`C-01`..`C-10`).
- **Done when:**
  - Every verification command in `docs/verification.md` passes.
  - `npm run lint:arch` and `npm run gate` pass cleanly on CI and locally.

## Progress log

- `2026-12-11` — Initialized the 5 planning artifacts (`AGENTS.md`, `ARCHITECTURE.md`, `docs/design-docs/design.md`, `docs/exec-plans/active/plan.md`, `docs/verification.md`) from the signed-off Archon-Lite architecture. Status remains `draft`; architecture is designed, not enforced until `M-01` is implemented and passing.
- `2026-12-11` — `PLAN UPDATED IN PLACE`: Scoped `C-04` (`sandbox-broker`) container lifecycle behind an internal `WorkspaceRuntime` interface (`start`, `exec`, `stop`, `exportBundle`, `remove`) with `DockerWorkspaceRuntime` as the sole v1 implementation (clean plug-in seam for a future AKS/Kubernetes runtime without adding a new component or widening the 10-component dependency graph). Tightened `A-02`, `A-06`, `C-04`, `M-01`, `M-05`, `M-12`, and `docs/verification.md` to confirm zero Kubernetes/AKS SDKs or manifests in v1 (`@kubernetes/client-node`, `@azure/*`) and verify `WorkspaceRuntime` contract enforcement across `DockerWorkspaceRuntime` and injected mock/stub runtimes. Status remains `draft`; designed, not enforced.
