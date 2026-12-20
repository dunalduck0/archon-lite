# Archon-Lite design · v0.6

## Scope and assumptions

Alice and Bob share Sessions. Alice submits a task; Bob claims the turn and queues his own. Both see progress and authorship, but only Alice can stop or resume her run. An unadmitted browser cannot read history or updates. The real Windows/Ubuntu Node/Express application uses Ubuntu PostgreSQL; GitHub OAuth/operator setup and external SDK use stand-ins, not live GitHub writes.

v0.5: Alice's agent saves a decision in shared Memory and notes her session; Bob reads both. Home has minimal search/list. v0.6: Alice's agent creates a Markdown report or JSON result in the current session; Bob lists and opens it in Edge. It is not Memory, never automatic, and cannot execute content. A failed redaction withholds it; a retry returns the same artifact.

### Decisions

- User: GitHub sign-in; admission/roster; shared workspace; session turns; authenticated actor; original run authorship; only the submitter may Stop/Resume. Roster maximum 10, initially 2. The [target design](../target/design-v1.0.md) and [UI target](../target/ui-v1.0.md) inform requirements, not automatic adoption. The [target index](../target/README.md) is read-only. The [saved v0.3 design](../versions/design-v0.3.md) and [v0.3 plan/history](../versions/plan-v0.3.md) retain prior contracts.
- User: retain real local/Ubuntu/PostgreSQL app; use test stand-ins for GitHub OAuth and external SDK. No live GitHub writes except the parent's branch push; no PRs. Parent owns snapshots, report, commits and pushes and approves; no ask_user. The [saved decisions](../versions/decisions.md) record arena boundaries. GitHub OAuth app/operator-only steps are outstanding live proof, not a stand-in success claim.
- User: preserve standalone test/local mode explicitly, not a silent bypass. **Proposal:** default `IDENTITY_MODE=shared`; `IDENTITY_MODE=standalone` selects labeled operator mode, no GitHub requirement. Windows disk defaults when `STORE_BACKEND` is unset only in standalone; Ubuntu deploy/test defaults to shared identity and PostgreSQL. Shared mode requires PostgreSQL; selecting PostgreSQL never falls back. Local `AGENT_MODE=auto` and fixture fallback remain only in explicit standalone; shared defaults to SDK and accepts explicit Fixture only. The [v0.1 design](../versions/design-v0.1.md) and [v0.2 design](../versions/design-v0.2.md) retain prior decisions.
- v0.3 demonstrated real Ubuntu PostgreSQL 17/rootless Docker 29; Edge nonce independently matched SQL/Ubuntu HTTP; Web/database restarts, dedupe/rollback, Stop and 9 tests passed. [v0.3 history](../versions/plan-v0.3.md) and [report](../versions/report.md) record nonce `c5-fc520bf788a64c40b4a3e7cf44a8cfe6` and CI `50614481885` at `1edf9c9752838b868beccea91a70b1f3984cfa91`. [v0.1](../versions/plan-v0.1.md)/[v0.2](../versions/plan-v0.2.md) history retain Windows SDK `sdk/completed` and Ubuntu runtime without credentials. The [Edge/SSH probe](edge-ssh-probe.md) demonstrates prerequisites only.
- Host constraints: Windows only Git worktree; disposable headless Edge; strict noninteractive SSH/scp to `homeserver-dev`, no sudo/forwarding; app `192.168.1.55:4501`, private database `127.0.0.1:4502`, ports `4500–4599`, `c5-` resources under `~/arena/c5/`, `c5-postgres` names, container ≤1 GB, no unrelated resources. Windows defaults `127.0.0.1:4500`; no wildcard. Local HTTP/stand-ins are acceptable; HTTPS remains outstanding (no domain/sudo). Never transfer SDK credentials or use host login.
- v0.5 user: shared Memory/session tools; redaction before storage/logs/display (not artifacts then); attributed/idempotent writes; no impersonation/raw SQL; filters before limits; notes only current session. Preserve standalone/v0.4. [v0.4 design](../versions/design-v0.4.md), [history](../versions/plan-v0.4.md), [report](../versions/report.md): 15 tests, independent Edge/SQL, SHA `4b38a80`; CI `50621888032` succeeded.
- v0.5: SHA `5736c5657205918f83e32ac6ae4da3910e747e44`; CI `50637779790` succeeded, 31 tests, real Edge and Ubuntu PostgreSQL/Memory/notes passed. The [v0.5 history](../versions/plan-v0.5.md) records prior work; v0.1–v0.5 contracts/history remain.
- User: v0.6 adds artifact creation/list/read by agents, attributed to actor and run; typed Markdown/JSON; explicit inert Markdown rendering and link protocol allowlist; URL-backed session artifacts; idempotent creation; redacted text; durable PostgreSQL shared mode and standalone disk equivalent; minimal session UI list/read, no dedicated home UI. Artifacts are not Memory and not automatic. No PR delivery, GitHub writes, or dev containers. The [target design](../target/design-v1.0.md) and [UI target](../target/ui-v1.0.md) are read-only inputs; their unredacted artifact/tree/HTML behavior is not adopted. v0.6 verification is not yet demonstrated.

### Assumptions and boundaries

- **Proposal:** admitted members see history/artifacts; no private sessions, per-reader repository checks or anonymous links. Repository content cannot authorize actions; assume contributors may share retained content with the roster, including future members. Reading grants no repository access. No GitHub application writes, PR delivery, dev containers or repository mutation. Artifact trees, HTML, images and downloads are deferred.
- **Proposal:** v0.3 legacy runs remain unattributed in shared mode, with no invented owner/controls; standalone retains them. No automatic disk import/migration.
- **Proposal:** LAN HTTP is trusted/operator-only, not TLS/public. Operator supplies initial roster; stand-ins use Alice/Bob. Expansion beyond two needs owner approval; removal policy is deferred. No theme/avatar/menu requirement; actor/author and sign-in/out are visible.
- **Proposal:** shared Memory requires PostgreSQL; standalone has session tools, not Memory. No Memory UI.

## Component dependency diagram

```mermaid
flowchart TD
  BrowserUI --> Web
  Web --> Identity
  Web --> Sessions
  Identity --> Store
  Identity --> GitHubOAuth
  Sessions --> Store
  Sessions --> AgentAdapter
  Sessions --> Identity
  Sessions --> AgentTools
  AgentTools --> Memory
  AgentTools --> Artifacts
  Sessions --> Artifacts
  Artifacts --> Store
  Memory --> Store
  Store --> DiskAdapter
  Store --> PostgresAdapter
  PostgresAdapter --> PostgreSQL
  AgentAdapter --> CopilotSDK
  AgentAdapter --> Fixture
  Deployment --> Web
  Deployment --> PostgreSQL
```

## Components and contracts

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | BrowserUI | `web/` | None (browser entry) | Protected home/session, sign-in/out; visible actor/roster/turn/author; queue, controls, errors and Fixture label. Ordinary links, back/new-tab and UUID fallback. Home search and URL-backed Creator/Participant (Me), activity/creation/title sorting. **Proposal:** session-only artifact list and read view at an ordinary URL; inert Markdown and JSON text; no dedicated home UI. |
| C-02 | Web | `src/web/` | BrowserUI, Deployment | Express: public readiness `/health`; sign-in/callback; protected session and task APIs; turn claim, controls, polling. 400 invalid; 401 anonymous; 403 unadmitted/forbidden; 404 missing; 409 conflict; 503 unavailable. Actor comes from Identity. Preserve listeners. **Proposal:** protected artifact routes under `/sessions/:id/artifacts` and `/api/sessions/:id/artifacts` (list) plus `/:artifactId` (read); no browser write route. |
| C-03 | Sessions | `src/sessions/` | Web | Create/list/load; claim turn; one accepted task per turn holder; history, FIFO and original run author. Only author may Stop/Resume in shared mode; standalone retains legacy controls. Commit before acknowledgment/dispatch; stale callbacks cannot change stopped runs. Search/query/read and current-session notes. **Proposal:** supply artifact runtime scope and browser reads. |
| C-04 | Store | `src/store/` | Sessions, Identity, Memory, Artifacts | `createStore`, `init`/`recover`, `create`, `list`, `raw`/`load`, `change`, `close`; identity/turn, Memory/note and artifact persistence. Explicit `STORE_BACKEND=disk|postgres`; PostgreSQL requires `DATABASE_URL`, no fallback. Serialized atomic writes; no partial visible state. |
| C-05 | AgentAdapter | `src/agent/` | Sessions | Start/cancel with author; return progress/result/safe failure. Shared: distinct client/cache per author; explicit labeled Fixture, never SDK impersonation. No host login/shared credentials. Credential change retires that author's client before new work. |
| C-06 | CopilotSDK | `@github/copilot-sdk` (external) | AgentAdapter | Real SDK when usable; per-user credential, `useLoggedInUser: false`. Ubuntu runtime starts without usable credentials; real completion outstanding. Stand-in tests distinct clients/failure/revocation, no live calls. |
| C-07 | Fixture | `src/agent/fixture/` | AgentAdapter | Deterministic task/updates/Stop/Resume stand-in; explicitly selected in shared mode. Not GitHub OAuth, not real SDK output. |
| C-08 | Deployment | `scripts/`, `test/`, `package.json` | None (operator/test entry) | Same Windows/Ubuntu commands and owned PostgreSQL lifecycle; independent Edge/HTTP/SSH SQL nonce, readiness, restarts, rollback and cleanup. Shared stand-ins, roster, Memory and artifacts; reject conflicts; clean only owned resources. |
| C-09 | PostgresAdapter | `src/store/postgres/` | Store | Transactions; unique session request IDs; event sequence; atomic state/turn and roster/account/session constraints. Ten-account cap under competition; idempotent schema; safe cleanup; no disk mirror. |
| C-10 | DiskAdapter | `src/store/` | Store | Atomic rename, per-session locks, restart recovery, standalone Windows. No PostgreSQL dependency or shared identity bypass. |
| C-11 | PostgreSQL | Ubuntu Docker `postgres:17-alpine` (external) | PostgresAdapter, Deployment (SSH observation/management) | PostgreSQL 17; private `127.0.0.1:4502`; ≤1 GB; owned persistent `c5-postgres` container/database/volume; no pgvector, public bind, sudo or unrelated access. |
| C-12 | Identity | `src/identity/` | Web, Sessions | Sign-in, admission, browser session, roster and per-author credentials. Stable GitHub account ID; 401 anonymous; 403 unadmitted/forbidden; no fallback. Operator-only roster setup/expansion; no public enrollment. Synthetic Alice/Bob and explicit failure stand-in. |
| C-13 | GitHubOAuth | GitHub OAuth (external; injectable stand-in) | Identity | Authorization-code, state/PKCE and verified account; no browser/history/log tokens. OAuth app creation, registration and credentials are operator-only; stand-in verifies boundary, no external writes. |
| C-14 | Memory | `src/memory/` | AgentTools | Shared ID/text/author/source-run entries; search, author/date query (no search required), read/create/update. PostgreSQL only; durable writes. |
| C-15 | AgentTools | `src/agent/tools/` | Sessions | Search/query/read/write; runtime binds actor/run/current session. Deny impersonation/cross-session notes/raw SQL; filters precede limits. **Proposal:** `artifact_create`, `artifact_list`, `artifact_read` scoped to current session; `create` records the originating run. Redaction failure withholds content (503). |
| C-16 | Artifacts | `src/artifacts/` | Sessions, AgentTools | **Proposal:** create `{requestId,title,type,content}`, list `{limit,offset}`, read `{id}`; IDs, title, type, actor/run, creation time; text is redacted before storage/output. Markdown/JSON only; validate JSON; 400 invalid, 403 scope, 404 missing, 409 conflicting replay, 503 redaction/storage failure. |

### Why these boundaries

- BrowserUI knows presentation only. Web checks admission on protected requests and each live poll; it is not an authorization authority. Identity owns accounts, browser sessions and roster; Sessions alone owns turns, queue and run controls. Store hides persistence; SQL stays behind PostgresAdapter except Deployment's independent observation.
- **Proposal:** turn holder differs from immutable run author. Store serializes `change`; PostgreSQL enforces ordering/rollback across connections. Shared retries match actor/task/request ID in one session and return the original run without dispatch after restart; mismatches are 409. Standalone retains same-session ID behavior; preserve v0.3 errors/idempotency/order.
- **Proposal:** mutations check origin/CSRF; sign-out ends only that browser. Opaque hashed sessions use SameSite=Lax and HTTPS Secure; HTTP cookies only for explicit trusted loopback/LAN stand-ins. OAuth: single-use/short-lived state, fixed callback, PKCE, safe errors. No tokens in URL/history/logs. Identity resolves only the original author's SDK credential; never global credentials in shared mode.
- AgentAdapter hides SDK/fixture selection/cancellation; Identity owns credentials. Deployment owns host orchestration/cleanup. The same `src/`/`web/` serve Windows/Ubuntu; static HTML, committed HTTP polling and one application server remain.
- **Proposal:** AgentTools validates inputs; Sessions supplies scope; Memory owns entries; Artifacts owns typed lifecycle, never Memory. Fixture exercises SDK handlers. Notes cannot impersonate/rewrite history/control runs. Writes use run/operation/request ID; mismatches are 409.
- **Proposal:** immutable explicit artifacts: title 1–120 characters, content 1–32,000, list default 20/max 100, server-generated IDs. Replay key: session/run/operation/request ID; compare actor, title, type and exact original content; identical replay returns the same ID after restart, mismatch is 409. Validate complete JSON; redact title and JSON text, including string values/keys recursively without breaking JSON; compare original input for replay. Markdown: escape raw HTML; disable scripts/iframes/forms/images; only `http`, `https`, `mailto` links; relative links inert. Use safe DOM construction, never `innerHTML` with artifact content. JSON displays as text. Redaction failure is 503; never leak unsafe text in errors, logs or UI.

## End-to-end flows

### 1. Sign in, claim a turn and return

1. Anonymous browsers see **Sign in with GitHub**; GitHubOAuth verifies account ID; unadmitted accounts get only “not admitted” (403), not history/roster. **Proposal:** explicit injected OAuth/roster stand-in, never default shared production.
2. Identity checks the roster at sign-in and protected pages/APIs/polls. Alice creates a session and holds its initial turn; Bob reads it and claims before submitting. A claim replaces submission rights, not existing run controls; it never interrupts work.
3. Alice submits; Sessions commits her author and run/request ID before acknowledgment. Bob's task queues FIFO behind Alice's, visibly attributed. Different sessions run independently. Polling returns committed updates; reconnect never resubmits; sign-out affects only that browser.

### 2. Stop, Resume and failures

1. Only Alice can Stop: Sessions commits stopped before cancellation; stale callbacks cannot append/restart; Bob gets 403. The next queued task starts only after Stop commits. **Proposal:** only Alice can Resume (even if Bob holds the turn); reuse ID/task/author/events, queue behind existing work, never preempt. Repeating while queued/active returns the same run; other states return 409.
2. Shared SDK failure or missing/revoked credentials fails safely for that author; never host login/another client. Bob's client continues independently. Fixture is explicit/labeled, not GitHub/SDK proof.
3. Storage failure is 503 without acknowledgment/dispatch; rollback leaves no partial state. Service restart leaves active runs visibly interrupted without replay; stopped stays stopped. **Proposal:** queued tasks recover durably without duplicate starts; lost author access fails safely, never borrows credentials. No GitHub writes.

### 3. Windows Edge to Ubuntu: nonce, recovery and cleanup

1. Strict scp transfers exact Windows source to unique `c5-` staging under `~/arena/c5/`; never edit Ubuntu source/transfer credentials (read-only clone/pull allowed). Use owned `c5-postgres`; credentials stay on Ubuntu outside source/logs. Apply schema; verify `/health` independently from Windows/Ubuntu.
2. Disposable Edge exercises synthetic Alice/Bob, denied access, history, turn/queue, forbidden controls and attribution. Independent SSH SQL receives only the session ID, not fresh `c5-<nonce>`; compare identities/IDs/order/state with Ubuntu HTTP/Edge. Stand-ins are labeled.
3. Restart Web then PostgreSQL on the same volume (Web stopped); reopen/retry IDs without duplicate dispatch. Retain v0.3 dedupe/rollback/outage/Stop/late callback/interruption, racing admissions, revocation while polling and injected per-author SDK isolation.
4. Stop only owned Web/database; verify PIDs/listeners/container/volume/staging/Edge profile removed even on forced failure/timeout; preserve unrelated resources; fail if cleanup unverified. Manual stop can retain volume; automation removes temporary data.

### 4. Find, remember and note

1. Alice's run searches sessions/Memory, queries Memory by author without search and writes Memory/current-session note; Bob reads; anonymous/unadmitted cannot.
2. **Proposal:** retries replay, conflicts 409; home title is first task/ID fallback. Fixture if Ubuntu credentials unavailable; independent Edge/HTTP/SSH SQL verifies Memory/notes, retries, filters and restart.

### 5. Create, list and read session artifacts

1. Alice's active run calls `artifact_create` with title, type and content. Sessions binds actor/run/session; Artifacts redacts/validates; Store commits before acknowledgment. Bob lists metadata and opens an ordinary URL; he sees Alice's attribution and safe content. No automatic creation, Memory copy or home UI.
2. **Proposal:** browser read checks admission and session/artifact association; missing/foreign artifacts are 404. List is bounded metadata; read returns text. Tools cannot select another session/run/actor; standalone uses explicit operator scope, not shared identity.
3. **Proposal:** redaction/storage failure is 503 without acknowledgment/display or dispatch. PostgreSQL shared mode and standalone disk persist across service restart; PostgreSQL restart reuses its volume. Independent Edge/SSH SQL verifies attribution/retries; disk is separate evidence. Explicit Fixture tests tool handlers, not live OAuth/SDK.

## Architecture invariants

- **A-01 — Durable acknowledgment.** Commit before task acknowledgment; request/author/turn/events survive restart. Behavior: retries, rollback/no dispatch and no partial state.
- **A-02 — Stop wins.** Stale callbacks cannot commit/restart stopped runs. Behavior: late event, explicit Resume; SQL stays unchanged until Resume.
- **A-03 — Honest execution mode.** Fixture labeled; no SDK claim from it. Shared mode has no fallback; only AgentAdapter imports SDK/Fixture. Behavior: per-author failures/revocation.
- **A-04 — Scoped and independent.** Preserve Windows standalone and Ubuntu listeners/ports; no wildcard, sudo, forwarding, unrelated Docker, Archon/Azure or live GitHub writes; parent alone pushes. Structural: listener/ownership/dependency checks.
- **A-05 — Real navigation.** Ordinary session links; reconnect recovers without resubmission. Browser: new tab, refresh, sign-out and admission changes.
- **A-06 — Independent LAN correlation.** Edge nonce independently matches PostgreSQL over SSH, session/run/author and Ubuntu HTTP/Edge. Behavior: readiness/cleanup on success/forced failure; disk is not SQL proof.
- **A-07 — Store boundary.** Sessions imports only Store for persistence; Identity may call Store, not SQL. Disk/PostgreSQL satisfy common operations; PostgreSQL cannot fall back; shared requires it. Behavior: standalone plus real shared PostgreSQL and 503 outage.
- **A-08 — Admission.** Verified admitted IDs only; protected pages/APIs/polls; transactional maximum 10, initially 2, expansion by owner. Behavior: anonymous/unadmitted denial, racing admissions and polling revocation.
- **A-09 — Authorship and turns.** Identity supplies actor; only turn holder submits; only immutable run author may Stop/Resume in shared mode. Claims never transfer authorship; distinct users cannot share SDK clients/credentials. Standalone retains legacy controls. Behavior: handoff, forbidden controls, restart author and distinct client/credential failure.
- **A-10 — Tools and redaction.** Runtime actor/session are authoritative. Redact task/events, notes/Memory before storage/logs/display, including legacy reads; v0.6 extends to artifact text. Fail closed (503); never echo secrets. Behavior: retries, scope, filters, redaction failure.
- **A-11 — Artifact boundary and inertness (proposal).** Explicit, immutable, session-scoped, separate from Memory; actor/run/session/request ID persist. No cross-session ID-only read or actor override; list/read require shared admission. Markdown never executes raw HTML/scripts; links only `http`, `https`, `mailto`; JSON is text. Behavior: hostile markup/links, redaction failure, JSON, cross-session access, replay conflicts, restart. Structural: no unsafe HTML sink or implicit artifact/Memory writes.

## Open questions and risks

- **Live OAuth/HTTPS:** registration/callback/credentials and HTTPS (no domain/sudo) are outstanding; local HTTP/stand-ins are acceptable.
- **SDK:** Ubuntu authentication remains outstanding; Windows SDK was demonstrated. No credential transfer/host login.
- **Operator roster:** IDs and expansion procedure remain outstanding; tests use synthetic Alice/Bob. Removal is deferred.
- **Later:** PR delivery, artifact tree/HTML/images/downloads, dev containers, avatar/menu/theme and disk migration are not v0.6.

### Questions and answers

The [saved decisions](../versions/decisions.md) retain v0.4 controls, v0.5 scope and the v0.6 boundary. No open product questions; the v0.6 implementation and verification remain outstanding.
