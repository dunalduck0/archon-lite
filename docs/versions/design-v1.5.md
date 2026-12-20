# Archon-Lite design

**v1.5 · Author-bound scratch probe · retains [v1.4](../versions/design-v1.4.md), [v1.3](../versions/design-v1.3.md), [v1.2](../versions/design-v1.2.md) and [v1.1](../versions/design-v1.1.md)**

## 1. Purpose and scope

Send text, close Edge and return after a restart to see what finished, what is pending and what needs action without silently repeating work. The immutable [design](../target/design-v1.0.md) and [UI](../target/ui-v1.0.md) remain incorporated in full, including proposal status. Preserve v1.1–v1.4 behavior and tests: sessions home, lost-ack recovery, Stop/Resume, live text redaction, and device-flow sign-in. Earlier simulations remain regression evidence only. No conformance claim.

**Decision:** v1.5 adds an author-bound GitHub client that uses only the stored grant for that author. It reads that author's scratch default branch, creates `c2/v15-probe`, and commits one file through the GitHub API. It does not open a pull request, request review, read CI, or merge. It does not issue a device code. Reuse the stored grant. Ask for a new device sign-in only on GitHub HTTP 401, or a named target scenario that needs a fresh sign-in. This version names no such extra scenario. When stored grants exist, the live calls are both authors, each on their own scratch repository, plus Alice's denial of Bob's repository. That single attempt already ran and must not be repeated. It is not full conformance. Do not copy a token between machines or into the browser, logs, git, or evidence files. Do not use `COPILOT_GH_ACCOUNT_*` or `useLoggedInUser`. Arena hosts and ports stay in [Environments](../../AGENTS.md#environments).

## 2. Architecture

### 2.1 Component diagram

Retain the [five-module diagram](../target/design-v1.0.md#21-component-diagram) and single application server. No new component. Identity → GitHub is device-flow sign-in and the author-bound API client. Sessions → GitHub and Agent tools → GitHub stay destination arrows. This version does not send the token to Sessions, Web, Memory, Agent tools, or the SDK.

### 2.2 Component responsibilities

Keep the [component table](../target/design-v1.0.md#22-component-responsibilities). Web renders home from Sessions data and never sees the access token. Identity owns admission, device flow, the one grant per admitted user, and the author-bound GitHub client. Sessions may ask Identity to run the probe for the original author and fails closed when the grant is missing. It does not receive the token. Memory and Agent tools have no new role. No new browser control.

### 2.3 Component interactions

Keep [all contracts](../target/design-v1.0.md#23-component-interactions). Web never queries PostgreSQL directly. Identity persists grants in its own PostgreSQL tables and is the only module that presents a grant to GitHub. The browser receives only the existing opaque session token. Pass any later credentials explicitly. Never set `useLoggedInUser: true`, use host login, or `COPILOT_GH_ACCOUNT_*`. The only permitted live SDK path remains isolated single-user text without tools. This version adds no live SDK tool calls and no pull request.

## 3. Functional design

Retain [shared sessions and memory, run lifecycle and recovery, and PR lifecycle](../target/design-v1.0.md#3-functional-design). Keep the v1.4 device-flow rules and the v1.3 rules below. The probe is the only new path. Pull request, review, CI, and merge stay destination text, not this version's work.

### GitHub device flow

- **Decision:** The OAuth app client ID is `Ov23lir7EqEd0valI9UY`. It is public. Device flow is enabled. There is no client secret and no refresh flow. Scope is `read:user repo`.
- **Decision:** Product code calls `POST https://github.com/login/device/code`, then polls `https://github.com/login/oauth/access_token`. Accept `application/json` as well as form responses. Handle `authorization_pending`, `slow_down`, `expired_token`, `access_denied` and HTTP errors without leaking tokens. Keep polling on `authorization_pending`. On `slow_down`, wait longer and keep polling. Stop that attempt on `expired_token`, `access_denied` or an HTTP error. The page polls Lite, not GitHub's token endpoint.
- **Decision:** Offline tests may inject a base URL and speak that same protocol to a test double. The double is test-only, not a product stand-in and not a new authorized live fake. Keep earlier regression stand-ins for earlier tests. Do not start a real device flow or issue a real user code until the coordinator says the user is present.
- **Decision:** Store one GitHub grant per admitted user in Identity-owned PostgreSQL, so that sign-in survives process and database restarts. The browser receives only the existing opaque session token. Sign-out ends that browser session only and does not delete the grant. A later explicit revoke removes the grant and must persist the denial before any client is retired.
- **Decision:** Reuse the stored grant. A completed sign-in replaces that user's previous grant rather than keeping two. Ask for a new device sign-in only when GitHub rejects the stored token with 401, or a target scenario explicitly needs a fresh sign-in; name that scenario when asking. A local clock, including the recorded eight-hour cap, does not by itself spend another code. The five contestants share one OAuth app, and GitHub keeps at most ten tokens per user, app and scope. The browser session cookie lasts at least one day, and the GitHub product path keeps that session across worker replacement. Replacement is not grant revocation. Fixture regression may still drop stand-in browser rows on worker replacement.
- **Decision:** GitHub sign-in, Copilot access and repository write permission stay distinct checks even though they use that same grant. Missing, revoked or rejected authorization fails that operation only. No fallback account. Do not refresh.
- **Decision:** Identity records the numeric GitHub account ID from GitHub's authenticated user response. Do not invent IDs. Configured logins are the initial allow-list until IDs are verified. Start with `dunalduck0` and `dunalduck2`. The workspace owner is Alice (`dunalduck0`). She may approve expansion up to ten distinct verified GitHub account IDs. A racing last place still admits at most ten. An unadmitted GitHub account sees a denial and gets no browser session and no stored grant. Check admission at sign-in and on protected requests, including live updates.
- **Decision:** Each future run binds to its author and that author's repository. Alice's scratch repository is `dunalduck0/archon-lite-arena`. Bob (`dunalduck2`) uses `dunalduck2/archon-lite-arena-bob`. Do not use `meiyang_microsoft/archon-lite-arena-bob`. Alice has no write access to Bob's repository. Bob's Copilot is Free tier; keep his live prompts few. Scratch writes in this version are only the probe below. This version does not make live SDK tool calls. The probe does not start a device flow.
- **Proposal:** Show the issued user code only to the browser that started that flow, and discard the pending device record on expiry or sign-in completion. Reason: another tab or member must not see a code it did not request, and a finished or expired poll must not remain usable.

### Author-bound scratch probe

- **Decision:** The client is bound to one admitted author and uses only that author's stored grant. Alice (`dunalduck0`) may write only `dunalduck0/archon-lite-arena`. Bob (`dunalduck2`) may write only `dunalduck2/archon-lite-arena-bob`. Alice cannot write Bob's repository. Do not use `meiyang_microsoft/archon-lite-arena-bob`. A mismatch, a missing grant, or a revoked grant denies the operation before any GitHub request.
- **Decision:** Read the repository default branch from GitHub, create `refs/heads/c2/v15-probe` from that tip, and commit one file on that branch. Do not send an author or committer override. The file is `c2/v15-probe.txt`, body `archon-lite c2 v1.5 probe` plus a newline, message `c2 v1.5 probe`. Product code calls `https://api.github.com`. Tests may inject a base URL and use the same paths against a loopback double. That double is test-only. It is not a product stand-in, not an authorized live fake, and not a product option. Product startup has no setting that redirects GitHub. The double must prove both bindings and Alice's denial now.
- **Decision:** Do not issue a device code from this path. A local clock, including the recorded eight-hour cap, does not deny the stored grant. GitHub HTTP 401 means a fresh device sign-in is needed. Stop there. Do not start that sign-in unless the coordinator says the user is present. HTTP 403 or 404 is permission or absence, not a fresh sign-in. No refresh and no fallback account.
- **Decision:** This is one attempt. It is not a session run and not an agent tool. If `c2/v15-probe` already exists, or the create or commit response is lost, stop. No second write, force update, or other branch. A later read may report the same file as already there and must not replace it. If that read does not match, it is a blocker, not another write.
- **Decision:** When stored grants exist, the live calls are both authors, each on their own scratch repository, plus Alice's denial of Bob's repository. That single attempt already ran and must not be repeated. Do not issue a device code. This is not full conformance.
- **Proposal:** No browser button. An admitted session for that author may ask Identity to probe. Tests may call the same function with an injected base URL. Sign-out blocks a new request and does not delete the grant. Reason: the proof is the API call, not a new screen.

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
- Put **New session** above the actual main list of all sessions, not just sidebar recents. Submit through Sessions; only committed work counts as accepted.
- Show title, creator, participant avatars, run state, last activity and state-coloured PR marks where present. Display stored instants once in UTC, without relabelling local time or duplicating offsets.
- Sort by last activity (newest first by default), creation or title in either direction. Combine single-member Creator and Participant filters, each with **Me**. Participants submitted a task, including the creator. Preserve selections in the URL.
- Keep a collapsible left sidebar across pages. On narrow screens use a compact header and toggle with one content column. Keep home and member controls reachable. Use native links for sessions, PRs and openable files, preserving bookmarks, context menus and middle-click.
- The bottom avatar menu shows login, Theme and Sign out. Keep theme choice at sign-in. Default to System; follow OS changes, remember Light/Dark overrides per browser and sync tabs without flashing. Meet WCAG AA text contrast in both palettes. Pair status text with green for passing/merged, red for failing and amber for running.

## 4. System invariants

Retain [INV-1–INV-8](../target/design-v1.0.md#4-system-invariants). Filters change visibility, never authority.

**INV-3 / INV-7 (this version):** The probe uses only the verified author's stored grant and that author's scratch repository. Alice cannot write Bob's repository. Admission starts with the two configured logins and never exceeds ten verified IDs, including a racing last place. Live API proof is not demonstrated here.

**INV-8:** No unredacted protected value in conversation content, logs, browser history, displayed results, retry state, git, evidence files, or later SDK input. This includes errors and observations. The stored grant remains only in Identity-owned PostgreSQL and is not copied out. The probe file contains no secret. No `ask_user`, pull request, review, CI observation, merge, or live SDK tool call. Leave targets and archives unchanged. Withhold unsafe content without override.

## 5. Non-functional requirements

Retain [security, isolation, capacity and recovery](../target/design-v1.0.md#5-non-functional-requirements), including fail-closed redaction and measured concurrency. GitHub sign-in, Copilot access, and repository write permission remain distinct. A missing, rejected, or 401 grant stops that operation only and leaves browser controls available. No fallback account, host login, or shared token. The probe does not copy the grant to another machine.

## 6. User scenarios

Retain [design §6](../target/design-v1.0.md#6-user-scenarios) and [UI §9](../target/ui-v1.0.md#9-user-scenarios). After sending a message, return home, filter by Me and reopen the bookmarked list on a narrow screen. The saved session opens in another tab with its committed history.

**Decision:** An unauthenticated visitor cannot read sessions. **Sign in with GitHub** shows `https://github.com/login/device` and the user code, then polls until granted, denied or expired. An unadmitted GitHub account sees a denial and gets no browser session and no stored grant. An admitted completion stores one grant and returns only the opaque session token. Sign-out ends that browser session; the grant remains across process and database restarts. Explicit revoke persists the denial before any client is retired. A local eight-hour clock does not by itself deny a stored grant. GitHub HTTP 401 fails that operation and needs a new sign-in. No refresh and no fallback. Alice's future runs bind to `dunalduck0/archon-lite-arena`; Bob's bind to `dunalduck2/archon-lite-arena-bob`. Alice cannot write Bob's repository. Those writes are the probe in this version, not a pull request.

**Decision:** With stored grants, each author reads their own default branch, creates `c2/v15-probe`, and commits the probe file in their own scratch repository. Alice's client does not call GitHub when asked to write Bob's repository. If the branch already exists, or the create or commit response is lost, stop. A later read may report the same file as already there and must not replace it. A mismatch is a blocker, not another write. The loopback double must prove both bindings and Alice's denial now. That single attempt already ran and must not be repeated. v1.4 Ubuntu proof showed admission and a device-code screen against a test double, not a live grant and not this write.

Required proof is offline protocol tests plus Edge showing the sign-in page, unauthenticated denial and a device-code screen against the test double on the Ubuntu deployment. This version adds no new Edge proof. Live GitHub sign-in is the stored Alice and Bob grants. Do not issue another code. [M-15](../versions/plan-v1.3.md#progress-log) demonstrated live text redaction, not this sign-in.

Lose the response after acceptance, close Edge during work and return to the original run. Show progress while disconnected. Across server and database restarts, distinguish a queued follower from an interrupted head. Stop the head, let the queue drain and explicitly Resume. Recall a detail from an earlier successful exchange without repeating it in the follow-up.

**Proposal:** Match real browser submissions and controls to committed request, session, author, version, order and reply records plus actual SDK sends per attempt. One final row alone cannot exclude replay. Require no extra dispatch on retry or recovery and no stale reply. Report unfinished observations as pending, missing proof or required intervention as a blocker with reason and next action. Do not claim provider-side exactly-once execution.

Use only harmless generated canaries, never secrets. Send an unlabeled literal actually configured in `C2_LITERALS` and a distinct, unconfigured labeled value. Cross an excerpt cutoff so checking only the snippet would expose a prefix. Confirm both kinds are absent from the actual SDK request and redacted on genuine SDK return, including after reopening, retry and follow-up. Send malformed text through the real checker and confirm withholding, not just transport rejection.

## 7. Design decisions

Retain [decisions, proposals and Archon comparison](../target/design-v1.0.md#7-design-decisions). The [Edge probe](edge-ssh-probe.md) demonstrated browser control and separate SSH access. [M-13](../versions/plan-v1.1.md#progress-log) demonstrated protected native return, successful reply/recall and database correlation. [M-14](../versions/plan-v1.2.md#progress-log) demonstrated interrupted continuity without observed replay, not live canary coverage. `live` identifies the isolated application author until Identity records a numeric ID from GitHub's authenticated user response. It is not, by itself, a verified external account or cross-user isolation. [M-15](../versions/plan-v1.3.md#progress-log) demonstrated redacted live text, not a GitHub grant.

The public client ID, device-flow endpoints, the two scratch repositories, and this probe are user decisions, not measured results. Device-flow behavior in §3 is still assumed. The single probe attempt is recorded evidence, not assumed success and not full conformance. The user-code visibility rule, the one-grant replacement rule, and the lack of a browser button are proposals, not demonstrated results.

**Proposal:** Ask the SDK to assemble a harmless output canary from separate safe fragments. Compare in memory at the actual `sendAndWait` request and response so a sanitized echo cannot pass as output redaction. If the reply lacks the intended match, report missing evidence, not success.

## 8. Deferred decisions

Keep [member removal and repository disclosure](../target/design-v1.0.md#8-deferred-decisions) open. This version does not decide pull-request recovery, review, CI, or merge.
