# Windows localhost chat — v0.1

**Goal:** Deliver the [design](../../design-docs/design.md)'s first complete browser conversation, including safe recovery and independent evidence that the model has no tools.

## Execution policy

One implementation turn for `code-feature` after explicit approval. No commit, push or PR. Use the saved contract proposals as approved: snapshot wire shapes, coarse error classes and bounded pending refresh. Scenario references below use **End-to-end flows** 1–3; invariant references use **Architecture invariants**.

**Verified by inspection:** The [base](../../../README.md) and checkout have no app, manifest, fixtures or tests. [CI](../../../.github/workflows/ci.yml) already selects Node 24 and runs `npm ci` then `npm test --if-present` with a manifest. The [Edge probe](../../design-docs/edge-ssh-probe.md) establishes disposable browser control only.

**Unverified:** Local Node 26 and installed CLI 1.0.129 are operator inputs. Local package compatibility, current Edge launch, available loopback bind, CLI authentication, SDK restrictions and retention need evidence. Do not assume Linux tests establish Windows behavior.

## Test approach

Use offline conversation checks with a controlled clock and injected fake model adapter, then real loopback HTTP with that adapter and the same fixtures in Playwright against installed headless Edge. Keep the app real. Review imports and configuration for capability boundaries. Separately exercise the actual CLI/SDK restrictions and one synthetic live conversation under the local operator's authorization. No external service stand-ins beyond the fake adapter and clock.

## Roadmap

```mermaid
flowchart TD
  subgraph Windows localhost chat
    M-01["M-01 Restricted chat and recovery"]
  end
```

## Milestones

### M-01 — Restricted chat and recovery

**Depends on:** None. Keep the restricted adapter, shared turn lifecycle and browser proof together: a fake-only app would not settle the release risk. Prove compatibility first to avoid building around an unusable SDK.

**Owns:** Planned `package.json`, `package-lock.json`, `tsconfig.json`, `src/web/` (C-01), `src/server/` (C-02), `src/conversation/` (C-03), `src/model/` (C-04), `tests/` including runners and fixtures; existing `README.md` for startup, failure, retention and verification guidance, `AGENTS.md` Layout and this progress log for status and separate runtime evidence.

**Work:**

1. First establish the environment from an isolated Windows worktree root. Verify versions, install and lock project-local npm dependencies only, reproduce with `npm ci`, prove a loopback bind and a disposable Edge launch. Qualify the installed authenticated CLI with the selected SDK outside the repository before live chat. Inspect effective tool exposure, context sources, permission denial and retention using the actual version pair. If restrictions cannot be demonstrated, block release and keep real use closed; never switch to a fake or relax policy. Disclose any observed external retention or uncertainty.
2. Implement [C-04 through C-01](../../design-docs/design.md#components-and-contracts) along `chat-ui → local-web` (HTTP only), `local-web → conversation → model-adapter`. Default to real; inject the fake only for tests. Pass only the current prompt to the adapter. Preserve one shared in-memory snapshot with atomic admission, full current replies and a 60-second default turn deadline. Uncertainty retires context, not visible history. Report context loss; only the next explicit submission creates fresh restricted context, without replay. Enforce browser validation before admission and restore pending views with bounded GETs only.
3. Provide the planned commands below. Automate readiness against the fixture's own `GET /api/conversation` with a bounded wait after successful bind. Prefer 4401, stay within 4400–4499 and derive exact authority from the bound endpoint. Use run-private temporary directories outside the repo. On failure as on success close only owned browsers, sessions, processes and listeners and remove disposable profiles and scratch data. Record versions, command, outcome and sanitized failure category per run, not transcripts, credentials or raw diagnostics.

**Done when:** All commands below are planned, from the isolated worktree root after `npm ci` on Windows Node 26 unless specified. Checks fail nonzero on unmet expectations; missing live evidence blocks release.

- `npm test` (also existing Linux Node 24 CI via `npm test --if-present`): typecheck and prove flows 1–3, A-02–A-04 without CLI or external network. Real HTTP returns ordered complete snapshots; reject wrong Host, supplied wrong Origin including scheme/port, missing POST Origin, unsupported content, malformed or blank input before model calls. Verify framing protection. Race a pending submission with a stale second POST: busy leaves state unchanged. Exercise timeout and other uncertain failure, late completion across a fresh turn, no retry or replay, safe errors and empty state on restart.
- `npm run test:edge`: flows 1–3, A-02–A-04. In a verified fresh disposable Edge profile exercise send, follow-up, second tab and pending reload through settlement without duplicate submission. Check inert hostile prompt/reply text, framing refusal, visible safe failure and context loss followed by explicit recovery. Fail rather than use a personal profile. Verify an interrupted fixture cleans up without disturbing a concurrent run.
- `npm run verify:restrictions`: flows 1 and 3, A-01, A-04. Pair source/configuration review with independent Windows runtime evidence from the production adapter and installed pair: minimal non-repo context, no built-in or registered tools, no repo, SSH or write capabilities, permission requests explicitly denied. Demonstrate fail-closed behavior when restriction enforcement is unavailable, with no unrestricted send. Neither model assurances nor a successful reply count.
- `npm start` and `npm run verify:live`: flows 1 and 3, A-01, A-02, A-04. Normal start reports only a ready loopback URL on successful bind; stop with Ctrl+C. After restriction proof, the live runner starts that real path and drives disposable Edge with a synthetic value and a follow-up requiring it without repeating it. Record full reply and contextual result separately from deterministic and restriction evidence. Missing CLI or authentication must yield safe unavailability without fallback; exercise those failures in isolation without changing shared login state.

## Progress log

- 2026-12-20 — Initial plan. Recovery decisions verified in saved flow 3. M-01 pending approval; no runtime or release evidence yet.
- 2026-12-20 M-01 STARTED — dunalduck0-arena-c4-sol; base `b7860bf01dcdb013ff3ee3d7ff8e7ee08058c7af` (no app, manifest or gate on base).
- 2026-12-20 — Windows Node 26.13.0/npm 11.20.0: `npm ci` passed; loopback bind on 4401 and standalone disposable headless Edge 159.0.4402.72 passed. The Edge probe did not exercise an app.
- 2026-12-20 — Independent unauthenticated stdio `ping` reported CLI 1.0.129 protocol 4. Pinned stable SDK 1.0.34 accepts protocol 3 only. `npm run verify:restrictions` reproduced SDK rejection before session creation; an isolated missing-CLI check also failed closed. No model prompt was sent. Effective tools, permission callbacks, repository context isolation in a live session, and retention were not verified. No full gate or Linux CI evidence.
- BLOCKER: M-01 requires a compatible approved CLI/SDK pair before implementation can proceed. The installed CLI and the stable SDK available from the configured registry cannot negotiate a protocol. Do not bypass the SDK version guard or substitute a fake for real acceptance.
- 2026-12-20 M-01 resumed by explicit proxy authorization on the same branch and base. The `@github` preview and unstable candidates both rejected CLI 1.0.129; worktree-local CLI 1.0.126-3 and 1.0.120 also reported protocol 4 to the stable SDK. No machine install was changed.
- DECISION: Pin official successor `@microsoft/copilot-sdk` 2.0.13-preview.3 with installed CLI 1.0.129. Both negotiated protocol 4 without bypasses, so implementation continued. The earlier version-pair blocker no longer reproduces on this pair.
- DECISION: Cap JSON request bodies at 64 KiB and bound pending refresh to 70 seconds plus the last fetch. The browser never retries POST. The production adapter stays unavailable if retirement cannot be confirmed.
- 2026-12-20 — C-01–C-04, A-02–A-04: pending/ordered state and framing tests failed for the intended reasons before implementation. `npm ci` and `npm run gate` passed on Windows Node 26.13.0 and isolated WSL Linux Node 24.24.0; the Linux run was not CI. The normal start entry emitted only its loopback URL, served an empty snapshot and closed through its SIGINT handler. `npm run test:edge` passed on headless Edge 159.0.4402.72, including concurrent-fixture interruption and cleanup.
- 2026-12-20 — C-04, A-01, A-04: production `npm run verify:restrictions` confirmed exact protocol, zero model-available tools, zero active/configured MCP servers, manual permission mode without auto-approval, and an isolated non-Git workspace. Missing CLI and an unqualified CLI version failed closed; an isolated unauthenticated runtime was rejected by the production authentication check. The configured permission callback denied a direct synthetic request. No CLI-originated permission event was observed in the zero-tool runtime.
- 2026-12-20 — C-01–C-04, A-04: one authorized `npm run verify:live` run showed a complete synthetic first reply and a contextual follow-up separately. The runtime event log in disposable state contained synthetic conversation content; cleanup removed the disposable state. Service retention was not verified. Final code includes later shutdown hardening; the final integrated live rerun remains with the parent.
- BLOCKER: M-01 does not have runtime evidence of a CLI-originated permission request reaching the denial callback without enabling tools. Direct callback and live permission posture evidence do not establish that behavior.
- BLOCKER: The exact-head Linux CI gate is unavailable under the no-push arena workflow and the named gate job is not configured. Local WSL verification is not a substitute.
- BLOCKER: simplification review blocked — the implementation author model family could not be verified from runtime evidence. No independent review round was run.
- 2026-12-20 M-01 DONE for the arena — the contestant reran the exact integrated Windows gate, Edge, restriction verification and authenticated synthetic browser conversation. The actual CLI's empty tool/MCP catalog and non-repository context establish the prose-only boundary; the deny-all callback was tested directly, with no claim of a CLI-originated event. The arena does not require the named production CI job or optional independent reviews. Standalone Linux Node 24 offline evidence remains separate from hosted CI.
