# Archon-Lite design

**v1.18 · Permission callback · retains [v1.17](../versions/design-v1.17.md), [v1.16](../versions/design-v1.16.md), [v1.15](../versions/design-v1.15.md), [v1.14](../versions/design-v1.14.md), [v1.13](../versions/design-v1.13.md), [v1.12](../versions/design-v1.12.md), [v1.11](../versions/design-v1.11.md), [v1.10](../versions/design-v1.10.md), [v1.9](../versions/design-v1.9.md), [v1.8](../versions/design-v1.8.md), [v1.7](../versions/design-v1.7.md), [v1.6](../versions/design-v1.6.md), [v1.5](../versions/design-v1.5.md), [v1.4](../versions/design-v1.4.md), [v1.3](../versions/design-v1.3.md), [v1.2](../versions/design-v1.2.md) and [v1.1](../versions/design-v1.1.md)**

## 1. Purpose and scope

Send text, close Edge and return after a restart to see what finished, what is pending and what needs action without silently repeating work. The immutable [design](../target/design-v1.0.md) and [UI](../target/ui-v1.0.md) remain incorporated in full, including proposal status. Preserve v1.1–v1.17 behavior and tests. Earlier simulations remain regression evidence only. No conformance claim.

**Decision:** v1.5–v1.8 stay as recorded in §3. Do not repeat those writes or merge #19. Hosts and ports stay in [Environments](../../AGENTS.md#environments).

**Decision:** v1.9's prompt and v1.12's prompt are done. Do not repeat either. The callback miss is §3.

**Decision:** v1.10's checkout is stopped. Do not retry either clone.

**Decision:** The Edge proof stays queued for morning. v1.11's read, v1.13's push, v1.15's parented push, and v1.16's pull request are done. v1.17's observation is done and published as `8a4da1b`. #25 stays open. Do not repeat that observation. v1.18 is one permission prompt, §3.

## 2. Architecture

### 2.1 Component diagram

Retain the [five-module diagram](../target/design-v1.0.md#21-component-diagram) and single application server. No new component. Identity → GitHub remains device-flow sign-in and the author-bound API client. This version does not clone, fetch, commit, push, update-branch, review, or merge. It makes one model call and no GitHub write. Identity does not open a pull request.

### 2.2 Component responsibilities

Keep the [component table](../target/design-v1.0.md#22-component-responsibilities). Web never sees the access token. Identity owns admission, device flow, the one grant per admitted user, and the author-bound GitHub client. The one-shot askpass clone remains Identity's and is not run. Sessions may ask Identity for those operations and fails closed when that author's grant is missing. This version asks Model for one Alice prompt. The confined tool writes one file only after the permission callback approves once. No new browser control and no new token channel.

### 2.3 Component interactions

Keep [all contracts](../target/design-v1.0.md#23-component-interactions). Web never queries PostgreSQL directly. Identity persists grants in its own PostgreSQL tables and is the only module that presents a grant to the GitHub API or to git. Model may pass that same grant to the SDK as `gitHubToken` on a model call only. The browser receives only the existing opaque session token. Pass credentials explicitly. Never set `useLoggedInUser: true`, use host login, or `COPILOT_GH_ACCOUNT_*`.

**Decision:** Sessions asks Identity for the original author's stored grant and fails closed when it is missing or revoked. Checkout, read, push, parented-push, pull-request, failed-check, and permission rules are §3.

**Decision:** Model creates that author's `CopilotClient` only for a model call. This version creates Alice's client for that one call. A missing author binding makes zero client calls and zero GitHub calls. Do not prompt Bob.

**Decision:** Sessions records the repair count; Identity performs the GitHub repair. A running check or an out-of-scope comment does not spend an attempt. Approved in [v1.8 decisions](../versions/decisions.md#v18). v1.10 does not spend one.

**Decision:** On a model call, Sessions holds the grant only in memory long enough to pass it to Model. Model does not read Identity's tables. Approved in [v1.9 decisions](../versions/decisions.md#v19). This version uses that handoff once.

**Decision:** On the checkout, read, push, and open paths, Identity looks up the grant itself and is the only module that sees the token. Sessions does not receive or hold it. No new token channel.

## 3. Functional design

Retain [shared sessions and memory, run lifecycle and recovery, and PR lifecycle](../target/design-v1.0.md#3-functional-design). Keep the rules below.

### GitHub device flow

- **Decision:** The OAuth app client ID is `Ov23lir7EqEd0valI9UY`. It is public. Device flow is enabled. There is no client secret and no refresh flow. Scope is `read:user repo`.
- **Decision:** Product code calls `POST https://github.com/login/device/code`, then polls `https://github.com/login/oauth/access_token`. Accept JSON and form responses. Keep polling on `authorization_pending`. On `slow_down`, wait longer and keep polling. Stop that attempt on `expired_token`, `access_denied`, or an HTTP error, without leaking tokens. The page polls Lite, not GitHub's token endpoint.
- **Decision:** Offline tests may inject a base URL and speak that protocol to a test double. The double is not a product option. Do not start a device flow until the coordinator says the user is present. The user is absent, so a GitHub HTTP 401 is recorded and that author stops. Do not mint a browser session to avoid that stop.
- **Decision:** Store one grant per admitted user in Identity-owned PostgreSQL. Sign-out does not delete the grant. Revoke persists the denial before any client is retired. Reuse the stored grant. A completed sign-in replaces the previous grant. A local clock does not spend another code. A new device code follows the 401 rule above. GitHub keeps at most ten tokens per user, app, and scope.
- **Decision:** Sign-in, Copilot access, and repository write permission stay distinct checks on that same grant. Missing, revoked, or rejected authorization fails that operation only. No fallback. Do not refresh.
- **Decision:** Identity records the numeric GitHub account ID from the authenticated user response. Do not invent IDs. Alice is `dunalduck0`, id `51274745`, scratch `dunalduck0/archon-lite-arena`. Bob is `dunalduck2`, id `371530974`, scratch `dunalduck2/archon-lite-arena-bob`. Those IDs were demonstrated by the public read in [v1.5](../versions/plan-v1.5.md#progress-log), not re-measured here. Alice may approve expansion to ten verified IDs; a racing last place still admits at most ten. An unadmitted account sees a denial and gets no session and no grant. Check admission at sign-in and on protected requests, including live updates.
- **Decision:** Each run binds to its author. Bob's Copilot is Free tier; keep his live prompts few.
- **Proposal:** Show the issued user code only to the browser that started that flow, and discard the pending device record on expiry or completion. Reason: another tab must not reuse a code it did not request.

### Author-bound GitHub history

- **Decision:** A GitHub client uses only that author's stored grant and scratch repository above. Alice cannot write Bob's repository. Do not use `meiyang_microsoft/archon-lite-arena-bob`. A mismatch, a missing grant, or a revoked grant denies the operation before any GitHub request. Product calls `https://api.github.com` only on an existing path. Tests may inject a base URL and a loopback double. That double is not a product fake-GitHub option. HTTP 403 or 404 is not a fresh sign-in. A local clock does not deny a stored grant.
- **Decision:** v1.5 committed `c2/v15-probe.txt` on `c2/v15-probe` for both authors and proved Alice's denial. v1.6 opened one pull request per author. v1.7 merged #8 and #2. Do not rewrite those commits or heads, reopen those pull requests, or merge them again. Stop rules stay in [v1.5](../versions/design-v1.5.md), [v1.6](../versions/design-v1.6.md) and [v1.7](../versions/design-v1.7.md). A rename comment cannot change the task.
- **Decision:** The shared repair budget remains [at most three attempts](../versions/design-v1.8.md#failed-check-repair), with no reset on poll, wait, restart, or push, and no push on a fourth needed fix. Do not repair #8 or #2. [The version report](../versions/report.md) demonstrated the one repair of [dunalduck0/archon-lite-arena#19](https://github.com/dunalduck0/archon-lite-arena/pull/19). Do not spend another repair. Bob was not the live subject.

### Author-bound Copilot client

- **Decision:** The grant request, fail-closed rule, and separate clients are §2.3.
- **Decision:** SDK option names, `useLoggedInUser: false`, no product fake-client switch, the 401 stop, and client-only `gitHubToken` stay in [v1.9](../versions/design-v1.9.md) and were approved in [v1.9 decisions](../versions/decisions.md#v19). A missing grant must not construct a client.

### Confined file tool

- **Decision:** The confined file tool stays `defineTool('write_workspace_file')`, approved in [v1.9 decisions](../versions/decisions.md#v19). It does not receive the grant. The v1.9 file stays as recorded. This version's file is below.
- **Decision:** That prompt already wrote `c2-v19-tool.txt` with body `archon-lite c2 v1.9 tool` plus a newline. Do not repeat it. Offline tests still prove a separate Bob client and a missing-grant zero-call stop.

### Permission callback

- **Decision:** [The v1.9 log](../versions/plan-v1.9.md#progress-log) and [the version report](../versions/report.md) demonstrated one `write_workspace_file` call with permission none. `onPermissionRequest` did not run. Do not repeat that prompt or rewrite `c2-v19-tool.txt`.
- **Decision:** Installed `@github/copilot-sdk` 1.0.34 `dist/types.d.ts` says `onPermissionRequest` handles server permission requests; when omitted they stay pending. Verified by inspection, not a live callback. `onPreToolUse` may return `allow` before the tool runs. That pre-allow can satisfy the tool before the callback. That cause is assumed until this prompt records it.
- **Decision:** This version removes that pre-allow for one new Alice prompt only, so the server must ask. Other sessions keep their current hook. The stored-repository path is not run. `onPermissionRequest` stays registered. It returns `{ kind: "approve-once" }` only for the one fresh `custom-tool` request of `write_workspace_file`, and denies every other request with `{ kind: "denied-interactively-by-user" }`. Do not set `skipPermission: true`.
- **Decision:** For that one prompt only, `onPreToolUse` returns `{ permissionDecision: "ask" }` for `write_workspace_file` and `{ permissionDecision: "deny" }` for every other tool. `allow` is the removed pre-allow. The installed 1.0.34 type permits `"allow" | "deny" | "ask"`, verified by inspection of `dist/types.d.ts`.
- **Decision:** Prompt once. Author `51274745` only. `useLoggedInUser: false`. Stored grant only. No token copy. No Bob prompt. Live use stays on the Ubuntu host in [Environments](../../AGENTS.md#environments). New file `c2-v118-permission.txt`, body `archon-lite c2 v1.18 permission` plus LF, inside a new `c2-v118-` directory. If the callback does not fire, or the file does not match, stop and do not send a second prompt. A 401 stops Alice. Do not start a device flow. No GitHub write. No `ask_user`.

### Headless Edge proof

- **Decision:** Withdrawn and queued for morning. A fresh profile has no Alice session; the product issues one only after device authorization. [The v1.4 page](../versions/plan-v1.4.md#progress-log) demonstrated a sign-in page against a test double, not that session. The `runs` comparison stays queued with it.

### Authenticated repository read

- **Decision:** Done. [The version report](../versions/report.md) and [the v1.11 log](../versions/plan-v1.11.md#progress-log) demonstrated one read of `dunalduck0/archon-lite-arena` with Alice's stored grant (`dunalduck0`, `51274745`): branch `main`, SHA `95c1b492b4fe038317ae32aaa50712eefe0011e2`, `README.md` by entry name. Do not run that sequence again. The calls, unpack ban, and no-retry rule stay in [v1.11](../versions/design-v1.11.md). This is not a git checkout. Live use stays on the Ubuntu host in [Environments](../../AGENTS.md#environments). [The v1.5 public read](../versions/plan-v1.5.md#progress-log) demonstrated the account ID, not this read.

### Stored repository tool

- **Decision:** Done. [The version report](../versions/report.md) demonstrated one Alice call to `read_stored_repository`: branch `main`, SHA `95c1b492b4fe038317ae32aaa50712eefe0011e2`, README `README.md`, zero GitHub calls. Do not repeat that prompt. The tool reads only that stored row, not a constant, and does not receive the grant. A missing row stops with zero GitHub calls. Do not write that row again.

### Author-bound git checkout

- **Decision:** The checkout uses only that author's scratch repository from the device-flow record. Alice targeting Bob makes zero git calls and zero GitHub calls. A login, id, or repository mismatch does the same. Do not hard-code `main`.
- **Decision:** [The live attempt](../exec-plans/active/plan.md#progress-log) demonstrated both stops. The bare URL `https://github.com/dunalduck0/archon-lite-arena.git` exited 0 with no username or password prompt. The revised askpass clone also stopped: the password prompt did not happen. No branch, SHA, or commits read was recorded. Both remain author `51274745` stopped. Do not retry either.
- **Decision:** Retained checkout rule, not this run. Full askpass channel, clone URL, removal, and the no-token rule stay in [v1.10](../versions/design-v1.10.md). A prompt-free clone is not proof.

### Author-bound branch push

- **Decision:** Done. [The v1.13 log](../versions/plan-v1.13.md#progress-log) demonstrated that push and public read at `a51560c77551d02f0d93816a937599da1b2da8c9`: message `c2 v1.13 probe`, file `c2-v113-probe.txt`. Do not push `c2/v113-probe` or replay `51274745 bare stopped` or `51274745 revised stopped`.

### Author-bound parented push

- **Decision:** Done. [The version report](../versions/report.md) demonstrated one askpass push: `c2/v115-probe` at `cc04307d00ff51b0973c8a08786ac66c7e94b86e`, sole parent `8b25cfc8ec8ac616a28bc7d6246f6d262104a128`, message `c2 v1.15 probe`, file `c2-v115-probe.txt` body `archon-lite c2 v1.15 probe` plus LF. Do not rewrite that head, `a51560c77551d02f0d93816a937599da1b2da8c9`, `fd15aeb796cd86d3d15f318c400e66f5e8c3f569`, or `c2/v113-probe`. A public list found no pull request. Do not force-update that branch.

### Author-bound parented pull request

- **Decision:** Done. [The version report](../versions/report.md) and [the v1.16 log](../versions/plan-v1.16.md#progress-log) demonstrated [dunalduck0/archon-lite-arena#25](https://github.com/dunalduck0/archon-lite-arena/pull/25): open, from `c2/v115-probe` at `cc04307d00ff51b0973c8a08786ac66c7e94b86e` to `main`, title `c2 v1.16 probe`, body `archon-lite c2 v1.16 probe`. Do not open another. HTTP 422 is a rejection, not sign-in, and is not retried. A lost create stays stopped under [v1.6](../versions/design-v1.6.md#author-bound-probe-pull-request).

### Failed required check

- **Decision:** Public evidence, already observed, and not a product pass: the required `test` check on `cc04307d00ff51b0973c8a08786ac66c7e94b86e` completed failure. `npm test` failed because `c5-live-15fba013.test.cjs`, already on the default branch, asserts the checkout branch matches `/^c5\//`. The checkout was `c2/v115-probe`. That head is one commit ahead of `main` and zero behind, so update-branch is not the remedy. That observation is done. Do not call it again. #25 stays open.
- **Decision:** Do not request the operator review. Do not merge #25 or #19. Do not push, update the branch, edit `c5-live-15fba013.test.cjs`, change repository settings, rules, or workflows, or open another pull request. A running check would still be waiting; this one is not running. No new commit or force-push.

### Live text redaction

Keep [v1.3](../versions/design-v1.3.md#live-text-redaction). The checkout, read, push, parented-push, pull-request, check, and permission-file records contain no secret, credential, or token.

### Submission and recovery

Keep [v1.2](../versions/design-v1.2.md#submission-and-recovery): one request ID, author-only Stop and Resume, and repair history that survives restart. Full wording remains there.

- **Proposal:** Before sending, retain an opaque unresolved ID scoped to the author and origin across tabs and browser restarts, not prompt text or credentials. The current in-memory ID disappears on close. Check status through Sessions without submitting. While uncertain, show “Acceptance pending” and prevent a replacement Send. If absent, offer explicit same-ID retry with the original input; never auto-post on reconnect.

### Browser interface

Apply [UI §§3–5](../target/ui-v1.0.md#3-layout-and-navigation) within §1:

- **Decision:** One **Sign in with GitHub** button. Device-code display and polling stay in the [UI target](../target/ui-v1.0.md#3-layout-and-navigation). Unauthenticated visitors cannot read sessions. An unadmitted account sees only a denial.
- Home, filters, sidebar, links, theme, and status colours stay as retained in the UI target and v1.1.

## 4. System invariants

Retain [INV-1–INV-8](../target/design-v1.0.md#4-system-invariants). Filters change visibility, never authority.

**INV-3 / INV-7 (this version):** Separate grants and, on a model call, separate clients with `useLoggedInUser: false`. Alice cannot use Bob's client or repository. A missing binding or grant, or a repository mismatch, makes zero SDK, git, and GitHub calls. Admission never exceeds ten verified IDs. No review or merge of #25. This prompt does not pre-allow `write_workspace_file`.

**INV-8:** No unredacted protected value in conversation content, logs, browser history, results, retry state, git, evidence, tool files, remote URLs, git config, credential stores, archive names, or SDK input, including errors. The stored grant remains in Identity-owned PostgreSQL and is not copied between machines. A bare-URL or prompt-free clone, or a prompt-free push, is not success. A missing callback or file mismatch is a stop, not a second prompt. No `ask_user`, token copy, device code, second pull request, review, comment, merge, update-branch, minted browser session, or second token channel. Leave targets and archives unchanged. Withhold unsafe content without override.

## 5. Non-functional requirements

Retain [security, isolation, capacity and recovery](../target/design-v1.0.md#5-non-functional-requirements), including fail-closed redaction and measured concurrency. A missing, rejected, or 401 grant stops that operation only, does not fall back to host login, and leaves browser controls available. No shared token. A running check does not spend a repair attempt. A fourth needed fix blocks and does not push.

## 6. User scenarios

Retain [design §6](../target/design-v1.0.md#6-user-scenarios) and [UI §9](../target/ui-v1.0.md#9-user-scenarios). After sending a message, return home, filter by Me and reopen the bookmarked list on a narrow screen. The saved session opens in another tab with its committed history.

**Decision:** An unauthenticated visitor cannot read sessions. Sign-in, denial, grant, sign-out, revoke, and HTTP 401 follow §3. Do not issue a device code while the user is absent.

**Decision:** Completed writes in §1 are not repeated. Alice makes no Bob call. This version's live result is one permission prompt, §3, not a product pass. A missing callback or file mismatch stops without a second prompt.

Lose the response after acceptance, close Edge, and return to the original run. Across restarts, distinguish a queued follower from an interrupted head. Stop, drain, and explicit Resume follow §3. Recall an earlier success without repeating it.

**Proposal:** Match browser submissions to committed records and actual SDK sends per attempt. One final row cannot exclude replay. Report missing proof as a blocker. Do not claim provider-side exactly-once execution.

**Decision:** Redaction proof stays the v1.3 canaries: a configured `C2_LITERALS` literal, a distinct unconfigured labeled value, an excerpt cutoff, withholding of malformed text, and absence from the actual SDK request and genuine SDK return. No secrets.

## 7. Design decisions

Retain [decisions, proposals and Archon comparison](../target/design-v1.0.md#7-design-decisions). Evidence for each completed or stopped action is linked from §3. [The v1.9 log](../versions/plan-v1.9.md#milestones) demonstrated the file write and permission none. v1.17's publication as `8a4da1b` is the user's record; [v1.17 decisions](../versions/decisions.md#v117) approved the stop, not that id, and this session did not re-check the commit.

Retained user decisions stay in §3 and the linked earlier versions. Device-flow behavior is still assumed. SDK option names and the `onPermissionRequest` comment were verified by inspection of the installed 1.0.34 types, not by a live callback. User-code visibility remains a proposal. The `runs` comparison is queued with the Edge proof. The Ubuntu host and the read calls stay decisions. The Model handoff, client-only `gitHubToken`, and the tool were approved in [v1.9 decisions](../versions/decisions.md#v19). Sessions owning the repair count was approved in [v1.8 decisions](../versions/decisions.md#v18). The `ask` and `deny` pre-tool results are decisions.

**Proposal:** An in-memory SDK output canary at `sendAndWait` remains a proposal and is not added. A missing match would be missing evidence, not success.

## 8. Deferred decisions

Keep [member removal and repository disclosure](../target/design-v1.0.md#8-deferred-decisions) open. The headless Edge proof, including its `runs` comparison, is queued for morning and is out of this version. Repeating any completed or stopped action in §1 or §3 is out, including a second permission prompt, a Bob prompt, the v1.9 and v1.12 prompts, the v1.17 observation, a review, an update-branch, a merge of #19 or #25, editing `c5-live-15fba013.test.cjs`, a GitHub write, and a device flow. Also out: a second live repair, GitHub tools, any tool besides `write_workspace_file` and `read_stored_repository`, and a product fake-client switch.
