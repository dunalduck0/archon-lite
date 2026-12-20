# Archon-Lite arena c4 v0.2 design

## Scope and assumptions

An operator opens the Ubuntu-hosted chat directly from a Windows browser over the contest LAN, signs in with the operator secret, and gets a complete Copilot reply. On return after a server restart, the transcript is still there, but the page says Copilot no longer has that context. If the server stopped during a turn, the page shows the saved prompt as interrupted, not answered or queued. Windows localhost chat continues to work as before.

### Decisions

- **Extend the released slice, not the target.** Build from v0.1 (`40666a3`); leave its [design](../versions/design-v0.1.md) and [plan](../versions/plan-v0.1.md) snapshots and the [v1.0 target](../target/README.md) unchanged. Keep the TypeScript/Node and vanilla browser app. Windows local keeps its loopback HTTP behavior, port range 4400–4499 (prefer 4401), in-memory transcript, and empty state after restart.
- **Hosted access is single-operator LAN HTTPS.** Bind only `192.168.1.55:4434`, directly, with no wildcard, alternate port, plaintext fallback or SSH forwarding. Use a contest-local self-signed certificate for that IP, exact Host/Origin and HTTPS, and an authenticated Secure, HttpOnly, SameSite cookie or equally narrow single-user gate. Keep the random operator access secret outside the repo. No public domain, trusted certificate rollout, OAuth or multi-user identity.
- **Real by default, fake only for deterministic coverage.** Use the restricted Linux adapter with the installed project-local CLI `1.0.129` / `@microsoft/copilot-sdk` `2.0.13-preview.3` pair (protocol 4). For this arena only, the Ubuntu backend may explicitly use `copilot-dev`'s existing Copilot/`gh` login in place under that same user, through the existing credential provider. Do not copy, export, print or commit the token, or move it to another user or file. Verify authentication before sending; if the selected login is absent or restrictions cannot be established, fail closed without falling back to another credential, a less restricted adapter or a fake. Keep the empty tool/MCP catalog, manual permissions with a deny-all callback, and isolated non-repo context.
- **Separate scoped production mode remains the target.** Outside this arena, the existing-login exception is not allowed. Keep separately scoped authentication and the same fail-closed restrictions as the intended production posture and proof. A dedicated scoped production login and per-user credentials remain outstanding; the arena run does not qualify either. Only the operator can complete the separate interactive device authorization; do not import or broaden shared credentials. The [v0.1 evidence](../versions/report.md#v01--windows-localhost-chat) demonstrates the production pair and restriction readback on Windows, not Ubuntu. It tested the denial callback directly, not through a CLI-originated event.
- **Predictable turns.** Accept only one active turn. Return full replies, not streams. Share the transcript and pending status across reloads. Use a 60-second default deadline for each turn; never silently retry. Invalidate SDK context whenever the upstream outcome is uncertain. Expose safe error classes without leaking internal diagnostics.
- **Durable transcript, not durable model context.** Hosted mode stores one atomic snapshot on local disk only, no Postgres. Never restore or replay a prompt or SDK context at startup. Show the context-loss note even after a clean restart with history. Recover a saved pending turn as interrupted without inventing a reply or auto-submitting. No prompt persistence outside private storage controlled by the operator on the app host.
- **Bounded deployment and evidence.** Deploy only in `~/arena/c4` without sudo. Qualify the existing local CLI with a bounded synthetic probe and clean up owned test resources. Arena acceptance requires a real authenticated Ubuntu SDK turn with a complete reply, a contextual follow-up, and a real Ubuntu server restart verified in the same disposable Windows Edge run. Use synthetic data, direct LAN HTTPS, operator web login, real disk and only the contest test certificate's pinned SPKI, never a broad certificate bypass. A fake is only for deterministic coverage, not a substitute for any part of live acceptance. Verify actual Ubuntu CLI tool posture and fail-closed no-login independently of that run. The [hosted progress log](./plan-v0.2.md#hosted-progress-log) records offline production restriction readback and rejection of an empty scoped login, not an authenticated hosted request or retention proof. The [v0.1 evidence](../versions/report.md#v01--windows-localhost-chat) demonstrates Windows app acceptance and an isolated Linux offline gate only. The [earlier Edge probe](../design-docs/edge-ssh-probe.md) demonstrates disposable Edge control, not hosted app or restart acceptance; its SSH step does not qualify the direct LAN path.

### Assumptions and boundaries

Trust the operator and app account, not the LAN, browser input or model output. The browser and Copilot have separate authentication. The runtime workspace is outside the source checkout and non-Git. Keep all hosted runtime scratch and disk writes, including state, logs and the snapshot, in private operator-owned locations under `~/arena/c4`, not in versioned files. The only exception is normal in-place use of the existing credential provider for the explicitly selected arena login; it does not permit other off-arena writes. Do not put prompts, replies or credentials in app logs, browser persistent storage or verification artifacts. The [v0.1 evidence](../versions/report.md#v01--windows-localhost-chat) observed synthetic text in disposable CLI event logs on Windows; Ubuntu runtime writes still need checking. Copilot is external, and service retention is unknown. No repository tools, automation, model-initiated writes or additional hosted services.

## Component dependency diagram

```mermaid
flowchart TD
  chat-ui --> local-web
  local-web --> conversation
  conversation --> model-adapter
  conversation --> snapshot-store
```

## Components and contracts

The UI-to-web edge is a same-origin request, not a source import. Keep the v0.1 snapshot and turn contracts on Windows. **Proposal:** Hosted mode reuses those routes and extends the snapshot with a history-only context notice and safe interruption/storage states.

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | chat-ui | `src/web/` | Browser; no source importer | Shows ordered text, pending or failure state, and hosted context loss separately from visible history. Restores from the server on load; never resubmits automatically. |
| C-02 | local-web | `src/server/` | chat-ui (same-origin requests only) | Serves UI and API. `GET /api/conversation` returns `{ messages, pending, error }`; `POST /api/turn` accepts JSON `{ prompt }` and returns a snapshot or safe error. Rejects mismatched Host or supplied Origin, absent Origin on POST, unsupported content and invalid input before handing off. Hosted mode additionally requires HTTPS and checks operator access before serving protected UI or API. |
| C-03 | conversation | `src/conversation/` | local-web | Owns ordered transcript and one active turn; rejects overlap without changing state. Commits only a complete, current reply. In hosted mode loads and saves through the snapshot store and resolves interrupted pending state before accepting turns. Retires uncertain SDK context and ignores late results. |
| C-04 | model-adapter | `src/model/` | conversation | Opens a restricted session, sends only the current prompt, returns a complete reply or classified failure, and retires unusable context. The fake implements the same contract. No app transcript, operator web secret or tool execution interface is given to the runtime. |
| C-05 | snapshot-store | `src/conversation/` | conversation | Hosted only. Reads and atomically replaces a single validated disk snapshot of transcript and turn state; no SDK identifiers, credentials or context. Distinguishes first use from unreadable or invalid state; reports storage failure without silently resetting history. |

### Why these boundaries

The UI knows presentation, not SDK state. The web server owns request validation and operator access, not turn ordering. The conversation decides what an interrupted turn means; the store only loads and commits snapshots. The model adapter alone knows CLI/SDK compatibility, restrictions and session lifecycle.

## End-to-end flows

### 1. First reply and follow-up

1. The operator opens the loopback page or `https://192.168.1.55:4434`. **Proposal:** Hosted login takes the operator secret in a same-origin POST body and issues an opaque, host-only Secure, HttpOnly, SameSite=Strict session cookie. Keep sessions server-side and in memory; the operator signs in again after restart. Never put the secret in a URL or log.
2. The UI reads the snapshot. On a valid `POST /api/turn`, the conversation admits one prompt and marks it pending before invoking the restricted SDK session. **Proposal:** In hosted mode commit admission to disk before invoking the SDK; if it fails, do not send.
3. A complete reply settles the turn. **Proposal:** In hosted mode commit settlement before exposing the reply as saved. If storage fails after an upstream send, report that the outcome could not be saved, retire context and stop accepting turns until storage recovery. A follow-up uses the same SDK context only while it is known to be valid.

### 2. Reload or overlap

1. Reloading or opening another tab reads the same server snapshot, including any pending turn. A second submission while a turn is active is rejected, even if the browser had stale state.
2. Keep the v0.1 bounded pending refresh so the reloaded page can show the result without re-sending the prompt.

### 3. Failure and recovery

1. Bad input or a rejected browser request does not start a turn. A CLI that is unavailable, unauthenticated or not safely restrictable produces a clear failure without falling back to a less restricted configuration.
2. If a turn times out or completion is otherwise uncertain, clear pending, invalidate that SDK context, and discard any late reply. Do not silently retry. Hosted mode saves the settled failure; Windows retains it in memory only.
3. Tell the operator when context was lost. On their next explicit turn submission, use a fresh restricted SDK conversation without replaying old messages.
4. Keep the existing coarse request and model errors.

### 4. Hosted restart

1. Before serving, load the last committed snapshot. **Proposal:** Treat unreadable or invalid state as a startup failure rather than overwriting it.
2. If it contains a pending turn, keep its prompt visible, clear pending and record that the reply outcome is unknown. **Proposal:** Commit that recovery before opening the listener.
3. Once authenticated, the operator sees saved history and the context-loss note, plus the interruption notice if applicable. Only a new explicit submission opens a fresh restricted session. Windows restart still starts empty.

## Architecture invariants

- **A-01 — No model tools.** Review configuration and imports; independently read back the production catalog, active/configured MCP, permission posture and non-repo context on Ubuntu. Exercise the denial callback directly. A successful chat is not proof, and no tools are enabled to elicit a permission event.
- **A-02 — One active turn, one current context.** Check overlap, reload, timeout, late results and explicit recovery. Startup never sends a prompt, resumes an SDK session or implies restored history is live context.
- **A-03 — Browser boundary.** Reject unexpected or duplicate Host/Origin, require the exact served Origin on POST, and do not use forwarded headers to establish scheme or authority. Hosted mode never serves transcript or admits turns without authentication. Block framing, prevent caching of sensitive responses and render conversation text inertly. Verify direct LAN HTTPS from disposable Edge with the test SPKI pin only.
- **A-04 — Separate evidence.** A credential-free fake exercises deterministic behavior without Copilot. Windows local remains the regression baseline. In disposable Edge, use the explicitly selected arena login on the Ubuntu backend to verify a real authenticated SDK turn with a complete synthetic reply and a contextual follow-up without repeating the context marker. Restart Ubuntu's hosted backend in that same run; reauthenticate to the web app and confirm that ordered, committed history survives with the context-loss notice and is not replayed. Report actual CLI restrictions, missing-login rejection and runtime write confinement separately. This arena run is not proof of separately scoped production authentication, and fake runs establish neither live acceptance nor retention.
- **A-05 — Private, atomic disk state.** One hosted writer; readers see whole snapshots, not partially written state. **Proposal:** Use a private directory and owner-only files, with synced same-directory staging, atomic replacement and directory sync. Exercise restart with both settled and pending state. Keep recovery and cleanup scoped to owned data; preserve the intended live transcript.

## Open questions and risks

- **Ubuntu qualification:** The authenticated turn, contextual follow-up and restart in Edge have not yet been demonstrated. If the explicitly selected existing login is absent, or the pair, restrictions, runtime write confinement, direct LAN bind or pinned Edge path cannot be demonstrated within the stated limits, return the blocker to the proxy. Do not fall back, widen access, move credentials or bypass restrictions. Separate scoped production proof, a dedicated scoped production login and per-user credentials remain outstanding.
- **Retention:** Authenticated hosted runtime retention evidence is pending. Confirm where the Ubuntu CLI writes synthetic conversation content and clean up owned runtime/test state without deleting the installed CLI, authorization or intended transcript. Service retention remains unknown; do not claim zero retention.
