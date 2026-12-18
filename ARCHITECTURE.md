# Archon-Lite target architecture

One Ubuntu 26 Server runs a non-root Node.js 24 TypeScript service, native PostgreSQL 16+ with pgvector, and rootless Linux Docker Engine >=28. Up to ten allowlisted GitHub users share a single-tab Session UI and human search. The server checks each agent action against the authenticated user's current repository permissions. Local-first means local data, indexing and workspaces, not local inference. Accepted user messages reach the SDK unchanged; a detected secret blocks submission for correction. Mask secrets in retrieved context and tool results before sending them to providers.

See [design and contracts](docs/design-docs/design.md), [executable checks](docs/verification.md) and [execution, approval and enforcement](docs/exec-plans/active/plan.md).

## Import order

The 11 components use five layers. Within each layer callers precede dependencies below. The component map in `scripts/arch-lint.ts` must allow exactly 33 barrel imports; check the [diagram and caller table](docs/design-docs/design.md#component-dependency-diagram) against it, not as separate policies. Only the composition root and foundation permit layer skips.

| Layer | Components in dependency order (caller first) |
|---|---|
| L4 | `daemon-app` composes the service and CLI; `http-web-api` serves authenticated HTTPS-proxied UI and replayable SSE. |
| L3 | `pr-clock` monitors watches and delivers due work via `agent-orchestrator`, which runs SDK turns, automatic isolated extraction and parallel reviews. It calls `session` for lifecycle, projections and publication evidence, `sandbox-broker` for linked worktrees and external writes, `shared-search` for retrieval and `memory` for validated conversational changes and extracted facts. |
| L2 | `auth-principal` owns OAuth, refresh, browser sessions and live authority. |
| L1 | `storage-core` owns private pure-JS `pg`, bootstrap, migrations, transactions, leases and recovery fences. |
| L0 | `shared-kernel` owns configuration parsing, types, ports, redaction, key provider and HTTP client. |

`daemon-app` reads the environment once and injects `AuthWebPort` into Web and the five store ports into their services. Only `auth-principal` and `daemon-app` import `storage-core`. `session` and `memory` each import only `shared-kernel`; callbacks nudge the same embedding worker. No database tools or SQL interface for agents.

Architecture lint must check import direction, barrels, cycles, ownership (including private `pg`, config and the sole SDK importer `src/orchestrator/sdk-client.ts`) and forbidden dependencies. Test actual port wiring, data visibility, role permissions, ordering and isolation at the component boundaries, not by inferring behavior from source syntax.

## What survives restart

- PostgreSQL holds canonical Session history, scoped provenance, Memory revisions, both searchable corpora and vectors, encrypted credentials, revocations, publication evidence, watches, checkpoints, scheduled work and budgets. Shared human and scoped agent queries fuse lexical and exact `vector(1024)` cosine rankings. Session metadata discovery is independent of turn state. Accepted user prompts, including generation zero, have their own scoped replay rule; assistant/tool content needs durable clean finalization.
- No SDK checkpoint survives. Ordinary clean follow-ups by the same actor in the same Session must reuse the live isolated coding instance, with unchanged authority, sources, prompt, tools and policy and a new lease each turn. Block coding without proof of safe rebinding. Stop, actor or scope changes, interruption and restart force disposal and bounded authorized reconstruction showing decisions, open work, interruptions, omissions and scoped paging.
- Human search is Sessions-only. Agents search both corpora and may answer Memory lookups conversationally. No Web → Memory import, direct controls, endpoints or review queue. Explicit additions, corrections and deletions require verified current-user intent; resolve ambiguity in conversation and fence changes to the exact revision. Clean human coding completion separately triggers private, additive extraction. Automatic remediation suppresses unsafe content. Memory never grants authority; legacy candidates remain excluded.
- HTTP validators and embedding-only cooldowns are bounded per principal in RAM. One durable due queue handles notifications, repairs and wakes.
- Two independent reviewers receive identical frozen input; the orchestrator binds trusted run evidence. Exact human consent gates even intermediate branch publication, never final delivery by implication. The broker fences single-use dispatch against Stop. GitHub establishes outcomes; unclear writes require human reconciliation. No operation journal or automatic replay.

## Trust boundaries

- One host-preserving Caddy HTTPS template serves LAN or Tailscale clients over loopback TCP. Only GitHub App OAuth authenticates production users. The trusted stdio SDK child shares the daemon UID and ambient app peer access; it is not a sandbox. Each live instance has private disposable scratch. SDK inference, broker Git and authenticated GitHub calls are separate host capabilities, never workspace tools for arbitrary downloads. Publication uses the approving human's live credential.
- Interactive and unattended coding use the same offline non-root execution policy. Only broker-approved checks may use the pinned toolchain. Dependencies come from the image or a verified npm tree prepared once in isolation and reused read-only across compatible Sessions. The broker rejects stale or unapproved inputs. Dependency changes are manual: the agent cannot trigger preparation, approve edits, install packages or access a registry. Treat builds as arbitrary untrusted code; isolate their output and check artifacts. Unattended turns are single-repo.
- Every coding path, including unattended work, uses a broker-owned linked worktree and separate ref per Session/branch on a trusted bare mirror. Sandboxes see only isolated files; the broker validates changes and expected heads and performs all Git operations, including commits.
- Dedicated same-host PostgreSQL uses only a restricted Unix socket and distinct daemon, migrator and admin peers. A dedicated connection holds the instance lock; loss stops dispatch. Only a verified same-host ordinary restart reclaims automatically. Check current private daemon state safety, never persistent directory identity. Independently pin the maintenance-owned controls and external marker. Recovery blocks work until reconciliation and fresh authenticated human exit.
- Development assumes disposable data. Host or key loss can destroy all history, Memory and unpushed changes. Backup and proven restoration are separate prerequisites for production, not part of the development service.
