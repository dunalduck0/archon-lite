# Archon-Lite target architecture

One Ubuntu 26 Server runs a non-root Node.js 24 TypeScript service, native PostgreSQL 16+ with pgvector, and rootless Linux Docker Engine >=28. Up to ten allowlisted GitHub users share a single-tab Session UI and human search. The server checks each agent action against the authenticated user's current repository permissions. Local-first means local data, indexing and workspaces, not local inference. Accepted user messages reach the SDK unchanged; a detected secret blocks submission for correction. Mask secrets in retrieved context and tool results before sending them to providers.

See [design and contracts](docs/design-docs/design.md), [executable checks](docs/verification.md) and [execution, approval and enforcement](docs/exec-plans/active/plan.md).

## Import order

The 11 components use five layers. Within each layer callers precede dependencies below; the [34 explicit edges](docs/design-docs/design.md#component-dependency-diagram), not layer membership alone, authorize barrel imports. Only the composition root and foundation permit layer skips.

| Layer | Components in dependency order (caller first) |
|---|---|
| L4 | `daemon-app` composes the service and CLI; `http-web-api` serves authenticated HTTPS-proxied UI and replayable SSE. |
| L3 | `pr-clock` monitors watches and delivers due work via `agent-orchestrator`, which runs SDK turns, separate extraction and parallel reviews. It calls `session` for lifecycle, projections and approval evidence, `sandbox-broker` for isolated workspaces and external writes, `shared-search` for retrieval and `memory` for proposals. |
| L2 | `auth-principal` owns OAuth, refresh, browser sessions and live authority. |
| L1 | `storage-core` owns private pure-JS `pg`, migrations, transactions, leases and native maintenance. |
| L0 | `shared-kernel` owns configuration parsing, types, ports, redaction, key provider and HTTP client. |

`daemon-app` reads the environment once and injects `AuthWebPort` into Web and the five store ports into their services. Only `auth-principal` and `daemon-app` import `storage-core`. `session` and `memory` each import only `shared-kernel`; callbacks nudge the same embedding worker. No database tools or SQL interface for agents.

## What survives restart

- PostgreSQL holds canonical Session history and clean output, scoped provenance, Memory revisions and approvals, both searchable corpora and their vectors, encrypted credentials and revocations, review evidence, watches with a current checkpoint, pending notifications and scheduled work, and admission/budget evidence. Shared human and scoped agent queries fuse lexical and exact `vector(1024)` cosine rankings. Scoped agents can discover redacted Session metadata regardless of turn state; only durably clean assistant output is eligible for agent reads, search, embeddings and handoff.
- Every SDK turn starts fresh from bounded authorized history. Proposal text exists only in the isolated extraction path and human-controlled Memory lifecycle until approved. HTTP validators and embedding-only cooldowns are bounded per principal in RAM. Losing them costs requests, never authority or durable work.
- The broker fences single-use dispatch against Stop. Session history establishes intent, not external success. GitHub establishes outcomes; unclear writes require human reconciliation. No operation journal or automatic replay.

## Trust boundaries

- One host-preserving Caddy HTTPS template serves LAN or Tailscale clients over loopback TCP. Only GitHub App OAuth authenticates production users. The trusted stdio SDK child shares the daemon UID and ambient app peer access; it is not a sandbox. Each invocation gets a disposable home. Untrusted commands run in hardened non-root workspaces. Unattended turns are offline and single-repo. Publication uses the approving human's live credential.
- Dedicated same-host PostgreSQL uses only a restricted Unix socket and distinct daemon, migrator and admin peers. A dedicated connection holds the instance lock; loss stops dispatch. Only a verified same-host ordinary restart reclaims automatically. Check current private daemon state safety, never persistent directory identity. Independently pin the maintenance-owned control directory and external restore marker.
- A system unit runs the non-root daemon against that user's rootless Docker service. A separate admin-only timer uses native database dumps and encrypted restic snapshots. Operators restore verified data into an independently provisioned local cluster, switch the root-owned `/etc/archon-lite/postgres.env` under the target lock and verify the production endpoint before marker clearance. Revoke restored authority, reconcile GitHub and workspaces, and require fresh authenticated human exit. A database lock cannot fence another cluster.
