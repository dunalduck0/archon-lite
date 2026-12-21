# Archon-Lite design

**v1.15 · Parented probe push · retains [v1.14](../versions/design-v1.14.md), [v1.13](../versions/design-v1.13.md), [v1.12](../versions/design-v1.12.md), [v1.11](../versions/design-v1.11.md), [v1.10](../versions/design-v1.10.md), [v1.9](../versions/design-v1.9.md), [v1.8](../versions/design-v1.8.md), [v1.7](../versions/design-v1.7.md), [v1.6](../versions/design-v1.6.md), [v1.5](../versions/design-v1.5.md), [v1.4](../versions/design-v1.4.md), [v1.3](../versions/design-v1.3.md), [v1.2](../versions/design-v1.2.md) and [v1.1](../versions/design-v1.1.md)**

## 1. Purpose and scope

Send text, close Edge and return after a restart to see what finished, what is pending and what needs action without silently repeating work. The immutable [design](../target/design-v1.0.md) and [UI](../target/ui-v1.0.md) remain incorporated in full, including proposal status. Preserve v1.1–v1.14 behavior and tests. Earlier simulations remain regression evidence only. No conformance claim.

**Decision:** v1.5–v1.8 stay as recorded. Probe commits, one pull request per author, merges of #8 and #2, and the repair of [dunalduck0/archon-lite-arena#19](https://github.com/dunalduck0/archon-lite-arena/pull/19) are done. Do not rewrite those commits, reopen those pull requests, merge #19, or spend another live repair. Hosts and ports stay in [Environments](../../AGENTS.md#environments).

**Decision:** v1.9 already passed the original author's stored grant to that author's Copilot client and wrote `c2-v19-tool.txt`. [The v1.9 log](../versions/plan-v1.9.md#milestones) demonstrated one Alice prompt, byte-match, and no `onPermissionRequest` call. That missing callback stays outstanding and is not this version. Do not repeat that prompt.

**Decision:** v1.10's checkout is stopped. [The live attempt](../exec-plans/active/plan.md#progress-log) demonstrated the bare-URL clone and the revised clone both stopped without a password prompt. Do not retry either. That is not this proof.

**Decision:** v1.11 withdraws the headless Edge proof and queues it for morning. A fresh browser profile has no Alice session. The product issues that session only after device authorization. v1.11's repository read is done. Do not repeat it. v1.12's prompt is done. v1.15 is one parented push, §3.

## 2. Architecture

### 2.1 Component diagram

Retain the [five-module diagram](../target/design-v1.0.md#21-component-diagram) and single application server. No new component. Identity → GitHub remains device-flow sign-in and the author-bound API client. This version does not clone or prompt. Identity fetches the public tip without a grant, then askpass-pushes. Sessions fails closed before git when the binding is missing.

### 2.2 Component responsibilities

Keep the [component table](../target/design-v1.0.md#22-component-responsibilities). Web never sees the access token. Identity owns admission, device flow, the one grant per admitted user, and the author-bound GitHub client. The one-shot askpass clone remains Identity's and is not run. Sessions may ask Identity to probe, open, merge, repair, check out, read, or push, and fails closed before Model, git, or GitHub when that author's grant is missing. This version asks only for that parented push. Model is not called. No new browser control and no new token channel.

### 2.3 Component interactions

Keep [all contracts](../target/design-v1.0.md#23-component-interactions). Web never queries PostgreSQL directly. Identity persists grants in its own PostgreSQL tables and is the only module that presents a grant to the GitHub API or to git. Model may pass that same grant to the SDK as `gitHubToken` on a model call only. The browser receives only the existing opaque session token. Pass credentials explicitly. Never set `useLoggedInUser: true`, use host login, or `COPILOT_GH_ACCOUNT_*`.

**Decision:** Sessions asks Identity for the original author's stored grant and fails closed when it is missing or revoked. Checkout, read, push, and parented-push rules are §3. A 401 does not fall back to host login or start a device flow.

**Decision:** Model creates that author's `CopilotClient` only for a model call. This version creates no client. A missing author binding makes zero client calls and zero GitHub calls. Alice cannot be served by Bob's client. Do not prompt Bob.

**Decision:** Sessions records the repair count; Identity performs the GitHub repair. A running check or an out-of-scope comment does not spend an attempt. Approved in [v1.8 decisions](../versions/decisions.md#v18). v1.10 does not spend one.

**Decision:** On a model call, Sessions holds the grant only in memory long enough to pass it to Model. Model does not read Identity's tables. Approved in [v1.9 decisions](../versions/decisions.md#v19). This version does not use that handoff.

**Decision:** On the checkout, read, push, and open paths, Identity looks up the grant itself and is the only module that sees the token. Sessions does not receive or hold it. No new token channel.

## 3. Functional design

Retain [shared sessions and memory, run lifecycle and recovery, and PR lifecycle](../target/design-v1.0.md#3-functional-design). Keep the rules below. The v1.5–v1.8 GitHub writes stay done. v1.9's prompt stays done. v1.10's checkout stays stopped. v1.11's read stays done. v1.12's prompt and v1.13's push stay done.

### GitHub device flow

- **Decision:** The OAuth app client ID is `Ov23lir7EqEd0valI9UY`. It is public. Device flow is enabled. There is no client secret and no refresh flow. Scope is `read:user repo`.
- **Decision:** Product code calls `POST https://github.com/login/device/code`, then polls `https://github.com/login/oauth/access_token`. Accept JSON and form responses. Keep polling on `authorization_pending`. On `slow_down`, wait longer and keep polling. Stop that attempt on `expired_token`, `access_denied`, or an HTTP error, without leaking tokens. The page polls Lite, not GitHub's token endpoint.
- **Decision:** Offline tests may inject a base URL and speak that protocol to a test double. The double is not a product option. Do not start a device flow until the coordinator says the user is present. The user is absent, so a GitHub HTTP 401 is recorded and that author stops. Do not mint a browser session to avoid that stop.
- **Decision:** Store one grant per admitted user in Identity-owned PostgreSQL. The browser receives only the opaque session token. Sign-out does not delete the grant. Revoke persists the denial before any client is retired. Reuse the stored grant. A completed sign-in replaces the previous grant. A local clock does not spend another code. A new device code is only for GitHub HTTP 401, and only after the coordinator says the user is present. GitHub keeps at most ten tokens per user, app, and scope.
- **Decision:** Sign-in, Copilot access, and repository write permission stay distinct checks on that same grant. Missing, revoked, or rejected authorization fails that operation only. No fallback. Do not refresh.
- **Decision:** Identity records the numeric GitHub account ID from the authenticated user response. Do not invent IDs. Alice is `dunalduck0`, id `51274745`, scratch `dunalduck0/archon-lite-arena`. Bob is `dunalduck2`, id `371530974`, scratch `dunalduck2/archon-lite-arena-bob`. Those IDs were demonstrated by the public read in [v1.5](../versions/plan-v1.5.md#progress-log), not re-measured here. Alice may approve expansion to ten verified IDs; a racing last place still admits at most ten. An unadmitted account sees a denial and gets no session and no grant. Check admission at sign-in and on protected requests, including live updates.
- **Decision:** Each run binds to its author. Bob's Copilot is Free tier; keep his live prompts few. This version's one parented push and its stops are §3. That path does not start a device flow.
- **Proposal:** Show the issued user code only to the browser that started that flow, and discard the pending device record on expiry or completion. Reason: another tab must not reuse a code it did not request.

### Author-bound GitHub history

- **Decision:** A GitHub client uses only that author's stored grant and scratch repository above. Alice cannot write Bob's repository. Do not use `meiyang_microsoft/archon-lite-arena-bob`. A mismatch, a missing grant, or a revoked grant denies the operation before any GitHub request. Product calls `https://api.github.com` only on an existing path. Tests may inject a base URL and a loopback double. That double is not a product fake-GitHub option. No device code from these paths. HTTP 403 or 404 is not a fresh sign-in. A local clock does not deny a stored grant.
- **Decision:** v1.5 committed `c2/v15-probe.txt` on `c2/v15-probe` for both authors and proved Alice's denial. v1.6 opened one pull request per author. v1.7 merged #8 and #2. Do not rewrite those commits or heads, reopen those pull requests, or merge them again. Stop rules stay in [v1.5](../versions/design-v1.5.md), [v1.6](../versions/design-v1.6.md) and [v1.7](../versions/design-v1.7.md). A rename comment cannot change the task.
- **Decision:** The shared repair budget remains [at most three attempts](../versions/design-v1.8.md#failed-check-repair), with no reset on poll, wait, restart, or push, and no push on a fourth needed fix. Do not repair #8 or #2. [The version report](../versions/report.md) demonstrated the one repair of [dunalduck0/archon-lite-arena#19](https://github.com/dunalduck0/archon-lite-arena/pull/19). Do not merge #19 or spend another repair. Bob was not the live subject.

### Author-bound Copilot client

- **Decision:** The grant request, fail-closed rule, and separate clients are §2.3. Model creates the client only after Identity returns that author's grant, and only for a model call. This version makes no model call. The Edge proof is withdrawn.
- **Decision:** SDK option names, `useLoggedInUser: false`, no product fake-client switch, the 401 stop, and client-only `gitHubToken` stay in [v1.9](../versions/design-v1.9.md) and were approved in [v1.9 decisions](../versions/decisions.md#v19). A missing grant must not construct a client. Do not copy tokens between machines.

### Confined file tool

- **Decision:** The confined file tool stays `defineTool('write_workspace_file')`, approved in [v1.9 decisions](../versions/decisions.md#v19). This version does not write a tool file and does not call the tool. The tool does not receive the grant.
- **Decision:** That prompt already wrote `c2-v19-tool.txt` with body `archon-lite c2 v1.9 tool` plus a newline. Do not repeat it to collect `onPermissionRequest`. Offline tests still prove a separate Bob client and a missing-grant zero-call stop.

### Headless Edge proof

- **Decision:** Withdrawn and queued for morning, for the reason in §1. [The v1.4 page](../versions/plan-v1.4.md#progress-log) demonstrated a sign-in page against a test double, not an Alice session in a fresh profile. This is not the live proof. The `runs` byte comparison stays queued with it.

### Authenticated repository read

- **Decision:** Identity used Alice's already stored grant (`dunalduck0`, `51274745`) and the existing API client. No new token channel. Sessions does not hold the token. Read `dunalduck0/archon-lite-arena` only. [The v1.5 public read](../versions/plan-v1.5.md#progress-log) demonstrated the account ID, not this read. [The version report](../versions/report.md) and [the v1.11 log](../versions/plan-v1.11.md#progress-log) demonstrated this read. Do not repeat it.
- **Decision:** That sequence already ran once. Do not download the zipball again. Recorded branch `main`, full SHA `95c1b492b4fe038317ae32aaa50712eefe0011e2`, and `README.md` accepted by entry name. A lost response, mismatch, or 401 is not retried. A 401 stops that author. No device code.
- **Decision:** Alice targeting Bob makes zero calls. Bob is not read live. No git clone, no askpass retry, no push from that read, no pull request, no merge, no second read, and no device code. This is not a git checkout. The stopped clones remain not proof.
- **Decision:** Do not unpack the archive over an existing directory. Remove the archive after the check. Do not log a redirect URL. The record contains no secret, credential, or token.
- **Decision:** Live use stays on the Ubuntu host in [Environments](../../AGENTS.md#environments) that already holds the grant. Do not copy the grant to Windows.
- **Decision:** Those calls were `GET /repos/dunalduck0/archon-lite-arena`, then `GET /repos/dunalduck0/archon-lite-arena/commits/{default_branch}`, then one `GET /repos/dunalduck0/archon-lite-arena/zipball/{default_branch}`. Do not run them again. The commits response supplied the full SHA. An entry name `README.md` or ending in `/README.md` was enough. Do not unpack.

### Stored repository tool

- **Decision:** Done. [The version report](../versions/report.md) demonstrated one Alice call to `read_stored_repository`: branch `main`, SHA `95c1b492b4fe038317ae32aaa50712eefe0011e2`, README `README.md`, zero GitHub calls. Do not repeat that prompt. The tool reads only that stored row, not a constant, and does not receive the grant. A missing row stops with zero GitHub calls. Do not write that row again.

### Author-bound git checkout

- **Decision:** The checkout uses only that author's scratch repository. Alice's is `dunalduck0/archon-lite-arena`. Bob's is `dunalduck2/archon-lite-arena-bob`. Alice targeting Bob makes zero git calls and zero GitHub calls. A login, id, or repository mismatch does the same. Do not hard-code `main`. Do not use `meiyang_microsoft/archon-lite-arena-bob`.
- **Decision:** [The live attempt](../exec-plans/active/plan.md#progress-log) demonstrated both stops. The bare URL `https://github.com/dunalduck0/archon-lite-arena.git` exited 0 with no username or password prompt. The revised askpass clone also stopped: the password prompt did not happen. No branch, SHA, or commits read was recorded. Both are preserved as author `51274745` stopped. Neither is proof. Do not retry either. No askpass retry. The completed read is not a git checkout. Bob is not cloned. Offline tests prove Bob's separate binding and Alice's zero-call denial.
- **Decision:** Retained checkout rule, not this run. Full askpass channel, clone URL, removal, and the no-token rule stay in [v1.10](../versions/design-v1.10.md). Do not retry either stopped clone. A prompt-free clone is not proof.

### Author-bound branch push

- **Decision:** Done. [The v1.13 log](../versions/plan-v1.13.md#progress-log) demonstrated that push and public read at `a51560c77551d02f0d93816a937599da1b2da8c9`: message `c2 v1.13 probe`, file `c2-v113-probe.txt`. Do not push `c2/v113-probe` or replay `51274745 bare stopped` or `51274745 revised stopped`.

### Author-bound parented push

- **Decision:** v1.14 create `c2/v113-probe` at `a51560c77551d02f0d93816a937599da1b2da8c9` returned HTTP 422, not retried. A public list of that head found no pull request. Do not open that pull request, rewrite that commit, or force-update that branch. Cause, user-decided: no shared parent with the default branch. New branch only. Fetch `dunalduck0/archon-lite-arena`'s current default-branch tip by public unauthenticated git, no grant or askpass. If credentials are required, stop.
- **Decision:** One commit parented on that tip: `c2-v115-probe.txt`, body `archon-lite c2 v1.15 probe` plus a newline, secret-free. Do not amend, rebase, or rewrite `a51560c77551d02f0d93816a937599da1b2da8c9` or Alice `fd15aeb796cd86d3d15f318c400e66f5e8c3f569`. One askpass push of `c2/v115-probe` there only. Same askpass, denial, and no-write rules as [v1.13](../versions/design-v1.13.md#author-bound-branch-push).

### Live text redaction

Keep [v1.3](../versions/design-v1.3.md#live-text-redaction). The checkout, read, push, and fetch records contain no secret, credential, or token.

### Submission and recovery

Keep [v1.2](../versions/design-v1.2.md#submission-and-recovery): one request ID, author-only Stop and Resume, and repair history that survives restart. Full wording remains there.

- **Proposal:** Before sending, retain an opaque unresolved ID scoped to the author and origin across tabs and browser restarts, not prompt text or credentials. The current in-memory ID disappears on close. Check status through Sessions without submitting. While uncertain, show “Acceptance pending” and prevent a replacement Send. If absent, offer explicit same-ID retry with the original input; never auto-post on reconnect.

### Browser interface

Apply [UI §§3–5](../target/ui-v1.0.md#3-layout-and-navigation) within §1:

- **Decision:** One **Sign in with GitHub** button. Device-code display and polling stay in the [UI target](../target/ui-v1.0.md#3-layout-and-navigation). Unauthenticated visitors cannot read sessions. An unadmitted account sees only a denial. This version adds no browser control and no composer submission.
- Home, filters, sidebar, links, theme, and status colours stay as retained in the UI target and v1.1.

## 4. System invariants

Retain [INV-1–INV-8](../target/design-v1.0.md#4-system-invariants). Filters change visibility, never authority.

**INV-3 / INV-7 (this version):** Separate grants and, on a model call, separate clients with `useLoggedInUser: false`. Alice cannot use Bob's client or repository. A missing binding or grant, or a repository mismatch, makes zero SDK, git, and GitHub calls. Admission never exceeds ten verified IDs, including a racing last place. One parented push. Do not repeat §1.

**INV-8:** No unredacted protected value in conversation content, logs, browser history, results, retry state, git, evidence, tool files, remote URLs, git config, credential stores, archive names, or SDK input, including errors. The stored grant remains in Identity-owned PostgreSQL and is not copied between machines. §3 does not run the checkout. A bare-URL or prompt-free clone, or a prompt-free push, is not success. No `ask_user`, token copy, device code, pull request, review, comment, merge, minted browser session, or second token channel. Leave targets and archives unchanged. Withhold unsafe content without override.

## 5. Non-functional requirements

Retain [security, isolation, capacity and recovery](../target/design-v1.0.md#5-non-functional-requirements), including fail-closed redaction and measured concurrency. A missing, rejected, or 401 grant stops that operation only, does not fall back to host login, and leaves browser controls available. No shared token. A running check does not spend a repair attempt. A fourth needed fix blocks and does not push. This version does not clone, copy the grant, repeat the read, persist askpass, or leave a zipball.

## 6. User scenarios

Retain [design §6](../target/design-v1.0.md#6-user-scenarios) and [UI §9](../target/ui-v1.0.md#9-user-scenarios). After sending a message, return home, filter by Me and reopen the bookmarked list on a narrow screen. The saved session opens in another tab with its committed history.

**Decision:** An unauthenticated visitor cannot read sessions. Sign-in, denial, grant, sign-out, revoke, and HTTP 401 follow §3. Do not issue a device code while the user is absent.

**Decision:** Completed writes in §1 are not repeated. Alice makes no Bob call.

**Decision:** The live proof is the §3 parented push.

Required earlier proof remains the offline protocol tests and the v1.4 Edge sign-in page against the test double. Do not issue another code. [M-15](../versions/plan-v1.3.md#progress-log), [the version report](../versions/report.md), and [the v1.9 log](../versions/plan-v1.9.md#milestones) demonstrated their recorded scopes, not this parented push.

Lose the response after acceptance, close Edge, and return to the original run. Across restarts, distinguish a queued follower from an interrupted head. Stop, drain, and explicit Resume follow §3. Recall an earlier success without repeating it.

**Proposal:** Match browser submissions to committed records and actual SDK sends per attempt. One final row cannot exclude replay. Report missing proof as a blocker. Do not claim provider-side exactly-once execution.

**Decision:** Redaction proof stays the v1.3 canaries: a configured `C2_LITERALS` literal, a distinct unconfigured labeled value, an excerpt cutoff, withholding of malformed text, and absence from the actual SDK request and genuine SDK return. No secrets.

## 7. Design decisions

Retain [decisions, proposals and Archon comparison](../target/design-v1.0.md#7-design-decisions). [v1.5](../versions/plan-v1.5.md#progress-log) demonstrated the account IDs by a public read. [The v1.9 log](../versions/plan-v1.9.md#milestones) demonstrated the earlier file write and the missing callback. [The live attempt](../exec-plans/active/plan.md#progress-log) demonstrated both checkout stops. The repository read and the v1.12 prompt are demonstrated. The v1.13 push is demonstrated. This push is not. The Edge proof is withdrawn, not demonstrated.

Retained user decisions stay in §3 and the linked earlier versions. Device-flow behavior is still assumed. SDK option names were verified in the installed 1.0.34 types. User-code visibility remains a proposal. The `runs` comparison is queued with the Edge proof. The Ubuntu host and the read calls stay decisions. The Model handoff, client-only `gitHubToken`, and the tool were approved in [v1.9 decisions](../versions/decisions.md#v19). Sessions owning the repair count was approved in [v1.8 decisions](../versions/decisions.md#v18).

**Proposal:** An in-memory SDK output canary at `sendAndWait` remains a proposal and is not added. A missing match would be missing evidence, not success.

## 8. Deferred decisions

Keep [member removal and repository disclosure](../target/design-v1.0.md#8-deferred-decisions) open. The headless Edge proof, including its `runs` comparison, is queued for morning and is out of this version. Merging #19, a second live repair, GitHub tools, any tool besides `write_workspace_file` and `read_stored_repository`, a product fake-client switch, the v1.13 push, the rejected pull request, a merge, a clone retry, and retrying either stopped checkout are out of this version.
