# Archon-Lite Repository Map & Agent Rules

## What This Repository Is

**Archon-Lite** is a compact, local-first, Linux-first, sessions-only coding-agent harness running 24/7 on **Ubuntu 26 Server** as a dedicated non-root `systemd` service (`archon-lite`).
It replaces cloud-dependent Archon services with local PostgreSQL 16+ `pgvector` (`vector(1024)`) RRF hybrid search across `memories` and `searchable_messages`, hardened native Linux Docker Engine workspaces, and GitHub App OAuth for <=10 allowlisted users.
Core capabilities include async dual-reviewer publication gating, dual local MCPs (`archon-postgres-mcp`, `archon-memory-mcp`), a 24/7 durable PR progress clock, and a single-tab Session Web UI over **LAN / Tailscale HTTPS**.

## Document Map

- `ARCHITECTURE.md` — Concise entry point for the 10-component target architecture, 5 layers, trust boundaries, and runtime topology.
- `docs/design-docs/design.md` — Authoritative timeless specification: directory tree, 5-layer 28-edge Mermaid dependency graph, data flows, invariants (`A-01`..`A-12`), and unified contracts (`C-01`..`C-10`).
- `docs/verification.md` — Timeless verification specification mapping every `A-XX` and `C-XX` to positive/negative cases, gate commands, and expected diagnostics.
- `docs/exec-plans/active/plan.md` — **Single source of truth** for execution status, approval state, milestone ordering, enforcement state, and the `Progress log`.

## Custom Agents & Role Guide

- **Planning (`start-repo`, `plan-feature` — `.github/agents/start-repo.agent.md`, `.github/agents/plan-feature.agent.md`):**
  - Synchronize all 5 planning files together, prune superseded references, and run at least 2 rounds each of `review-code-quality` and `review-code-security` before handoff.
  - Keep `AGENTS.md`, `ARCHITECTURE.md`, `docs/design-docs/design.md`, and `docs/verification.md` strictly timeless (no status banners or milestone IDs); track status and milestones solely in `docs/exec-plans/active/plan.md`.
- **Review & security audit (`review-code-quality`, `review-code-security` — `.github/agents/review-code-quality.agent.md`, `.github/agents/review-code-security.agent.md`):**
  - Strictly read-only dual reviewers supporting planning-artifact audits, full-diff code reviews, and Round 2 fix/regression verification; callers MUST assign them to different model families (and different from the implementer/planner where available) using live spawn-time IDs whenever the runtime exposes a `model` selector, and reviewers never spawn Docker containers or persistent daemons.
  - Verify plans and diffs against `A-01`..`A-12`, `C-01`..`C-10`, the 5-layer downward-or-same-layer-acyclic 28-edge dependency matrix in `docs/design-docs/design.md`, and positive/negative cases in `docs/verification.md`; flag unredacted secrets, host/container or child-process boundary violations, unauthorized credential sharing, or weakened lint/test checks.
- **Implementation (`code-feature` — `.github/agents/code-feature.agent.md`):**
  - Build the executable enforcement harness (linter, structural fixtures, CI gate) first, before product components, and run the **Linux-only** verification gate (`npm run gate` = `npm run gate:offline && npm run gate:integration`) on every milestone, commit, and PR; stop immediately with `BLOCKER: non-Linux execution environment` on non-Linux hosts.
  - **Authorized milestone PR & conditional auto-merge workflow:** Execute one milestone per branch/PR targeting `main`: run the Linux verification gate (`npm run gate`), commit, push and open a Draft PR (`gh pr create --draft`, no Agent assessment block), run a **2-round max** dual review (`review-code-quality` + `review-code-security`: Round 1 full PR diff, Round 2 scoped to Round 1 fixes/regressions; `critical`/`high` mandatory, `medium`/`low` optional) with structured PR comments (`gh pr comment`), record `DONE` in `docs/exec-plans/active/plan.md`, mark Ready (`gh pr ready`), address native GitHub Copilot Code Review threads (at most 1 fix pass), and run `gh pr merge --squash` **only** when zero unaddressed `critical`/`high` findings, all required CI checks green, and zero unresolved native Copilot review threads all hold on the latest head SHA (otherwise leave the PR open for human review).

## Core Universal Invariants

Details and executable checks live in `docs/design-docs/design.md` and `docs/verification.md`.

- **Executable enforcement over prose:**
  - Markdown describes rules; executable checks enforce them—never skip or weaken lint rules, and never claim enforcement before `npm run gate` passes and is logged in `docs/exec-plans/active/plan.md`.
- **Module boundaries & strict isolation:**
  - Respect the 5-layer downward-or-same-layer-acyclic 28-edge dependency matrix, barrel-only `index.ts` imports, single-owner `loadConfig(env)` in `daemon-app`, private `pg` pools in `storage-core`, single-file `@github/copilot-sdk` isolation under `src/` (`src/orchestrator/sdk-client.ts`) with `mode: "replace"` custom prompts, and `mcp-servers -> shared-kernel` isolation.
- **Zero cloud, K8s, native-addon, or legacy sprawl:**
  - Zero cloud/K8s SDKs (`@azure/*`, `@kubernetes/client-node`), K8s manifests, native DB addons (`better-sqlite3`, `libpg-query`), `.sh` scripts, or legacy non-session Archon domains (`A-02`, `A-03`).
- **Ubuntu 26 Server security perimeter:**
  - Keep daemon HTTP and PostgreSQL (`5432`) strictly loopback-only behind a TLS reverse proxy, workspace containers hardened non-root (rootless default) behind internal `WorkspaceRuntime`, and Git/GitHub operations host-brokered.
  - Enforce scoped capability IPC over `$RUNTIME_DIRECTORY`, maintenance-only `archon_admin` DB credentials, per-turn acting-user attribution, and mandatory redaction before SDK input, persistence, or SSE output (`A-04`..`A-12`).
- **Opt-in live checks & developer hooks:**
  - Human-only `--live` validation scripts stay outside `npm run gate`; Python 3 is a local developer prerequisite solely for `.github/hooks/scripts/` Stop hooks and is never a runtime dependency.
