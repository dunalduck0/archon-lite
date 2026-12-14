# Archon-Lite Repository Map & Agent Rules

This repository implements **Archon-Lite**, a compact, local-first, Linux-first coding-agent harness running 24/7 on **Ubuntu 26 Server** as a dedicated non-root `systemd` service (`archon-lite`). It replaces cloud-dependent Archon services with local PostgreSQL 16+ (`pgvector` + `tsvector` + `pg_trgm`), hardened native Linux Docker Engine workspace containers, GitHub App authentication for up to 10 allowlisted users, async dual-reviewer publication gating, dual local MCPs, a 24/7 durable PR progress clock, and a single-tab Session Web UI accessed from Windows, macOS, Linux, or mobile browsers over **LAN / Tailscale HTTPS**.

## Planning & Specification Map

- `ARCHITECTURE.md` — High-level overview of the target component architecture and runtime boundaries.
- `docs/design-docs/design.md` — Authoritative target architecture specification: directory layout, Mermaid dependency graph, data flows, architecture invariants (`A-01`..`A-12`), and unified component contracts (`C-01`..`C-10`).
- `docs/verification.md` — Timeless verification specification mapping every invariant (`A-XX`) and component contract (`C-XX`) to positive/negative checks, exact commands, and expected diagnostics.
- `docs/exec-plans/active/plan.md` — **Single source of truth** for execution state, approval state, milestone ordering, enforcement state, and the verification `Progress log`.

## Operating Rules

1. **Build the enforcement harness first:** Implement the Node.js 24 TypeScript scaffold, custom architecture linter (`npm run lint:arch`), positive/negative structural fixture tests, and CI / repository gate (`npm run gate:offline`, `npm run gate:integration`, and composite `npm run gate`) before implementing product components.
2. **Run the repository gate on every milestone, commit, and PR:** Every change must pass the verification gate defined in `docs/verification.md`:
   - **Offline gate:** `npm run gate:offline` (`npm run lint:arch && npm run typecheck && npm run test:arch && npm run test:unit`).
   - **Docker/Postgres integration gate:** `npm run gate:integration` (Vitest `globalSetup` managing pinned `pgvector/pgvector:pg16` DB lifecycle + `npm run test:integration`, excluding `tests/spikes/`).
   - **Composite repository gate:** `npm run gate` (`npm run gate:offline && npm run gate:integration`).
   - **Opt-in live checks:** Human-executed `--live` validation scripts and go/no-go checklist live outside `npm run gate` and are never run by automated agents.
   - **Single Ubuntu Linux CI runner:** `.github/workflows/ci.yml` runs on a single Ubuntu Linux runner executing the full offline gate (`npm run gate:offline`) and native Docker/Postgres integration gate (`npm run gate:integration`) via `npm run gate`.
   - Never skip or weaken architecture lint rules to make feature code pass.
3. **Markdown describes rules; executable checks enforce them:** Do not claim an invariant or contract is enforced until its executable linter rule or positive/negative test exists, passes in the repository gate, and is recorded in `docs/exec-plans/active/plan.md`.
4. **Respect component boundaries, single-owner config, and barrel encapsulation:**
   - Import cross-component symbols only from allowed callers via each component's root `index.ts` barrel as specified in `docs/design-docs/design.md`.
   - Thin MCP servers (`mcp-servers`) depend exclusively on `shared-kernel` (IPC transport/protocol & schemas)—never on `search-memory`, `storage-core`, or `pg`.
   - Raw `pg` pools stay strictly private inside `storage-core`, `@github/copilot-sdk` may be imported only from `src/orchestrator/sdk-client.ts`, and `process.env` may be read only at startup in `daemon-app` via `shared-kernel`'s `loadConfig(env)` (including `$CREDENTIALS_DIRECTORY` and strict `TRUST_PROXY` allowlist validation).
5. **Preserve the compact local-first Ubuntu Server security perimeter:** Never introduce Azure/cloud or Kubernetes/AKS SDKs (`@azure/*`, `@kubernetes/client-node`), Kubernetes manifests, native C/C++ database addons (`better-sqlite3`, `libpg-query`), `.sh` scripts, removed Archon non-session domains, Docker socket mounts, host `git` access to container-writable `.git`, raw SQL MCP tools, or unredacted secret writes. Keep daemon HTTP (`http-web-api`) and PostgreSQL (`5432`) bound strictly to `127.0.0.1` behind a local reverse proxy with `ufw` exposing only HTTPS (`443` / Tailscale interface), keep IPC on a `0600` Unix domain socket inside a `0700` service-user-owned runtime directory, and keep workspace container lifecycle behind the internal `WorkspaceRuntime` seam inside `sandbox-broker` (`DockerWorkspaceRuntime` on native Linux Docker Engine in v1) without widening component boundaries.
6. **Branch, authorization & developer tooling discipline:** Execute changes serially on the assigned worktree branch (no per-milestone task branches, rebases, claim pushes, or task merges) and never run `git push`, create a PR, or merge without explicit user authorization. Python 3 is a local developer prerequisite solely for `.github/hooks/scripts/` Stop hooks and is never a runtime dependency of Archon-Lite.
7. **Keep specifications timeless:** Record execution progress, approval state, and milestone tracking exclusively in `docs/exec-plans/active/plan.md`.
