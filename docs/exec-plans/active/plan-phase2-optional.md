# Archon-Lite Optional Phase 2 Execution Plan

Status: draft

## Goal

Deliver the cleanly decoupled optional Phase 2 extensions after the Ubuntu 26 Server v1 baseline (`M-01`..`M-10` in `docs/exec-plans/active/plan.md`) is complete:
- **`M-11`:** Optional versioned `pgvector` semantic search layer extending `search-memory` (`C-05`) and `storage-core` (`C-02`) with graceful lexical fallback (`A-10`).
- **`M-12`:** Optional allowlisted custom workspace container images extending `sandbox-broker` (`C-04`) and optional ACP adapter registration boundary hook extending `daemon-app` (`C-10`) without widening component boundaries (`A-01`, `A-02`, `A-06`).

Keeping `M-11` and `M-12` in this focused linked plan allows `docs/exec-plans/active/plan.md` to close cleanly to `Status: completed` once the Ubuntu 26 Server v1 baseline (`M-01`..`M-10`) passes.

## Execution policy

- **Serial, same-branch execution:** Execute milestones serially on the assigned worktree branch. Do not create per-milestone task branches, rebase, perform claim pushes, or merge task branches.
- **Explicit user authorization for remote Git/GitHub actions:** Never run `git push`, create a pull request, or merge without explicit user authorization.
- **Linux-only gate execution requirement:** All verification gate commands (`npm run gate:offline`, `npm run gate:integration`, `npm run gate`) **MUST run on Linux** (the Ubuntu 26 Server, a Linux dev container, or the Ubuntu GitHub Actions CI runner). On non-Linux hosts (`process.platform !== 'linux'`), `code-feature` must stop immediately with `BLOCKER: non-Linux execution environment`, and `scripts/check-linux-env.ts` (invoked at the start of both `gate:offline` and `gate:integration` outside Vitest discovery) plus `tests/integration/global-setup.ts` fail fast with a clear diagnostic.
- **Automated gate vs. human-only live checks:** Human-executed `--live` external checks in `tests/spikes/` are strictly excluded from `code-feature`'s automated verification gate and from `npm run gate`.
- **Developer hook prerequisite:** Python 3 is a local developer prerequisite solely for `.github/hooks/scripts/` Stop hooks; it is never a runtime dependency of Archon-Lite.

## Verification gate

- **Offline gate:** `npm run gate:offline` = `tsx scripts/check-linux-env.ts && npm run lint:arch && npm run typecheck && npm run test:arch && npm run test:unit`.
- **Docker/Postgres integration gate:** `npm run gate:integration` = `tsx scripts/check-linux-env.ts` + Vitest `tests/integration/global-setup.ts` (Linux-only, isolated ephemeral digest-pinned `docker-compose.test.yml` with `127.0.0.1:0` random port, `tmpfs` data, dedicated test project/network, and production-name collision guard) + `npm run test:integration` (excluding `tests/spikes/`).
- **Composite repository gate:** `npm run gate` = `npm run gate:offline && npm run gate:integration`.
- Every milestone in this plan runs `npm run lint:arch` and full `npm run gate` in its `Done when` criteria, verifying only `[phase2-optional]` verification rows in `docs/verification.md` whose owning milestone is implemented.

## Contract & Invariant Traceability (Phase 2 Optional — Exact Sub-Row Ownership)

| Verification sub-row (`docs/verification.md` `[phase2-optional]`) | Owning / First-Required Milestone | Test file(s) |
|---|---|---|
| `A-01`, `A-02` (enforced continuously via `npm run lint:arch`) | `M-11`, `M-12` | `tests/arch/arch-lint.test.ts` |
| `A-06` (allowlisted custom workspace images — `[phase2-optional]`) | `M-12` | `tests/integration/sandbox/custom-images.test.ts` |
| `A-10` (optional `pgvector` semantic layer — `[phase2-optional]`) | `M-11` | `tests/integration/search/unified-search-semantic.test.ts` |
| `C-02` (additive `pgvector` schema/queries — `[phase2-optional]`) | `M-11` | `tests/integration/search/unified-search-semantic.test.ts` |
| `C-04` (optional custom workspace images — `[phase2-optional]`) | `M-12` | `tests/integration/sandbox/custom-images.test.ts` |
| `C-05` (optional `pgvector` semantic layer — `[phase2-optional]`) | `M-11` | `tests/integration/search/unified-search-semantic.test.ts` |
| `C-10` (optional ACP boundary hook — `[phase2-optional]`) | `M-12` | `tests/integration/app/daemon-acp.test.ts` |

## Milestones

### `M-11` — Optional Versioned `pgvector` Semantic Search Layer (`C-05` Extension)
- **Depends on:** `M-06` in `docs/exec-plans/active/plan.md` *(decoupled from `M-10` and optional for Ubuntu 26 Server v1 baseline)*
- **Owns:** `src/search/` (embedding worker & cosine merge), `src/storage/` (additive `pgvector` embedding queries), `db/migrations/` (additive `pgvector` embedding columns/tables/versioned `embedding_profile`), `tests/integration/search/unified-search-semantic.test.ts`
- **Covers:** `C-05` (semantic extension), `C-02` (additive `pgvector` queries), `A-10` (optional `pgvector` semantic layer & lexical fallback).
- **Work:**
  - Add async local embedding pipeline supporting Ollama (`truncate: false`) and local ONNX with versioned `embedding_profile` metadata and exact cosine similarity search over `pgvector` via `storage-core` (deferring HNSW until corpus size requires it).
  - Merge semantic scores with lexical search while preserving parent-session deduplication, live repo-access filtering for agent callers, and graceful lexical fallback with visible freshness status whenever the embedding worker is disabled, lagging, or rejects oversized chunks.
- **Done when:**
  - `npx vitest run tests/integration/search/unified-search-lexical.test.ts tests/integration/search/unified-search-semantic.test.ts` passes both lexical and semantic positive/negative cases (including `truncate: false` oversize handling and lexical fallback freshness status) for `A-10` and `C-05`.
  - `npm run lint:arch` and `npm run gate` pass cleanly on Linux.

### `M-12` — Optional Allowlisted Custom Workspace Images & Optional ACP Adapter Boundary Hook (`C-04` & `C-10` Extensions)
- **Depends on:** `M-10` in `docs/exec-plans/active/plan.md` *(decoupled from optional `M-11` and from Ubuntu 26 Server v1 baseline acceptance)*
- **Owns:** `src/sandbox/` (allowlisted custom container images), `src/app/` (optional ACP adapter boundary hook), `tests/integration/sandbox/custom-images.test.ts`, `tests/integration/app/daemon-acp.test.ts`
- **Covers:** Allowlisted custom workspace images (`C-04`, `A-06`), optional ACP adapter registration boundary (`C-10`, `A-01`, `A-02`).
- **Work:**
  - Add allowlisted custom workspace image configuration in `sandbox-broker` routed through `WorkspaceRuntime` / `DockerWorkspaceRuntime`, strictly preserving every `A-06` container hardening invariant (`--read-only` rootfs + bounded `tmpfs` `/tmp`, `--cap-drop=ALL`, dedicated non-root UID/GID with UID `>= 10000` on rootful fallback, no `sudo`, no `--privileged`/`--pid=host`/`--network=host`/`--userns=host`, zero `PortBindings`, no Docker socket, no creds) and `A-02` (zero K8s/cloud SDKs).
  - Define and test the optional ACP adapter registration hook in `daemon-app` without widening internal component boundaries.
- **Done when:**
  - `npx vitest run tests/integration/sandbox/custom-images.test.ts tests/integration/app/daemon-acp.test.ts` passes all positive and negative checks for allowlisted custom images (rejecting unallowlisted images or hardening bypasses) and optional ACP boundary registration.
  - `npm run lint:arch` and `npm run gate` pass cleanly on Linux (local and Ubuntu CI).

## Progress log

- `2026-12-13` — Created focused optional Phase 2 plan split out from `docs/exec-plans/active/plan.md` so the Ubuntu 26 Server v1 baseline (`M-01`..`M-10`) can close cleanly without blocking on optional `M-11` (`pgvector` semantic search) or `M-12` (allowlisted custom workspace images & optional ACP boundary hook). Status remains `draft`; designed, not enforced.
- `2026-12-13` — `PLAN UPDATED IN PLACE` (Review Round 2 `gpt-6.2-sol`): Synchronized Linux preflight (`scripts/check-linux-env.ts`), digest-pinned PG16 test compose reference, `--read-only` + bounded `tmpfs` portable disk containment on `M-12` custom images, and exact `[phase2-optional]` sub-row -> owning milestone traceability mapping aligned with `docs/verification.md`. Status remains `draft`; designed, not enforced.
