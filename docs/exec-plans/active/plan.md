# Archon-Lite Execution Plan

Status: draft

## Execution policy

- **Serial, same-branch execution:** Execute milestones serially on the assigned worktree branch. Do not create per-milestone task branches, rebase, perform claim pushes, or merge task branches.
- **Explicit user authorization for remote Git/GitHub actions:** Never run `git push`, create a pull request, or merge without explicit user authorization.
- **Automated gate vs. human-only live checks:** Human-executed `--live` external checks (see the `--live` Go/No-Go Validation Checklist below) are strictly excluded from `code-feature`'s automated verification gate and from `npm run gate`.
- **Developer hook prerequisite:** Python 3 is a local developer prerequisite solely for `.github/hooks/scripts/` Stop hooks; it is never a runtime dependency of Archon-Lite.
- **Baseline vs. optional Phase 2 / v1.1 scope:** Milestones `M-01`..`M-10` deliver the complete Windows v1 baseline (with `pr-clock` defaulting to `notify_only`). `M-11` (optional versioned `pgvector` semantic search, depending only on `M-06`) and `M-12` (Linux v1.1 keyfile/systemd provider, allowlisted custom images, and optional ACP boundary hook, depending on `M-10`) are cleanly decoupled from Windows v1 baseline acceptance.

## Verification gate

- **Offline gate:** `npm run gate:offline` = `npm run lint:arch && npm run typecheck && npm run test:arch && npm run test:unit` (Vitest configured with `--passWithNoTests` so `M-01` passes before `tests/unit/` or `tests/integration/` exist).
- **Docker/Postgres integration gate:** `npm run gate:integration` = Vitest `globalSetup` managing pinned `pgvector/pgvector:pg16` DB lifecycle + `npm run test:integration` (also `--passWithNoTests`, explicitly excluding `tests/spikes/`).
- **Composite repository gate:** `npm run gate` = `npm run gate:offline && npm run gate:integration`.
  - `M-01` and `M-02` run `npm run lint:arch` and `npm run gate:offline` in their automated `Done when` (no Postgres/Docker integration suite exists yet).
  - `M-03` through `M-12` run `npm run lint:arch` and full `npm run gate` (`gate:offline` + `gate:integration`) in every milestone's `Done when`.
- **Opt-in live checks:** Human-executed `--live` validation scripts in `tests/spikes/` and the `--live` Go/No-Go checklist below run outside `npm run gate`.
- **Platform-tagged tests & dual CI matrix (`.github/workflows/ci.yml`):**
  - Tag `win32`-only DPAPI tests separately from Linux-container Docker/Postgres integration tests.
  - `.github/workflows/ci.yml` runs a dual matrix: **Ubuntu** runner executes full `npm run gate` (offline + Docker/Postgres integration), and **Windows** runner executes `npm run gate:offline` + `win32`-tagged DPAPI tests.

## Enforcement & Execution Summary

- **Current enforcement state:** Designed, not enforced. No application code, architecture linter, structural fixture tests, or CI gate exist yet. Enforcement begins only after `M-01` is implemented, passing locally, and wired into CI.
- **Specifications:** Target architecture, contracts (`C-01`..`C-10`), and invariants (`A-01`..`A-12`) live in `docs/design-docs/design.md`. Exact verification commands and positive/negative cases live in `docs/verification.md`.
- **Gate discipline:** `M-01` builds the executable enforcement harness first. `M-02` runs `npm run lint:arch` and `npm run gate:offline`; every milestone from `M-03` onward runs `npm run lint:arch` and full `npm run gate` repeatedly as part of its `Done when` criteria, executing only test files/filters whose owning components already exist at that milestone.

## Contract & Invariant Traceability

| ID | Milestone(s) |
|---|---|
| `A-01` (Dependency matrix, barrel encapsulation, `mcp-servers` -> `shared-kernel` only, single `process.env` reader) | `M-01` (enforced on every milestone `M-02`..`M-12`) |
| `A-02` (Zero cloud/K8s SDKs, native DB/DPAPI addons, `.sh` scripts) | `M-01` (enforced on every milestone `M-02`..`M-12`) |
| `A-03` (Sessions-only scope, zero legacy Archon domains) | `M-01`, `M-09` |
| `A-04` (GitHub App `ghu_` OAuth, single-use `state`, cookies, <=10 allowlist, CLI loopback guard, per-turn principal) | `M-02` (`loadConfig`), `M-04` |
| `A-05` (Private 4-role `SCRAM-SHA-256` Postgres isolation, safe views, mandatory redaction, workspace DB unreachability) | `M-01` (static guard), `M-03` (DB roles & redaction), `M-05` (workspace DB isolation) |
| `A-06` (Hardened workspace sandbox, named-volume quota checks, resolve-and-pin egress proxy, clean-snapshot `git bundle` helper, redacted-safe edits) | `M-01` (static guard), `M-05` |
| `A-07` (Single-file SDK import `src/orchestrator/sdk-client.ts`, client `mode: "empty"`, session `tools.availableTools`, canonical `session_events` handoff) | `M-01` (static guard), `M-08` |
| `A-08` (Generation-fenced Stop, async dual-reviewer gate `ReviewInputManifest` -> `ReviewerAttestation`, base + feature ref conditional push reconciliation) | `M-05` (broker Stop & push reconciliation), `M-08` (orchestrator dual-reviewer & publish gate) |
| `A-09` (Out-of-band scoped capability IPC for dual local MCPs, candidate-approval shared memory) | `M-01` (static guard), `M-06` (daemon IPC & candidate memory), `M-07` (thin MCP enforcement) |
| `A-10` (Bounded `searchable_messages` lexical unified search, optional versioned `pgvector` fallback) | `M-06` (lexical baseline), `M-11` (optional `pgvector` semantic layer) |
| `A-11` (Durable PR clock retryable idempotent outbox, per-request ETag cache, shared causal autonomy budget, `notify_only` default) | `M-10` |
| `A-12` (Hardened single-tab Web UI, `resync_required` SSE, fenced `recovery_mode` restore) | `M-01` (static guard), `M-03` (restore & fencing), `M-09` (Web UI, SSE & security) |
| `C-01` (`shared-kernel`) | `M-02`, `M-12` (Linux keyfile/systemd adapter readiness) |
| `C-02` (`storage-core`) | `M-03`, `M-06` (additive lexical/memory queries), `M-10` (additive PR clock queries), `M-11` (additive `pgvector` schema/queries) |
| `C-03` (`auth-principal`) | `M-04` |
| `C-04` (`sandbox-broker`) | `M-05`, `M-12` (allowlisted custom container images) |
| `C-05` (`search-memory`) | `M-06`, `M-11` (optional `pgvector` semantic layer) |
| `C-06` (`agent-orchestrator`) | `M-08` |
| `C-07` (`pr-clock`) | `M-10` |
| `C-08` (`mcp-servers`) | `M-07` |
| `C-09` (`http-web-api`) | `M-09` (Session UI, SSE & security), `M-10` (PR clock strip wiring) |
| `C-10` (`daemon-app`) | `M-09` (daemon composition root), `M-10` (PR clock lifecycle), `M-12` (optional ACP boundary hook) |

## Milestones

### `M-01` — Executable Enforcement Harness, Project Scaffold & Dual CI Gate
- **Depends on:** None
- **Owns:** `package.json`, `package-lock.json`, `.gitignore`, `tsconfig.json`, `eslint.config.mjs`, `vitest.config.ts`, `docker-compose.yml`, `scripts/arch-lint.ts`, `tests/arch/`, `.github/workflows/ci.yml`
- **Covers:** Static enforcement harness for `A-01` (including `mcp-servers -> shared-kernel` only and `process.env` isolation to `src/app/`), `A-02`, `A-03`, and static AST/config guards for `A-05` (no `pg` outside `src/storage/`, no exported raw `pg` pools from `src/storage/index.ts`), `A-06` (no `/var/run/docker.sock` or host `git` on workspace paths), `A-07` (`@github/copilot-sdk` imported ONLY from `src/orchestrator/sdk-client.ts` plus client-level `mode: "empty"` and session-level `tools.availableTools`), `A-09` (no raw SQL tool in `src/mcp/`), and `A-12` (no raw HTML bypass in `src/web/`).
- **Work:**
  - Initialize Node.js 24 TypeScript project (`package.json`, `package-lock.json`, `.gitignore`, `tsconfig.json`, `eslint.config.mjs`, `vitest.config.ts`) using pure-JS `pg` and pinned `@github/copilot-sdk` with zero Azure/cloud or Kubernetes/AKS packages (`@azure/*`, `@kubernetes/client-node`), zero K8s manifests, zero native DB/DPAPI addons, and zero `.sh` scripts.
  - Configure Vitest with `--passWithNoTests` for `test:unit` and `test:integration`, exclude `tests/spikes/` from `test:integration`, configure `globalSetup` for Docker/Postgres integration DB lifecycle (`gate:integration`), and support platform-tagged `win32` DPAPI vs. Linux Docker tests.
  - Add `docker-compose.yml` running pinned `pgvector/pgvector:pg16` on an isolated `archon-db` Docker network published exclusively to `127.0.0.1` with `SCRAM-SHA-256` auth configured.
  - Implement `scripts/arch-lint.ts` statically enforcing the exact 10-component dependency matrix & barrel-only imports (`A-01`, including `mcp-servers` depending only on `shared-kernel` and direct `process.env` reads restricted to `src/app/`), forbidden packages/K8s manifests/native addons/`.sh` files (`A-02`), forbidden legacy Archon domains (`A-03`), and static security AST/config guards (`A-05`, `A-06`, `A-07` single-file SDK import + `mode: "empty"` + `tools.availableTools`, `A-09`, `A-12`). Diagnostics must print rule ID, file/line, and remediation.
  - Create positive and negative structural fixture tests in `tests/arch/arch-lint.test.ts` proving valid structures pass and every forbidden rule family fails with the expected diagnostic.
  - Wire `npm run lint:arch`, `npm run typecheck`, `npm run test:arch`, `npm run test:unit`, `npm run test:integration`, `npm run gate:offline`, `npm run gate:integration`, and `npm run gate`, plus dual-matrix `.github/workflows/ci.yml` (Ubuntu: full `npm run gate`; Windows: `npm run gate:offline` + `win32` DPAPI tests).
- **Done when:**
  - `npm run lint:arch` exits 0 on the repository.
  - `npx vitest run tests/arch/arch-lint.test.ts` passes all positive fixtures and confirms every negative fixture fails with its exact `A-XX` diagnostic, location, and remediation.
  - `npm run gate:offline` passes locally and `.github/workflows/ci.yml` is valid.

### `M-02` — Shared Kernel (`C-01`) & Disposable `--live` Spike Scripts (Offline Gate)
- **Depends on:** `M-01`
- **Owns:** `src/shared/`, `tests/unit/shared/`, `tests/spikes/`
- **Covers:** `C-01`, `A-04` (`loadConfig(env)` allowlist/loopback validation).
- **Work:**
  - Implement `src/shared/index.ts` (`C-01`):
    - Validated `loadConfig(env)` returning typed `ArchonConfig` (rejecting >10 allowlist entries, non-numeric GitHub user IDs, missing required vars, or invalid `AUTH_MODE=cli` non-loopback bind with `ConfigError`/`ValidationError`).
    - Domain types and runtime boundary schemas (`SessionId`, `GithubUserId`, `GenerationLease`, `CapabilityTokenClaims`, `ReviewInputManifest`, `ReviewerAttestation`, `PrReadinessState`, `PatchEditRequest`).
    - Deterministic `redactSensitive()` engine returning `{ redacted, redactionCount, redactedSpans }`.
    - Typed `ArchonError` hierarchy (`ConfigError`, `ValidationError`, `UnauthorizedError`, `AllowlistDeniedError`, `RepoAccessDeniedError`, `CliAuthForbiddenError`, `CapabilityRevokedError`, `RedactedEditConflictError`, `KeyProviderError`, etc.).
    - Injectable boundary ports (`GitHubApiClient`, `McpLauncherPort`) and OS-ACL'd IPC protocol/client helpers (`IpcClient`, `IpcRequest`, `IpcResponse`, named pipe `\\.\pipe\archon-lite-*` and `0600` Unix socket path helpers).
    - `SecretKeyProvider` interface with Windows pure-Node PowerShell `System.Security.Cryptography.ProtectedData` (`CurrentUser` DPAPI, zero native C/C++ addons) + portable passphrase-encrypted key escrow (and Linux `0600`/systemd adapter contract).
  - Write unit tests in `tests/unit/shared/shared-kernel.test.ts` covering `loadConfig(env)`, boundary schemas, redaction, IPC protocol codecs, portable key escrow, and `win32`-tagged DPAPI tests.
  - Author runnable disposable `--live` validation spike scripts in `tests/spikes/` (explicitly excluded from `test:integration` and `npm run gate`) matching the 4-item human `--live` Go/No-Go Validation Checklist below.
- **Done when:**
  - `npx vitest run tests/unit/shared/shared-kernel.test.ts` passes all offline unit cases for `C-01` (including `win32`-tagged DPAPI checks on Windows).
  - `tests/spikes/` scripts typecheck and lint cleanly without executing live external calls during automated verification.
  - `npm run lint:arch` and `npm run gate:offline` pass with zero warnings or bypassed rules.

### `M-03` — Storage Core (`C-02`): Private 4-Role `SCRAM-SHA-256` Postgres, Complete Initial Schema & Fenced `recovery_mode` Restore (Phase 1 Preview)
- **Depends on:** `M-02`
- **Owns:** `src/storage/`, `db/migrations/`, `tests/integration/storage/`
- **Covers:** `C-02`, `A-05` (DB 4-role isolation & redaction), `A-12` (`recovery_mode` restore & instance-lease fencing).
- **Work:**
  - Author the complete initial idempotent SQL schema upfront in `db/migrations/`: non-login schema owner, 4 least-privilege `SCRAM-SHA-256` roles (`archon_migrator`, `archon_app`, `archon_search_mcp_ro`, `archon_memory_mcp`) authenticated with `SecretKeyProvider`-protected credentials, `PUBLIC` grants revoked, and all core tables (`sessions`, `session_events`, `searchable_messages`, `memories`, `memory_revisions`, `user_credentials`, `oauth_states`, `browser_sessions`, `capability_revocations`, `broker_operations`, `audit_log`, `system_state`, `instance_leases`, `pr_watches`, `pr_observations`, `pending_session_deliveries`, `wake_timers`, `github_http_cache`) plus explicit safe views excluding `user_credentials` and raw `payload_jsonb`.
  - Enforce append-only triggers/permissions on `memory_revisions` and `audit_log` for runtime roles.
  - Implement `src/storage/index.ts` (`C-02`) keeping all 4 role-scoped pure-JS `pg` pools strictly private and exposing typed domain repositories: migrations, serialized per-session `seq` event log with mandatory `shared-kernel` redaction and bounded `searchable_messages` materialization, AES-256-GCM credential CAS + `reauth_required` state, atomic single-use `oauth_states`, browser session revocation, generation-fenced capability revocations, exclusive Postgres advisory lock / `instance_leases` fencing, broker operations, append-only `audit_log`, and encrypted DB+role backup/restore that always boots into `recovery_mode` (invalidating sessions/capabilities, requiring prior-instance shutdown + lease fencing + GitHub reconciliation before exit, and disclosing uncommitted workspace volume handling/re-seeding).
- **Done when:**
  - `npx vitest run tests/integration/storage/role-isolation.test.ts tests/integration/storage/storage-core.test.ts` passes all positive and negative checks for `A-05` (DB 4-role isolation & redaction), `A-12` (restore & fencing), and `C-02`.
  - `npm run lint:arch` and `npm run gate` pass.

### `M-04` — Auth & Principal Engine (`C-03`): GitHub App `ghu_` OAuth, Cookies, <=10 Allowlist & Scoped Capabilities (Phase 1 Preview)
- **Depends on:** `M-03`
- **Owns:** `src/auth/`, `tests/integration/auth/`
- **Covers:** `C-03`, `A-04`.
- **Work:**
  - Implement `src/auth/index.ts` (`C-03`) accepting injected `GitHubApiClient` (from `C-01`) and typed auth config slice:
    - GitHub App user-to-server OAuth (`ghu_`) with atomically consumed single-use browser-bound `state`, S256 PKCE, `HttpOnly`/`SameSite`/`Secure`-over-HTTPS browser session cookie issuance & server-side invalidation on logout/restore, and fail-closed allowlist of <=10 immutable numeric `github_user_id`s (`AllowlistDeniedError` on non-allowlisted login; `UnauthorizedError` on PKCE/`state` mismatch or replay).
    - Single-flight CAS token refresh over encrypted `user_credentials` (unrecoverable refresh marks credential re-auth required and fails closed with `UnauthorizedError`, never falling back to CLI or another user).
    - Hard refusal of `AUTH_MODE=cli` unless bound strictly to `127.0.0.1` in explicit single-user dev mode (`CliAuthForbiddenError`).
    - Per-turn principal resolution with live GitHub repository-access verification (`RepoAccessDeniedError`), multi-repo access helper (`checkLiveRepoAccess`), and isolated `COPILOT_HOME/<github_user_id>` paths.
    - Short-lived audience/operation-scoped daemon capability token issuance, verification, and Stop/handoff revocation `(actor, session_id, generation, audience, expiry)`.
- **Done when:**
  - `npx vitest run tests/integration/auth/auth-principal.test.ts` passes all positive and negative checks for `A-04` and `C-03` using local fake HTTP / fixture `GitHubApiClient`.
  - `npm run lint:arch` and `npm run gate` pass.

### `M-05` — Sandboxed Workspace Manager & Host Git/GitHub Broker (`C-04`) (Phase 1 Preview)
- **Depends on:** `M-04`
- **Owns:** `src/sandbox/`, `docker/workspace/`, `tests/integration/sandbox/`
- **Covers:** `C-04`, `A-05` (workspace-container DB unreachability), `A-06`, `A-08` (broker-side Stop, base + feature ref conditional push, GitHub write reconciliation).
- **Work:**
  - Author hardened non-root Linux `docker/workspace/Dockerfile` (`sudo` purged, `git` installed, minimal toolchain).
  - Define the small internal `WorkspaceRuntime` interface (`start`, `exec`, `stop`, `exportBundle`, `remove`) inside `src/sandbox/` with `DockerWorkspaceRuntime` as the sole v1 implementation (zero Kubernetes/AKS dependencies; optional runtime injection within `sandbox-broker` for testing and a clean future AKS/Kubernetes plug-in seam while keeping barrel-only exports in `src/sandbox/index.ts`).
  - Implement per-session container lifecycle via `DockerWorkspaceRuntime` enforcing every `A-06` invariant: `--cap-drop=ALL`, `no-new-privileges`, Docker container CPU/RAM/PID/tmpfs/writable-layer/timeout limits PLUS broker-enforced named-volume disk usage checks (never claiming container writable-layer `--storage-opt` caps named volumes), zero Docker socket, zero host/DB/GitHub creds or `COPILOT_HOME`, default `--network=none` (confirming Postgres on `archon-db` / `host.docker.internal:5432` is unreachable), and opt-in internal network with connect-time DNS resolve-and-pin egress proxy blocking RFC1918, CGNAT `100.64.0.0/10`, link-local/metadata, loopback (`127.0.0.0/8`, `::1`), IPv6 ULA (`fd00::/8`), IPv4-mapped IPv6 (`::ffff:10.0.0.1`), DNS rebinding, Docker gateway, and `host.docker.internal:5432`.
  - Implement Docker named-volume standalone Git clone at `/workspace` (with clean re-seeding if volume is missing after DB restore) plus host-owned bare mirror using sanitized Git config, repo-bound credentials, and injectable `GitHubApiClient` + local `file://` bare remote test support.
  - Implement patch-based workspace file edits carrying expected `contentHash` preconditions that refuse edits overlapping `[REDACTED]` spans (`RedactedEditConflictError`).
  - Implement `WorkspaceRuntime.exportBundle` via a read-only `--network=none` helper container running `git` with `-c core.hooksPath=/dev/null -c core.fsmonitor=false`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`, and a `tmpfs` workdir, requiring a clean committed snapshot (rejecting dirty/untracked state or disclosing explicitly excluded files, and rejecting unsupported Git LFS pointer/filter or submodule states with `BundleValidationError`), and independently validating the `git bundle` + changed-file manifest in an isolated broker staging repo.
  - Implement generation-fenced Stop hard-kill/revocation (`WorkspaceRuntime.stop` / `remove`), conditional publish revalidating BOTH target `base_sha` and expected remote feature ref immediately before feature-ref push (`PublishConflictError` if either moved), and `prepared -> dispatched -> confirmed | uncertain` GitHub reconciliation.
- **Done when:**
  - `npx vitest run tests/integration/sandbox/sandbox-broker.test.ts tests/integration/sandbox/db-isolation.test.ts tests/integration/sandbox/stop-reconciliation.test.ts` passes all positive and negative checks for `A-05` (workspace DB unreachability), `A-06`, `A-08` (broker Stop & push reconciliation), and `C-04` (with `DockerWorkspaceRuntime`, injected mock/stub runtime, fake `GitHubApiClient`, and local `file://` bare remote).
  - `npm run lint:arch` and `npm run gate` pass.

### `M-06` — Unified Lexical Search, Candidate-Approval Memory & OS-ACL'd Capability IPC (`C-05`) (Phase 1 Preview)
- **Depends on:** `M-04`
- **Owns:** `src/search/`, `src/storage/` (additive lexical search & memory repository queries), `db/migrations/` (additive search/memory indexes if needed), `tests/integration/search/`
- **Covers:** `C-05`, `A-09` (daemon IPC & candidate-approval memory), `A-10` (lexical baseline).
- **Work:**
  - Implement daemon-owned unified lexical search via `storage-core`'s private `archon_search_mcp_ro` repository over bounded materialized `searchable_messages` and `memories` using weighted `tsvector` + escaped literal/exact-identifier match + `pg_trgm` with parent-session deduplication and live repo-access filtering for agent callers on multi-repo instances.
  - Implement shared memory lifecycle via `storage-core`'s private `archon_memory_mcp` / `archon_app` repositories: agent creates/edits enter as `candidate` with append-only `memory_revisions`, excluded from default agent retrieval until 1-click human `approved` (edits reset approval; candidate/archived items remain explicitly inspectable; `archive` is separated from privileged `secret-remediation`).
  - Implement OS-ACL'd daemon IPC server (`\\.\pipe\archon-lite-*` on Windows v1; `0600` Unix domain socket on Linux v1.1) authenticating every request via out-of-band `auth-principal` capability tokens `(actor, session_id, generation, audience, expiry)` serialized against the durable session `generation` fence at commit time in `storage-core`.
- **Done when:**
  - `npx vitest run tests/integration/search/unified-search-lexical.test.ts tests/integration/search/capability-memory.test.ts tests/integration/search/search-memory.test.ts` passes all positive and negative checks for `A-09` (daemon IPC & candidate memory), `A-10` (lexical baseline), and `C-05`.
  - `npm run lint:arch` and `npm run gate` pass.

### `M-07` — Dual Thin Local MCP Servers (`C-08`) (Phase 1 Preview)
- **Depends on:** `M-06`
- **Owns:** `src/mcp/`, `tests/integration/mcp/`
- **Covers:** `C-08`, `A-09` (thin MCP server enforcement).
- **Work:**
  - Implement thin `archon-postgres-mcp` and `archon-memory-mcp` Node MCP servers and the `McpLauncherPort` implementation in `src/mcp/` depending SOLELY on `shared-kernel` (ZERO imports of `search-memory`, `storage-core`, or `pg`).
  - Forward structured tool calls over OS-ACL'd IPC using `shared-kernel`'s `IpcClient` with out-of-band per-generation capability tokens (never accepting raw SQL or auth tokens in tool args).
  - Enforce immediate Stop/handoff revocation via child respawn or out-of-band token re-fetch.
- **Done when:**
  - `npx vitest run tests/integration/mcp/mcp-capability-memory.test.ts tests/integration/mcp/mcp-servers.test.ts` passes all positive and negative checks for `A-09` (thin MCP enforcement) and `C-08`.
  - `npm run lint:arch` and `npm run gate` pass.

### `M-08` — Host-Orchestrated SDK Harness & Async Dual-Reviewer Gate (`C-06`) (Phase 1 Preview)
- **Depends on:** `M-05`, `M-06`, `M-07`
- **Owns:** `src/orchestrator/`, `tests/integration/orchestrator/`
- **Covers:** `C-06`, `A-07`, `A-08` (orchestrator dual-reviewer & publish gate).
- **Work:**
  - Isolate all `@github/copilot-sdk` imports strictly inside `src/orchestrator/sdk-client.ts` behind an injectable `CopilotSdkAdapter` (with deterministic offline fake in tests). Construct one `CopilotClient` with client-level `mode: "empty"` per isolated `COPILOT_HOME/<github_user_id>`, and pass explicit `tools.availableTools` on every session (create, resume, and parallel reviewers).
  - Accept injected `McpLauncherPort` (from `C-01`, wired by `daemon-app`, keeping `C-06` free of importing `C-08`) to deliver and refresh out-of-band per-generation MCP capability tokens.
  - Implement per-turn principal/epoch/checkpoint validation: same-owner resume vs. cross-user (`A -> B`) / post-crash fresh SDK session initialized via visible, bounded `session_events` reconstruction (filtered by acting-user live repo access on multi-repo instances), routing workspace commands and patch-based redacted-safe edits to `sandbox-broker`.
  - Implement generation-fenced `Stop` coordination, race-free replay/live event stream subscription (signaling out-of-window cursors for SSE `resync_required`), and `recovery_mode` mutation gating/reconciliation orchestration.
  - Implement async `publish_changes` (`review_queued`) -> frozen immutable pre-review `ReviewInputManifest` -> parallel read-only `code-reviewer` + `security-reviewer` SDK sessions producing post-review `ReviewerAttestation` records with strict JSON schema + contradiction + actual-model checks (fail-closed `incomplete` on truncation/unreadable files/timeout/model fallback), workflow-wide feedback budget (human-reset only), and conditional publication gated strictly on an allowlisted authenticated human with live repo access (or audited manifest-bound human override; never agent/MCP callers).
- **Done when:**
  - `npx vitest run tests/integration/orchestrator/sdk-handoff.test.ts tests/integration/orchestrator/review-publish-stop.test.ts tests/integration/orchestrator/agent-orchestrator.test.ts` passes all positive and negative checks for `A-07`, `A-08` (orchestrator dual-reviewer & publish gate), and `C-06` using deterministic offline `CopilotSdkAdapter`.
  - `npm run lint:arch` and `npm run gate` pass.

### `M-09` — Single-Tab Session Web UI (`C-09`) & Composition Root (`C-10`) (Phase 1 Preview Complete)
- **Depends on:** `M-07`, `M-08`
- **Owns:** `src/web/`, `src/app/`, `tests/integration/web/`, `tests/integration/app/`
- **Covers:** `C-09` (Session UI, SSE & security), `C-10` (daemon composition root), `A-03`, `A-12` (Web UI, SSE & security).
- **Work:**
  - Implement `src/web/index.ts` (`C-09`): OAuth login/logout routes (`HttpOnly`/`SameSite`/`Secure`-over-HTTPS cookies), Session REST & race-free SSE replay/live handoff endpoints emitting an explicit SSE `resync_required` control event (or using a `fetch`-based SSE client) when `lastEventSeq` exceeds the bounded replay window, Unified Search (`All | Sessions | Memories`), Memory Drawer (inspect/approve/edit/archive candidates), inline auto-review cards, human approval/override banners, Stop button, and `recovery_mode` banner (`423` on blocked mutations).
  - Enforce web security hardening: raw HTML disabled, sanitized Markdown/URLs, automatic remote media blocked, strict CSP + `frame-ancestors 'none'`, CSRF + `Host`/`Origin` validation, and LAN HTTPS TLS config.
  - Implement `src/app/index.ts` (`C-10`): sole `process.env` reader invoking `shared-kernel`'s `loadConfig(process.env)` once at startup and injecting typed config slices, wiring CLI/service entrypoints (`daemon`, `migrate`, `backup`, `restore`, `mcp-postgres`, `mcp-memory`), OS `SecretKeyProvider`, `storage-core` repositories, exclusive `instance_lease` fencing + `recovery_mode` startup checks, `search-memory` IPC server, `McpLauncherPort` injection into `agent-orchestrator`, and `http-web-api`.
- **Done when:**
  - `npx vitest run tests/integration/web/http-web-api.test.ts tests/integration/web/web-security-recovery.test.ts tests/integration/app/daemon-app.test.ts` passes all positive and negative checks for `A-03`, `A-12` (Web UI, SSE & security), `C-09` (Session UI/SSE/security), and `C-10` (daemon composition root).
  - `npm run lint:arch` and `npm run gate` pass.

### `M-10` — Durable PR Progress Clock & Wake Timers (`C-07`) (Windows v1 Baseline Complete)
- **Depends on:** `M-09`
- **Owns:** `src/pr-clock/`, `src/storage/` (additive PR clock/outbox/ETag repository queries), `db/migrations/` (additive PR clock indexes if needed), `src/web/` (PR clock strip wiring), `src/app/` (PR clock scheduler lifecycle), `tests/integration/pr-clock/`, `tests/integration/web/pr-clock-ui.test.ts`, `tests/integration/app/daemon-pr-clock-acp.test.ts`
- **Covers:** `C-07`, `A-11`, `C-09` (PR clock strip wiring), `C-10` (PR clock scheduler lifecycle).
- **Work:**
  - Implement `src/pr-clock/index.ts` (`C-07`) via `storage-core` repositories and injected `GitHubApiClient` over `pr_watches`, `pr_observations`, retryable idempotent `pending_session_deliveries` (`delivery_key`, `attempts`, `next_retry_at`), `wake_timers`, and per-request `github_http_cache` keyed by `(principal/auth_epoch, endpoint, query, page, api_version)`.
  - Compute full PR readiness states (`pending | blocked | unknown | no_checks_reported | github_reports_ready`) across check runs, legacy commit statuses, required checks, reviews, unresolved threads, draft state, and conflicts.
  - Suppress only broker-posted comment IDs/markers (retaining human and Copilot Code Review comments), default to `notify_only` in the Windows v1 baseline, enforce explicit revocable principal authorization + shared causal autonomy budget charged atomically at turn admission (so failed pre-admission deliveries do not burn budget and duplicates cannot double-charge), and implement Windows sleep/reboot/logout catch-up polling.
  - Wire PR clock strip into `http-web-api` and PR clock scheduler startup/recovery gating into `daemon-app`.
- **Done when:**
  - `npx vitest run tests/integration/pr-clock/pr-clock.test.ts tests/integration/web/pr-clock-ui.test.ts && npx vitest run tests/integration/app/daemon-pr-clock-acp.test.ts -t "PR clock"` passes all positive and negative checks for `A-11`, `C-07`, `C-09` (PR clock strip), and `C-10` (PR clock lifecycle).
  - `npm run lint:arch` and `npm run gate` pass.
  - **Windows v1 baseline (`M-01`..`M-10`) is complete and ready for human `--live` Go/No-Go validation.**

### `M-11` — Optional Versioned `pgvector` Semantic Search Layer (`C-05` Extension) (Optional Phase 2)
- **Depends on:** `M-06` *(decoupled from `M-10` and optional for Windows v1 baseline)*
- **Owns:** `src/search/` (embedding worker & cosine merge), `src/storage/` (additive `pgvector` embedding queries), `db/migrations/` (additive `pgvector` embedding columns/tables/versioned `embedding_profile`), `tests/integration/search/`
- **Covers:** `C-05` (semantic extension), `A-10` (optional `pgvector` semantic layer & lexical fallback).
- **Work:**
  - Add async local embedding pipeline supporting Ollama (`truncate: false`) and local ONNX with versioned `embedding_profile` metadata and exact cosine similarity search over `pgvector` via `storage-core` (deferring HNSW until corpus size requires it).
  - Merge semantic scores with lexical search while preserving parent-session deduplication, live repo-access filtering for agent callers, and graceful lexical fallback with visible freshness status whenever the embedding worker is disabled, lagging, or rejects oversized chunks.
- **Done when:**
  - `npx vitest run tests/integration/search/unified-search-lexical.test.ts tests/integration/search/unified-search-semantic.test.ts` passes both lexical and semantic positive/negative cases (including `truncate: false` oversize handling and lexical fallback freshness status) for `A-10` and `C-05`.
  - `npm run lint:arch` and `npm run gate` pass.

### `M-12` — Linux v1.1 Key Provider, Allowlisted Custom Images & Optional ACP Boundary (Optional Phase 2 / v1.1)
- **Depends on:** `M-10` *(decoupled from optional `M-11`)*
- **Owns:** `src/shared/` (Linux `0600` keyfile / systemd `LoadCredential` provider), `src/sandbox/` (allowlisted custom container images), `src/app/` (optional ACP adapter boundary hook), `tests/unit/shared/`, `tests/integration/sandbox/`, `tests/integration/app/daemon-pr-clock-acp.test.ts`
- **Covers:** Linux v1.1 `SecretKeyProvider` readiness (`C-01`), allowlisted custom workspace images (`C-04`), and optional ACP adapter registration boundary (`C-10`).
- **Work:**
  - Implement and test the Linux `0600` keyfile / systemd `LoadCredential` `SecretKeyProvider` adapter alongside the Windows pure-Node PowerShell DPAPI + portable key escrow provider.
  - Add allowlisted custom workspace image configuration in `sandbox-broker` routed through `WorkspaceRuntime` / `DockerWorkspaceRuntime` preserving every `A-06` container hardening invariant (`--cap-drop=ALL`, non-root, no `sudo`, no Docker socket, no creds) and `A-02` (zero K8s/cloud SDKs in v1).
  - Define and test the optional ACP adapter registration hook in `daemon-app` without widening internal component boundaries.
- **Done when:**
  - `npx vitest run tests/unit/shared/shared-kernel.test.ts tests/integration/sandbox/sandbox-broker.test.ts tests/integration/app/daemon-pr-clock-acp.test.ts` passes all Linux keyfile, allowlisted custom image, PR clock lifecycle, and optional ACP hook checks.
  - `npm run lint:arch` and `npm run gate` pass cleanly on CI and locally.

## Human-Executed `--live` Go/No-Go Validation Checklist (Outside Automated Gate)

Executed manually by a human operator against real external services/infrastructure using the disposable scripts in `tests/spikes/` (never executed by `code-feature` or `npm run gate`):

1. **Live GitHub App `ghu_` OAuth & `@github/copilot-sdk` `A -> B -> A` Handoff:**
   - *Binary pass criteria:* Two real allowlisted GitHub users authenticate via registered GitHub App `ghu_` OAuth (`S256` PKCE + single-use `state`); `CopilotClient` initializes with client-level `mode: "empty"` per isolated `COPILOT_HOME/<github_user_id>` and session-level `tools.availableTools`; User A -> User B -> User A completes with fresh SDK session reconstruction on cross-user transitions and zero cross-user token/home leakage.
2. **Windows Docker Desktop WSL2 Named-Volume Bundle, Stop & Egress Check:**
   - *Binary pass criteria:* Hardened non-root Linux workspace container runs local `git commit` on a WSL2 Docker named volume, cannot reach host Postgres (`127.0.0.1:5432`, `archon-db:5432`, `host.docker.internal:5432`), blocks private/loopback/IPv6/CGNAT/metadata egress via the opt-in proxy, exports a clean committed `git bundle` + changed-file manifest via the read-only `--network=none` helper validated in host staging, and hard-stops on Stop with zero leaked container processes.
3. **Live Async Review, Conditional Push & SSE Check:**
   - *Binary pass criteria:* `publish_changes` returns `review_queued`, parallel `code-reviewer` + `security-reviewer` sessions produce valid `ReviewerAttestation` records against the frozen `ReviewInputManifest`, human approval executes a feature-ref conditional push to a real test repository (failing closed if base or feature ref moved), and browser SSE streams monotonic `seq` without gaps/duplicates (emitting `resync_required` when cursor is forced stale).
4. **Off-Machine Encrypted Escrow Restore into `recovery_mode`:**
   - *Binary pass criteria:* Encrypted backup + portable passphrase-encrypted key escrow produced on Machine A restores cleanly onto a fresh DB/host (Machine B or wiped local volume), boots strictly into `recovery_mode` with prior sessions invalidated and automation blocked (`423`), requires exclusive `instance_lease` fencing + post-backup GitHub reconciliation + missing workspace volume re-seed notice, and resumes normal operation only after explicit human exit from `recovery_mode`.

## Progress log

- `2026-12-11` — Initialized the 5 planning artifacts (`AGENTS.md`, `ARCHITECTURE.md`, `docs/design-docs/design.md`, `docs/exec-plans/active/plan.md`, `docs/verification.md`) from the signed-off Archon-Lite architecture. Status remains `draft`; architecture is designed, not enforced until `M-01` is implemented and passing.
- `2026-12-11` — `PLAN UPDATED IN PLACE`: Scoped `C-04` (`sandbox-broker`) container lifecycle behind an internal `WorkspaceRuntime` interface (`start`, `exec`, `stop`, `exportBundle`, `remove`) with `DockerWorkspaceRuntime` as the sole v1 implementation (clean plug-in seam for a future AKS/Kubernetes runtime without adding a new component or widening the 10-component dependency graph). Tightened `A-02`, `A-06`, `C-04`, `M-01`, `M-05`, `M-12`, and `docs/verification.md` to confirm zero Kubernetes/AKS SDKs or manifests in v1 (`@kubernetes/client-node`, `@azure/*`) and verify `WorkspaceRuntime` contract enforcement across `DockerWorkspaceRuntime` and injected mock/stub runtimes. Status remains `draft`; designed, not enforced.
- `2026-12-11` — `PLAN UPDATED IN PLACE`: Applied all 6 dual-model design review fix groups across all 5 planning artifacts: (1) added `## Execution policy`, `## Verification gate` (split `gate:offline`, `gate:integration` with Vitest `globalSetup`, composite `gate`, dual Ubuntu/Windows CI matrix, platform-tagged `win32` DPAPI tests, Python 3 hook-only note), and complete `M-01` ownership; (2) phased multi-milestone verification files/filters across `plan.md` and `docs/verification.md` (`A-05`, `A-08`, `A-09`, `A-10`, `A-12`, `C-09`, `C-10`); (3) decoupled `M-02` offline gate from human-executed `--live` Go/No-Go checklist and added offline test seams (`CopilotSdkAdapter`, `GitHubApiClient`, local `file://` bare remote); (4) corrected `A-07` to client-level `mode: "empty"`, session-level `tools.availableTools`, and single-file `@github/copilot-sdk` import isolation (`src/orchestrator/sdk-client.ts`); (5) made `C-02` 4-role `SCRAM-SHA-256` `pg` pools private behind typed repositories, added `loadConfig(env)` in `C-01` with `process.env` restricted to `C-10`, decoupled `C-08 mcp-servers` from `C-05 search-memory` (moving IPC client/protocol & `McpLauncherPort` to `C-01`), specified OS-ACL'd IPC + out-of-band generation-fenced tokens, updated `M-08` deps (`M-05`, `M-06`, `M-07`), and granted additive `src/storage/` + `db/migrations/` ownership to `M-06`/`M-10`/`M-11`; (6) tightened `A-04` error mapping/cookies/single-use `state`/unrecoverable refresh, multi-repo agent retrieval filtering, patch-based `[REDACTED]`-safe edits, named-volume quota & clean-snapshot `exportBundle` hardening, expanded egress/DB/pure-Node PowerShell DPAPI hardening, split `ReviewInputManifest` + `ReviewerAttestation` + base-ref revalidation + human approval authority, `instance_lease` restore fencing, SSE `resync_required` control event, retryable idempotent PR outbox with turn-admission budget charging, and decoupled optional `M-11` (`Depends on: M-06`) & `M-12` (`Depends on: M-10`) from the Windows v1 baseline (`M-01`..`M-10`). Status remains `draft`; designed, not enforced.
