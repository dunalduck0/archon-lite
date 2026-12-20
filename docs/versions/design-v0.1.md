# Archon-Lite arena c4 v0.1 design

## Scope and assumptions

A person on Windows opens Archon-Lite in a browser, sends a prompt, gets a complete Copilot reply, and asks a follow-up that uses the first turn as context. They can reload while waiting and see the shared transcript and pending status. If Copilot cannot safely finish, the app reports the failure rather than retrying behind their back or continuing with uncertain context. This is the first working slice from the empty app base.

### Decisions

- **Local chat only.** Use TypeScript with Node HTTP and a vanilla browser UI. Bind to Windows loopback only, on a port in 4400–4499, preferring 4401. Keep one app-in-memory transcript and one ephemeral SDK conversation at a time. No deployment, SSH, repository access, model-initiated writes, or persistent app transcript. The [arena base](../../README.md) documents the starting point, not a working implementation. The [v1.0 target](../target/README.md) is future direction, not current scope or implementation evidence.
- **Real by default, fake by injection.** Use the installed, authenticated Copilot CLI through its SDK in normal runs. Inject a fake adapter for deterministic verification. Give the model a restrictive minimal working context outside the repo, with no tools. Explicitly deny permission callbacks. Fail closed if the CLI/SDK cannot enforce these restrictions; a prompt telling the model not to use tools is not an enforcement mechanism.
- **Predictable turns.** Accept only one active turn. Return full replies, not streams. Share the transcript and pending status across reloads. Use a 60-second default deadline for each turn; never silently retry. Invalidate SDK context whenever the upstream outcome is uncertain. Expose safe error classes without leaking internal diagnostics.
- **Local browser boundary.** Enforce exact Host and Origin checks for same-origin use, block framing, and render prompts, replies and errors as text.
- **Acceptance.** Use deterministic HTTP and UI fixtures and run Playwright against headless Edge in a disposable profile. The [Edge probe](../design-docs/edge-ssh-probe.md) demonstrated control of a disposable Edge profile on a synthetic page, not this app; its SSH step is not part of this release. Separately verify a real synthetic Copilot prompt and contextual follow-up, and verify the actual CLI/SDK no-tools restrictions independently of chat behavior. None of the app checks are demonstrated yet.

### Assumptions and boundaries

The local operator and machine are trusted; browser content, model output and unexpected requests are not. This is one shared conversation for the local app instance, not isolation from other local processes. The app does not persist history or restore a session after restart. Copilot is an external service: disclose CLI/SDK-side retention if present, and disclose uncertainty rather than implying zero retention when it is not established. Use synthetic data for integration checks.

## Component dependency diagram

```mermaid
flowchart TD
  chat-ui --> local-web
  local-web --> conversation
  conversation --> model-adapter
```

## Components and contracts

The UI-to-web edge is an HTTP call, not a source import. **Proposal:** Use the wire shapes and error names below to make the fake and real paths observable in the same way.

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | chat-ui | `src/web/` | Local browser; no source importer | Renders ordered text messages and pending or failure state. Sends nonblank prompt text; restores from the server on load. Shows safe errors and never resubmits automatically. |
| C-02 | local-web | `src/server/` | chat-ui (same-origin HTTP only) | Serves UI and API. `GET /api/conversation` returns `{ messages, pending, error }`; `POST /api/turn` accepts JSON `{ prompt }` and returns a snapshot after a full reply or a safe error. Rejects mismatched Host or Origin, absent Origin on POST, unsupported content and invalid input before handing off. |
| C-03 | conversation | `src/conversation/` | local-web | Exposes a snapshot and turn submission. Owns ordered transcript and atomic admission, rejecting concurrent turns without changing state. Adds the prompt on admission; commits a reply only when complete and current. On uncertain completion retires the SDK context and ignores late results. |
| C-04 | model-adapter | `src/model/` | conversation | Opens a restricted session, sends prompt text, returns a full reply or classified failure, and retires unusable context. The fake implements the same contract. Does not receive the app transcript or provide a tool execution interface. |

### Why these boundaries

The UI knows presentation, not SDK state. The web server knows HTTP validation, not turn ordering. The conversation owns turn ordering and continuity, not SDK permission mechanics. The model adapter alone knows CLI/SDK compatibility, restrictions and session lifecycle.

## End-to-end flows

### 1. First reply and follow-up

1. The operator opens the loopback page. The UI retrieves the transcript and pending state with `GET /api/conversation`.
2. The operator sends a prompt with `POST /api/turn`. The server validates the request; the conversation admits it and marks it pending before invoking the restricted SDK session.
3. A complete reply settles the turn and updates the shared transcript. The operator's follow-up uses the same SDK context when it is still known to be valid.

### 2. Reload or overlap

1. Reloading or opening another tab reads the same server snapshot, including any pending turn. A second submission while a turn is active is rejected, even if the browser had stale state.
2. **Proposal:** Refresh the snapshot while pending using bounded waits so a reloaded page can show the result without re-sending the prompt.

### 3. Failure and recovery

1. Bad input or a rejected browser request does not start a turn. A CLI that is unavailable, unauthenticated or not safely restrictable produces a clear failure without falling back to a less restricted configuration.
2. If a turn times out or completion is otherwise uncertain, clear pending, invalidate that SDK context, and discard any late reply. Do not silently retry. The transcript remains visible until app restart.
3. Tell the operator when context was lost. On their next explicit turn submission, use a fresh restricted SDK conversation without replaying old messages.
4. **Proposal:** Use coarse error classes for invalid request, forbidden request, busy, model unavailable, timeout, and model failure.

## Architecture invariants

- **A-01 — No model tools.** Review configuration and imports structurally: no registered model tools or repo, SSH or write capabilities. Independently verify enforced restrictions and denied permission callbacks on the actual CLI/SDK combination. An ordinary successful chat is not proof.
- **A-02 — One active turn, one current context.** Behavior tests exercise concurrent submissions, reload, bounded timeouts, context retirement, late results and absence of silent retry. Restart starts with empty app state.
- **A-03 — Browser boundary.** HTTP checks cover exact configured loopback Host and rejection of any supplied Origin other than the exact served origin, including scheme and port; POST requires that Origin. Verify framing is blocked and hostile-looking input and output render as inert text in Edge.
- **A-04 — Real integration is separate.** Deterministic tests use a fake with no CLI or network dependency. Real acceptance uses synthetic text and proves a full reply and a follow-up that depends on prior context; it does not substitute for the no-tools check.

## Open questions and risks

- **Compatibility and restrictions:** Which exact installed CLI and SDK versions work together and can demonstrate the restrictions on Windows? If the combination cannot establish isolation from repo context and built-in tools, the real path is blocked.
- **Retention:** What does the validated CLI/SDK or service retain outside app memory? The result affects the disclosure; no zero-retention guarantee is assumed.
