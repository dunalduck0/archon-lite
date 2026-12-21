# Archon-Lite design

**v1.7 · Probe review and merge · retains [v1.6](../versions/design-v1.6.md), [v1.5](../versions/design-v1.5.md), [v1.4](../versions/design-v1.4.md), [v1.3](../versions/design-v1.3.md), [v1.2](../versions/design-v1.2.md) and [v1.1](../versions/design-v1.1.md)**

## 1. Purpose and scope

Send text, close Edge and return after a restart to see what finished, what is pending and what needs action without silently repeating work. The immutable [design](../target/design-v1.0.md) and [UI](../target/ui-v1.0.md) remain incorporated in full, including proposal status. Preserve v1.1–v1.6 behavior and tests: sessions home, lost-ack recovery, Stop/Resume, live text redaction, device-flow sign-in, and the author-bound probe. Earlier simulations remain regression evidence only. No conformance claim.

**Decision:** v1.5 adds the author-bound probe in §3: stored grant only, one commit on `c2/v15-probe`, no device code, no token copy, and no `COPILOT_GH_ACCOUNT_*` or `useLoggedInUser`. That attempt already ran and must not be repeated. Not full conformance. Hosts and ports stay in [Environments](../../AGENTS.md#environments).

**Decision:** v1.6 opened one pull request per author. v1.7 merges those under §3.

## 2. Architecture

### 2.1 Component diagram

Retain the [five-module diagram](../target/design-v1.0.md#21-component-diagram) and single application server. No new component. Identity → GitHub is device-flow sign-in, the author-bound API client, that pull request, and its merge. Sessions → GitHub and Agent tools → GitHub stay destination arrows. This version does not send the token to Sessions, Web, Memory, Agent tools, or the SDK.

### 2.2 Component responsibilities

Keep the [component table](../target/design-v1.0.md#22-component-responsibilities). Web renders home from Sessions data and never sees the access token. Identity owns admission, device flow, the one grant per admitted user, the author-bound GitHub client, and merging that pull request. Sessions may ask Identity to run the probe for the original author and fails closed when the grant is missing. It does not receive the token. Memory and Agent tools have no new role. No new browser control.

### 2.3 Component interactions

Keep [all contracts](../target/design-v1.0.md#23-component-interactions). Web never queries PostgreSQL directly. Identity persists grants in its own PostgreSQL tables and is the only module that presents a grant to GitHub. The browser receives only the existing opaque session token. Pass any later credentials explicitly. Never set `useLoggedInUser: true`, use host login, or `COPILOT_GH_ACCOUNT_*`. The only permitted live SDK path remains isolated single-user text without tools. v1.7 merges those requests and adds no live SDK tool call.

## 3. Functional design

Retain [shared sessions and memory, run lifecycle and recovery, and PR lifecycle](../target/design-v1.0.md#3-functional-design). Keep the v1.4 device-flow rules and the v1.3 rules below. The v1.5 probe commit stays. v1.6 opened one pull request from it. v1.7 merges those pull requests.

### GitHub device flow

- **Decision:** The OAuth app client ID is `Ov23lir7EqEd0valI9UY`. It is public. Device flow is enabled. There is no client secret and no refresh flow. Scope is `read:user repo`.
- **Decision:** Product code calls `POST https://github.com/login/device/code`, then polls `https://github.com/login/oauth/access_token`. Accept `application/json` as well as form responses. Handle `authorization_pending`, `slow_down`, `expired_token`, `access_denied` and HTTP errors without leaking tokens. Keep polling on `authorization_pending`. On `slow_down`, wait longer and keep polling. Stop that attempt on `expired_token`, `access_denied` or an HTTP error. The page polls Lite, not GitHub's token endpoint.
- **Decision:** Offline tests may inject a base URL and speak that same protocol to a test double. The double is test-only, not a product stand-in and not a new authorized live fake. Keep earlier regression stand-ins for earlier tests. Do not start a real device flow or issue a real user code until the coordinator says the user is present.
- **Decision:** Store one GitHub grant per admitted user in Identity-owned PostgreSQL, so that sign-in survives process and database restarts. The browser receives only the existing opaque session token. Sign-out ends that browser session only and does not delete the grant. A later explicit revoke removes the grant and must persist the denial before any client is retired.
- **Decision:** Reuse the stored grant. A completed sign-in replaces that user's previous grant. A local clock does not spend another code. Ask for a new device sign-in only when GitHub returns HTTP 401, or a named scenario needs one. GitHub keeps at most ten tokens per user, app, and scope.
- **Decision:** GitHub sign-in, Copilot access and repository write permission stay distinct checks even though they use that same grant. Missing, revoked or rejected authorization fails that operation only. No fallback account. Do not refresh.
- **Decision:** Identity records the numeric GitHub account ID from the authenticated user response. Do not invent IDs. Configured logins `dunalduck0` and `dunalduck2` are the allow-list until IDs are verified. Alice (`dunalduck0`) may approve expansion to ten verified IDs; a racing last place still admits at most ten. An unadmitted account sees a denial and gets no session and no grant. Check admission at sign-in and on protected requests, including live updates.
- **Decision:** Each future run binds to its author and that author's repository named below. Bob's Copilot is Free tier; keep his live prompts few. Scratch writes remain that probe. v1.6 adds no commit. This version does not make live SDK tool calls. The probe does not start a device flow.
- **Proposal:** Show the issued user code only to the browser that started that flow, and discard the pending device record on expiry or sign-in completion. Reason: another tab or member must not see a code it did not request, and a finished or expired poll must not remain usable.

### Author-bound scratch probe

- **Decision:** The client is bound to one admitted author and uses only that author's stored grant. Alice (`dunalduck0`) may write only `dunalduck0/archon-lite-arena`. Bob (`dunalduck2`) may write only `dunalduck2/archon-lite-arena-bob`. Alice cannot write Bob's repository. Do not use `meiyang_microsoft/archon-lite-arena-bob`. A mismatch, a missing grant, or a revoked grant denies the operation before any GitHub request.
- **Decision:** Read the default branch, create `refs/heads/c2/v15-probe` from that tip, and commit one file. Do not send an author or committer override. The file is `c2/v15-probe.txt`, body `archon-lite c2 v1.5 probe` plus a newline, message `c2 v1.5 probe`. Product code calls `https://api.github.com`. Tests may inject a base URL and use the same paths against a loopback double. That double is test-only: not a product stand-in, not an authorized live fake, and not a product option. Product startup cannot redirect GitHub. The double must prove both bindings and Alice's denial now.
- **Decision:** Do not issue a device code from this path. A local clock, including the recorded eight-hour cap, does not deny the stored grant. GitHub HTTP 401 means a fresh device sign-in is needed. Stop there. Do not start that sign-in unless the coordinator says the user is present. HTTP 403 or 404 is permission or absence, not a fresh sign-in. No refresh and no fallback account.
- **Decision:** This is one attempt. It is not a session run and not an agent tool. If `c2/v15-probe` already exists, or the create or commit response is lost, stop. No second write, force update, or other branch. A later read may report the same file as already there and must not replace it. If that read does not match, it is a blocker, not another write.
- **Decision:** When stored grants exist, that one live attempt is both authors on their own repositories plus Alice's denial of Bob's. It already ran and must not be repeated. Not full conformance.
- **Proposal:** No browser button. An admitted session for that author may ask Identity to probe. Tests may call the same function with an injected base URL. Sign-out blocks a new request and does not delete the grant. Reason: the proof is the API call, not a new screen.

### Author-bound probe pull request

- **Decision:** After the existing probe commit, Identity opens one pull request per author from `c2/v15-probe` to the default branch. Alice only in `dunalduck0/archon-lite-arena`; Bob only in `dunalduck2/archon-lite-arena-bob`. Alice cannot open one in Bob's repository. Do not use `meiyang_microsoft/archon-lite-arena-bob`. Stored grant only. A mismatch, missing grant, or revoked grant denies the call before GitHub. No device code. A new sign-in is only for GitHub HTTP 401, and only if the coordinator says the user is present.
- **Decision:** No second commit, force-push, review request, comment, CI pass/fail decision, or merge in v1.6. GitHub's acceptance is enough. Record the number. If a pull request from that same head already exists, stop and do not open another. If the create response is lost, stop. Do not open another. A later list may find the same head and must not open another. If no pull request from that head is visible, record the result as outstanding, not a retry. A different head or an extra pull request is a blocker. Title `c2 v1.6 probe`. Body `archon-lite c2 v1.6 probe`.
- **Decision:** No new browser screen, live SDK tool call, or `ask_user`. No token in the browser, logs, git, or evidence files. Product calls `https://api.github.com`. Tests may inject a base URL and a loopback double. That double is not a product option. It must prove both opens and Alice's denial.
- **Proposal:** An admitted session may ask Identity to open it. Tests may call the same function. Reason: the proof is the API call, not a new screen.

### Probe review and merge

- **Decision:** v1.7 merges the existing probe pull requests. No new pull request. No rewrite of `c2/v15-probe.txt` or the recorded heads. Stored grant only. No device code. On HTTP 401, sign in only if the coordinator says the user is present; if absent, record it for morning and stop that author. Do not start a flow. Product calls `https://api.github.com`. Tests inject a base URL. Not full conformance.
- **Decision:** Observed, not success. Alice pull request 8 is open, `BEHIND`, and `REVIEW_REQUIRED`. Test SUCCESS is only for `fd15aeb796cd86d3d15f318c400e66f5e8c3f569`. The Copilot rename comment is not a required review. Bob pull request 2 is open, `CLEAN`, and `MERGEABLE` at `18e519341cb1112a6d04952fffea2eff8637cf3d`, with no reviews and no CI. The [v1.7 scope](../../AGENTS.md#v17-scope) has the rest.
- **Decision:** Alice's ruleset forbids deletion and non-fast-forward pushes. It requires a pull request, one approving review, dismisses stale reviews on push, requires the test check and a strict up-to-date branch, and sets `require_extra_approval_for_unattributed_changes`. Bob has none of those rules. His repository requires a pull request and no review. Update Alice before review, and do not approve the old head. A dismissed review is not a failure and is not a new sign-in.
- **Decision:** Merge Bob pull request 2 at that head. No review and no CI gate. Do not merge Alice while `BEHIND`. First merge the default branch into `c2/v15-probe`. No force-push. Observe the new head's test check. Running is not failure. Failed is a blocker, not a repair. Only then run `gh workflow run review -R dunalduck0/archon-lite-arena -f pr=8 -f event=APPROVE -f body="c2 v1.7 probe review"`. No other comment. Not on Bob. Merge Alice only if up to date, that exact head's test succeeded, and that review approved that head. Send that SHA. If GitHub rejects it, stop. If a merge response is lost, read before retry. Never merge twice. Do not rename the probe for the comment. A comment cannot change the task. No new screen.

### Live text redaction

- Sessions checks complete submissions and replies against configured literals and labeled values before deriving titles, snippets or other excerpts. Replace matches with `[redacted]`; retain surrounding safe text. Check the final Model input, including rebuilt context, before dispatch. Check actual SDK output before accepting it as a reply.
- If checking fails, withhold the content without override. Reject unsafe submissions before acceptance or dispatch. Never send unchecked context. Fail an unsafe reply without publishing it or adding it to successful history. Report only a safe reason.
- Retry uses the existing opaque ID and keyed comparison of original input, not a saved raw copy. Recheck manually re-entered text. Different originals that redact identically still conflict under one ID.

### Submission and recovery

- One Send has one request ID. Repeated clicks or retries of that intent return the same committed session and run, even for New session. Reject changed content, destination or author under that ID. A deliberate new Send may repeat the same words.
- **Proposal:** Before sending, retain an opaque unresolved ID scoped to the author and origin across tabs and browser restarts, not prompt text or credentials. The current in-memory ID disappears on close. Check status through Sessions without submitting. While uncertain, show “Acceptance pending” and prevent a replacement Send. If absent, offer explicit same-ID retry with the original input; never auto-post on reconnect.
- Closing Edge never cancels work. On database loss stop execution; after exclusive ownership returns, reload committed history and queue. Queued work is pending, not blocked. Show what it awaits. If an active attempt's result is unknown, block it, explain why and offer Stop to release the session. Never infer success or silently call the SDK again.
- Only the original author can Stop or Resume. Stop cancels and fences the attempt; late results and stale controls cannot change it. Start remaining tasks in acceptance order once stopped. Stopped stays stopped across restarts. Resume only when free; explain that it starts another attempt on the same run, not a new submission.
- Preserve each task's `live` author and distinguish assistant replies. Rebuild context from committed successful text pairs in session order, including successes before restart. Exclude unfinished, stopped, blocked and failed attempts.

### Browser interface

Apply [UI §§3–5](../target/ui-v1.0.md#3-layout-and-navigation) within §1:

- **Decision:** One **Sign in with GitHub** button and no other providers. After the device code is issued, show the verification URL `https://github.com/login/device` and the user code, and poll until granted, denied or expired. Keep the existing theme and member menu. Unauthenticated visitors cannot read sessions. An unadmitted account sees only a denial.
- Home, filters, sidebar, links, theme, and status colours stay as retained in the UI target and v1.1.

## 4. System invariants

Retain [INV-1–INV-8](../target/design-v1.0.md#4-system-invariants). Filters change visibility, never authority.

**INV-3 / INV-7 (this version):** The probe, its pull request, and its merge use only the verified author's stored grant and that author's scratch repository. Alice cannot write Bob's repository, open a pull request there, or merge one there. Admission starts with the two configured logins and never exceeds ten verified IDs, including a racing last place. The merge is not demonstrated here.

**INV-8:** No unredacted protected value in conversation content, logs, browser history, displayed results, retry state, git, evidence files, or later SDK input. This includes errors and observations. The stored grant remains only in Identity-owned PostgreSQL and is not copied out. The probe file and pull-request body contain no secret. §3 allows the listed GitHub calls. No `ask_user`, token copy, or live SDK tool call. Leave targets and archives unchanged. Withhold unsafe content without override.

## 5. Non-functional requirements

Retain [security, isolation, capacity and recovery](../target/design-v1.0.md#5-non-functional-requirements), including fail-closed redaction and measured concurrency. GitHub sign-in, Copilot access, and repository write permission remain distinct. A missing, rejected, or 401 grant stops that operation only and leaves browser controls available. No fallback account, host login, or shared token. The probe does not copy the grant to another machine.

## 6. User scenarios

Retain [design §6](../target/design-v1.0.md#6-user-scenarios) and [UI §9](../target/ui-v1.0.md#9-user-scenarios). After sending a message, return home, filter by Me and reopen the bookmarked list on a narrow screen. The saved session opens in another tab with its committed history.

**Decision:** An unauthenticated visitor cannot read sessions. Sign-in, denial, grant, sign-out, revoke, and HTTP 401 follow §3. The v1.5 commits must not be rewritten.

**Decision:** The stored-grant probe in §3 already ran and must not be repeated. Each author then opens one pull request from that head and records the number. A lost create stops; a later list must not open another. If none is visible, the result is outstanding, not a retry. A different head or an extra pull request is a blocker. Alice does not call GitHub for Bob's repository. v1.7 merges those open pull requests under §3. No new Edge proof.

Required proof remains offline protocol tests plus the v1.4 Edge sign-in page, unauthenticated denial, and device-code screen against the test double. Do not issue another code. [M-15](../versions/plan-v1.3.md#progress-log) demonstrated live text redaction, not this sign-in.

Lose the response after acceptance, close Edge, and return to the original run. Across restarts, distinguish a queued follower from an interrupted head. Stop, drain, and explicit Resume follow §3. Recall an earlier success without repeating it.

**Proposal:** Match real browser submissions and controls to committed request, session, author, version, order and reply records plus actual SDK sends per attempt. One final row alone cannot exclude replay. Require no extra dispatch on retry or recovery and no stale reply. Report unfinished observations as pending, missing proof or required intervention as a blocker with reason and next action. Do not claim provider-side exactly-once execution.

Use only harmless generated canaries, never secrets. Send an unlabeled literal actually configured in `C2_LITERALS` and a distinct, unconfigured labeled value. Cross an excerpt cutoff so checking only the snippet would expose a prefix. Confirm both kinds are absent from the actual SDK request and redacted on genuine SDK return, including after reopening, retry and follow-up. Send malformed text through the real checker and confirm withholding, not just transport rejection.

## 7. Design decisions

Retain [decisions, proposals and Archon comparison](../target/design-v1.0.md#7-design-decisions). The [Edge probe](edge-ssh-probe.md), [M-13](../versions/plan-v1.1.md#progress-log), [M-14](../versions/plan-v1.2.md#progress-log), and [M-15](../versions/plan-v1.3.md#progress-log) demonstrated their recorded scopes only. `live` is not by itself a verified GitHub account.

The public client ID, device-flow endpoints, the two scratch repositories, the probe, and the pull request are user decisions, not measured results. Device-flow behavior in §3 is still assumed. The §3 commits are recorded evidence, not assumed success and not full conformance. The open pull requests and rulesets are observed facts, not success. Merge is decided, not demonstrated. The user-code visibility rule, the one-grant replacement rule, and the lack of a browser button are proposals, not demonstrated results.

**Proposal:** Ask the SDK to assemble a harmless output canary from separate safe fragments. Compare in memory at the actual `sendAndWait` request and response so a sanitized echo cannot pass as output redaction. If the reply lacks the intended match, report missing evidence, not success.

## 8. Deferred decisions

Keep [member removal and repository disclosure](../target/design-v1.0.md#8-deferred-decisions) open. A failed-check repair stays open.
