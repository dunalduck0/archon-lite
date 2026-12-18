# Archon-Lite Repository Map & Agent Rules

**Archon-Lite** is a compact, local-first, Linux-first, sessions-only coding-agent harness running 24/7 on **Ubuntu 26 Server** as a dedicated non-root `systemd` service (`archon-lite`).
It uses native PostgreSQL 16+ `pgvector` (`vector(1024)`) on the daemon's Ubuntu host (Unix socket with peer authentication; ephemeral PG16 containers are test-only), RRF hybrid search shared by the separate Session and Memory domains, hardened native Linux Docker Engine workspaces, and GitHub App OAuth for <=10 allowlisted users.
Core capabilities include live Copilot SDK coding sessions, automatic scoped Memory, independent automatic dual review and human publication approval, durable PR monitoring, and a single-tab Session UI over LAN / Tailscale HTTPS.

## Review, PR & Merge Policy

For a plan or an assigned `code-feature` milestone or task, the working session **automatically opens one draft PR** from its feature branch to `main` under existing push and PR permissions. No additional per-item approval is needed. Keep unrelated work out. Merge requires separate authorization.

This section incorporates the [review and PR lifecycle](docs/review-pr-lifecycle.md) as mandatory policy for both plans and implementations. Follow it instead of local fallback rules: run quality and security in parallel on different model families, post both rounds on the draft, then verify Ready before native review.

## Document Map

- `AGENTS.md` — Which agent to use, how to open a PR and which rules apply across the repository.
- [Architecture and design](docs/design-docs/design.md) — Runtime topology, trust boundaries, directory tree, dependency graph, data flows, invariants (`A-01`..`A-12`) and contracts (`C-01`..`C-11`).
- [Verification](docs/verification.md) — Positive/negative cases, gate commands and expected diagnostics for every `A-XX` and `C-XX`.
- [Execution plan](docs/exec-plans/active/plan.md) and linked `plan-<slug>.md` files — **Single source of truth** for execution status, approval state, milestone ordering, enforcement state, and the `Progress log`. Keep the other three specs timeless.

## Custom Agents & Role Guide

- **Design:** [`talk-feature`](.github/agents/talk-feature.agent.md) discusses ideas without editing files. Ask it to "Design this repo from our discussion" to write the design and create `AGENTS.md` if missing. The `write-design:` prefix is optional.
- **Review rules:** `talk-feature` keeps existing rules. If `docs/review-pr-lifecycle.md` is missing, it asks how reviews and PRs should work unless you already told it. It creates and links that file only if you provide instructions. Otherwise it writes just the design and `AGENTS.md`.
- **Design review:** [`simplify-design`](.github/agents/simplify-design.agent.md) recommends ways to simplify a design without editing it.
- **Planning:** [`plan-feature`](.github/agents/plan-feature.agent.md) synchronizes the four core planning documents and linked plans without implementing code.
- **Review:** [`review-code-quality`](.github/agents/review-code-quality.agent.md) and [`review-code-security`](.github/agents/review-code-security.agent.md) audit plans and diffs against `A-01`..`A-12`, `C-01`..`C-11` and `docs/verification.md`. Strictly read-only; never spawn Docker containers or persistent daemons.
- **Implementation:** [`code-feature`](.github/agents/code-feature.agent.md) builds the executable enforcement harness first. Prefer one Windows session per milestone or task for authoring, review and fixes. The application and full gates remain Linux-only; Windows is not a blocker for development.

## Core Universal Invariants

Details and executable checks live in `docs/design-docs/design.md` and `docs/verification.md`.

- **Executable enforcement over prose:**
  - Markdown describes rules; executable checks enforce them—never skip or weaken lint rules, and never claim enforcement before `npm run gate` passes and is logged in `docs/exec-plans/active/plan.md`.
- **Module boundaries & strict isolation:**
  - Use the architecture linter's component map as the single import policy; check the design's caller table and diagram against it. Keep acyclic barrel-only imports, config in `daemon-app`, private `pg` in `storage-core` and the sole production SDK import in `src/orchestrator/sdk-client.ts`.
  - PostgreSQL owns history. Ordinary same-user follow-ups must reuse the live coding session with new turn fences. Block coding if unsafe; rebuild only on invalidation. Never persist SDK checkpoints. Keep unavailable capabilities disabled.
- **Zero cloud, K8s, native-addon, or legacy sprawl:**
  - Zero cloud/K8s SDKs (`@azure/*`, `@kubernetes/client-node`), K8s manifests, native DB addons (`better-sqlite3`, `libpg-query`), `.sh` scripts, or legacy non-session Archon domains (`A-02`, `A-03`).
- **Ubuntu 26 Server security perimeter:**
  - Use loopback HTTP behind host-preserving TLS and socket-only PostgreSQL. All coding uses isolated broker-owned Git worktrees; offline rootless sandboxes see files only. GitHub establishes external outcomes. Never blindly replay writes.
  - Interactive and unattended workspaces use approved checks and read-only dependencies only. Use a pinned image or reuse a verified npm tree prepared once per approved input set outside the workspace with scripts disabled. Dependency changes are manual. No workspace installs, writable dependency caches or automatic fallback.
  - Separate peer identities. Check daemon state safety, not continuity; independently pin recovery controls. Development data and unpushed work can be lost entirely. Backup and verified restoration are separate production prerequisites. Keep caches in RAM and durable due work in one queue.
  - Expose typed tools only (no database MCP or arbitrary SQL). The server identifies the user and checks their current repository access; the model cannot supply either.
  - Human search is Sessions-only. Memory is untrusted context: automatic extraction plus scoped conversational agent requests, never direct UI/API management. Require explicit current intent and exact revisions for destructive changes. Git publication still requires explicit human approval; a branch push is not final delivery. See [flows](docs/design-docs/design.md#end-to-end-flows).
  - Send user messages unchanged or, if a secret is detected, ask the user to revise before sending. Mask secrets in retrieved context and tool results before SDK input, and before tool dispatch, storage, logging or SSE (`A-04`..`A-12`).
- **Opt-in live checks & developer hooks:**
  - Human-only `--live` validation scripts stay outside `npm run gate`; Python 3 is a local developer prerequisite solely for `.github/hooks/scripts/` Stop hooks and is never a runtime dependency.
