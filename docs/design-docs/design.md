# Archon-Lite Target Architecture & Component Design

This document specifies the target architecture, directory layout, component dependency graph, data flows, invariants (`A-01`..`A-12`), and component contracts (`C-01`..`C-10`) for **Archon-Lite**. For current execution, approval, and enforcement state, see `docs/exec-plans/active/plan.md`. For executable verification checks, see `docs/verification.md`.

## Product Scope & Operational Boundaries

Archon-Lite is a compact, local-first, sessions-only coding-agent harness replacing cloud-bound Archon deployments:

- **Zero cloud platform or Kubernetes dependencies in v1:** No Azure Key Vault, Azure AI Search, Entra/Microsoft Auth, Event Hubs, App Insights, ACR, Azure Postgres, or Kubernetes/AKS SDKs/manifests (`@kubernetes/client-node`, `@azure/*`).
- **Local OSS Postgres + `pgvector` + dual local MCPs:** Local PostgreSQL 16+ (`pgvector` + `tsvector` + `pg_trgm`) on an isolated `archon-db` Docker network bound only to `127.0.0.1`, paired with `archon-postgres-mcp` and `archon-memory-mcp`.
- **Up to 10 allowlisted GitHub users, shared visibility, no projects/teams:** GitHub App user-to-server OAuth (`ghu_`) with shared read/search visibility across all sessions and memories, strict per-turn actor authority, and zero Project, Team, Arc, or non-coding tabs/tools.
- **Custom harness capabilities:** Host-orchestrated `@github/copilot-sdk` (`mode: "empty"`), auto-triggered parallel review subagents (`code-reviewer` + `security-reviewer`), durable PR progress clock and wake timers, unified human + agent search, and hardened container execution with working local `git`.
- **Explicit operational boundaries:**
  - Workspace containers are always Linux containers (Docker Desktop WSL2 on Windows v1; native Docker Engine on Linux v1.1); never silently fall back to Windows host shell execution. Container lifecycle (`start`, `exec`, `stop`, `exportBundle`, `remove`) is isolated behind a small internal `WorkspaceRuntime` interface inside `sandbox-broker`, with `DockerWorkspaceRuntime` as the sole v1 implementation—adding zero Kubernetes/AKS complexity or dependencies now while providing a clean plug-in seam for a future AKS/Kubernetes workspace runtime.
  - "Local-first" refers to local storage, search, MCPs, and workspace execution; Copilot inference still transmits redacted session context to GitHub/model providers.
  - Windows PR progress clocks and wake timers run only while the host machine, Docker Desktop, and service account are active; catch-up reconciliation runs on wake/startup.
  - Only the thin secret-key provider differs by OS (Windows user-scoped DPAPI + portable encrypted key escrow vs. Linux service-readable `0600` keyfile / systemd `LoadCredential`).

## Target Directory Tree

```text
archon-lite/
  AGENTS.md
  ARCHITECTURE.md
  package.json                    # Node.js 24 TypeScript manifest (pure-JS pg, pinned @github/copilot-sdk)
  tsconfig.json                   # Strict TypeScript config with path/barrel enforcement
  docker-compose.yml              # Pinned pgvector/pgvector:pg16 on isolated archon-db network (127.0.0.1 only)
  docker/
    workspace/
      Dockerfile                  # Hardened non-root Linux workspace image (sudo purged, git installed)
  db/
    migrations/                   # Idempotent SQL migrations (4 roles, safe views, tables, indexes)
  scripts/
    arch-lint.ts                  # Custom architecture linter enforcing static A-XX rules
  src/
    shared/                       # C-01 shared-kernel: schemas, redaction, lease/capability types, OS key provider
      index.ts
    storage/                      # C-02 storage-core: 4-role pg pools, migrations, safe views, event log, backup/restore
      index.ts
    auth/                         # C-03 auth-principal: GitHub App ghu_ OAuth, PKCE, <=10 allowlist, CAS refresh, capabilities
      index.ts
    sandbox/                      # C-04 sandbox-broker: internal WorkspaceRuntime seam (DockerWorkspaceRuntime in v1), egress proxy, bare mirror, git bundle helper, reconciliation
      index.ts                    # Barrel export only (WorkspaceRuntime interface and DockerWorkspaceRuntime stay encapsulated inside C-04)
    search/                       # C-05 search-memory: unified lexical/pgvector search, candidate memories, capability IPC server
      index.ts
    orchestrator/                 # C-06 agent-orchestrator: SDK harness (mode: empty), cross-user handoff, dual-reviewer gate
      index.ts
    pr-clock/                     # C-07 pr-clock: pr_watches, observations, outbox, wake timers, ETag cache, autonomy budget
      index.ts
    mcp/                          # C-08 mcp-servers: thin archon-postgres-mcp and archon-memory-mcp IPC clients
      index.ts
    web/                          # C-09 http-web-api: single-tab Session UI, SSE replay/live handoff, CSP/CSRF/Markdown security
      index.ts
    app/                          # C-10 daemon-app: composition root, CLI commands, startup recovery_mode gating
      index.ts
  tests/
    arch/                         # Positive & negative architecture linter fixture tests
    spikes/                       # Windows validation spikes (auth/SDK, Docker bundle, review/SSE, Postgres/MCP)
    unit/                         # Component unit tests
    integration/                  # Docker + Postgres + MCP + HTTP/SSE integration tests
  docs/
    design-docs/design.md
    exec-plans/active/plan.md
    verification.md
```

## Component Dependency Diagram

Every node below uses the exact component name from the unified Components and contracts table, and every directed arrow `Caller --> Callee` matches the `Callers (allowed importers)` column 1-to-1.

```mermaid
flowchart TD
  daemon-app["daemon-app"] --> http-web-api["http-web-api"]
  daemon-app --> mcp-servers["mcp-servers"]
  daemon-app --> pr-clock["pr-clock"]
  daemon-app --> agent-orchestrator["agent-orchestrator"]
  daemon-app --> search-memory["search-memory"]
  daemon-app --> sandbox-broker["sandbox-broker"]
  daemon-app --> auth-principal["auth-principal"]
  daemon-app --> storage-core["storage-core"]
  daemon-app --> shared-kernel["shared-kernel"]

  http-web-api --> pr-clock
  http-web-api --> agent-orchestrator
  http-web-api --> search-memory
  http-web-api --> auth-principal
  http-web-api --> shared-kernel

  mcp-servers --> search-memory
  mcp-servers --> shared-kernel

  pr-clock --> agent-orchestrator
  pr-clock --> auth-principal
  pr-clock --> storage-core
  pr-clock --> shared-kernel

  agent-orchestrator --> search-memory
  agent-orchestrator --> sandbox-broker
  agent-orchestrator --> auth-principal
  agent-orchestrator --> storage-core
  agent-orchestrator --> shared-kernel

  search-memory --> auth-principal
  search-memory --> storage-core
  search-memory --> shared-kernel

  sandbox-broker --> auth-principal
  sandbox-broker --> storage-core
  sandbox-broker --> shared-kernel

  auth-principal --> storage-core
  auth-principal --> shared-kernel

  storage-core --> shared-kernel
```

## Key Data Flows

### 1. Authenticated Coding Turn & Cross-User Handoff
1. User authenticates via `http-web-api` -> `auth-principal` (GitHub App `ghu_` OAuth with browser-bound `state`, S256 PKCE, and fail-closed <=10 numeric `github_user_id` allowlist).
2. User submits a prompt to an active session. `http-web-api` invokes `agent-orchestrator`, which requests a live repo-access check and decrypted acting-user credential from `auth-principal` plus an isolated `COPILOT_HOME/<github_user_id>` path.
3. `agent-orchestrator` acquires a monotonic `generation` lease in `storage-core` and checks whether the acting principal/epoch/checkpoint matches the prior turn. Same-owner turns may resume SDK state; cross-user (`A -> B`) or post-crash turns start a fresh SDK session initialized with a visible, bounded reconstruction handoff from canonical `session_events`.
4. The `@github/copilot-sdk` session runs in `mode: "empty"` with an explicit `availableTools` allowlist. Workspace file/command tool calls route to `sandbox-broker`, which executes inside the session's hardened Linux container on its Docker named volume `/workspace`.
5. All command outputs, diffs, tool calls, and thoughts pass through `shared-kernel` redaction before entering the SDK, before persisting to `session_events` / `searchable_messages` in `storage-core`, and before streaming via race-free SSE replay/live handoff in `http-web-api`.
6. Pressing **Stop** serializes against `sandbox-broker` dispatch, bumps `generation`, revokes active MCP capability tokens, hard-stops the workspace container, cancels un-dispatched operations, and marks any already-dispatched GitHub writes `uncertain` until reconciled.

### 2. Host-Brokered Async Auto-Review & Conditional Publish
1. Calling `publish_changes` journals a `broker_operations` entry and immediately returns `review_queued` (avoiding SDK tool timeouts).
2. At turn boundary, `agent-orchestrator` asks `sandbox-broker` to hard-stop the workspace container and run a short-lived credential-free `--network=none` read-only helper container against the named volume to inspect dirty/untracked files and emit a `git bundle` + complete changed-file manifest (modes, symlinks, binaries, submodules, LFS).
3. `sandbox-broker` validates the bundle in an isolated host staging repo cloned from the broker-owned bare mirror (never running host `git` on container-writable `.git`) and discloses any excluded workspace files.
4. `agent-orchestrator` freezes an immutable review manifest (`github_host`, `github_repo_id`, source/target refs, `head_sha`, `base_sha`, `merge_base_sha`, three-dot diff + changed-file manifest digest, policy/prompt versions, requested/actual models, actor, generation, expiry) and runs parallel read-only `code-reviewer` + `security-reviewer` SDK sessions (`mode: "empty"`) with strict JSON schema + contradiction checks (fail-closed `incomplete` on truncation, unreadable files, timeout, or model fallback).
5. Findings feed back to the coding session within a workflow-wide budget (reset only by human action). Once clean (or under an audited manifest-bound human override), human approval triggers feature-ref-only conditional push (`--force-with-lease` / expected remote ref) and `prepared -> dispatched -> confirmed | uncertain` reconciliation against GitHub.

### 3. Unified Search, Dual Local MCPs & Candidate Memory Lifecycle
1. `agent-orchestrator` requests short-lived audience/operation-scoped capability tokens `(actor, session_id, generation, audience, expiry)` from `auth-principal` for `archon-postgres-mcp` and `archon-memory-mcp`.
2. Thin MCP processes in `mcp-servers` expose structured search and memory tools (zero raw SQL tools) and forward requests with capability tokens over protected daemon IPC to `search-memory`.
3. `search-memory` revalidates capability tokens via `auth-principal` (failing closed on Stop, handoff, expiry, or audience mismatch) and queries `storage-core` using role-specific pools (`archon_search_mcp_ro` for reads over safe views/materialized `searchable_messages`; `archon_memory_mcp` for memory mutations).
4. Agent-written or agent-edited memories enter as `candidate` (immediately visible to all <=10 humans in the Memory Drawer, excluded from default agent retrieval until 1-click human `approved`; edits reset approval; `archive` is distinct from privileged `secret-remediation`).
5. Unified search runs lexical (`tsvector` + escaped exact-identifier + `pg_trgm`) with parent-session deduplication, optionally augmented by versioned `pgvector` exact cosine search (Ollama `truncate: false` or local ONNX) with automatic lexical fallback and visible freshness status.

### 4. Durable PR Progress Clock & Wake Timers
1. `pr-clock` polls tracked PRs in `pr_watches` using per-request ETag entries in `github_http_cache` keyed by `(principal/auth_epoch, endpoint, query, page, api_version)`.
2. Observations are stored in `pr_observations` with full readiness state (`pending | blocked | unknown | no_checks_reported | github_reports_ready`), suppressing only broker-posted comment IDs/markers while retaining human and Copilot Code Review feedback.
3. State transitions enqueue transactional deliveries in `pending_session_deliveries` and scheduled `wake_timers`. Default mode is `notify_only`; opt-in autonomous repair requires explicit revocable principal authorization and shares a causal autonomy budget with `wake_timers`.

## Architecture Invariants (`A-01`..`A-12`)

- **`A-01` Acyclic Component Dependency Matrix & Barrel Encapsulation:** Every cross-component import under `src/` must satisfy the exact `Callers (allowed importers)` matrix in the Components and contracts table, import solely from `src/<component>/index.ts` (no deep internal imports), and preserve an acyclic graph. `http-web-api` and `mcp-servers` may never import `storage-core` or `sandbox-broker` directly.
- **`A-02` Zero Cloud/Kubernetes SDKs, Native Database Addons, or Shell Scripts:** `package.json` and `src/` must contain zero Azure/cloud or Kubernetes/AKS packages (`@azure/*`, `@kubernetes/client-node`, Entra/MSAL, Event Hubs, App Insights, Azure AI Search), zero Kubernetes manifests in v1, zero native DB addons (`better-sqlite3`, `libpg-query`), and zero `.sh` scripts. Runtime stays pure Node.js 24 TypeScript + pinned `@github/copilot-sdk` + pure-JS `pg`, with `DockerWorkspaceRuntime` as the sole v1 `WorkspaceRuntime` implementation.
- **`A-03` Sessions-Only Domain Scope:** Removed legacy Archon domains (`project`, `team`, `arc`, `flint`, `mnemos`, `paper-analysis`, `voice`, `meetings`, `triggers`, `apps`, `showcase`, `notebooks`, `videos`, `datasets`) must not exist as components, API routes, DB tables, or UI tabs.
- **`A-04` Fail-Closed GitHub App Auth, <=10 Allowlist, Loopback CLI Guard & Per-Turn Principal Isolation:** `auth-principal` must enforce GitHub App `ghu_` OAuth with browser-bound `state` and S256 PKCE, fail-closed allowlist of <=10 immutable numeric `github_user_id`s, single-flight CAS refresh, hard refusal of `AUTH_MODE=cli` unless bound strictly to `127.0.0.1` in explicit single-user dev mode, live per-turn repo-access checks, and isolated `COPILOT_HOME/<github_user_id>`.
- **`A-05` 4-Role Least-Privilege Postgres Isolation & Mandatory Redaction:** All SQL/pool access resides exclusively in `storage-core` using 4 least-privilege roles (`archon_migrator`, `archon_app`, `archon_search_mcp_ro`, `archon_memory_mcp`) with `PUBLIC` revoked, safe views hiding `user_credentials` and raw `payload_jsonb`, append-only `memory_revisions`/`audit_log` for runtime roles, Postgres unreachable from workspace containers (`127.0.0.1` host-only on `archon-db`), and mandatory `shared-kernel` redaction before SDK input, Postgres persistence, or SSE output.
- **`A-06` Hardened Workspace Sandbox & Host-Only Git/GitHub Broker:** `sandbox-broker` isolates workspace lifecycle operations (`start`, `exec`, `stop`, `exportBundle`, `remove`) behind a small internal `WorkspaceRuntime` interface (`DockerWorkspaceRuntime` is the sole v1 implementation; future AKS/Kubernetes runtimes plug in behind this seam). Every `WorkspaceRuntime` implementation must enforce non-root Linux containers with `sudo` purged, `--cap-drop=ALL`, `no-new-privileges`, CPU/RAM/PID/disk/timeout limits, zero Docker socket mounts, zero host/DB/GitHub credentials or `COPILOT_HOME`, and default `--network=none` (opt-in internal network requires connect-time validated egress proxy blocking RFC1918, metadata, loopback, and Docker gateway). Host `git` never touches container-writable `.git`; `exportBundle` uses a short-lived credential-free `--network=none` read-only helper emitting `git bundle` + changed-file manifest validated in an isolated broker staging repo.
- **`A-07` SDK `mode: "empty"` Tool Allowlist & Canonical Event-Log Handoff:** Every `@github/copilot-sdk` session (create, resume, and reviewers) must run in `mode: "empty"` with an explicit `availableTools` allowlist. Same-owner SDK resume requires matching epoch, principal, and checkpoint; cross-user (`A -> B`) or post-crash turns start a fresh SDK session from bounded `session_events` reconstruction.
- **`A-08` Generation-Fenced Stop & Async Dual-Reviewer Publish Gate:** Active turns hold a monotonic `generation` lease. `Stop` serializes against broker dispatch, increments `generation`, hard-stops the container, revokes un-dispatched operations, and marks dispatched GitHub writes `uncertain` until reconciled. `publish_changes` returns `review_queued`, executes parallel read-only `code-reviewer` + `security-reviewer` sessions against an immutable review manifest with fail-closed JSON/contradiction checks, enforces a human-reset workflow budget, and gates feature-ref conditional push on human approval (or audited manifest-bound override).
- **`A-09` Scoped Capability IPC for Dual Local MCPs & Candidate-Approval Shared Memory:** `archon-postgres-mcp` and `archon-memory-mcp` expose zero arbitrary SQL tools, authenticate exclusively via short-lived audience/operation-scoped daemon capability tokens `(actor, session_id, generation, audience, expiry)` over protected IPC (never tool args; revalidated at commit; revoked on Stop/handoff), and write agent memories as `candidate` requiring 1-click human `approved` status before entering default agent retrieval (edits reset approval; `archive` is separated from privileged `secret-remediation`).
- **`A-10` Bounded Unified Search & Graceful Optional `pgvector` Fallback:** Unified human + agent search queries materialized bounded `searchable_messages` (preventing PostgreSQL's 1 MB `tsvector` overflow) + `memories` using weighted `tsvector` + escaped literal/exact-identifier + `pg_trgm` with parent-session deduplication. Optional `pgvector` semantic search uses a versioned `embedding_profile`, `truncate: false` (Ollama) or local ONNX, exact cosine search first, and graceful lexical fallback with visible freshness status.
- **`A-11` Durable PR Clock Outbox, ETag Cache & Shared Causal Autonomy Budget:** `pr-clock` persists `pr_watches`, `pr_observations`, `pending_session_deliveries`, `wake_timers`, and per-request `github_http_cache` keyed by `(principal/auth_epoch, endpoint, query, page, api_version)`, tracks full readiness states (`pending | blocked | unknown | no_checks_reported | github_reports_ready`), suppresses only broker-posted comments, defaults to `notify_only`, and bounds opt-in autonomous repair + wake timers under a shared revocable causal autonomy budget.
- **`A-12` Hardened Single-Tab Web UI & Safe `recovery_mode` Restore:** `http-web-api` disables raw HTML, sanitizes Markdown/URLs, blocks automatic remote media, enforces strict CSP + `frame-ancestors 'none'` + CSRF/`Host`/`Origin` checks, and provides race-free SSE replay/live handoff. Database restore always boots into `recovery_mode` with automation/publication disabled, sessions/capabilities invalidated, allowlist validated, prior instances fenced, and GitHub reconciliation required before re-enabling.

## Components and Contracts

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| `C-01` | `shared-kernel` | `src/shared/index.ts` | `storage-core`, `auth-principal`, `sandbox-broker`, `search-memory`, `agent-orchestrator`, `pr-clock`, `mcp-servers`, `http-web-api`, `daemon-app` | Exports validated boundary schemas (`SessionId`, `GithubUserId`, `GenerationLease`, `CapabilityTokenClaims`, `ReviewManifest`, `PrReadinessState`), deterministic `redactSensitive(input)` returning `{ redacted, redactionCount }`, typed domain errors (`ArchonError` with stable error codes), and `SecretKeyProvider` interface (`getMasterKey()`, `exportEscrow()`, `importEscrow()`) with Windows DPAPI + portable key escrow and Linux `0600`/systemd adapter contracts. Allowed dependencies: none internal. Errors: throws `ValidationError` on malformed inputs and `KeyProviderError` (fail-closed) when key material is unavailable. |
| `C-02` | `storage-core` | `src/storage/index.ts` | `auth-principal`, `sandbox-broker`, `search-memory`, `agent-orchestrator`, `pr-clock`, `daemon-app` | Exports role-isolated pure-JS `pg` pool factories (`migrator`, `app`, `searchMcpRo`, `memoryMcp`), `runMigrations()`, `appendSessionEvent()` (serialized per-session `seq` + materialized bounded `searchable_messages` update), `readSessionEvents(sessionId, afterSeq, limit)`, `storeEncryptedCredential()` / `loadEncryptedCredential()` (AES-256-GCM), `recordBrokerOperation()` / `transitionBrokerOperation()`, `appendAuditLog()`, `getRecoveryModeState()` / `exitRecoveryMode()`, and `createEncryptedBackup()` / `restoreIntoRecoveryMode()`. Allowed dependencies: `shared-kernel`. Errors: fails closed on role privilege drift, `PUBLIC` grant leakage, checksum mismatch, or schema version mismatch; rejects writes to `audit_log`/`memory_revisions` updates/deletes from runtime roles. |
| `C-03` | `auth-principal` | `src/auth/index.ts` | `sandbox-broker`, `search-memory`, `agent-orchestrator`, `pr-clock`, `http-web-api`, `daemon-app` | Exports `startOAuthLogin()` (browser-bound `state` + S256 PKCE), `completeOAuthCallback()` (validates `ghu_` token and fail-closed <=10 numeric `github_user_id` allowlist), `validateCliDevMode(bindHost)` (throws unless `127.0.0.1` explicit single-user dev mode), `resolveTurnPrincipal(userId, repoId)` (single-flight CAS token refresh + live GitHub repo-access check + isolated `COPILOT_HOME/<github_user_id>`), `issueCapabilityToken(claims)`, `verifyCapabilityToken(token, requiredAudience, requiredOp)`, and `revokeSessionCapabilities(sessionId, generation)`. Allowed dependencies: `shared-kernel`, `storage-core`. Errors: throws `UnauthorizedError`, `AllowlistDeniedError`, `RepoAccessDeniedError`, `CliAuthForbiddenError`, or `CapabilityRevokedError` (never falls back to another user's token). |
| `C-04` | `sandbox-broker` | `src/sandbox/index.ts` | `agent-orchestrator`, `daemon-app` | Encapsulates container lifecycle behind a small internal `WorkspaceRuntime` interface (`start`, `exec`, `stop`, `exportBundle`, `remove`) with `DockerWorkspaceRuntime` as the sole v1 implementation (zero Kubernetes/AKS SDKs in v1; optional runtime injection within `sandbox-broker` for testing and a clean future AKS/Kubernetes plug-in seam while keeping barrel-only exports in `src/sandbox/index.ts`). Exports `ensureWorkspaceContainer(sessionId, repoSpec, networkPolicy)` (hardened non-root Linux container via `WorkspaceRuntime.start` on named Docker volume standalone clone + optional validated egress proxy), `execWorkspaceTool(sessionId, generation, toolCall)` (routed file/shell op via `WorkspaceRuntime.exec` with resource/timeout limits and output redaction), `exportAndValidateBundle(sessionId, generation)` (hard-stops via `WorkspaceRuntime.stop`, invokes `WorkspaceRuntime.exportBundle` using a read-only `--network=none` helper emitting `git bundle` + changed-file manifest, validates in isolated host staging repo against broker bare mirror, discloses excluded files), `stopWorkspaceFenced(sessionId, newGeneration)` (serialized against dispatch, hard-kills via `WorkspaceRuntime.stop`, cleans up via `WorkspaceRuntime.remove` on teardown, revokes un-dispatched ops, marks dispatched GitHub writes `uncertain`), `executeConditionalPublish(opId, manifest, approval)` (feature-ref conditional push + PR ops), and `reconcileBrokerOperations()`. Allowed dependencies: `shared-kernel`, `storage-core`, `auth-principal`. Errors: throws `SandboxPolicyError`, `EgressBlockedError`, `GenerationStaleError`, `BundleValidationError`, or `PublishConflictError`; never marks already-dispatched writes as cancelled. |
| `C-05` | `search-memory` | `src/search/index.ts` | `agent-orchestrator`, `mcp-servers`, `http-web-api`, `daemon-app` | Exports `unifiedSearch(query, scope, actor, options)` (weighted `tsvector` + escaped exact-identifier + `pg_trgm` over `searchable_messages` + `memories` with parent-session dedup, plus optional versioned `pgvector` exact cosine search and graceful lexical fallback with `{ freshness, semanticEnabled }`), `proposeMemory()` / `editMemory()` (writes `candidate`, appends `memory_revisions`, resets approval on edit), `approveMemory(memoryId, humanActor)`, `archiveMemory()` / `remediateSecretMemory()`, `enqueueEmbeddingJobs()` (Ollama `truncate: false` / local ONNX), and `startCapabilityIpcServer()` / `invokeSearchIpc(token, request)`. Allowed dependencies: `shared-kernel`, `storage-core`, `auth-principal`. Errors: throws `CapabilityRevokedError` on invalid/stale IPC token, `ApprovalRequiredError` on non-human approval attempts, or `EmbeddingOversizeError` (caught and degraded to lexical fallback with visible freshness status). |
| `C-06` | `agent-orchestrator` | `src/orchestrator/index.ts` | `pr-clock`, `http-web-api`, `daemon-app` | Exports `createSession()`, `listSessions()`, `runUserTurn(sessionId, actingUserId, prompt)` (enforces `mode: "empty"` + `availableTools`, per-turn principal & generation lease, same-owner resume vs bounded cross-user `A -> B` / post-crash handoff), `stopSessionTurn(sessionId, actor)` (generation-fenced Stop), `queuePublishReview(sessionId, actor)` (returns `review_queued`, freezes immutable `ReviewManifest`, runs parallel read-only `code-reviewer` + `security-reviewer` sessions with strict JSON/contradiction checks and workflow budget), `submitPublishApproval(opId, actor, overrideReason?)`, `subscribeSessionStream(sessionId, lastEventSeq)` (race-free replay + live SSE handoff), and `getSystemRecoveryStatus()` / `reconcileAndExitRecovery(actor)`. Allowed dependencies: `shared-kernel`, `storage-core`, `auth-principal`, `sandbox-broker`, `search-memory`. Errors: fails closed with `ReviewIncompleteError` on truncation/unreadable files/timeout/model fallback, `BudgetExhaustedError` on review loop exhaustion, `RecoveryModeBlockedError` when in `recovery_mode`, or `GenerationStaleError`. |
| `C-07` | `pr-clock` | `src/pr-clock/index.ts` | `http-web-api`, `daemon-app` | Exports `watchPullRequest(sessionId, prRef, mode, actor)` (defaults to `notify_only`), `updateWatchPolicy(watchId, policy, actor)` (explicit revocable principal grant for autonomous repair + causal autonomy budget), `scheduleWakeTimer(sessionId, runAt, reason, actor)`, `pollDueWatches()` (uses per-request `github_http_cache` ETag keying, computes full `PrReadinessState`, suppresses only broker-posted comments, writes `pr_observations` + `pending_session_deliveries` outbox), `drainPendingDeliveries()` (dispatches to `agent-orchestrator` within shared autonomy budget), and `getPrClockSummary(sessionId)`. Allowed dependencies: `shared-kernel`, `storage-core`, `auth-principal`, `agent-orchestrator`. Errors: marks uncertain checks as `unknown` (never optimistic ready), halts autonomous wakeups with `AutonomyBudgetExhaustedError` or `RecoveryModeBlockedError`, and retries transient GitHub 5xx/rate-limits via durable backoff. |
| `C-08` | `mcp-servers` | `src/mcp/index.ts` | `daemon-app` | Exports launchers and stdio/IPC adapters for `archon-postgres-mcp` (tools: `search_sessions`, `get_session_events`, `search_all`) and `archon-memory-mcp` (tools: `search_memories`, `get_memory`, `propose_memory`, `edit_memory`). Passes daemon-issued short-lived capability tokens over protected IPC (never accepting raw SQL or auth tokens in tool arguments). Allowed dependencies: `shared-kernel`, `search-memory`. Errors: returns structured MCP error codes on `CapabilityRevokedError`, `ValidationError`, or forbidden tool invocations; never imports `storage-core` or exposes SQL execution. |
| `C-09` | `http-web-api` | `src/web/index.ts` | `daemon-app` | Exports `createWebServer(deps, config)` serving OAuth routes, Session REST/SSE endpoints, Unified Search (`All \| Sessions \| Memories`), Memory Drawer endpoints (inspect/approve/edit/archive), inline review/approval/Stop controls, PR clock strip, and the minimal single-tab "Session" Web UI assets. Enforces strict CSP (`frame-ancestors 'none'`), CSRF + `Host`/`Origin` validation, LAN HTTPS config, sanitized Markdown/URL rendering with raw HTML disabled and automatic remote media blocked, and bounded SSE replay + resync headers. Allowed dependencies: `shared-kernel`, `auth-principal`, `search-memory`, `agent-orchestrator`, `pr-clock`. Errors: returns `401`/`403` on auth/CSRF/allowlist failures, `409` on stale generation/approval race, `423` on `recovery_mode` mutation attempts, and `410` / resync directive when SSE cursor exceeds bounded replay window. |
| `C-10` | `daemon-app` | `src/app/index.ts` | None (composition root / CLI entrypoint) | Exports CLI/service commands (`daemon`, `migrate`, `backup`, `restore`, `mcp-postgres`, `mcp-memory`). Bootstraps OS `SecretKeyProvider`, Postgres pools, `recovery_mode` startup checks, `search-memory` capability IPC server, `pr-clock` scheduler (disabled in `recovery_mode`), `http-web-api` server, optional ACP adapter boundary hook, and graceful shutdown. Allowed dependencies: `shared-kernel`, `storage-core`, `auth-principal`, `sandbox-broker`, `search-memory`, `agent-orchestrator`, `pr-clock`, `mcp-servers`, `http-web-api`. Errors: fails fast with non-zero exit and diagnostic message on missing key material, invalid `AUTH_MODE=cli` non-loopback bind, DB migration mismatch, or Docker Engine unavailability. |
