# Archon-Lite design

**Version v0.1: a local web chat with the Copilot agent on Windows.** Each version grows this file toward the [v1.0 target design](../target/design-v1.0.md) and [UI design](../target/ui-v1.0.md). Decisions are the user's. Anything marked **Proposal** came up in the design discussion; the user accepted every v0.1 proposal.

## Scope and assumptions

On their Windows machine, an engineer runs `npm start`, opens http://127.0.0.1:4100 in Edge and types a request into the **New session** box. The browser opens the new session's page at `/sessions/<id>`, and the Copilot agent's reply appears there as it is written. Follow-up messages continue the same conversation. A left sidebar lists every session this server has run, newest first, so the engineer can switch between sessions or open one in a new tab. If Copilot cannot start or a reply fails (not logged in, network down, model error), the session shows a short error and the engineer can send again. Other sessions are not affected. This replaces driving the SDK from a command line with a browser UI, and it is the first step toward the self-hosted v1.0.

### Decisions

- **One local command.** `npm start` on Windows serves the UI at http://127.0.0.1:4100. The port can be changed and defaults to 4100. *Why:* use the Copilot SDK from Edge instead of the command line.
- **Pages.** The home page has a New session box above the session list, in a left sidebar like LibreChat's. Each row shows the title (the first prompt, shortened), the state (idle, running or failed) and the last activity, newest first. Each session is a real link at `/sessions/<id>`. Replies stream in live. Follow-ups continue the same SDK session.
- **Failures.** If the SDK cannot start or a turn fails (not logged in, network, model error), the session shows a short error with secrets removed and returns to idle. The page and other sessions keep working, and the user can send again. Raw SDK errors and stack traces never appear in the conversation.
- **State lives in memory only.** Restarting the server loses every session. This is accepted for v0.1: sessions move to disk in v0.2 and to PostgreSQL in v0.3.
- **One turn at a time per session.** While the agent replies, the send box is disabled. The server rejects another message for that session with a clear "busy" response. Different sessions can run at the same time. A queue comes in v0.6.
- **Chat-only agent.** The SDK uses the Copilot user logged in on Windows (the `useLoggedInUser` default). Every SDK permission request (shell, file write, URL, MCP) is denied, because otherwise the agent would act on the engineer's own machine. Repository work arrives in v0.5 with a dev container.
- **Loopback only, no sign-in.** The server binds to 127.0.0.1 only. The trust boundary is the local Windows user. Sign-in arrives in v0.4.
- **Escaped plain text.** Conversation text is escaped, never interpreted as HTML, and keeps its whitespace. Markdown rendering is deferred. The theme follows the OS light or dark setting; the System/Light/Dark menu is deferred.
- **Technology.** TypeScript on Node.js 24 or later, run directly through Node's built-in type stripping, with no build step. The server uses `node:http`, server-rendered HTML, server-sent events and a little plain client JavaScript, plus `@github/copilot-sdk`. The only dependencies are the SDK, TypeScript (type checking only) and Playwright (browser tests). *Evidence:* the user ran a live check on this Windows machine with SDK 1.0.34 (`new CopilotClient()`, `createSession({ onPermissionRequest })`, `sendAndWait`), and it returned a reply. That is demonstrated, but there is no evidence document. Streaming is not yet demonstrated (see the open questions).
- **Component names from the target.** v0.1 has **Web** and **Sessions**. Sessions reaches the SDK through a narrow adapter, so tests can substitute a stand-in. Identity, Memory and Agent tools don't exist yet.
- **Browser tests in a disposable Edge profile.** Tests drive headless Edge with a new profile, never the everyday one. [The Edge and SSH probe](edge-ssh-probe.md) demonstrated this on Windows (Playwright, Edge 159, a loopback page). Environments are listed in [AGENTS.md](../../AGENTS.md#environments).

### Assumptions and boundaries

- **Trusted:** whoever is logged in to Windows and Copilot on this machine. **Untrusted:** other websites open in the same Edge, and the model's output.
- **Proposal, blocking requests from other websites:** the server rejects any request whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>`, and any form post whose `Origin` is another site. Binding to loopback alone does not stop a web page in the same Edge from posting to the server or reading it through DNS rebinding.
- **Proposal, no tools at all:** sessions start with the SDK's built-in tools turned off and an empty temporary working folder instead of the repository. Denying every permission request then acts as a second guard. This is assumed, not yet demonstrated.
- **SDK files on disk:** Archon-Lite itself keeps nothing on disk, but the SDK keeps its own session files in the user's Copilot home. **Proposal:** v0.1 leaves them in place.
- **Left to later versions** (see the target): sessions on disk (v0.2) and in PostgreSQL (v0.3); the Ubuntu host reached over SSH (v0.2); GitHub sign-in, HTTPS and per-user SDK credentials with `useLoggedInUser: false` (v0.4); repositories, worktrees and the dev container (v0.5); background runs, the queue, Stop/Resume, agent questions and restart recovery (v0.6); pushes and PRs (v0.7–v0.8); members, shared sessions, turn handover and secret redaction (v0.9); Memory, session tools, artifact files and operations (v1.0). Not yet scheduled: Markdown and HTML rendering, the theme menu, a collapsible sidebar, sorting and filtering.

## Component dependency diagram

```mermaid
flowchart TD
  Main --> Web
  Main --> Sessions
  Main --> SDKAdapter["SDK adapter"]
  Web --> Sessions
  Sessions --> SDKAdapter
```

Sessions depends only on the SDK adapter's interface. Main passes in the real adapter, and tests pass the stand-in.

## Components and contracts

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | Main | `src/main.ts` | `npm start`; tests | `startServer({ port, agent }) → { url, close() }`. **Proposal:** reads `ARCHON_PORT` (default 4100), listens on 127.0.0.1 only and prints the URL. If the port is in use or invalid, it exits with a non-zero code and one clear line. Ctrl+C closes the live streams and the adapter. |
| C-02 | Web | `src/web/` (static files in `src/web/static/`) | Main | `GET /` home page. `GET /sessions/<id>` session page; an unknown ID returns a 404 page. `POST /sessions` (form field `prompt`) creates a session and redirects (303) to its page. `POST /sessions/<id>/messages` redirects (303) to the page; returns 409 "This session is still replying" while busy and 404 for an unknown ID. An empty prompt returns 400. **Proposal:** a prompt over 20,000 characters returns 413. `GET /events` (the list) and `GET /sessions/<id>/events` (one session) are server-sent event streams that start with a full snapshot and then send changes. **Proposal:** forms work without JavaScript, and the script only adds live updates and in-page sending. On every request, the server checks Host and, for posts, Origin (400/403), sends `Content-Security-Policy: default-src 'self'` (no inline script) and escapes all text. An unexpected error returns a generic 500 page with no stack trace. |
| C-03 | Sessions | `src/sessions/` | Web, Main | `create(prompt) → session` starts the first turn. `send(id, prompt) → "started" \| "busy" \| "not-found"`. `list()` returns summaries with the most recent activity first. `get(id)` returns the messages, state, partial reply and latest error notice. `subscribe(scope, listener) → unsubscribe` emits turn-started, reply-delta, turn-finished, turn-failed and session-changed. **Proposal:** IDs are random UUIDs. A title is the first prompt with whitespace collapsed, cut at 80 characters with "…". A failed turn adds an error notice with a fixed text for its category and never throws to Web. If opening the SDK conversation failed, the next send tries again. |
| C-04 | SDK adapter | `src/agent/` (real one in `src/agent/copilot.ts`; stand-in in `test/support/`) | Sessions (interface only), Main | `openConversation() → conversation`, `conversation.send(prompt, onDelta) → final text`, `close()`. Rejects only with `AgentError { category: "not-signed-in" \| "network" \| "model" \| "unavailable" }`; the raw error never leaves the adapter. **Proposal:** the real adapter uses one `CopilotClient` per process, started on first use and started again after a failure, with the default logged-in user and the default model. Each conversation is one SDK session with streaming on, no tools, an empty working folder and `onPermissionRequest` denying everything. The stand-in plays scripted replies, deltas, delays and every error category without any network. |

### Why these boundaries

- **Main** alone knows the configuration and how the parts are wired together.
- **Web** alone knows HTTP, HTML, server-sent events, escaping and the request checks. It never sees SDK objects.
- **Sessions** alone knows session records, turn state, the busy rule and which SDK conversation belongs to which session. It never sees HTTP or SDK types.
- **SDK adapter** alone knows the SDK: the client's start and stop, event names, the permission policy and how raw errors map to categories. It is the part that tests replace.

## End-to-end flows

### 1. First request

1. The engineer runs `npm start`. Main prints `http://127.0.0.1:4100`.
2. Edge opens `/`. Web renders the sidebar (empty at first) and the New session box.
3. The engineer submits a request. Web checks it, calls `Sessions.create` and redirects to `/sessions/<id>`.
4. Sessions marks the session running and opens an SDK conversation through the adapter, then sends the prompt.
5. The page shows the history snapshot and subscribes to the session's stream. Reply text appears, escaped, as it arrives. The send box stays disabled.
6. The reply ends. Sessions stores the final text, marks the session idle and publishes the change. The send box is enabled again, and the sidebar updates in every open tab.

### 2. Follow-up, busy, and parallel sessions

1. A follow-up message goes to the same SDK conversation.
2. If a second tab sends to that session mid-reply, it gets the 409 "busy" message next to the box. Nothing else changes.
3. Meanwhile, another session can start and reply at the same time.

### 3. Copilot fails

1. Copilot is not logged in. The client fails to start, and the adapter rejects with `not-signed-in`. Sessions adds a notice. **Proposal** for the wording: "Copilot is not signed in on this computer. Sign in with the Copilot CLI, then send again." The session shows as failed. **Proposal:** the console logs only the session ID, the category and the error's type name.
2. A network or model error happens mid-reply. **Proposal:** the partial text stays, followed by the notice.
3. The engineer sends again. **Proposal:** to fit "returns to idle" together with the list's "failed" state, the list shows "failed" when the last turn failed, but the session accepts messages just like idle. The next turn retries the client and the conversation.

### 4. Closing, reconnecting and restarting

1. Closing Edge mid-reply does not stop the turn. Reopening the session shows the result.
2. If the live connection drops, the browser reconnects and gets a fresh snapshot.
3. After a server restart, every session is gone. Old links show "This session is not on this server. Sessions are lost when the server restarts."

## Architecture invariants

- **A-01 Loopback only.** The server listens on 127.0.0.1 only and rejects requests with a foreign Host or a cross-site Origin. *Behavior test.*
- **A-02 Chat-only agent.** SDK sessions get no tools, and every permission request is denied. *Unit test of the adapter's settings and permission handler; live smoke.*
- **A-03 Text never becomes markup.** Every title, prompt, reply and notice is escaped, with no inline script and a strict content security policy. *End-to-end test with markup in the prompt and in a stand-in reply.*
- **A-04 One turn per session.** A second send during a turn returns "busy" and changes nothing. *Behavior test.*
- **A-05 No raw errors.** Pages, responses and the conversation show only the fixed text for each category. The console never logs prompts, replies or raw error text. *Behavior test with a stand-in error that contains a fake token and a stack trace.*
- **A-06 SDK behind the adapter.** Only `src/agent/copilot.ts` imports `@github/copilot-sdk`, and imports follow the diagram. *Structural check.*
- **A-07 No build step.** The code runs as written on Node 24: only TypeScript syntax that can be erased (`erasableSyntaxOnly`), and `.ts` extensions on imports. `npm test` includes `tsc --noEmit`. *Type check.*
- **A-08 Offline tests.** `npm test` uses the stand-in and needs no network, Copilot login or browser. **Proposal:** the Edge tests run as `npm run test:e2e` and the live smoke as `npm run smoke:live`, both on Windows. *Structural check.*

## Open questions and risks

- **Streaming:** this assumes the SDK emits reply deltas when streaming is on; only `sendAndWait` has been demonstrated. If it doesn't, replies appear whole at the end (Flow 1, step 5).
- **Turning off built-in tools:** this assumes an SDK session can start with no tools and a working folder outside the repository (A-02). The live smoke must show that a request to read a file or run a command is not carried out.
- **Error categories:** this assumes SDK errors can be told apart well enough to detect "not signed in". If they can't, the notice falls back to a general "Copilot could not reply".
- **SDK session files:** these build up in the Copilot home on every run. This needs revisiting when v0.2 adds persistence.
