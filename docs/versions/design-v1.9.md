# Archon-Lite design

**v1.9 · Author-bound Copilot client · retains [v1.8](../versions/design-v1.8.md), [v1.7](../versions/design-v1.7.md), [v1.6](../versions/design-v1.6.md), [v1.5](../versions/design-v1.5.md), [v1.4](../versions/design-v1.4.md), [v1.3](../versions/design-v1.3.md), [v1.2](../versions/design-v1.2.md) and [v1.1](../versions/design-v1.1.md)**

## 1. Purpose and scope

Send text, close Edge and return after a restart to see what finished, what is pending and what needs action without silently repeating work. The immutable [design](../target/design-v1.0.md) and [UI](../target/ui-v1.0.md) remain incorporated in full, including proposal status. Preserve v1.1–v1.8 behavior and tests. Earlier simulations remain regression evidence only. No conformance claim.

**Decision:** v1.5–v1.8 stay as recorded. Probe commits, one pull request per author, merges of #8 and #2, and the repair of [dunalduck0/archon-lite-arena#19](https://github.com/dunalduck0/archon-lite-arena/pull/19) are done. Do not rewrite those commits, reopen those pull requests, merge #19, or spend another live repair. Hosts and ports stay in [Environments](../../AGENTS.md#environments).

**Decision:** v1.9 passes the original author's stored grant to that author's Copilot client and registers one confined local file tool. The live proof is one Alice prompt on Ubuntu. No new GitHub write, pull request, merge, or device code. Not full conformance.

## 2. Architecture

### 2.1 Component diagram

Retain the [five-module diagram](../target/design-v1.0.md#21-component-diagram) and single application server. No new component. Identity → GitHub remains device-flow sign-in and the author-bound API client. Sessions → GitHub remains observation. v1.9 adds no GitHub write. The grant handoff, the author-bound `CopilotClient`, and the one file tool are in §2.2 and §2.3.

### 2.2 Component responsibilities

Keep the [component table](../target/design-v1.0.md#22-component-responsibilities). Web renders home from Sessions data and never sees the access token. Identity owns admission, device flow, the one grant per admitted user, and the author-bound GitHub client. Sessions may ask Identity to probe, open, merge, or repair, and asks for the original author's grant before a model call. It fails closed when that grant is missing and does not call Model. Model imports the SDK. Agent tools runs the one file tool and does not see the grant. No new browser control.

### 2.3 Component interactions

Keep [all contracts](../target/design-v1.0.md#23-component-interactions). Web never queries PostgreSQL directly. Identity persists grants in its own PostgreSQL tables and is the only module that presents a grant to the GitHub API. Model may pass that same grant to the SDK as `gitHubToken`. The browser receives only the existing opaque session token. Pass credentials explicitly. Never set `useLoggedInUser: true`, use host login, or `COPILOT_GH_ACCOUNT_*`.

**Decision:** Sessions asks Identity for the original author's stored grant and fails closed when it is missing or revoked. Model, the only SDK importer, creates that author's `CopilotClient` with that grant and `useLoggedInUser: false`. Alice cannot be served by Bob's client. A missing, revoked, or 401 grant does not fall back to the host login.

**Decision:** Sessions records the per-pull-request repair count in its own PostgreSQL tables. Identity performs the GitHub read and repair commit. A running check or an out-of-scope comment does not spend an attempt. Approved in [v1.8 decisions](../versions/decisions.md#v18). v1.9 does not spend another repair.

**Proposal:** Sessions holds the grant only in memory long enough to pass it to Model. Model does not read Identity's tables. Reason: Model must stay the only SDK importer, and a second stored copy would widen INV-8.

## 3. Functional design

Retain [shared sessions and memory, run lifecycle and recovery, and PR lifecycle](../target/design-v1.0.md#3-functional-design). Keep the rules below. The v1.5–v1.8 GitHub writes stay done. v1.9 does not repeat them.

### GitHub device flow

- **Decision:** The OAuth app client ID is `Ov23lir7EqEd0valI9UY`. It is public. Device flow is enabled. There is no client secret and no refresh flow. Scope is `read:user repo`.
- **Decision:** Product code calls `POST https://github.com/login/device/code`, then polls `https://github.com/login/oauth/access_token`. Accept `application/json` as well as form responses. Handle `authorization_pending`, `slow_down`, `expired_token`, `access_denied` and HTTP errors without leaking tokens. Keep polling on `authorization_pending`. On `slow_down`, wait longer and keep polling. Stop that attempt on `expired_token`, `access_denied` or an HTTP error. The page polls Lite, not GitHub's token endpoint.
- **Decision:** Offline tests may inject a base URL and speak that same protocol to a test double. The double is test-only, not a product stand-in and not a product option. Do not start a real device flow until the coordinator says the user is present. The user is asleep, so a GitHub HTTP 401 is recorded and that author stops. Do not start a device flow as a normal step.
- **Decision:** Store one GitHub grant per admitted user in Identity-owned PostgreSQL, so that sign-in survives process and database restarts. The browser receives only the existing opaque session token. Sign-out ends that browser session only and does not delete the grant. A later explicit revoke removes the grant and must persist the denial before any client is retired.
- **Decision:** Reuse the stored grant. A completed sign-in replaces that user's previous grant. A local clock does not spend another code. A new device code is only for GitHub HTTP 401, and only after the coordinator says the user is present. GitHub keeps at most ten tokens per user, app, and scope.
- **Decision:** GitHub sign-in, Copilot access and repository write permission stay distinct checks even though they use that same grant. Missing, revoked or rejected authorization fails that operation only. No fallback account. Do not refresh.
- **Decision:** Identity records the numeric GitHub account ID from the authenticated user response. Do not invent IDs. Alice is `dunalduck0`, id `51274745`, scratch `dunalduck0/archon-lite-arena`. Bob is `dunalduck2`, id `371530974`, scratch `dunalduck2/archon-lite-arena-bob`. Those IDs were demonstrated by the public read in [v1.5](../versions/plan-v1.5.md#progress-log), not re-measured here. Alice may approve expansion to ten verified IDs; a racing last place still admits at most ten. An unadmitted account sees a denial and gets no session and no grant. Check admission at sign-in and on protected requests, including live updates.
- **Decision:** Each run binds to its author. Bob's Copilot is Free tier; keep his live prompts few. This version's live SDK proof is Alice only. Do not repeat the probe, the pull requests, the merges, or the repair. Those paths do not start a device flow.
- **Proposal:** Show the issued user code only to the browser that started that flow, and discard the pending device record on expiry or sign-in completion. Reason: another tab or member must not see a code it did not request, and a finished or expired poll must not remain usable.

### Author-bound GitHub history

- **Decision:** A GitHub client is bound to one admitted author and uses only that author's stored grant. Alice may write only `dunalduck0/archon-lite-arena`. Bob may write only `dunalduck2/archon-lite-arena-bob`. Alice cannot write Bob's repository. Do not use `meiyang_microsoft/archon-lite-arena-bob`. A mismatch, a missing grant, or a revoked grant denies the operation before any GitHub request. Product calls `https://api.github.com`. Tests inject a base URL only. The double is not a product option. No device code from these paths. HTTP 403 or 404 is not a fresh sign-in. A local clock does not deny a stored grant.
- **Decision:** v1.5 committed `c2/v15-probe.txt` on `c2/v15-probe` for both authors and proved Alice's denial. v1.6 opened one pull request per author. v1.7 merged #8 and #2. Do not rewrite those commits or heads, reopen those pull requests, or merge them again. Stop rules stay in [v1.5](../versions/design-v1.5.md), [v1.6](../versions/design-v1.6.md) and [v1.7](../versions/design-v1.7.md). The Copilot rename comment cannot change the task.
- **Decision:** The shared repair budget remains as decided in [v1.8](../versions/design-v1.8.md#failed-check-repair): at most three attempts, no reset on poll, wait, restart, or push, and no push on a fourth needed fix. Do not repair #8 or #2. v1.9 does not spend a repair.
- **Decision:** v1.8 repaired [dunalduck0/archon-lite-arena#19](https://github.com/dunalduck0/archon-lite-arena/pull/19) on `c2/v18-repair`. [The version report](../versions/report.md) demonstrated that one repair: failing `c2/v18-repair.test.js`, one repair commit, then a successful test check. Do not merge #19, rewrite those commits, or spend another live repair. Bob was not the live subject.

### Author-bound Copilot client

- **Decision:** The grant request, fail-closed rule, and separate clients are §2.3. Model creates the client only after Identity returns that author's grant.
- **Decision:** Installed `@github/copilot-sdk` 1.0.34 names the client options `gitHubToken` and `useLoggedInUser`. Verified in `node_modules/@github/copilot-sdk/dist/types.d.ts`. `gitHubToken` is the explicit token. `useLoggedInUser: false` uses only explicit tokens and ignores `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, and `GITHUB_TOKEN`. The SDK defaults that flag to false when `gitHubToken` is set; this version still sets it false. Do not use `COPILOT_GH_ACCOUNT_*` or `useLoggedInUser: true`.
- **Decision:** There is no product fake-GitHub switch and no product fake-SDK switch. Tests may inject a base URL, a loopback double, and the client factory. Those injections are not product options. A missing grant must not construct a client.
- **Decision:** A 401 from GitHub or the SDK does not fall back to host login and does not start a device flow while the user is absent. Record it and stop that author. Do not refresh. Persist a revoke before that author's client is retired.
- **Proposal:** Pass the grant only as client `gitHubToken`. Do not set session `gitHubToken`, `gitHubTokenProvider`, or a custom `env` map. The SDK documents that client `gitHubToken` is handed to its own runtime; that handoff is not a copy between machines and must not be logged. If the client option cannot authenticate, stop and record it. Do not open a second token channel. Reason: the verified client options match the explicit-credential rule, and the session provider is an extra acquisition path.

### Confined file tool

- **Decision:** Register one local file tool on that author's SDK session. The live proof is one Alice prompt that writes one harmless secret-free file in an isolated workspace on Ubuntu. No new GitHub write, pull request, merge, or device code. Bob has no live prompt. Offline tests prove a separate Bob client and that a missing grant makes zero SDK calls. Not full conformance.
- **Proposal:** The tool is `defineTool('write_workspace_file')` on session `tools`. `availableTools` lists only that name. `excludedTools` keeps `builtin:*` and `mcp:*` and does not exclude this tool. The handler writes only inside that session's new empty `workingDirectory`, prefix `c2-v19-`, and rejects absolute paths, `..`, and links that leave it. It does not receive the grant. Allow only this tool with verified `{ kind: "approve-once" }`, without `approvedInteractively`. Deny every other request with `{ kind: "denied-interactively-by-user" }`. Do not set `skipPermission: true`. The live file is `c2-v19-tool.txt` with body `archon-lite c2 v1.9 tool` plus a newline. One live prompt. If that file is missing or the body differs, report missing evidence. Do not send a second live prompt. Reason: one named tool and one named file make the proof checkable without a GitHub write.

### Live text redaction

Keep [v1.3](../versions/design-v1.3.md#live-text-redaction): check complete text before excerpts, Model input, and accepted output; replace matches with `[redacted]`; withhold unsafe content without override. Retry uses the opaque ID, not a saved raw copy. The live prompt and tool file contain no secret, credential, or token.

### Submission and recovery

Keep [v1.2](../versions/design-v1.2.md#submission-and-recovery): one request ID, author-only Stop and Resume, and repair history that survives restart. Full wording remains there.

- **Proposal:** Before sending, retain an opaque unresolved ID scoped to the author and origin across tabs and browser restarts, not prompt text or credentials. The current in-memory ID disappears on close. Check status through Sessions without submitting. While uncertain, show “Acceptance pending” and prevent a replacement Send. If absent, offer explicit same-ID retry with the original input; never auto-post on reconnect.

### Browser interface

Apply [UI §§3–5](../target/ui-v1.0.md#3-layout-and-navigation) within §1:

- **Decision:** One **Sign in with GitHub** button and no other providers. After the device code is issued, show the verification URL `https://github.com/login/device` and the user code, and poll until granted, denied or expired. Keep the existing theme and member menu. Unauthenticated visitors cannot read sessions. An unadmitted account sees only a denial. This version adds no browser control.
- Home, filters, sidebar, links, theme, and status colours stay as retained in the UI target and v1.1.

## 4. System invariants

Retain [INV-1–INV-8](../target/design-v1.0.md#4-system-invariants). Filters change visibility, never authority.

**INV-3 / INV-7 (this version):** Each author has a separate `CopilotClient` built from that author's stored grant and `useLoggedInUser: false`. Alice cannot be served by Bob's client and cannot write Bob's repository. A missing grant makes zero SDK calls. Admission never exceeds ten verified IDs, including a racing last place. Merged pull requests 8 and 2 are not repaired. #19 is not merged and is not repaired again.

**INV-8:** No unredacted protected value in conversation content, logs, browser history, displayed results, retry state, git, evidence files, tool files, or SDK input. This includes errors and observations. The stored grant remains in Identity-owned PostgreSQL except for the in-memory handoff to Model's `gitHubToken`. It is not copied between machines. §3 allows the listed GitHub calls and this one tool write. No `ask_user`, token copy, device code, or new GitHub write. Leave targets and archives unchanged. Withhold unsafe content without override.

## 5. Non-functional requirements

Retain [security, isolation, capacity and recovery](../target/design-v1.0.md#5-non-functional-requirements), including fail-closed redaction and measured concurrency. GitHub sign-in, Copilot access, and repository write permission remain distinct. A missing, rejected, or 401 grant stops that operation only, does not fall back to host login, and leaves browser controls available. No shared token. A running check does not spend a repair attempt. A fourth needed fix blocks and does not push. The file tool cannot leave its workspace. The probe, the repair, and this prompt do not copy the grant to another machine.

## 6. User scenarios

Retain [design §6](../target/design-v1.0.md#6-user-scenarios) and [UI §9](../target/ui-v1.0.md#9-user-scenarios). After sending a message, return home, filter by Me and reopen the bookmarked list on a narrow screen. The saved session opens in another tab with its committed history.

**Decision:** An unauthenticated visitor cannot read sessions. Sign-in, denial, grant, sign-out, revoke, and HTTP 401 follow §3. Do not issue a device code while the user is absent.

**Decision:** The probe, one pull request per author, the merges of #8 and #2, and the repair of #19 are done. Do not repeat them. Alice does not call GitHub for Bob's repository. No new Edge proof. No new GitHub write.

**Decision:** The one Alice prompt, the 401 stop, and the offline Bob-client and missing-grant proofs follow §3. Bob is not prompted. No device flow.

Required earlier proof remains offline protocol tests plus the v1.4 Edge sign-in page, unauthenticated denial, and device-code screen against the test double. Do not issue another code. [M-15](../versions/plan-v1.3.md#progress-log) demonstrated live text redaction, not this tool. [The version report](../versions/report.md) demonstrated the #19 repair, not this client.

Lose the response after acceptance, close Edge, and return to the original run. Across restarts, distinguish a queued follower from an interrupted head. Stop, drain, and explicit Resume follow §3. Recall an earlier success without repeating it.

**Proposal:** Match browser submissions to committed records and actual SDK sends per attempt. One final row cannot exclude replay. Report missing proof as a blocker. Do not claim provider-side exactly-once execution.

**Decision:** Redaction proof stays the v1.3 canaries: a configured `C2_LITERALS` literal, a distinct unconfigured labeled value, an excerpt cutoff, withholding of malformed text, and absence from the actual SDK request and genuine SDK return. No secrets.

## 7. Design decisions

Retain [decisions, proposals and Archon comparison](../target/design-v1.0.md#7-design-decisions). The [Edge probe](edge-ssh-probe.md), [M-13](../versions/plan-v1.1.md#progress-log), [M-14](../versions/plan-v1.2.md#progress-log), and [M-15](../versions/plan-v1.3.md#progress-log) demonstrated their recorded scopes only. [The version report](../versions/report.md) demonstrated the #19 repair. [v1.5](../versions/plan-v1.5.md#progress-log) demonstrated the account IDs by a public read. `live` is not by itself a verified GitHub account. The v1.9 client and tool are not yet demonstrated.

The public client ID, endpoints, scratch repositories, account IDs, probe, pull request, merge, repair budget, and this grant-to-client rule are user decisions. Device-flow behavior is still assumed. SDK option names `gitHubToken` and `useLoggedInUser` were verified in the installed 1.0.34 types; that they authenticate this grant is still assumed until the live prompt. User-code visibility, the in-memory grant handoff, client-only `gitHubToken`, and the tool name, permission kinds, and file body are proposals. Sessions owning the repair count was approved in [v1.8 decisions](../versions/decisions.md#v18).

**Proposal:** Ask the SDK to assemble a harmless output canary from separate safe fragments. Compare in memory at the actual `sendAndWait` request and response so a sanitized echo cannot pass as output redaction. If the reply lacks the intended match, report missing evidence, not success.

## 8. Deferred decisions

Keep [member removal and repository disclosure](../target/design-v1.0.md#8-deferred-decisions) open. Merging #19, a second live repair, a Bob live prompt, GitHub tools, and any tool besides `write_workspace_file` are out of this version.
