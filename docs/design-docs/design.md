# Archon-Lite design

**v1.10 · Author-bound git checkout · retains [v1.9](../versions/design-v1.9.md), [v1.8](../versions/design-v1.8.md), [v1.7](../versions/design-v1.7.md), [v1.6](../versions/design-v1.6.md), [v1.5](../versions/design-v1.5.md), [v1.4](../versions/design-v1.4.md), [v1.3](../versions/design-v1.3.md), [v1.2](../versions/design-v1.2.md) and [v1.1](../versions/design-v1.1.md)**

## 1. Purpose and scope

Send text, close Edge and return after a restart to see what finished, what is pending and what needs action without silently repeating work. The immutable [design](../target/design-v1.0.md) and [UI](../target/ui-v1.0.md) remain incorporated in full, including proposal status. Preserve v1.1–v1.9 behavior and tests. Earlier simulations remain regression evidence only. No conformance claim.

**Decision:** v1.5–v1.8 stay as recorded. Probe commits, one pull request per author, merges of #8 and #2, and the repair of [dunalduck0/archon-lite-arena#19](https://github.com/dunalduck0/archon-lite-arena/pull/19) are done. Do not rewrite those commits, reopen those pull requests, merge #19, or spend another live repair. Hosts and ports stay in [Environments](../../AGENTS.md#environments).

**Decision:** v1.9 already passed the original author's stored grant to that author's Copilot client and wrote `c2-v19-tool.txt`. [The v1.9 log](../versions/plan-v1.9.md#milestones) demonstrated one Alice prompt, byte-match, and no `onPermissionRequest` call. That missing callback stays outstanding and is not this version. Do not send another live SDK prompt.

**Decision:** v1.10 checks out only that author's scratch repository with that author's stored grant. The bare-URL attempt is not proof. One revised Alice clone into a new empty `c2-v110-` directory on Ubuntu is allowed, under §3. No push, new branch, commit, pull request, merge, device code, or SDK prompt. Not full conformance.

## 2. Architecture

### 2.1 Component diagram

Retain the [five-module diagram](../target/design-v1.0.md#21-component-diagram) and single application server. No new component. Identity → GitHub remains device-flow sign-in, the author-bound API client, and this read-only clone. Sessions asks for that checkout and fails closed before any call. v1.10 adds no GitHub write and no Model call.

### 2.2 Component responsibilities

Keep the [component table](../target/design-v1.0.md#22-component-responsibilities). Web never sees the access token. Identity owns admission, device flow, the one grant per admitted user, the author-bound GitHub client, and the one-shot askpass clone. Sessions may ask Identity to probe, open, merge, repair, or check out, and fails closed before Model or git when that author's grant is missing. Model imports the SDK and is not used for this checkout. Agent tools does not see the grant. No new browser control.

### 2.3 Component interactions

Keep [all contracts](../target/design-v1.0.md#23-component-interactions). Web never queries PostgreSQL directly. Identity persists grants in its own PostgreSQL tables and is the only module that presents a grant to the GitHub API or to git. Model may pass that same grant to the SDK as `gitHubToken` on a model call only. The browser receives only the existing opaque session token. Pass credentials explicitly. Never set `useLoggedInUser: true`, use host login, or `COPILOT_GH_ACCOUNT_*`.

**Decision:** Sessions asks Identity for the original author's stored grant and fails closed when it is missing or revoked. A checkout uses only that author's scratch repository. Alice cannot check out Bob's repository. A mismatch, a missing grant, or a revoked grant makes zero git calls and zero GitHub calls. A 401 does not fall back to the host login and does not start a device flow.

**Decision:** Model creates that author's `CopilotClient` only for a model call. v1.10 does not create a client or send a prompt. Alice cannot be served by Bob's client.

**Decision:** Sessions records the repair count; Identity performs the GitHub repair. A running check or an out-of-scope comment does not spend an attempt. Approved in [v1.8 decisions](../versions/decisions.md#v18). v1.10 does not spend one.

**Decision:** On a model call, Sessions holds the grant only in memory long enough to pass it to Model. Model does not read Identity's tables. Approved in [v1.9 decisions](../versions/decisions.md#v19). This version does not use that handoff.

**Decision:** On the checkout path, Identity looks up the grant itself and is the only module that sees the token. Sessions does not receive or hold it.

## 3. Functional design

Retain [shared sessions and memory, run lifecycle and recovery, and PR lifecycle](../target/design-v1.0.md#3-functional-design). Keep the rules below. The v1.5–v1.8 GitHub writes stay done. v1.9's prompt stays done. v1.10 does not repeat them.

### GitHub device flow

- **Decision:** The OAuth app client ID is `Ov23lir7EqEd0valI9UY`. It is public. Device flow is enabled. There is no client secret and no refresh flow. Scope is `read:user repo`.
- **Decision:** Product code calls `POST https://github.com/login/device/code`, then polls `https://github.com/login/oauth/access_token`. Accept JSON and form responses. Keep polling on `authorization_pending`. On `slow_down`, wait longer and keep polling. Stop that attempt on `expired_token`, `access_denied`, or an HTTP error, without leaking tokens. The page polls Lite, not GitHub's token endpoint.
- **Decision:** Offline tests may inject a base URL and speak that protocol to a test double. The double is not a product option. Do not start a device flow until the coordinator says the user is present. The user is asleep, so a GitHub HTTP 401 is recorded and that author stops.
- **Decision:** Store one grant per admitted user in Identity-owned PostgreSQL. The browser receives only the opaque session token. Sign-out does not delete the grant. Revoke persists the denial before any client is retired. Reuse the stored grant. A completed sign-in replaces the previous grant. A local clock does not spend another code. A new device code is only for GitHub HTTP 401, and only after the coordinator says the user is present. GitHub keeps at most ten tokens per user, app, and scope.
- **Decision:** Sign-in, Copilot access, and repository write permission stay distinct checks on that same grant. Missing, revoked, or rejected authorization fails that operation only. No fallback. Do not refresh.
- **Decision:** Identity records the numeric GitHub account ID from the authenticated user response. Do not invent IDs. Alice is `dunalduck0`, id `51274745`, scratch `dunalduck0/archon-lite-arena`. Bob is `dunalduck2`, id `371530974`, scratch `dunalduck2/archon-lite-arena-bob`. Those IDs were demonstrated by the public read in [v1.5](../versions/plan-v1.5.md#progress-log), not re-measured here. Alice may approve expansion to ten verified IDs; a racing last place still admits at most ten. An unadmitted account sees a denial and gets no session and no grant. Check admission at sign-in and on protected requests, including live updates.
- **Decision:** Each run binds to its author. Bob's Copilot is Free tier; keep his live prompts few. This version has no live SDK prompt and no live Bob clone. Do not repeat the probe, the pull requests, the merges, the repair, or the v1.9 prompt. Those paths do not start a device flow.
- **Proposal:** Show the issued user code only to the browser that started that flow, and discard the pending device record on expiry or completion. Reason: another tab must not reuse a code it did not request.

### Author-bound GitHub history

- **Decision:** A GitHub client uses only that author's stored grant and scratch repository above. Alice cannot write Bob's repository. Do not use `meiyang_microsoft/archon-lite-arena-bob`. A mismatch, a missing grant, or a revoked grant denies the operation before any GitHub request. Product calls `https://api.github.com`. Tests inject a base URL only. The double is not a product option. No device code from these paths. HTTP 403 or 404 is not a fresh sign-in. A local clock does not deny a stored grant.
- **Decision:** v1.5 committed `c2/v15-probe.txt` on `c2/v15-probe` for both authors and proved Alice's denial. v1.6 opened one pull request per author. v1.7 merged #8 and #2. Do not rewrite those commits or heads, reopen those pull requests, or merge them again. Stop rules stay in [v1.5](../versions/design-v1.5.md), [v1.6](../versions/design-v1.6.md) and [v1.7](../versions/design-v1.7.md). A rename comment cannot change the task.
- **Decision:** The shared repair budget remains [at most three attempts](../versions/design-v1.8.md#failed-check-repair), with no reset on poll, wait, restart, or push, and no push on a fourth needed fix. Do not repair #8 or #2. [The version report](../versions/report.md) demonstrated the one repair of [dunalduck0/archon-lite-arena#19](https://github.com/dunalduck0/archon-lite-arena/pull/19). Do not merge #19 or spend another repair. Bob was not the live subject.

### Author-bound Copilot client

- **Decision:** The grant request, fail-closed rule, and separate clients are §2.3. Model creates the client only after Identity returns that author's grant, and only for a model call. v1.10 makes no model call.
- **Decision:** Installed `@github/copilot-sdk` 1.0.34 names `gitHubToken` and `useLoggedInUser`, verified in `node_modules/@github/copilot-sdk/dist/types.d.ts`. The model path sets `useLoggedInUser: false`, so only the explicit token is used. Do not use `COPILOT_GH_ACCOUNT_*` or `useLoggedInUser: true`.
- **Decision:** There is no product fake-GitHub switch and no product fake-SDK switch. Tests may inject a base URL, a loopback double, and the client factory. Those injections are not product options. A missing grant must not construct a client.
- **Decision:** A 401 from GitHub, git, or the SDK is recorded and that author stops. No host login, refresh, or device flow while the user is absent. Persist a revoke before that author's client is retired. Do not print, copy, or commit tokens, or copy them between machines.
- **Decision:** On a model call, pass the grant only as client `gitHubToken`. Do not set session `gitHubToken`, `gitHubTokenProvider`, or a custom `env` map. That handoff is not a copy between machines and must not be logged. If that option cannot authenticate, stop and record it. Do not open a second token channel. Approved in [v1.9 decisions](../versions/decisions.md#v19).

### Confined file tool

- **Decision:** The one local file tool stays `defineTool('write_workspace_file')` on that author's SDK session. `availableTools` lists only that name. `excludedTools` keeps `builtin:*` and `mcp:*`. The handler writes only inside that session's `c2-v19-` directory and rejects absolute paths, `..`, and links that leave it. It does not receive the grant. Allow only this tool with `{ kind: "approve-once" }`, without `approvedInteractively`. Deny every other request with `{ kind: "denied-interactively-by-user" }`. Do not set `skipPermission: true`. Approved in [v1.9 decisions](../versions/decisions.md#v19).
- **Decision:** That prompt already wrote `c2-v19-tool.txt` with body `archon-lite c2 v1.9 tool` plus a newline. Do not repeat it to collect `onPermissionRequest`. Offline tests still prove a separate Bob client and a missing-grant zero-call stop.

### Author-bound git checkout

- **Decision:** The checkout uses only that author's scratch repository. Alice's is `dunalduck0/archon-lite-arena`. Bob's is `dunalduck2/archon-lite-arena-bob`. Alice targeting Bob makes zero git calls and zero GitHub calls. A login, id, or repository mismatch does the same. Do not hard-code `main`. Do not use `meiyang_microsoft/archon-lite-arena-bob`.
- **Decision:** [The live attempt](../exec-plans/active/plan.md#progress-log) cloned `https://github.com/dunalduck0/archon-lite-arena.git` once on Ubuntu. Git exited 0 with no username or password prompt because the repository is public. Askpass was not used. No branch, SHA, or commits read was recorded. Preserved as author `51274745` stopped. That anonymous clone is not proof, must not be reported as success, and must not be replayed. It does not consume the one revised live clone. Bob is not cloned. Offline tests prove Bob's separate binding and Alice's zero-call denial.
- **Decision:** Force the same askpass channel. `git clone --depth 1` with no `--branch` uses `https://x-access-token@github.com/<owner>/<repo>.git`, so Git checks out the remote default. The username is not a secret. No password or token is in the URL, argv, git config, a credential store, logs, or evidence. That process sets `-c credential.helper=`, `-c core.askPass=<launcher>`, `GIT_ASKPASS`, and `GIT_TERMINAL_PROMPT=0`. The launcher is the one-shot helper: it holds no token, answers the password prompt, and is removed on exit. Do not run `git config`, read host token variables (`GH_TOKEN`, `GITHUB_TOKEN`, `COPILOT_GITHUB_TOKEN`), use `gh`, or open a second token channel. Tests may inject git spawn as they inject the API base URL. That injection is not a product option. There is no fake-git switch.
- **Decision:** Required evidence is one password prompt answered by the helper. A username prompt is not required and is not proof. If the password prompt does not happen, stop, do not claim success, and do not fall back to an anonymous clone. Record the branch and `git rev-parse HEAD` only when one authenticated `GET /repos/{owner}/{repo}/commits/{branch}` on `https://api.github.com`, using the same grant, returns that SHA. A non-empty directory, lost response, auth failure, missing password prompt, or SHA mismatch stops with no second clone and no push. HTTP 401 stops that author. The user is absent, so no device flow. After the branch, SHA, and password-prompt evidence are recorded, remove the directory. Removal is not success without that prompt. The stage must not keep a credential.

### Live text redaction

Keep [v1.3](../versions/design-v1.3.md#live-text-redaction): check complete text before excerpts, Model input, and accepted output; replace matches with `[redacted]`; withhold unsafe content without override. Retry uses the opaque ID, not a saved raw copy. The checkout record contains no secret, credential, or token.

### Submission and recovery

Keep [v1.2](../versions/design-v1.2.md#submission-and-recovery): one request ID, author-only Stop and Resume, and repair history that survives restart. Full wording remains there.

- **Proposal:** Before sending, retain an opaque unresolved ID scoped to the author and origin across tabs and browser restarts, not prompt text or credentials. The current in-memory ID disappears on close. Check status through Sessions without submitting. While uncertain, show “Acceptance pending” and prevent a replacement Send. If absent, offer explicit same-ID retry with the original input; never auto-post on reconnect.

### Browser interface

Apply [UI §§3–5](../target/ui-v1.0.md#3-layout-and-navigation) within §1:

- **Decision:** One **Sign in with GitHub** button and no other providers. After the device code is issued, show the verification URL `https://github.com/login/device` and the user code, and poll until granted, denied or expired. Keep the existing theme and member menu. Unauthenticated visitors cannot read sessions. An unadmitted account sees only a denial. This version adds no browser control.
- Home, filters, sidebar, links, theme, and status colours stay as retained in the UI target and v1.1.

## 4. System invariants

Retain [INV-1–INV-8](../target/design-v1.0.md#4-system-invariants). Filters change visibility, never authority.

**INV-3 / INV-7 (this version):** Each author has a separate grant and, on the model path, a separate `CopilotClient` with `useLoggedInUser: false`. Alice cannot be served by Bob's client, cannot write Bob's repository, and cannot check out Bob's repository. A missing grant or a repository mismatch makes zero SDK calls, zero git calls, and zero GitHub calls. Admission never exceeds ten verified IDs, including a racing last place. Merged pull requests 8 and 2 are not repaired. #19 is not merged and is not repaired again. The v1.9 prompt is not repeated.

**INV-8:** No unredacted protected value in conversation content, logs, browser history, results, retry state, git, evidence, tool files, remote URLs, git config, credential stores, or SDK input, including errors. The stored grant remains in Identity-owned PostgreSQL except the Model `gitHubToken` handoff, which this version does not use. It is not copied between machines. §3 allows the listed GitHub read and one revised askpass clone. A bare-URL or prompt-free clone is not that success. No `ask_user`, token copy, device code, GitHub write, or second token channel. Leave targets and archives unchanged. Withhold unsafe content without override.

## 5. Non-functional requirements

Retain [security, isolation, capacity and recovery](../target/design-v1.0.md#5-non-functional-requirements), including fail-closed redaction and measured concurrency. A missing, rejected, or 401 grant stops that operation only, does not fall back to host login, and leaves browser controls available. No shared token. A running check does not spend a repair attempt. A fourth needed fix blocks and does not push. The file tool cannot leave its workspace. The clone cannot leave its empty `c2-v110-` directory or persist the askpass helper.

## 6. User scenarios

Retain [design §6](../target/design-v1.0.md#6-user-scenarios) and [UI §9](../target/ui-v1.0.md#9-user-scenarios). After sending a message, return home, filter by Me and reopen the bookmarked list on a narrow screen. The saved session opens in another tab with its committed history.

**Decision:** An unauthenticated visitor cannot read sessions. Sign-in, denial, grant, sign-out, revoke, and HTTP 401 follow §3. Do not issue a device code while the user is absent.

**Decision:** The probe, one pull request per author, the merges of #8 and #2, and the repair of #19 are done. Do not repeat them. Alice does not call GitHub or git for Bob's repository. No new Edge proof. No new GitHub write. No second SDK prompt.

**Decision:** Checkout proof follows §3, including the stopped bare-URL attempt and one revised clone. Bob is not cloned. No device flow.

Required earlier proof remains the offline protocol tests and the v1.4 Edge sign-in page against the test double. Do not issue another code. [M-15](../versions/plan-v1.3.md#progress-log), [the version report](../versions/report.md), and [the v1.9 log](../versions/plan-v1.9.md#milestones) demonstrated their recorded scopes, not this checkout.

Lose the response after acceptance, close Edge, and return to the original run. Across restarts, distinguish a queued follower from an interrupted head. Stop, drain, and explicit Resume follow §3. Recall an earlier success without repeating it.

**Proposal:** Match browser submissions to committed records and actual SDK sends per attempt. One final row cannot exclude replay. Report missing proof as a blocker. Do not claim provider-side exactly-once execution.

**Decision:** Redaction proof stays the v1.3 canaries: a configured `C2_LITERALS` literal, a distinct unconfigured labeled value, an excerpt cutoff, withholding of malformed text, and absence from the actual SDK request and genuine SDK return. No secrets.

## 7. Design decisions

Retain [decisions, proposals and Archon comparison](../target/design-v1.0.md#7-design-decisions). [v1.5](../versions/plan-v1.5.md#progress-log) demonstrated the account IDs by a public read. [The v1.9 log](../versions/plan-v1.9.md#milestones) demonstrated the file write and the missing callback. Success is not yet demonstrated.

The client ID, endpoints, scratch repositories, account IDs, probe, pull request, merge, repair budget, grant-to-client rule, checkout custody, clone URL, askpass channel, and password-prompt stop are user decisions. Device-flow behavior is still assumed. SDK option names were verified in the installed 1.0.34 types. [The live attempt](../exec-plans/active/plan.md#progress-log) demonstrated the bare-URL failure, not askpass authentication. That remains assumed. User-code visibility remains a proposal. The Model handoff, client-only `gitHubToken`, and the tool were approved in [v1.9 decisions](../versions/decisions.md#v19). Sessions owning the repair count was approved in [v1.8 decisions](../versions/decisions.md#v18).

**Proposal:** A harmless SDK output canary is compared in memory at the actual `sendAndWait` boundary. A missing match is missing evidence, not success. This version does not send that prompt.

## 8. Deferred decisions

Keep [member removal and repository disclosure](../target/design-v1.0.md#8-deferred-decisions) open. Merging #19, a second live repair, a Bob live prompt, a Bob live clone, another SDK prompt, collecting `onPermissionRequest`, GitHub tools, any tool besides `write_workspace_file`, a push, a new branch, a commit, a pull request, a merge, replaying the bare URL, and a second clone after the revised attempt are out of this version.
