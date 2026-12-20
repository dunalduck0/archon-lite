# Archon-Lite design · v0.5

## Scope and assumptions

Alice and Bob sign in with GitHub and open the same Sessions workspace. Alice submits a task; Bob claims the turn and queues his own. Both can see progress and original authorship, but Bob cannot stop Alice's run. Alice can stop and later resume it when the session is free. An unadmitted browser cannot read history or receive updates. v0.4 adds this identity boundary to the real Windows/Ubuntu Node/Express application and Ubuntu PostgreSQL; GitHub OAuth/operator setup and external SDK are tested with stand-ins, not live GitHub writes.

v0.5: Alice's agent finds a decision, saves it in shared Memory and notes her current session; Bob reads both. Home: minimal search/list. Redaction failure withholds content; PostgreSQL/Edge required.

### Decisions

- User: GitHub sign-in; admission/roster; shared workspace; session turns; authenticated actor; original run authorship; only the submitter may Stop/Resume. Roster maximum 10, initially 2. The [target design](../target/design-v1.0.md) and [UI target](../target/ui-v1.0.md) inform requirements, not automatic adoption. The [target index](../target/README.md) is read-only. The [saved v0.3 design](../versions/design-v0.3.md) and [v0.3 plan/history](../versions/plan-v0.3.md) retain prior contracts.
- User: retain real local/Ubuntu/PostgreSQL app; use test stand-ins for GitHub OAuth and external SDK. No live GitHub writes except the parent's branch push; no PRs. Parent owns snapshots, report, commits and pushes and approves; no ask_user. The [saved decisions](../versions/decisions.md) record arena boundaries. GitHub OAuth app/operator-only steps are outstanding live proof, not a stand-in success claim.
- User: preserve standalone test/local mode explicitly, not a silent bypass. **Proposal:** default `IDENTITY_MODE=shared`; `IDENTITY_MODE=standalone` selects labeled operator mode, no GitHub requirement. Windows disk defaults when `STORE_BACKEND` is unset only in standalone; Ubuntu deploy/test defaults to shared identity and PostgreSQL. Shared mode requires PostgreSQL; selecting PostgreSQL never falls back. Local `AGENT_MODE=auto` and fixture fallback remain only in explicit standalone; shared defaults to SDK and accepts explicit Fixture only. The [v0.1 design](../versions/design-v0.1.md) and [v0.2 design](../versions/design-v0.2.md) retain prior decisions.
- v0.3 demonstrated real Ubuntu PostgreSQL 17/rootless Docker 29; Windows Edge nonce independently matched SQL and Ubuntu HTTP; Web/database restarts, deduplication/rollback, Stop and 9 tests passed. The [v0.3 plan/history](../versions/plan-v0.3.md) records evidence; [report](../versions/report.md) records nonce `c5-fc520bf788a64c40b4a3e7cf44a8cfe6` and CI run `50614481885` at `1edf9c9752838b868beccea91a70b1f3984cfa91`. The [v0.1 plan/history](../versions/plan-v0.1.md) and [v0.2 plan/history](../versions/plan-v0.2.md) retain earlier evidence: Windows SDK `sdk/completed`; Ubuntu runtime started without usable credentials. The [Edge/SSH probe](edge-ssh-probe.md) demonstrates prerequisites, not application identity.
- v0.3 host constraints remain: Windows is the only Git worktree; disposable headless Edge; strict noninteractive SSH/scp to `homeserver-dev` only, no sudo/forwarding; app `192.168.1.55:4501`, database private `127.0.0.1:4502`, ports `4500–4599`, `c5-` resources under `~/arena/c5/`, `c5-postgres` names, container memory ≤1 GB, no unrelated resources. Windows loopback defaults `127.0.0.1:4500`; no wildcard. Local HTTP and explicit stand-ins are acceptable; real HTTPS is outstanding due no domain and no sudo. Do not transfer SDK credentials or use host-login fallback.
- v0.5 user: shared Memory/session tools; redaction before storage/logs/display (not artifacts); attributed/idempotent writes; no model impersonation/raw SQL; filters before limits; notes only to current session. Preserve standalone/v0.4. [v0.4 design](../versions/design-v0.4.md), [history](../versions/plan-v0.4.md), [report](../versions/report.md): 15 tests, independent Edge/SQL, SHA `4b38a80`; CI `50621888032` succeeded.

### Assumptions and boundaries

- **Proposal:** admitted members see all history; no private sessions, per-reader repository checks or anonymous links. Repository-derived content cannot authorize actions; assume contributors may share retained content with the roster, including future members. Reading grants no repository access. No GitHub application writes, PR automation, artifact tree/rendering, dev containers or repository mutation; these are deferred to later versions.
- **Proposal:** v0.3 session/run data may remain without an author; shared mode shows it as legacy/unattributed, without inventing an owner or allowing legacy run controls. Standalone retains them. No automatic disk import or migration.
- **Proposal:** LAN HTTP is trusted/operator-only, not TLS or public. Initial roster identities are operator-supplied; stand-ins use synthetic Alice/Bob. Expansion beyond two requires owner approval; removal policy is deferred. No theme/avatar/menu requirement; visible actor/author and sign-in/sign-out are required.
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
| C-01 | BrowserUI | `web/` | None (browser entry) | Sign-in page with one GitHub button; protected home/session; sign-out; visible actor, admitted roster, turn holder and run author. Show queue, Stop/Resume according to rights, failures and Fixture label. Ordinary links, back/new-tab and UUID fallback on plain LAN HTTP remain. **Proposal:** home search, URL-backed Creator/Participant (Me), and activity/creation/title sorting both directions. |
| C-02 | Web | `src/web/` | BrowserUI, Deployment | Express: public `/health` (minimal readiness), sign-in/callback and explicit standalone mode; protected pages, list/create/load, tasks, turn claim, Stop/Resume and live updates. `/health` is 503 when selected PostgreSQL is down. 400 invalid IDs/tasks; 401 no browser identity; 403 unadmitted or forbidden; 404 missing; 409 conflict; 503 storage unavailable. Actor comes from Identity, never request body. Preserve exact listener constraints. |
| C-03 | Sessions | `src/sessions/` | Web | Create/list/load; claim turn; accept task once from turn holder; keep ordered history, queue and original run author. Only author may Stop/Resume in shared mode; explicit standalone retains legacy operator controls. Store commits before acknowledgment/dispatch; stale callbacks cannot change stopped runs. Shared mode queues tasks behind active work; standalone preserves prior active conflict. **Proposal:** search sessions/transcript; query creator/participant/status/date; bounded read; append attributed notes only to current session. |
| C-04 | Store | `src/store/` | Sessions, Identity, Memory | `createStore` and existing `init`/`recover`, `create`, `list`, `raw`/`load`, `change`, `close`; add adapter-neutral identity/roster/turn operations and Memory/note persistence. Explicit selection `STORE_BACKEND=disk|postgres`; PostgreSQL requires `DATABASE_URL`, no fallback. Serialized atomic read/modify/commit; no partial visible state. |
| C-05 | AgentAdapter | `src/agent/` | Sessions | Start/cancel with explicit author and return progress/result/safe failure. Shared mode: distinct client/cache per author; explicit fixture is labeled and never impersonates SDK. No host login or shared credential fallback. Credential change retires that author's client before new work; never transfers credentials. |
| C-06 | CopilotSDK | `@github/copilot-sdk` (external) | AgentAdapter | Real SDK when usable; explicit per-user credential and `useLoggedInUser: false`. Ubuntu runtime starts but usable credentials unavailable; real completion remains outstanding. Stand-in injection tests distinct clients, failure and revocation without live calls. |
| C-07 | Fixture | `src/agent/fixture/` | AgentAdapter | Deterministic task/updates/Stop/Resume stand-in; explicitly selected in shared mode. Not GitHub OAuth, not real SDK output. |
| C-08 | Deployment | `scripts/`, `test/`, `package.json` | None (operator/test entry) | Same Windows/Ubuntu commands and owned PostgreSQL lifecycle. Independent Edge/HTTP/SSH SQL nonce, readiness, restarts, rollback and cleanup remain; add shared-mode stand-in/OAuth, roster and Memory/tool verification. Reject conflicts; clean only owned resources on normal completion/failure. |
| C-09 | PostgresAdapter | `src/store/postgres/` | Store | PostgreSQL transactions, unique session-scoped request IDs, event sequence, atomic state/turn changes, and roster/account/session constraints. Enforce ten-account cap under competing admissions; idempotent schema and safe cleanup. No disk mirror. |
| C-10 | DiskAdapter | `src/store/` | Store | Existing file-backed Store: atomic rename, per-session locks, restart recovery, standalone Windows compatibility. No PostgreSQL dependency for disk; no shared identity bypass. |
| C-11 | PostgreSQL | Ubuntu Docker `postgres:17-alpine` (external) | PostgresAdapter, Deployment (SSH observation/management) | Standard PostgreSQL 17; private `127.0.0.1:4502`; ≤1 GB; owned `c5-postgres` container/database/volume; persistent across restarts; no pgvector, public bind, sudo or unrelated access. |
| C-12 | Identity | `src/identity/` | Web, Sessions | GitHub sign-in, admission, browser session, roster and per-author credential resolution. Stable GitHub account ID (not mutable login); 401 unauthenticated, 403 unadmitted/forbidden; failed identity/credential does not fall back. Operator-only roster setup/expansion; no public enrollment. Stand-in supports synthetic Alice/Bob and explicit failure. |
| C-13 | GitHubOAuth | GitHub OAuth (external; injectable stand-in) | Identity | Authorization-code exchange, state/PKCE and verified account; expose no token to browser/history/logs. Live OAuth app creation, registration and credentials are operator-only; stand-in verifies the boundary without external writes. |
| C-14 | Memory | `src/memory/` | AgentTools | **Proposal:** shared ID/text/author/source-run entries; search, author/date query (no search required), read/create/update. PostgreSQL only; durable writes. |
| C-15 | AgentTools | `src/agent/tools/` | Sessions | **Proposal:** search/query/read/write; runtime binds actor/run/current session. Deny impersonation/cross-session notes/raw SQL; filters precede limits. Redaction failure withholds content (503). |

### Why these boundaries

- BrowserUI knows presentation only. Web checks admission on protected requests and each live poll; it is not an authorization authority. Identity owns account verification, browser sessions and roster; Sessions alone owns turns, queue and author-bound controls. Store hides persistence; SQL stays behind PostgresAdapter except Deployment's independent observation.
- **Proposal:** persisted turn holder is separate from each run's immutable author. Store's serialized `change` retains v0.3 request ordering and rollback; PostgreSQL enforces it across connections. In shared mode, duplicate means same actor and task/request ID in a session; replay returns the original run without dispatch, including after restart. Different content or actor reusing that ID is 409. Standalone retains legacy same-session ID behavior. Preserve v0.3's 400/404/409 and 503 behavior, idempotency and ordered events.
- **Proposal:** protected mutations use an origin/CSRF check; sign-out ends only that browser session. Use opaque cookies, hashed server-side sessions, SameSite=Lax and Secure on HTTPS; allow HTTP cookies only for explicit trusted loopback/LAN stand-ins. OAuth state is single-use/short-lived; fixed callback, PKCE and safe errors. No tokens in URL/history/logs. GitHub sign-in and Copilot access differ; Identity resolves only the original author's SDK credential per account, never a global token in shared mode.
- AgentAdapter hides SDK/fixture selection/cancellation; Identity owns credentials, not SDK imports. Deployment owns host orchestration/cleanup, not lifecycle. The same `src/`/`web/` serve Windows/Ubuntu; static HTML and committed HTTP polling remain. No separate job service.
- **Proposal:** AgentTools validates inputs; Sessions supplies scope, Memory owns entries. Fixture exercises SDK handlers. Notes cannot impersonate/rewrite history/control runs. Writes: run/operation/request ID; identical replays, different content/actor conflicts (409).

## End-to-end flows

### 1. Sign in, claim a turn and return

1. An anonymous browser sees a sign-in page with one **Sign in with GitHub** button. GitHubOAuth verifies account ID through Identity; unadmitted accounts see only “not admitted” (403), without history/roster content. **Proposal:** test mode explicitly selects an injected OAuth/roster stand-in; it cannot be invoked by default in shared production mode.
2. Identity checks the roster at sign-in and on every protected page/API/poll. Alice sees the shared session list, creates a session and holds its initial turn. Bob can read it; he explicitly claims the turn before submitting. A later claim replaces submission rights only, not existing run control. A member may claim it even while a run is active; claiming does not interrupt work.
3. Alice submits a task; Sessions commits her actor as original author and a run/request ID before acknowledgment. Bob claims and submits; his task is queued FIFO if Alice is active, visible with his author. Another session may run independently. Browser polling returns committed updates; reconnect/reopen does not resubmit. Sign-out affects only that browser; runs continue.

### 2. Stop, Resume and failures

1. Alice alone can Stop her active run. Sessions commits stopped before cancellation; late callbacks cannot append progress or restart it. Bob cannot stop it (403); the next queued task starts only after Stop commits. **Proposal:** basic Resume of a stopped run reuses its ID/task/author/events; if busy, it queues behind already submitted work, never preempts it. Only Alice can Resume even if Bob now holds the turn. Repeating Resume while queued/active returns the same run without redispatch; other states return 409.
2. Shared SDK failure or missing/revoked per-user credentials produces a safe, service-specific failure for that author, never host login or another user's client. Bob's separate client continues independently. Fixture must be explicitly selected and labeled; it is not GitHub or SDK proof.
3. Storage failure returns 503 without acknowledgment/dispatch; rollback leaves no partial state. Active runs interrupted by service restart remain visibly interrupted without replay, as in v0.3; stopped runs remain stopped. **Proposal:** queued tasks remain durable and recover without duplicating starts; a queued task whose author lost access fails safely rather than borrowing credentials. No GitHub writes are invoked.

### 3. Windows Edge to Ubuntu: nonce, recovery and cleanup

1. Transfer exact Windows source via strict scp to unique `c5-` staging under `~/arena/c5/`; never edit Ubuntu source or transfer credentials. A read-only clone/pull is allowed. Use owned `c5-postgres` database (owned suffix if necessary); credentials stay on Ubuntu, outside source/logs. Apply idempotent schema and start Web at `192.168.1.55:4501`; independently verify `/health` from Windows/Ubuntu.
2. Disposable Windows Edge exercises synthetic Alice/Bob sign-in, denied anonymous access, shared history, turn claim, queued task, forbidden Stop/Resume and author attribution. Use a fresh `c5-<nonce>`; an independent SSH SQL observer receives the session ID, not the nonce, and compares identities, IDs, order and state with Ubuntu HTTP and Edge. Stand-ins are explicitly labeled, not live OAuth/SDK proof.
3. Restart owned Web, then PostgreSQL on the same volume with Web stopped; reopen/refresh and retry IDs, confirming history/authorship/turn/queue without duplicate dispatch. Keep v0.3 dedupe, rollback, outage, Stop/late callback and interruption checks. Verify racing admissions at the cap, revocation during polling, and per-author SDK isolation with an injected client.
4. Stop only owned Web/database; verify PIDs/listeners, container/volume/staging and Edge profile removed on forced failure/timeout; preserve unrelated resources and fail if cleanup is unverified. Manual stop can retain the volume; automated cleanup removes owned temporary data.

### 4. Find, remember and note

1. Alice's run searches sessions/Memory, queries Memory by author without search, writes Memory/current-session note; Bob reads; anonymous/unadmitted cannot.
2. **Proposal:** commit before acknowledgment; retries replay; conflicts 409. Home title: first task/ID fallback; creator/participant persist. Fixture if Ubuntu SDK credentials unavailable; independent Edge/HTTP/SSH SQL: Memory/notes, retries, filters, restart.

## Architecture invariants

- **A-01 — Durable acknowledgment.** No task acknowledged before commit; request/author/turn and ordered events survive service/database restart. Behavior: retries, rollback/no dispatch and no partial state.
- **A-02 — Stop wins.** Stopped runs stay stopped; stale callbacks cannot commit or restart. Behavior: Stop, late adapter event, Resume as an explicit new action; SQL stays unchanged until Resume.
- **A-03 — Honest execution mode.** Fixture labeled; no real SDK claim from it. Shared mode has no fallback; only AgentAdapter imports SDK/Fixture. Behavior: per-author failures and credential revocation.
- **A-04 — Scoped and independent.** Windows standalone/local behavior and Ubuntu exact listeners/ports remain; no wildcard, sudo, forwarding or unrelated Docker access. No Archon/Azure dependency or live GitHub writes; parent alone may push. Structural: listener/ownership/dependency checks.
- **A-05 — Real navigation.** Sessions use ordinary links; reconnect recovers history without resubmitting. Browser: new tab, refresh, sign-out and admission changes.
- **A-06 — Independent LAN correlation.** A Windows Edge nonce must independently match PostgreSQL over SSH, tied to session/run/author and Ubuntu HTTP/Edge. Behavior: readiness and cleanup on success/forced failure; prior disk evidence is not SQL proof.
- **A-07 — Store boundary and explicit selection.** Sessions imports only Store for persistence, never adapters/PostgreSQL; Identity may call Store, not SQL. Disk/PostgreSQL satisfy common operations; selecting PostgreSQL cannot fall back. Shared mode requires PostgreSQL. Behavior: same standalone flow plus real PostgreSQL shared checks and 503 outage.
- **A-08 — Admission.** Only verified, admitted account IDs may access protected pages/APIs/live updates. Maximum 10 enforced transactionally; start with 2 and owner approval for expansion. Behavior: anonymous/unadmitted denial, racing admissions and revocation while polling.
- **A-09 — Authorship and turns.** Actor comes from Identity; only the turn holder submits; only the immutable run author may Stop/Resume in shared mode. A claim never transfers authorship; separate users cannot share SDK clients or credentials. Explicit standalone retains legacy controls. Behavior: Alice/Bob handoff, forbidden controls, original author after restart, and distinct client/credential failure.
- **A-10 — Tools and redaction.** Runtime actor/session are authoritative. Redact task/events, notes/Memory before storage/logs/display, including legacy reads. Fail closed (503); never echo secrets. Behavior: retries, scope, filters, redaction failure; not artifacts.

## Open questions and risks

- **Live OAuth/HTTPS:** GitHub OAuth app registration, callback and operator credentials are not configured here; real HTTPS is outstanding (no domain, no sudo). Local HTTP plus explicit stand-ins is acceptable; live sign-in and owner setup are not demonstrated. No live GitHub writes.
- **SDK:** Ubuntu real SDK remains unavailable due credentials; external SDK stand-ins test isolation only. Windows real SDK was demonstrated previously; do not transfer credentials or use host login.
- **Operator roster:** initial account IDs and owner expansion procedure are not supplied; **proposal:** initial two from owner-only configuration, synthetic Alice/Bob for tests. Membership removal policy remains deferred.
- **Later scope:** PR delivery, artifact tree/rendering, dev containers, avatar/menu/theme and automatic disk migration are not v0.5 requirements.

### Questions and answers

The [saved decisions](../versions/decisions.md) retain v0.4 controls and v0.5 scope; no open product questions.
