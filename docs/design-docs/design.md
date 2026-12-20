# Archon-Lite arena c4 v0.3 design

## Scope and assumptions

An operator signs in to the Ubuntu-hosted chat over the contest LAN and gets a complete Copilot reply. They can bring their existing hosted transcript over once, then find it and new committed history in private PostgreSQL after app or database restart. The page still says Copilot no longer has that context; a saved pending prompt is interrupted, not answered or queued. If storage is unavailable, chat fails safely rather than starting over or writing to disk. Windows localhost chat continues to work as before.

### Decisions

- **Extend released v0.2 (`ede0cae`), not the target.** Change hosted storage only, including explicit migration and storage failure handling. Leave release snapshots and the [v1.0 target](../target/README.md) untouched. The [v0.2 release evidence](../versions/report.md#v02--ubuntu-https-and-disk-history) demonstrates Windows regression coverage and actual Ubuntu LAN HTTPS, authenticated contextual chat and disk-backed restart recovery, not PostgreSQL. Keep the TypeScript/Node and vanilla browser app. Windows local keeps its loopback HTTP behavior, port range 4400–4499 (prefer 4401), in-memory transcript, and empty state after restart.
- **Hosted access is single-operator LAN HTTPS.** Bind only `192.168.1.55:4434`, directly, with no wildcard, alternate port, plaintext fallback or SSH forwarding. Use a contest-local self-signed certificate for that IP, exact Host/Origin and HTTPS, and an authenticated Secure, HttpOnly, SameSite cookie or equally narrow single-user gate. Keep the random operator access secret outside the repo. No public domain, trusted certificate rollout, OAuth or multi-user identity.
- **Real by default, fake only for deterministic coverage.** Use the restricted Linux adapter with the installed project-local CLI `1.0.129` / `@microsoft/copilot-sdk` `2.0.13-preview.3` pair (protocol 4). For this arena only, the Ubuntu backend may explicitly use `copilot-dev`'s existing Copilot/`gh` login in place under that same user, through the existing credential provider. Do not copy, export, print or commit the token, or move it to another user or file. Verify authentication before sending; if the selected login is absent or restrictions cannot be established, fail closed without falling back to another credential, a less restricted adapter or a fake. Keep the empty tool/MCP catalog, manual permissions with a deny-all callback, and isolated non-repo context.
- **Separate scoped production mode remains the target.** Outside this arena, the existing-login exception is not allowed. Keep separately scoped authentication and the same fail-closed restrictions as the intended production posture and proof. A dedicated scoped production login and per-user credentials remain outstanding; the arena run does not qualify either. Only the operator can complete the separate interactive device authorization; do not import or broaden shared credentials. The [v0.1 evidence](../versions/report.md#v01--windows-localhost-chat) demonstrates the production pair and restriction readback on Windows, not Ubuntu. It tested the denial callback directly, not through a CLI-originated event.
- **Predictable turns.** Accept only one active turn. Return full replies, not streams. Share the transcript and pending status across reloads. Use a 60-second default deadline for each turn; never silently retry. Invalidate SDK context whenever the upstream outcome is uncertain. Expose safe error classes without leaking internal diagnostics.
- **Durable transcript, not durable model context.** Hosted mode stores one versioned, atomically committed snapshot in private PostgreSQL 17. Use a fail-closed single-writer guard. Never restore or replay prompts or SDK context at startup. Show context loss after restart with history and recover saved pending as interrupted. Never fall back to filesystem storage or expose database details.
- **Explicit cutover.** Import the validated v0.2 snapshot once, transactionally and idempotently, leaving the source file untouched. Refuse merges. Rollback is an operator decision, never an automatic fallback.
- **Bounded deployment and fresh evidence.** Deploy on actual Ubuntu under `~/arena/c4`, without sudo, using rootless Docker and the already installed `postgres:17-alpine` image. Use only c4-prefixed container, database and private persistent volume; cap container memory at 1 GB or less. Publish the DB only on `127.0.0.1:4435` (if occupied, choose another free port in 4400–4499); the LAN HTTPS endpoint stays fixed at 4434. The [v0.2 release evidence](../versions/report.md#v02--ubuntu-https-and-disk-history) demonstrated the in-place provider, pinned disposable Edge path and app restart on disk. Re-establish those boundaries with PostgreSQL, including the actual DB failure and restart checks in A-05. Fakes do not qualify live acceptance.

### Assumptions and boundaries

Trust the operator and app account, not the LAN, browser input or model output. Web, Copilot and database access are separate. Keep hosted app/CLI scratch, logs and the preserved import file private under `~/arena/c4`, outside the checkout. The c4 volume holds the database files; the existing credential provider remains the only in-place Copilot login exception. Keep DB credentials outside the repo and out of the browser and model runtime. Do not put prompts, replies or credentials in app/DB diagnostic logs, browser persistent storage or verification artifacts. The [v0.2 release evidence](../versions/report.md#v02--ubuntu-https-and-disk-history) observed synthetic text in disposable CLI logs; recheck confinement for this slice. Copilot service retention is unknown. No new model tools, identity, workflow or session expansion.

## Component dependency diagram

```mermaid
flowchart TD
  chat-ui --> local-web
  local-web --> conversation
  conversation --> model-adapter
  conversation --> snapshot-store
  transcript-import --> snapshot-store
```

## Components and contracts

The UI-to-web edge is a same-origin request, not a source import. Keep the existing Windows and hosted API contracts, including hosted history-only, interruption and safe storage states.

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | chat-ui | `src/web/` | Browser; no source importer | Shows ordered text, pending or failure state, and hosted context loss separately from visible history. Restores from the server on load; never resubmits automatically. |
| C-02 | local-web | `src/server/` | chat-ui (same-origin requests only) | Serves UI and API. `GET /api/conversation` returns `{ messages, pending, error }`; `POST /api/turn` accepts JSON `{ prompt }` and returns a snapshot or safe error. Rejects mismatched Host or supplied Origin, absent Origin on POST, unsupported content and invalid input before handing off. Hosted mode additionally requires HTTPS and checks operator access before serving protected UI or API. |
| C-03 | conversation | `src/conversation/` | local-web | Owns ordered transcript and one active turn; rejects overlap without changing state. Commits only a complete, current reply. In hosted mode loads and saves through the snapshot store and resolves interrupted pending state before accepting turns. Retires uncertain SDK context and ignores late results. |
| C-04 | model-adapter | `src/model/` | conversation | Opens a restricted session, sends only the current prompt, returns a complete reply or classified failure, and retires unusable context. The fake implements the same contract. No app transcript, operator web secret or tool execution interface is given to the runtime. |
| C-05 | snapshot-store | `src/conversation/` | conversation, transcript-import | Hosted only. Under exclusive writer ownership, reads and atomically commits a single validated PostgreSQL snapshot of transcript and turn state, without SDK identifiers, credentials or context. Distinguishes first use from unknown, invalid or inaccessible state, and reports only coarse storage failure. |
| C-06 | transcript-import | `src/conversation/` | Operator only; no runtime importer | Explicit offline command: reads and validates the private v0.2 snapshot, then imports it once under the store's writer guard, or refuses without changing either source or destination. |

### Why these boundaries

The UI knows presentation, not SDK state. The web server owns request validation and operator access, not turn ordering. The conversation decides what an interrupted turn means; the store owns durable state and writer ownership. The offline importer alone reads legacy disk state. The model adapter alone knows CLI/SDK compatibility, restrictions and session lifecycle.

## End-to-end flows

### 1. First reply and follow-up

1. The operator opens the loopback page or `https://192.168.1.55:4434`. Hosted login takes the operator secret in a same-origin POST body and issues an opaque, host-only Secure, HttpOnly, SameSite=Strict session cookie. Sessions remain in memory; the operator signs in again after app restart. Never put the secret in a URL or log.
2. The UI reads the snapshot. On a valid `POST /api/turn`, hosted mode commits the prompt as pending before invoking the restricted SDK; if admission is not confirmed, do not send.
3. A complete reply settles the turn. Commit settlement before exposing it as saved. If storage fails after a send, report that the outcome could not be saved, retire context and block new turns until storage recovery. A follow-up uses the same context only while it is known to be valid.

### 2. Reload or overlap

1. Reloading or opening another tab reads the same server snapshot, including any pending turn. A second submission while a turn is active is rejected, even if the browser had stale state.
2. Keep the v0.1 bounded pending refresh so the reloaded page can show the result without re-sending the prompt.

### 3. Failure and recovery

1. Bad input or a rejected browser request does not start a turn. A CLI that is unavailable, unauthenticated or not safely restrictable produces a clear failure without falling back to a less restricted configuration.
2. If a turn times out or completion is otherwise uncertain, clear pending, invalidate that SDK context, and discard any late reply. Do not silently retry. Hosted mode saves the settled failure; Windows retains it in memory only.
3. Tell the operator when context was lost. On their next explicit turn submission, use a fresh restricted SDK conversation without replaying old messages.
4. Keep coarse request, model and storage errors. Writer or DB loss blocks hosted turns; retire context and discard late results. An uncertain commit is not retried blindly or treated as either success or an empty database. **Proposal:** After losing writer ownership or an uncertain commit, require an app restart to reacquire ownership and reread committed state; while blocked, at most show last confirmed history to an authenticated operator, with a coarse storage notice.

### 4. Hosted restart

1. Before serving, acquire exclusive writer ownership and load and validate the last committed snapshot. Unavailable DB, unavailable writer or invalid state prevents startup; none is first use.
2. If it contains a pending turn, keep its prompt visible, clear pending and record that the reply outcome is unknown. Commit recovery before opening the listener.
3. Once authenticated, the operator sees saved history and the context-loss note, plus the interruption notice if applicable. Only a new explicit submission opens a fresh restricted session. Windows restart still starts empty.

### 5. One-time import and rollback

1. Stop the v0.2 writer and keep its private `transcript.json`. With the hosted app stopped, explicitly run the importer against the intended c4 DB. Validate source ownership, file type, permissions, encoding and the v0.2 snapshot shape and turn invariants before writing. Keep pending state as-is so normal startup records the interruption.
2. **Proposal:** Transactionally insert the snapshot and a source digest into an unused destination. A retry of the same import is a no-op based on the committed marker, even if hosted history has advanced. Refuse other sources and initialized destinations without a matching marker. An aborted transaction leaves the destination unchanged; if acknowledgment is lost, check the marker under the writer guard to determine whether it committed. The source is never changed.
3. Verify the import before starting v0.3. To roll back, stop v0.3, preserve the DB volume, and explicitly restart v0.2 against the untouched source only if reverting to that point in history is acceptable. It contains no subsequent DB turns. No automatic rollback, merge or reverse migration.

## Architecture invariants

- **A-01 — No model tools.** Review configuration and imports; independently read back the production catalog, active/configured MCP, permission posture and non-repo context on Ubuntu. Exercise the denial callback directly. A successful chat is not proof, and no tools are enabled to elicit a permission event.
- **A-02 — One active turn, one current context.** Check overlap, reload, timeout, late results and explicit recovery. Startup never sends a prompt, resumes an SDK session or implies restored history is live context.
- **A-03 — Browser boundary.** Reject unexpected or duplicate Host/Origin, require the exact served Origin on POST, and do not use forwarded headers to establish scheme or authority. Hosted mode never serves transcript or admits turns without authentication. Block framing, prevent caching of sensitive responses and render conversation text inertly. Verify direct LAN HTTPS from disposable Edge with the test SPKI pin only.
- **A-04 — Separate evidence.** A credential-free fake exercises deterministic behavior without Copilot. Windows local remains the regression baseline. In disposable Edge, use the explicitly selected arena login on the Ubuntu backend backed by actual PostgreSQL to verify a real authenticated SDK turn with a complete synthetic reply and a contextual follow-up without repeating the context marker. Restart Ubuntu's hosted backend in that same run; confirm the old session cannot read or submit, reauthenticate and confirm that ordered, committed history survives with the context-loss notice and is not replayed. Report actual CLI restrictions, missing-login rejection and runtime write confinement separately. This arena run is not proof of separately scoped production authentication, and fake runs establish neither live acceptance nor retention.
- **A-05 — Private, atomic PostgreSQL state.** One hosted writer; readers see whole committed snapshots. **Proposal:** Use a singleton row with a version and validated JSONB payload. Use a session advisory lock held by the connection that commits snapshot changes; do not silently reconnect and continue as owner. Actual Ubuntu PostgreSQL tests must cover competing writer, DB unavailable at startup and during admission/settlement, no replay or disk fallback, safe errors, and app and container restarts with settled and pending state. Verify durability on the same volume, auth and interrupted-turn boundaries, and import validation, rollback on transaction failure, idempotency and refusal to merge. Check bind, ownership, memory cap and write confinement; keep cleanup limited to owned test resources.

## Open questions and risks

- **v0.3 evidence pending:** Confirm the rootless Docker runtime, installed image, private persistent volume and free loopback port on actual Ubuntu. Run A-05 and the A-04 disposable Edge run against PostgreSQL on the matching candidate. If any prerequisite, the selected login or the existing restriction and LAN boundaries cannot be verified, report the blocker; do not substitute disk, a fake or wider access.
- **Retention and production proof:** Recheck local CLI and database write confinement without removing the installed CLI, authorization or intended history. Service retention remains unknown; the arena login does not qualify separately scoped production or per-user credentials.
