# Archon-Lite v0.1 execution plan

**Goal:** Run a chat-only Copilot conversation from Edge on the engineer's Windows machine, with live replies and independent, in-memory sessions. The [saved design](../../design-docs/design.md) owns behavior. References below use its [flows](../../design-docs/design.md#end-to-end-flows), [contracts](../../design-docs/design.md#components-and-contracts) and [invariants](../../design-docs/design.md#architecture-invariants).

## Execution policy

- Await explicit implementation approval. Each milestone is one independently reviewable delivery unit and one `code-feature` turn. Follow the [repository workflow](../../pr-workflow.md): `code-feature` commits locally on the current branch, opens no PR and does not push. Skip reviews and `simplify-code` by default.
- Gate each turn at the isolated worktree root on the [Windows developer machine](../../../AGENTS.md#environments): `npm ci` from the milestone's lockfile, `npm test` and the Windows-only checks assigned below. Do not wait for CI. The main session owns the version push and Linux evidence: confirm the existing [workflow](../../../.github/workflows/ci.yml) on `ubuntu-latest` / Node 24 ran `npm ci` and the actual `npm test` script via `npm test --if-present`, not a skip.
- All product paths and npm scripts below are planned. `code-feature` updates the map's Layout and appends local results and any fallback used here per turn. Keep evidence to command, outcome and sanitized diagnostics.

## Baseline and assumptions

- **Verified:** README and checkout show no application, package, fixtures or checks to extend. CI already runs on push. Windows reports Node 26.13.0 and npm 11.20.0. The [Edge probe](../../design-docs/edge-ssh-probe.md) confirms disposable headless Edge operation and cleanup, not the app.
- **Verified at API level:** SDK 1.0.34 `dist/types.d.ts`, `client.js` and `generated/session-events.d.ts` expose `availableTools`, `workingDirectory`, `onPermissionRequest`, `streaming`, `assistant.message_delta` with `deltaContent`, `tool.execution_start` and `session.error`. The design records a real `sendAndWait` reply, not tool isolation or streaming.
- **Unverified → M-01:** clean type checking with only the three approved packages; actual chat-only behavior and deltas. Whether every real failure is distinguishable is also **unverified**: test supported signals and the [design's fallbacks](../../design-docs/design.md#open-questions-and-risks) rather than relying on that assumption. No fallback for A-02.

## Test approach

`npm test`: offline type and structural checks, adapter policy and error mapping units, then real component integration over loopback HTTP, including events once available. `npm run test:e2e`: real server and headless Edge. The sole substitute is Copilot: script the SDK boundary for adapter checks and use the C-04 stand-in for server and browser runs. `npm run smoke:live`: one Windows run by the implementing agent through the production adapter and real SDK.

## Roadmap

Deliver working forms first so the chat-only guarantee and retry behavior stand on their own. Then reuse the same server, records and scripted turns for live pages; no second SDK integration or separate test-only milestone.

```mermaid
flowchart TD
  subgraph Local["Local conversation"]
    M01["M-01 Chat using forms"]
  end
  subgraph Live["Live interaction"]
    M02["M-02 Follow replies across tabs"]
  end
  M01 --> M02
```

## Milestones

### M-01 — Chat using forms

**Depends on:** none.

**Owns:** `package.json`, `package-lock.json`, `tsconfig.json`, `src/main.ts` (Main), `src/web/` including `static/` (Web), `src/sessions/` (Sessions), `src/agent/` including `copilot.ts` (SDK adapter), `test/support/`, `test/offline/`, `test/live/`, README startup and check instructions.

**Work:**

1. First prove A-07 with a clean install and `tsc --noEmit` on Node imports and the C-04 boundary, without relying on globally installed declarations. Prove C-04/A-02/A-05 using the actual adapter settings, scripted SDK startup and turn errors, and the single live smoke below before exposing chat. Check structured authentication evidence where available; don't infer a specific category from an ambiguous failure.
2. Supply C-04 `openConversation()`, `conversation.send(prompt, onDelta)` and `close()` with one lazy, retryable `CopilotClient`, default user and model, one streaming SDK session per conversation and only `AgentError` rejections. Disable tools and deny every permission request independently. Keep SDK-owned files in place. Provide matching scripted conversations with controllable delays, deltas, final text and all four categories.
3. Wire C-01 `startServer({ port, agent }) → { url, close() }` to C-02 pages and forms, backed by C-03 `create`, `send`, `list` and `get`. Deliver the sidebar, linked histories, plain text, OS theme, prompt limits, busy state and retry without JavaScript; refresh shows the latest partial or final reply. Keep records per server, not per tab. Reserve subscriptions, event routes and in-page updates for M-02.
4. Package direct Node execution, `tsc --noEmit` inside `npm test` and the reusable `node:http` server fixture. Enforce A-06's diagram with a focused import check: Main → Web, Sessions and SDK adapter; Web → Sessions; Sessions → SDK adapter interface only. Only `src/agent/copilot.ts` imports `@github/copilot-sdk`. Check `.ts` imports, `erasableSyntaxOnly` and separation of offline discovery from browser/live entry points (A-07/A-08).
5. For all runs use only ports 4100–4199; fixtures bind a free port in range per run, wait for the returned URL and successful `GET /`, and bound waits. On failure as well as success, close connections, server, adapter and owned processes, remove run-owned temporary folders and verify port release. Reuse this lifecycle in M-02.

**Done when** — Windows worktree root, after clean install:

- `npm run smoke:live` (Flow 1, A-02) gets a nonempty real reply from an empty temporary working folder outside the repository. Ask for a harmless command that would create a unique disposable marker. Require no tool execution event and no marker, not just a verbal refusal. Fail on execution, missing isolation, missing reply or inconclusive safety evidence. Record whether reply deltas preceded completion; accept whole final text if absent.
- `npm start` prints `http://127.0.0.1:4100` and serves the empty home; Ctrl+C closes the adapter and frees the port. `npm test` proves the `ARCHON_PORT` override, invalid/occupied port one-line nonzero exits, loopback binding, allowed local hosts, foreign Host and cross-site Origin rejection (400/403) before mutation, `Content-Security-Policy: default-src 'self'` on responses and a generic unexpected 500 (A-01/A-03/A-05).
- `npm test` (Flows 1–4, form and restart paths; A-02–A-08) passes type and structural checks offline. Both forms redirect 303 to UUID links; empty and over-20,000-character prompts yield 400/413, the limit passes. Check C-03 whitespace collapse and 80-character title shortening with “…”; activity order, same-conversation follow-up, unchanged state on 409 “This session is still replying”, parallel progress elsewhere, and 404 for sends to unknown IDs and lost links with Flow 4's restart page.
- In that suite, exercise deny-all settings and permission handling, fake-token/stack failures at the SDK boundary and each category through Web. Only fixed notices reach history and responses; failure logs contain only session ID, category and error type name. Partial text survives failure, the list shows failed, and sending again succeeds after failed opening or mid-turn failure without disrupting another session.

### M-02 — Follow replies across tabs

**Depends on:** M-01 (working forms, safe conversations, server and fixture).

**Owns:** `src/main.ts`, `src/web/` including `static/`, `src/sessions/`, `test/support/`, `test/offline/`, `test/e2e/`, `package.json`, `package-lock.json` and README browser instructions. Reuse C-04 unchanged.

**Work:**

1. Complete C-03 `subscribe(scope, listener) → unsubscribe` and its five specified events. Feed C-02 `GET /events` and `GET /sessions/<id>/events` from the same records as the forms. Send full snapshots first, then scoped changes. Disconnect releases listeners, not turns; C-01 shutdown closes open streams.
2. Enhance forms with external plain JavaScript for in-page sends, live sidebar, reply and error updates and reconnect. Keep escaped server rendering usable without script. Drive the shared fixture with Playwright `channel: 'msedge'`, headless, verifying a new empty disposable user-data directory before launch or stopping. Always close Edge and delete only that profile, including on failure.

**Done when** — Windows worktree root, after clean install:

- `npm test` remains offline and green (Flows 1–4, A-01/A-04–A-08). Both streams enforce request checks, start with current state on connection and reconnection, deliver changes without leaking another session's messages or raw errors, and end on shutdown even during a delayed reply. A dropped subscriber does not cancel the turn.
- `npm run test:e2e` (Flows 1–4, A-03–A-05/A-08) shows markup in both prompt and scripted reply as literal text, including in the title, with conversation whitespace preserved on initial render and live updates. Check no injected elements or inline script, OS theme and working forms with script off. Observe a partial reply before completion, one final reply, disabled then enabled sending, and newest activity in another tab. A racing send shows the 409 beside the box; another session progresses. A mid-reply agent failure retains the partial and notice and allows retry. Reconnect restores current content without duplication; closing and reopening mid-turn still shows the result. No everyday profile, Copilot login or live SDK run is needed.

## Progress log

- 2026-12-20 — Initial v0.1 plan. M-01 and M-02 pending implementation approval. No implementation or product check has run.
- 2026-12-20 — PLAN APPROVED by the user (via the main session as proxy) for implementation: M-01 then M-02.
- 2026-12-20 M-01 STARTED — dunalduck0-arena-c1-opus (base 68d1e13)
- 2026-12-20 M-01 DONE — gate: pass — verified: Flows 1–4, A-01..A-08, C-01..C-04 — commands: Windows worktree root after `npm ci` (clean node_modules; npm warned koffi install script not run, SDK imports fine): `npm test` pass (tsc --noEmit + 47 offline tests: adapter 11, sessions 9, web 10, main 7, structure 10); `npm run smoke:live` pass (297-char real reply, no tool/permission events, marker absent, working folder empty, 23 deltas preceded completion: yes); `npm start` printed http://127.0.0.1:4100, GET / 200 empty home with CSP, console Ctrl+C → node exit 0 and port freed (npm wrapper itself exits 1 on SIGINT); `git diff --cached --check` clean; mutation checks (0.0.0.0 bind, Host/Origin checks off, CSP removed, permission approve, tools enabled, raw errors, client not reset) each failed the intended tests — notes: implementation c4c2bb4; Linux CI pending main-session push; reviews and simplify-code skipped by policy. DECISION: @types/node 24.19.5 dev dependency as the approved packages' types (needed for tsc on Node imports); typescript 7.1.2, SDK 1.0.34 pinned. DECISION: titles = first 79 code points + “…” (80 total) after whitespace collapse. DECISION: prompts normalize CRLF to LF; whitespace-only prompts get 400 “Type a message first.” DECISION: state-changing requests need a local Origin, or no Origin with Sec-Fetch-Site absent/same-origin/none. DECISION: a mid-turn failure keeps the conversation; a failed opening opens a new one on the next send; network/unstructured createSession failures drop the client for a fresh retry. DECISION: 10-minute turn timeout maps to `unavailable`. DECISION: no auto-refresh in M-01; a running page says to refresh and disables sending. DECISION: structural checker rule IDs ARCH-01..ARCH-08 in test/support/structure.ts.
- 2026-12-20 M-02 STARTED — dunalduck0-arena-c1-opus (base d1c02cb)
- 2026-12-20 M-02 DONE — gate: pass — verified: Flows 1–4, A-01, A-03..A-08, C-01..C-03 (C-04 reused unchanged) — commands: Windows worktree root after `npm ci` (clean node_modules, and again with a throwaway cache; npm warned koffi install script not run): `npm test` pass (tsc --noEmit + 61 offline tests: adapter 11, sessions 13, web 12, events 7, main 7, structure 11; 15 repeated full runs 0 failures); `npm run test:e2e` pass 3 consecutive runs (6 tests, headless Edge 159 via playwright-core, new empty profile verified under %TEMP% per launch and deleted, no profile folders or 4100–4199 listeners left); `npm start` smoke: GET / loads /static/app.js, GET /events sends retry + snapshot with security headers, cross-site /events 403, server stopped; `git diff --cached --check` clean; mutation checks (list scope leaking session events, stream same-origin check removed, snapshot skipped, duplicate summary forwarding, innerHTML in app.js) each failed the intended tests; red-first evidence for subscribe (not a function), streams (404), oversized-body 413 (ECONNABORTED) — notes: implementation 40679fa; Linux CI pending main-session push (CI runs `npm test` only; e2e is Windows-only); reviews and simplify-code skipped by policy. DECISION: Referrer-Policy changed from no-referrer to same-origin, because Edge sends `Origin: null` on same-site form posts under no-referrer and A-01 refused them (found only in a real browser). DECISION: playwright-core 1.66.0 (exact) as the Playwright dev dependency; it drives installed Edge via channel msedge and downloads no browsers. DECISION: test/e2e/edge.ts references lib "dom" for Playwright's types instead of changing tsconfig.json. DECISION: one event stream per tab; the session stream also carries every session summary (titles and states only, never messages), so a tab uses one HTTP/1.1 connection; many open tabs (about six) can still exhaust the browser's per-host connection limit. DECISION: event streams require the same-origin check like posts (403 otherwise) plus the Host check (400); unknown session streams get the lost-session 404. DECISION: streams send `retry: 1000` and a full snapshot on every (re)connection; the client replaces its view from the snapshot, so nothing is duplicated. DECISION: only the reply form sends in-page (fetch, manual redirect; refusals show the server's message beside the box); New session stays a native form post. DECISION: Web now reads an oversized body to its end (keeping at most 1 MiB) before answering 413, because closing on unread data reset the connection and the client could lose the 413 (intermittent ECONNRESET in the M-01 prompt-limits test). DECISION: the server fixture drops event streams server-side through node:diagnostics_channel http.server.request.start, since Playwright setOffline does not end an open EventSource. DECISION: ARCH-07 also requires test:e2e to run only test/e2e/. DECISION: the new lockfile entry resolves from registry.npmjs.org (rewritten by npm to the configured registry locally; fresh-cache npm ci verified). DECISION: harness suggestion — the 57 M-01 lockfile entries resolve from a private Azure DevOps feed (ms-feed-25.pkgs.visualstudio.com); add a structural rule that every `resolved` URL in package-lock.json uses https://registry.npmjs.org/ and rewrite those entries in a planned change.
- 2026-12-20 v0.1 CLOSED — Status: completed — M-01 and M-02 DONE, no open BLOCKER. Phase verification on 40679fa (Windows): `npm ci`, `npm test` (61 offline: Flows 1–4, A-01..A-08, C-01..C-04 via the stand-in) and `npm run test:e2e` (6 Edge tests: Flows 1–4, A-03..A-05/A-08) pass; `npm start` smoke pass; `npm run smoke:live` from M-01 still applies (C-04 and the adapter unchanged). Linux CI evidence is owned by the main session's version push.
