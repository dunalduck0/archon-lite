# Archon-Lite Target Architecture

Archon-Lite is a compact, local-first, sessions-only coding-agent harness designed for Windows first (Docker Desktop WSL2 Linux containers) and Linux next (native Docker Engine).

- For detailed contracts (`C-01`..`C-10`), invariants (`A-01`..`A-12`), Mermaid dependency graph, and data flows, see `docs/design-docs/design.md`.
- For executable positive/negative checks and repository gate commands, see `docs/verification.md`.
- For current execution, approval, and enforcement state, see `docs/exec-plans/active/plan.md`.

## Runtime Topology

- **Host Daemon (Node.js 24, TypeScript):** Runs the `@github/copilot-sdk` orchestrator (`mode: "empty"`), event redaction and logging, GitHub App OAuth, Git/GitHub broker, unified search/memory service, PR progress clock, HTTP/SSE web server, and protected IPC endpoint for local MCP servers. Uses pure-JS `pg` and zero Azure/cloud or Kubernetes SDKs, native DB addons, or `.sh` scripts.
- **Local Database (PostgreSQL 16+ via `pgvector/pgvector:pg16`):** Runs on an isolated `archon-db` Docker network published only to `127.0.0.1` for the host daemon, unreachable by workspace containers, with 4 least-privilege roles (`archon_migrator`, `archon_app`, `archon_search_mcp_ro`, `archon_memory_mcp`).
- **Workspace Containers (Non-Root Linux Docker via Internal `WorkspaceRuntime` Seam):** One hardened container per session (`--cap-drop=ALL`, `no-new-privileges`, no `sudo`, no Docker socket, no host/DB/GitHub credentials or `COPILOT_HOME`, default `--network=none` with opt-in validated egress proxy). Container lifecycle (`start`, `exec`, `stop`, `exportBundle`, `remove`) sits behind a small internal `WorkspaceRuntime` interface inside `sandbox-broker` with `DockerWorkspaceRuntime` as the sole v1 implementation—adding zero Kubernetes/AKS dependencies in v1 while providing a clean future AKS/Kubernetes runtime plug-in seam. Each session uses a Docker named volume containing a standalone Git clone at `/workspace`; host-side networked Git/GitHub operations run only against a broker-owned bare mirror via a short-lived read-only `--network=none` `git bundle` helper container.
- **Shared Visibility, Per-Turn Authority:** Up to 10 allowlisted GitHub App `ghu_` users share read/search visibility across all sessions and memories, while every agent turn and broker write executes strictly under the acting user's live-verified GitHub credential and isolated `COPILOT_HOME/<github_user_id>`.

## Component Layers (Acyclic)

1. `shared-kernel` (`src/shared/`) — Domain schemas, redaction engine, capability/generation types, structured errors, and OS secret-key provider abstraction.
2. `storage-core` (`src/storage/`) — 4-role Postgres pools, migrations, safe views, canonical `session_events`, encrypted credentials, audit log, and encrypted backup/restore into `recovery_mode`.
3. `auth-principal` (`src/auth/`) — GitHub App `ghu_` OAuth (S256 PKCE), <=10 allowlist, CAS refresh, loopback-only CLI dev guard, live repo-access checks, and scoped capability tokens.
4. `sandbox-broker` (`src/sandbox/`) — Hardened Linux container lifecycle behind internal `WorkspaceRuntime` (`start`, `exec`, `stop`, `exportBundle`, `remove`; `DockerWorkspaceRuntime` in v1, clean plug-in seam for future AKS/Kubernetes), egress proxy, host bare mirror, read-only `git bundle` helper, generation-fenced Stop, conditional push, and GitHub write reconciliation.
5. `search-memory` (`src/search/`) — Daemon-owned unified lexical + optional versioned `pgvector` search, candidate-approval shared memory lifecycle, and protected capability IPC server.
6. `agent-orchestrator` (`src/orchestrator/`) — Host-orchestrated `@github/copilot-sdk` harness (`mode: "empty"`), cross-user bounded handoff, and async parallel `code-reviewer` + `security-reviewer` publish gate.
7. `pr-clock` (`src/pr-clock/`) — Durable PR watches, observations, transactional delivery outbox, wake timers, per-request ETag cache, and shared causal autonomy budget.
8. `mcp-servers` (`src/mcp/`) — Two thin Node MCP interfaces (`archon-postgres-mcp`, `archon-memory-mcp`) authenticating exclusively via scoped daemon capability tokens over protected IPC.
9. `http-web-api` (`src/web/`) — Single-tab Session Web UI, race-free SSE replay/live handoff, inline review cards, Memory Drawer, PR clock strip, and strict CSP/Markdown/CSRF security.
10. `daemon-app` (`src/app/`) — Composition root and CLI/service lifecycle wiring all components and startup `recovery_mode` checks.
