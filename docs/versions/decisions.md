# Proxy decisions

## v0.1

- First useful slice? A durable single-user Sessions conversation. Where? Windows Node 24 baseline and Edge on loopback 4201.
- How to schedule and persist? One global FIFO on SQLite, idempotent submissions and polling. Close browser? Continue. Crash? Interrupt active work, drain queued tasks without replay.
- How to use Copilot? Real SDK, text only, all tools denied, full successful context or explicit overflow. How to isolate tests? Explicit deterministic adapter, never fallback.
- Exclusions? Shared access, deployment, Stop/Resume and repository automation. Publication? Agents edit locally; contestant pushes only the arena branch.
- Approve design, map and workflow? Yes, including the four components and SDK verification risk. Plan questions? None; approve M-01 with direct Ubuntu tests instead of hosted CI.
