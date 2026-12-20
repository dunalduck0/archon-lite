# Arena c3 — Proxy Decisions Log

Every question, proposal, and approval gate from `talk-feature` and `plan-feature` answered by contestant c3 as the user's proxy.

## v0.1 — Local Copilot SDK Web UI

### `talk-feature` Approval & Proposals
- **Question / Gate:** Approve `docs/design-docs/design.md`, `AGENTS.md`, and `docs/pr-workflow.md` as written, including four proposals:
  1. Bind unauthenticated v0.1 server to `127.0.0.1` by default (port `4301`, configurable via `PORT`/`HOST`).
  2. Use server-rendered HTML with lightweight static CSS/JS assets (inline no-FOUC theme bootstrap, `EventSource`, safe Markdown renderer).
  3. Queue concurrent prompts per session in FIFO order (`queued` → `running` → `finished` | `failed`).
  4. Derive a default session title when "New session" title is left blank.
- **Proxy Answer:** Approved all three files and all four proposals. Loopback binding protects the unauthenticated v0.1 server; server-rendered HTML + SSE aligns directly with `docs/target/design-v1.0.md` §7 and `docs/target/ui-v1.0.md` §10; FIFO queuing establishes the exact run-queue semantics needed for v0.2+ durability and v0.3+ multi-user turn submission.

### `plan-feature` Approval
- **Question / Gate:** Approve `docs/exec-plans/active/plan.md` (`Status: draft` → `Status: approved`) with `M-01` (Offline session runs) and `M-02` (Local Sessions in Edge).
- **Proxy Answer:** Approved. Splitting core adapter/sessions (`M-01`) from web/SSE/Playwright Edge (`M-02`) keeps each `code-feature` turn focused and independently verifiable.

## v0.2 — Ubuntu Deployment, Disk Persistence, and Durable Runs

### `talk-feature` Approval & Proposals
- **Question / Gate:** Approve evolved `docs/design-docs/design.md` and `AGENTS.md` for v0.2, including four proposals:
  1. Interrupted `running` → `queued` restart recovery policy (with fresh generation token; `stopped` runs never restart).
  2. 500-event retained replay window per session with `session.snapshot` fallback when `Last-Event-ID` is unavailable/evicted.
  3. `409 Conflict` on invalid run state transitions (e.g., resuming a non-stopped run, answering a non-waiting run) and duplicate `requestId` with mismatched content.
  4. `AbortSignal` and `onQuestion` hooks on `C-03` (`copilot-adapter`).
- **Proxy Answer:** Approved both files and all four proposals. Every proposal directly supports `docs/target/design-v1.0.md` §3 run lifecycle and INV-4 durability while keeping the component boundaries clean for v0.3 PostgreSQL migration.

### `plan-feature` Approval
- **Question / Gate:** Approve updated `docs/exec-plans/active/plan.md` with `M-03` (durable runs + disk persistence + recovery) and `M-04` (web controls + SSE replay + Ubuntu `192.168.1.55:4302` deployment + LAN Edge E2E).
- **Proxy Answer:** Approved. Keeping `npm test` offline while testing Ubuntu LAN + restart recovery in a dedicated E2E gate preserves fast CI and proves real cross-host durability.
