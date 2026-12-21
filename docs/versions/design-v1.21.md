# Archon-Lite design

**v1.21 · Bound-author memory search · retains [v1.20](../versions/design-v1.20.md), which retains [v1.19](../versions/design-v1.19.md) through [v1.1](../versions/design-v1.1.md)**

## 1. Purpose and scope

Send text, close Edge and return after a restart to see what finished, what is pending and what needs action without silently repeating work. The immutable [design](../target/design-v1.0.md) and [UI](../target/ui-v1.0.md) remain incorporated in full, including proposal status. Preserve v1.1–v1.20 behavior and tests. Earlier simulations remain regression evidence only. No conformance claim.

**Decision:** Completed and stopped actions stay in the cited versions and §3. Do not repeat one, review, merge #19 or #25, push, update-branch, or edit `c5-live-15fba013.test.cjs`. Do not rewrite Alice `fd15aeb796cd86d3d15f318c400e66f5e8c3f569` or Bob `18e519341cb1112a6d04952fffea2eff8637cf3d`. Do not force-push `c2/v115-probe` or rewrite `cc04307d00ff51b0973c8a08786ac66c7e94b86e`. Do not rewrite [v1.20](../versions/design-v1.20.md) or earlier snapshots. Hosts and ports stay in [Environments](../../AGENTS.md#environments).

**Decision:** Published v1.20 is the user's record `97b5cca` on `arena/c2-astra`. This session did not re-check that commit. v1.17's observation is `8a4da1b`. v1.18 is `5bba1e3`. v1.19 is `905d3c4`. Those ids were not re-checked here. The mismatch and the omitted result stay in the cited versions. #25 stays open. The Edge sign-in proof is done. v1.20's read-by-id passed offline. Its live result is none. Do not repeat it as a new feature. Search is the only new operation, §3. v1.21's live result is none, because no prompt is sent.

## 2. Architecture

### 2.1 Component diagram

Retain the [five-module diagram](../target/design-v1.0.md#21-component-diagram) and single application server. No new component. Memory already owns shared entries, attribution, search and structured queries, and has no run control. Identity → GitHub remains device-flow sign-in and the author-bound API client. This version does not clone, fetch, commit, push, update-branch, review, merge, or call the model. It makes no GitHub write. Identity does not open a pull request. The new search is Sessions calling Memory, not a new arrow to GitHub or the SDK. Read-by-id is not a new arrow.

### 2.2 Component responsibilities

Keep the [component table](../target/design-v1.0.md#22-component-responsibilities). Web never sees the access token. Identity owns admission, device flow, the one grant per admitted user, and the author-bound GitHub client. The one-shot askpass clone remains Identity's and is not run. Sessions may ask Identity for those operations and fails closed when that author's grant is missing. This version does not ask Model for a prompt. Memory owns search of committed shared entries for the bound author. Search does not receive a grant. Read-by-id stays Memory's and is not a new operation. No new browser screen, no new model tool, and no new token channel.

### 2.3 Component interactions

Keep [all contracts](../target/design-v1.0.md#23-component-interactions). Web never queries PostgreSQL directly. Identity persists grants in its own PostgreSQL tables and is the only module that presents a grant to the GitHub API or to git. Memory persists shared entries in its own tables. Model may pass a grant to the SDK as `gitHubToken` on a model call only. This version makes no model call, so that handoff does not run. Memory does not see the grant. The browser receives only the existing opaque session token. Pass credentials explicitly. Never set `useLoggedInUser: true`, use host login, or `COPILOT_GH_ACCOUNT_*`.

**Decision:** Sessions asks Identity for the original author's stored grant and fails closed when it is missing or revoked. Checkout, repository read, push, parented-push, pull-request, failed-check, permission, and shared-entry rules stay in the cited versions. Search and the retained read do not ask for a grant.

**Decision:** Model creates that author's `CopilotClient` only for a model call. This version creates none. A missing author binding makes zero client calls and zero GitHub calls. Do not prompt Bob. If a test would send a prompt, stop.

**Decision:** Sessions records the repair count; Identity performs the GitHub repair. A running check or an out-of-scope comment does not spend an attempt. Approved in [v1.8 decisions](../versions/decisions.md#v18). This version does not spend one.

**Decision:** On a model call, Sessions holds the grant only in memory long enough to pass it to Model. Model does not read Identity's tables. Approved in [v1.9 decisions](../versions/decisions.md#v19). This version does not use that handoff.

**Decision:** On the checkout, repository read, push, and open paths, Identity looks up the grant itself and is the only module that sees the token. Sessions does not receive or hold it. No new token channel. Search is not one of those paths.

## 3. Functional design

Retain [shared sessions and memory, run lifecycle and recovery, and PR lifecycle](../target/design-v1.0.md#3-functional-design). Keep the rules below.

### GitHub device flow

- **Decision:** The OAuth app client ID is `Ov23lir7EqEd0valI9UY`. It is public. Device flow is enabled. There is no client secret and no refresh flow. Scope is `read:user repo`.
- **Decision:** Product code calls `POST https://github.com/login/device/code`, then polls `https://github.com/login/oauth/access_token`. Accept JSON and form responses. Keep polling on `authorization_pending`. On `slow_down`, wait longer and keep polling. Stop that attempt on `expired_token`, `access_denied`, or an HTTP error, without leaking tokens. The page polls Lite, not GitHub's token endpoint. Product calls `https://api.github.com`. Tests may inject a base URL and a loopback double. That double is not a product option.
- **Decision:** A new sign-in is only for GitHub HTTP 401, and only after the coordinator says the user is present. The user is not present for a new sign-in. Do not issue a device code. Alice is at GitHub's ten-token limit for this user, app, and scope. HTTP 403 or 404 is not a fresh sign-in. Do not mint a browser session to avoid a stop. Do not copy a grant to Windows.
- **Decision:** Store one grant per admitted user in Identity-owned PostgreSQL. Sign-out does not delete the grant. Revoke persists the denial before any client is retired. Reuse the stored grant. A completed sign-in replaces the previous grant. A local clock does not spend another code. GitHub keeps at most ten tokens per user, app, and scope.
- **Decision:** Sign-in, Copilot access, and repository write permission stay distinct checks on that same grant. Missing, revoked, or rejected authorization fails that operation only. No fallback. Do not refresh.
- **Decision:** Identity records the numeric GitHub account ID from the authenticated user response. Do not invent IDs. Alice is `dunalduck0`, id `51274745`, scratch `dunalduck0/archon-lite-arena`. Bob is `dunalduck2`, id `371530974`, scratch `dunalduck2/archon-lite-arena-bob`. Do not use `meiyang_microsoft/archon-lite-arena-bob`. Those IDs were demonstrated by the public read in [v1.5](../versions/plan-v1.5.md#progress-log), not re-measured here. Alice may approve expansion to ten verified IDs; a racing last place still admits at most ten. An unadmitted account sees a denial and gets no session and no grant. Check admission at sign-in and on protected requests, including live updates.
- **Decision:** Each run binds to its author. Bob's Copilot is Free tier; keep his live prompts few. This version sends none.
- **Proposal:** Show the issued user code only to the browser that started that flow, and discard the pending device record on expiry or completion. Reason: another tab must not reuse a code it did not request. This version does not start a flow and does not display a token.

### Retained stops

- **Decision:** Probe commits, the shared repair budget, the Copilot client, the confined file, the permission mismatch, the repository read, the stored tool, both stopped checkouts, both pushes, #25, and the failed required check stay in [v1.5](../versions/design-v1.5.md) through [v1.18](../versions/design-v1.18.md). Do not repeat them. [The version report](../versions/report.md) demonstrated the one repair of [dunalduck0/archon-lite-arena#19](https://github.com/dunalduck0/archon-lite-arena/pull/19) and the open [dunalduck0/archon-lite-arena#25](https://github.com/dunalduck0/archon-lite-arena/pull/25). #25 stays open. Do not review, merge #25 or #19, push, update-branch, or edit `c5-live-15fba013.test.cjs`. The required `test` check on `cc04307d00ff51b0973c8a08786ac66c7e94b86e` completed failure; that head is one commit ahead of `main` and zero behind, so update-branch is not the remedy. That observation is the user's record `8a4da1b` and was not re-checked here. A mismatch, a missing grant, or a revoked grant denies the GitHub operation before any request. A 401 stops that author. No device flow. SDK option names stay as inspected in [v1.18](../versions/design-v1.18.md#permission-callback); the cause of the v1.9 missed callback remains assumed.

### Shared memory entry

- **Decision:** The one-prompt rules, the fixed body, the ask/deny hook, and the no-parameter write stay in [v1.19](../versions/design-v1.19.md#shared-memory-entry). Do not repeat that prompt. [The plan log](../exec-plans/active/plan.md#progress-log) demonstrated the one live result: `omitted`. The SDK responded, the permission callback asked, and `write_shared_entry` was not invoked once. That is a stop, not a product pass, and not a committed entry. Do not send a second prompt. Do not invent it. It is not searchable.
- **Assumption:** This session did not re-read the live store. Absence of a committed row is assumed from the tool not being invoked, not re-measured here.

### Memory read-by-id

- **Decision:** Read-by-id stays in [v1.20](../versions/design-v1.20.md#memory-read-by-id). Do not repeat it as a new feature. The user's record is that it passed offline and its live result is none. This session did not re-run that proof. A query by author with no search term already exists and returns only committed entries.

### Bound-author memory search

- **Decision:** Search is the only new operation. Search committed shared entries for the bound author only. No new model tool. No Copilot prompt. No GitHub write. No git operation. No device flow. No new browser screen. The search does not receive a grant. It cannot stop, resume, claim a turn, or change run state.
- **Decision:** A search term returns only that author's committed entries whose stored body contains the term. An empty term is the existing author query, not a second search implementation. No match returns none and writes nothing. Retrying a search does not create or update an entry.
- **Decision:** Alice cannot receive an entry attributed only to Bob. Bob cannot receive an entry attributed only to Alice. "Attributed only to" means the stored author is that person. A missing author binding returns none and makes zero SDK and zero GitHub calls.
- **Decision:** The omitted attempt is not searchable and must not be invented. Unsafe stored text stays withheld. No secret in results. Offline and synthetic proof only. If a test would send a prompt, stop. v1.21's live result is none, because no prompt is sent.
- **Proposal:** A match returns the same fields as the retained read: stored body, author, and source run. No new fields and no relevance ranking. Reason: one entry shape, and the decided words do not add a ranker.
- **Proposal:** A non-empty term is a case-sensitive substring of the stored body. Do not fold case, trim the term, or treat spaces as empty. Do not adopt the store helper's 21-row cap. Reason: "contains the term" was not approved as a folded, trimmed, or truncated match. An empty term calls the existing author query only.
- **Assumption:** Inspection of `src/store/index.js`, not a v1.21 proof, found `queryAuthorEntries` as the author query. It calls `searchMemory` with no term. That helper's SQL allows a null author and folds case, and it caps at 21 rows. A missing binding still returns none before any call. Inspection of `src/web` found no memory list, so search is not attached to a page. The [target](../target/design-v1.0.md#shared-sessions-and-memory) destination is not demonstrated product behavior for this search. Its shared-workspace visibility is not this version's search rule.

### Headless Edge proof

- **Decision:** Done and out of this version. [The version report](../versions/report.md) demonstrated that the queued Alice Edge sign-in completed separately and that the grant for `dunalduck0` / `51274745` was stored and is unexpired. The user's record, not re-checked here, adds the unauthenticated denial HTTP 403, the sign-in page, the device-code screen, approval of code `1C6C-F398`, and that the grant is not revoked. Do not issue another code. Do not copy the grant to Windows. `c2-grants-db` stays up. Do not add a browser screen, a live SDK tool call, or a token display. The `runs` comparison that was queued with the proof is not this version.

### Live text redaction

Keep [v1.3](../versions/design-v1.3.md#live-text-redaction). Records in §3 contain no secret, credential, or token. The approved device code in the Edge proof is a user code, not a grant, and is not displayed.

### Submission and recovery

Keep [v1.2](../versions/design-v1.2.md#submission-and-recovery): one request ID, author-only Stop and Resume, and repair history that survives restart. The shared-entry tool, the retained read, and search cannot perform those controls. Full wording remains there.

- **Proposal:** Before sending, retain an opaque unresolved ID scoped to the author and origin across tabs and browser restarts, not prompt text or credentials. The current in-memory ID disappears on close. Check status through Sessions without submitting. While uncertain, show “Acceptance pending” and prevent a replacement Send. If absent, offer explicit same-ID retry with the original input; never auto-post on reconnect.

### Browser interface

Apply [UI §§3–5](../target/ui-v1.0.md#3-layout-and-navigation) within §1:

- **Decision:** One **Sign in with GitHub** button. Device-code display and polling stay in the [UI target](../target/ui-v1.0.md#3-layout-and-navigation). Unauthenticated visitors cannot read sessions. An unadmitted account sees only a denial. This version adds no screen.
- Home, filters, sidebar, links, theme, and status colours stay as retained in the UI target and v1.1.

## 4. System invariants

Retain [INV-1–INV-8](../target/design-v1.0.md#4-system-invariants). Filters change visibility, never authority.

**INV-3 / INV-7 (this version):** Separate grants and, on a model call, separate clients with `useLoggedInUser: false`. This version makes no model call. Alice cannot use Bob's client, repository, grant, or Bob-only shared entry. Bob cannot receive an entry attributed only to Alice. A missing binding or grant, or a repository mismatch, makes zero SDK, git, and GitHub calls. Admission never exceeds ten verified IDs. Search cannot stop, resume, claim a turn, or change run state, and it writes nothing. The omitted attempt is not a committed entry and is not searchable.

**INV-8:** No unredacted protected value in conversation content, logs, browser history, results, retry state, git, evidence, tool results, remote URLs, git config, credential stores, archive names, or SDK input, including errors. The stored grant remains in Identity-owned PostgreSQL and is not copied between machines. Do not display a token. A bare-URL or prompt-free clone, or a prompt-free push, is not success. A missing callback, a missed tool, an entry mismatch, or the omitted result is a stop, not a second prompt. Those §3 stops are not retries. Leave targets and archives unchanged. Withhold unsafe content without override.

## 5. Non-functional requirements

Retain [security, isolation, capacity and recovery](../target/design-v1.0.md#5-non-functional-requirements), including fail-closed redaction and measured concurrency. A missing, rejected, or 401 grant stops that operation only, does not fall back to host login, and leaves browser controls available. No shared token. A running check does not spend a repair attempt. A fourth needed fix blocks and does not push. A search retry does not write. Proof for this version is offline and synthetic.

## 6. User scenarios

Retain [design §6](../target/design-v1.0.md#6-user-scenarios) and [UI §9](../target/ui-v1.0.md#9-user-scenarios). After sending a message, return home, filter by Me and reopen the bookmarked list on a narrow screen. The saved session opens in another tab with its committed history.

**Decision:** An unauthenticated visitor cannot read sessions. Sign-in, denial, grant, sign-out, revoke, and HTTP 401 follow §3. The completed Edge proof is not repeated.

**Decision:** Alice makes no Bob call and no model call. This version's live result is none. A search term returns only that author's committed entries whose stored body contains the term. An empty term is the existing author query. No match returns none and writes nothing. Alice does not receive an entry attributed only to Bob, and Bob does not receive an entry attributed only to Alice. The omitted attempt is not recalled and is not searchable.

Lose the response after acceptance, close Edge, and return to the original run. Across restarts, distinguish a queued follower from an interrupted head. Stop, drain, and explicit Resume follow §3. Recall an earlier success without repeating it. Retrying the search does not create a run.

**Proposal:** Match browser submissions to committed records and actual SDK sends per attempt. One final row cannot exclude replay. Report missing proof as a blocker. Do not claim provider-side exactly-once execution.

**Decision:** Redaction proof stays the v1.3 canaries: a configured `C2_LITERALS` literal, a distinct unconfigured labeled value, an excerpt cutoff, withholding of malformed text, and absence from the actual SDK request and genuine SDK return. No secrets. This version sends no SDK request.

## 7. Design decisions

Retain [decisions, proposals and Archon comparison](../target/design-v1.0.md#7-design-decisions). Evidence is linked from the §3 decision it supports. Demonstrated: the v1.9 file and permission none, the v1.18 `mismatch`, the v1.19 `omitted` result in [the plan log](../exec-plans/active/plan.md#progress-log), and the completed or stopped actions whose logs the cited versions name. The report demonstrated that the Edge sign-in completed and the grant was stored and unexpired. The HTTP 403 page sequence, code `1C6C-F398`, and "not revoked" are the user's record; this session did not re-check them. `8a4da1b`, `5bba1e3`, and `905d3c4` are the user's publication records; [v1.17 decisions](../versions/decisions.md#v117) approved the failed-check stop, not that id, and this session did not re-check those commits. Device-flow behavior beyond that completed proof is still assumed. SDK option names were verified by inspection of the installed 1.0.34 types, not by a v1.21 callback. The v1.20 offline pass is the user's record, not re-run here. User-code visibility, the output canary, match fields, and case-sensitive containment remain proposals. No page lists memory; that is an inspection of `src/web`, not a live browser proof. The store helper's null-author SQL, case folding, and 21-row cap were inspected. A null author is not a search. Case folding and the cap remain proposals not to adopt.

**Proposal:** An in-memory SDK output canary at `sendAndWait` remains a proposal and is not added. A missing match would be missing evidence, not success.

## 8. Deferred decisions

Keep [member removal and repository disclosure](../target/design-v1.0.md#8-deferred-decisions) open. The completed Edge proof is out of this version. Its queued `runs` comparison is not taken up here. Repeating §1 or §3 is out. Also out: a second live repair, a second shared-entry prompt, GitHub tools, repeating read-by-id as a new feature, update of a shared entry, session notes, any new model tool, a new browser screen, a product fake-client switch, and a live prompt. The target's shared-workspace visibility is not this version's search rule.
