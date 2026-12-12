# Archon-Lite Repository Map & Agent Rules

This repository implements **Archon-Lite**, a compact, local-first, Windows-first (Linux v1.1) coding-agent harness replacing cloud-dependent Archon services with local PostgreSQL 16+ (`pgvector` + `tsvector` + `pg_trgm`), hardened Docker workspace containers, GitHub App authentication for up to 10 allowlisted users, async dual-reviewer publication gating, dual local MCPs, a durable PR progress clock, and a single-tab Session Web UI.

## Planning & Specification Map

- `ARCHITECTURE.md` — High-level overview of the target component architecture and runtime boundaries.
- `docs/design-docs/design.md` — Authoritative target architecture specification: directory layout, Mermaid dependency graph, data flows, architecture invariants (`A-01`..`A-12`), and unified component contracts (`C-01`..`C-10`).
- `docs/verification.md` — Timeless verification specification mapping every invariant (`A-XX`) and component contract (`C-XX`) to positive/negative checks, exact commands, and expected diagnostics.
- `docs/exec-plans/active/plan.md` — **Single source of truth** for execution state, approval state, milestone ordering, enforcement state, and the verification `Progress log`.

## Operating Rules

1. **Build the enforcement harness first:** Implement the Node.js 24 TypeScript scaffold, custom architecture linter (`npm run lint:arch`), positive/negative structural fixture tests, and CI / repository gate (`npm run gate`) before implementing product components.
2. **Run the repository gate on every milestone, commit, and PR:** Every change must pass the verification gate defined in `docs/verification.md`. Never skip or weaken architecture lint rules to make feature code pass.
3. **Markdown describes rules; executable checks enforce them:** Do not claim an invariant or contract is enforced until its executable linter rule or positive/negative test exists, passes in `npm run gate`, and is recorded in `docs/exec-plans/active/plan.md`.
4. **Respect component boundaries and barrel encapsulation:** Import cross-component symbols only from allowed callers via each component's root `index.ts` barrel as specified in `docs/design-docs/design.md`.
5. **Preserve the compact local-first security perimeter:** Never introduce Azure/cloud or Kubernetes/AKS SDKs (`@azure/*`, `@kubernetes/client-node`), Kubernetes manifests, native C/C++ database addons (`better-sqlite3`, `libpg-query`), `.sh` scripts, removed Archon non-session domains, Docker socket mounts, host `git` access to container-writable `.git`, raw SQL MCP tools, or unredacted secret writes. Keep workspace container lifecycle behind the internal `WorkspaceRuntime` seam inside `sandbox-broker` (`DockerWorkspaceRuntime` in v1) without widening component boundaries.
6. **Keep specifications timeless:** Record execution progress, approval state, and milestone tracking exclusively in `docs/exec-plans/active/plan.md`.
