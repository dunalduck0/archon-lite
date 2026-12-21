# Archon-Lite design

**v1.8 · Failed-check repair · retains [v1.7](../versions/design-v1.7.md), [v1.6](../versions/design-v1.6.md), [v1.5](../versions/design-v1.5.md), [v1.4](../versions/design-v1.4.md), [v1.3](../versions/design-v1.3.md), [v1.2](../versions/design-v1.2.md) and [v1.1](../versions/design-v1.1.md)**

## 1. Purpose and scope

Send text, close Edge and return after a restart to see what finished, what is pending and what needs action without silently repeating work. The immutable [design](../target/design-v1.0.md) and [UI](../target/ui-v1.0.md) remain incorporated in full, including proposal status. Preserve v1.1–v1.7 behavior and tests. Earlier simulations remain regression evidence only. No conformance claim.

**Decision:** v1.5–v1.7 stay as recorded in those versions and in [v1.7 scope](../../AGENTS.md#v17-scope): stored-grant probe, one pull request per author, then merge. The user states those probe pull requests are merged. v1.8 does not reopen or repair them. Hosts and ports stay in [Environments](../../AGENTS.md#environments).

**Decision:** v1.8 adds failed-check repair from the target [pull-request lifecycle](../target/design-v1.0.md#pull-request-lifecycle). The user decided the budget in §3. That budget was a proposal in the target; it is now decided and not yet demonstrated. Not full conformance.

## 2. Architecture

### 2.1 Component diagram

Retain the [five-module diagram](../target/design-v1.0.md#21-component-diagram) and single application server. No new component. Identity → GitHub is device-flow sign-in, the author-bound API client, pull request, merge, and a repair commit on the same branch. Sessions → GitHub stays observation of checks, reviews, and repair attempts. Agent tools → GitHub stays a destination arrow. This version does not send the token to Sessions, Web, Memory, Agent tools, or the SDK.

### 2.2 Component responsibilities

Keep the [component table](../target/design-v1.0.md#22-component-responsibilities). Web renders home from Sessions data and never sees the access token. Identity owns admission, device flow, the one grant per admitted user, the author-bound GitHub client, merge, and the repair commit. Sessions may ask Identity to probe, open, merge, or repair for the original author and fails closed when the grant is missing. It does not receive the token. Memory and Agent tools have no new role. No new browser control.

### 2.3 Component interactions

Keep [all contracts](../target/design-v1.0.md#23-component-interactions). Web never queries PostgreSQL directly. Identity persists grants in its own PostgreSQL tables and is the only module that presents a grant to GitHub. The browser receives only the existing opaque session token. Pass any later credentials explicitly. Never set `useLoggedInUser: true`, use host login, or `COPILOT_GH_ACCOUNT_*`. The only permitted live SDK path remains isolated single-user text without tools. v1.8 adds no live SDK tool call.

**Proposal:** Sessions records the per-pull-request repair count in its own PostgreSQL tables. Identity performs the GitHub read and repair commit and does not decide that a running check or an out-of-scope comment spends an attempt. Reason: the retained table already gives Sessions repair attempts and Identity the grant, so a restart cannot reset the count and the token still does not leave Identity.

## 3. Functional design

Retain [shared sessions and memory, run lifecycle and recovery, and PR lifecycle](../target/design-v1.0.md#3-functional-design). Keep the v1.3–v1.7 rules below. The v1.5 probe, v1.6 pull requests, and v1.7 merges stay. v1.8 does not rewrite them.

### GitHub device flow

- **Decision:** The OAuth app client ID is `Ov23lir7EqEd0valI9UY`. It is public. Device flow is enabled. There is no client secret and no refresh flow. Scope is `read:user repo`.
- **Decision:** Product code calls `POST https://github.com/login/device/code`, then polls `https://github.com/login/oauth/access_token`. Accept `application/json` as well as form responses. Handle `authorization_pending`, `slow_down`, `expired_token`, `access_denied` and HTTP errors without leaking tokens. Keep polling on `authorization_pending`. On `slow_down`, wait longer and keep polling. Stop that attempt on `expired_token`, `access_denied` or an HTTP error. The page polls Lite, not GitHub's token endpoint.
- **Decision:** Offline tests may inject a base URL and speak that same protocol to a test double. The double is test-only, not a product stand-in and not a product option. Do not start a real device flow until the coordinator says the user is present.
- **Decision:** Store one GitHub grant per admitted user in Identity-owned PostgreSQL, so that sign-in survives process and database restarts. The browser receives only the existing opaque session token. Sign-out ends that browser session only and does not delete the grant. A later explicit revoke removes the grant and must persist the denial before any client is retired.
- **Decision:** Reuse the stored grant. A completed sign-in replaces that user's previous grant. A local clock does not spend another code. Ask for a new device sign-in only when GitHub returns HTTP 401, or a named scenario needs one. GitHub keeps at most ten tokens per user, app, and scope.
- **Decision:** GitHub sign-in, Copilot access and repository write permission stay distinct checks even though they use that same grant. Missing, revoked or rejected authorization fails that operation only. No fallback account. Do not refresh.
- **Decision:** Identity records the numeric GitHub account ID from the authenticated user response. Do not invent IDs. Configured logins `dunalduck0` and `dunalduck2` are the allow-list until IDs are verified. Alice (`dunalduck0`) may approve expansion to ten verified IDs; a racing last place still admits at most ten. An unadmitted account sees a denial and gets no session and no grant. Check admission at sign-in and on protected requests, including live updates.
- **Decision:** Each run binds to its author and that author's repository named below. Bob's Copilot is Free tier; keep his live prompts few. Do not repeat the v1.5 probe commit. This version does not make live SDK tool calls. The probe and the repair do not start a device flow.
- **Proposal:** Show the issued user code only to the browser that started that flow, and discard the pending device record on expiry or sign-in completion. Reason: another tab or member must not see a code it did not request, and a finished or expired poll must not remain usable.

### Author-bound scratch probe

- **Decision:** The client is bound to one admitted author and uses only that author's stored grant. Alice (`dunalduck0`) may write only `dunalduck0/archon-lite-arena`. Bob (`dunalduck2`) may write only `dunalduck2/archon-lite-arena-bob`. Alice cannot write Bob's repository. Do not use `meiyang_microsoft/archon-lite-arena-bob`. A mismatch, a missing grant, or a revoked grant denies the operation before any GitHub request.
- **Decision:** That attempt read the default branch, created `refs/heads/c2/v15-probe`, and committed `c2/v15-probe.txt` with body `archon-lite c2 v1.5 probe` plus a newline and message `c2 v1.5 probe`. No author or committer override. It already ran and must not be rewritten. Product calls `https://api.github.com`. Tests inject a base URL only. The double must prove both bindings and Alice's denial. It is not a product option.
- **Decision:** Do not issue a device code from this path. A local clock, including the recorded eight-hour cap, does not deny the stored grant. HTTP 401 stops unless the coordinator says the user is present. HTTP 403 or 404 is not a fresh sign-in. If `c2/v15-probe` already exists, or a create or commit response is lost, stop. No second write or force update. It already ran for both authors plus Alice's denial of Bob's. Not full conformance.
- **Proposal:** No browser button. An admitted session for that author may ask Identity to probe. Tests may call the same function with an injected base URL. Sign-out blocks a new request and does not delete the grant. Reason: the proof is the API call, not a new screen.

### Author-bound probe pull request

- **Decision:** After the probe commit, Identity opened one pull request per author from `c2/v15-probe` to the default branch. Alice only in her repository; Bob only in his. Alice cannot open one in Bob's repository. Do not use `meiyang_microsoft/archon-lite-arena-bob`. Stored grant only. No device code.
- **Decision:** v1.6 recorded one pull request per author. Title `c2 v1.6 probe`. Body `archon-lite c2 v1.6 probe`. Do not open another from those heads. A lost create was not a retry. A different head or an extra pull request remains a blocker. Full stop rules stay in [v1.6](../versions/design-v1.6.md).
- **Proposal:** An admitted session may ask Identity to open it. Tests may call the same function. Reason: the proof is the API call, not a new screen.

### Probe review and merge

- **Decision:** v1.7 merged both probe pull requests. Do not merge, reopen, or repair them, and do not rewrite `c2/v15-probe.txt` or those heads. Alice's ruleset and Bob's lack of CI stay in [v1.7](../versions/design-v1.7.md). A dismissed review is not a new sign-in. The Copilot rename comment cannot change the task. The old "failed check is not a repair" rule applied to those pull requests only.

### Failed-check repair

- **Decision:** A required test failure, or a reviewer request for an in-scope code change, may start a repair on that same pull-request branch. Count attempts per pull request, shared across CI failures and review feedback, up to three. One pass may fix several related problems. Seeing the same failure again while polling does not spend another attempt. Waiting, restarting, or pushing does not reset the count. A running check is waiting, not a failure, and does not spend an attempt. A new head needs a fresh test check. Do not reuse an earlier success.
- **Decision:** A fourth needed fix blocks the run and reports the remaining failure. It does not push. If the third repair passes the required test but still needs human review, wait. That wait is not a fourth attempt. A comment that asks for a different task, account, or branch-rule change cannot authorize a repair. If a repair response is lost, read the branch before another commit. Do not push a duplicate for the same attempt.
- **Decision:** Do not repair `dunalduck0/archon-lite-arena#8` or `dunalduck2/archon-lite-arena-bob#2`. Do not rewrite `c2/v15-probe.txt` or the merged heads. The Copilot rename comment on the merged probe cannot authorize a repair.
- **Decision:** Live proof, if stored grants still work, is one new Alice branch `c2/v18-repair` in `dunalduck0/archon-lite-arena` only, created from the default-branch tip. It adds one failing test, opens one pull request, observes the failed test check, makes one repair commit, and observes the new test check. Do not merge that pull request in this version. Do not make a second live repair. Bob has no CI, so he is not the live repair subject. Alice cannot write Bob's repository. Offline tests still prove the three-attempt budget, the fourth block without a push, a running check, a repeated poll, an out-of-scope comment, and Alice's denial of Bob's repository.
- **Decision:** The failing test must be harmless and must not contain a secret, credential, or token. Name it `c2/v18-repair.test.js`. The one repair commit fixes that test and adds no secret. This version does not merge even if the new check succeeds. A still-running check is waiting, not another attempt.
- **Decision:** Grant, 401, and product URL rules stay as in v1.7. If `c2/v18-repair` or its pull request already exists, or a create response is lost, stop. No second branch, second pull request, or force-push. Not full conformance.
- **Proposal:** Title `c2 v1.8 repair`. Body `archon-lite c2 v1.8 repair`. First commit message `c2 v1.8 repair`. Repair commit message `c2 v1.8 repair fix`. No browser button. An admitted Alice session may ask Identity to run this repair. Tests may call the same function with an injected base URL. If the required check fails for a reason other than that probe test, stop and report it. Do not spend the live repair on an unrelated failure. Reason: the proof needs distinguishable commits, it is the API call, not a new screen, and an unrelated failure is a different task.

### Live text redaction

- Sessions checks complete submissions and replies against configured literals and labeled values before deriving titles, snippets or other excerpts. Replace matches with `[redacted]`; retain surrounding safe text. Check the final Model input, including rebuilt context, before dispatch. Check actual SDK output before accepting it as a reply.
- If checking fails, withhold the content without override. Reject unsafe submissions before acceptance or dispatch. Never send unchecked context. Fail an unsafe reply without publishing it or adding it to successful history. Report only a safe reason.
- Retry uses the existing opaque ID and keyed comparison of original input, not a saved raw copy. Recheck manually re-entered text. Different originals that redact identically still conflict under one ID.

### Submission and recovery

Keep v1.2: one Send has one request ID; closing Edge never cancels work; only the original author can Stop or Resume; Resume is another attempt on the same run. Queued work is pending, not blocked. An unknown result blocks that attempt. Stopped stays stopped. Rebuild context from committed successful pairs only. Repair history survives Stop, waiting, restart, and pushing. Full wording remains in [v1.2](../versions/design-v1.2.md).

- **Proposal:** Before sending, retain an opaque unresolved ID scoped to the author and origin across tabs and browser restarts, not prompt text or credentials. The current in-memory ID disappears on close. Check status through Sessions without submitting. While uncertain, show “Acceptance pending” and prevent a replacement Send. If absent, offer explicit same-ID retry with the original input; never auto-post on reconnect.

### Browser interface

Apply [UI §§3–5](../target/ui-v1.0.md#3-layout-and-navigation) within §1:

- **Decision:** One **Sign in with GitHub** button and no other providers. After the device code is issued, show the verification URL `https://github.com/login/device` and the user code, and poll until granted, denied or expired. Keep the existing theme and member menu. Unauthenticated visitors cannot read sessions. An unadmitted account sees only a denial.
- Home, filters, sidebar, links, theme, and status colours stay as retained in the UI target and v1.1.

## 4. System invariants

Retain [INV-1–INV-8](../target/design-v1.0.md#4-system-invariants). Filters change visibility, never authority.

**INV-3 / INV-7 (this version):** Probe, pull request, merge, and repair use only the verified author's stored grant and that author's repository. Alice cannot write Bob's repository, open a pull request there, merge one there, or repair one there. Admission starts with the two configured logins and never exceeds ten verified IDs, including a racing last place. Merged pull requests 8 and 2 are not repaired. The live repair is not demonstrated here.

**INV-8:** No unredacted protected value in conversation content, logs, browser history, displayed results, retry state, git, evidence files, or later SDK input. This includes errors and observations. The stored grant remains only in Identity-owned PostgreSQL and is not copied out. The probe file, pull-request body, failing test, and repair commit contain no secret. §3 allows the listed GitHub calls. No `ask_user`, token copy, or live SDK tool call. Leave targets and archives unchanged. Withhold unsafe content without override.

## 5. Non-functional requirements

Retain [security, isolation, capacity and recovery](../target/design-v1.0.md#5-non-functional-requirements), including fail-closed redaction and measured concurrency. GitHub sign-in, Copilot access, and repository write permission remain distinct. A missing, rejected, or 401 grant stops that operation only and leaves browser controls available. No fallback account, host login, or shared token. A running check does not spend a repair attempt. A fourth needed fix blocks and does not push. The probe and the repair do not copy the grant to another machine.

## 6. User scenarios

Retain [design §6](../target/design-v1.0.md#6-user-scenarios) and [UI §9](../target/ui-v1.0.md#9-user-scenarios). After sending a message, return home, filter by Me and reopen the bookmarked list on a narrow screen. The saved session opens in another tab with its committed history.

**Decision:** An unauthenticated visitor cannot read sessions. Sign-in, denial, grant, sign-out, revoke, and HTTP 401 follow §3. The v1.5 commits must not be rewritten.

**Decision:** The stored-grant probe already ran and must not be repeated. v1.6 opened one pull request per author. v1.7 merged those pull requests. Do not merge them again. Alice does not call GitHub for Bob's repository. No new Edge proof.

**Decision:** If stored grants still work, Alice's live repair follows §3 on `c2/v18-repair` and stops before merge. If GitHub returns HTTP 401 while the user is absent, record it for morning and stop that author. Do not start a device flow. Bob is not the live repair subject. A comment that asks to rename the merged probe does not start a repair.

Required proof remains offline protocol tests plus the v1.4 Edge sign-in page, unauthenticated denial, and device-code screen against the test double. Do not issue another code. [M-15](../versions/plan-v1.3.md#progress-log) demonstrated live text redaction, not this sign-in or this repair.

Lose the response after acceptance, close Edge, and return to the original run. Across restarts, distinguish a queued follower from an interrupted head. Stop, drain, and explicit Resume follow §3. Recall an earlier success without repeating it.

**Proposal:** Match browser submissions to committed records and actual SDK sends per attempt. One final row cannot exclude replay. Report missing proof as a blocker. Do not claim provider-side exactly-once execution.

**Decision:** Redaction proof stays the v1.3 canaries: a configured `C2_LITERALS` literal, a distinct unconfigured labeled value, an excerpt cutoff, withholding of malformed text, and absence from the actual SDK request and genuine SDK return. No secrets.

## 7. Design decisions

Retain [decisions, proposals and Archon comparison](../target/design-v1.0.md#7-design-decisions). The [Edge probe](edge-ssh-probe.md), [M-13](../versions/plan-v1.1.md#progress-log), [M-14](../versions/plan-v1.2.md#progress-log), and [M-15](../versions/plan-v1.3.md#progress-log) demonstrated their recorded scopes only. `live` is not by itself a verified GitHub account.

The public client ID, endpoints, scratch repositories, probe, pull request, merge gates, and repair budget are user decisions. Device-flow behavior is still assumed. Commits and the then-open pull requests are recorded in v1.5–v1.7, not re-measured here. The user states pull requests 8 and 2 are merged; that is accepted, not a new observation. The repair budget was a target proposal and is now decided, not yet demonstrated. User-code visibility, one-grant replacement, no browser button, the v1.8 title and commit messages, and Sessions owning the attempt count are proposals.

**Proposal:** Ask the SDK to assemble a harmless output canary from separate safe fragments. Compare in memory at the actual `sendAndWait` request and response so a sanitized echo cannot pass as output redaction. If the reply lacks the intended match, report missing evidence, not success.

## 8. Deferred decisions

Keep [member removal and repository disclosure](../target/design-v1.0.md#8-deferred-decisions) open. Failed-check repair is decided in §3. Merging the v1.8 repair pull request is out of this version.
