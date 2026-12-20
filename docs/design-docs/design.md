# Archon-Lite design

**v1.3 · Live text redaction · retains [v1.2](../versions/design-v1.2.md) and [v1.1](../versions/design-v1.1.md)**

## 1. Purpose and scope

Send text, close Edge and return after a restart to see what finished, what is pending and what needs action without silently repeating work. The immutable [design](../target/design-v1.0.md) and [UI](../target/ui-v1.0.md) remain incorporated in full, including proposal status. Preserve earlier modes and tests. No new stand-ins, credential handling, shared credential use, external OAuth/GitHub or Git actions. Simulations are regression evidence only. No conformance claim.

## 2. Architecture

### 2.1 Component diagram

Retain the [five-module diagram](../target/design-v1.0.md#21-component-diagram) and single application server. Its external arrows describe the destination, not live access.

### 2.2 Component responsibilities

Keep the [component table](../target/design-v1.0.md#22-component-responsibilities). Web renders home from Sessions data; Identity owns admission. Memory and Agent tools have no new role.

### 2.3 Component interactions

Keep [all contracts](../target/design-v1.0.md#23-component-interactions). Web never queries PostgreSQL directly. The only permitted live SDK path is isolated single-user text without tools.

## 3. Functional design

Retain [shared sessions and memory, run lifecycle and recovery, and PR lifecycle](../target/design-v1.0.md#3-functional-design). Apply these rules to existing single-user live text:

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

- Put **New session** above the actual main list of all sessions, not just sidebar recents. Submit through Sessions; only committed work counts as accepted.
- Show title, creator, participant avatars, run state, last activity and state-coloured PR marks where present. Display stored instants once in UTC, without relabelling local time or duplicating offsets.
- Sort by last activity (newest first by default), creation or title in either direction. Combine single-member Creator and Participant filters, each with **Me**. Participants submitted a task, including the creator. Preserve selections in the URL.
- Keep a collapsible left sidebar across pages. On narrow screens use a compact header and toggle with one content column. Keep home and member controls reachable. Use native links for sessions, PRs and openable files, preserving bookmarks, context menus and middle-click.
- The bottom avatar menu shows login, Theme and Sign out. Keep theme choice at sign-in. Default to System; follow OS changes, remember Light/Dark overrides per browser and sync tabs without flashing. Meet WCAG AA text contrast in both palettes. Pair status text with green for passing/merged, red for failing and amber for running.

## 4. System invariants

Retain [INV-1–INV-8](../target/design-v1.0.md#4-system-invariants). Filters change visibility, never authority.

**INV-8 (proxy-approved live scope):** No unredacted protected value in PostgreSQL, logs, browser history, displayed results, retry state or later SDK input. This includes errors and observations. No new stand-ins, credentials, `ask_user`, PRs or reviews. Leave targets and archives unchanged.

## 5. Non-functional requirements

Retain [security, isolation, capacity and recovery](../target/design-v1.0.md#5-non-functional-requirements), including fail-closed redaction and measured concurrency.

## 6. User scenarios

Retain [design §6](../target/design-v1.0.md#6-user-scenarios) and [UI §9](../target/ui-v1.0.md#9-user-scenarios). After sending a message, return home, filter by Me and reopen the bookmarked list on a narrow screen. The saved session opens in another tab with its committed history.

Lose the response after acceptance, close Edge during work and return to the original run. Show progress while disconnected. Across server and database restarts, distinguish a queued follower from an interrupted head. Stop the head, let the queue drain and explicitly Resume. Recall a detail from an earlier successful exchange without repeating it in the follow-up.

**Proposal:** Match real browser submissions and controls to committed request, session, author, version, order and reply records plus actual SDK sends per attempt. One final row alone cannot exclude replay. Require no extra dispatch on retry or recovery and no stale reply. Report unfinished observations as pending, missing proof or required intervention as a blocker with reason and next action. Do not claim provider-side exactly-once execution.

Use only harmless generated canaries, never secrets. Send an unlabeled literal actually configured in `C2_LITERALS` and a distinct, unconfigured labeled value. Cross an excerpt cutoff so checking only the snippet would expose a prefix. Confirm both kinds are absent from the actual SDK request and redacted on genuine SDK return, including after reopening, retry and follow-up. Send malformed text through the real checker and confirm withholding, not just transport rejection.

## 7. Design decisions

Retain [decisions, proposals and Archon comparison](../target/design-v1.0.md#7-design-decisions). The [Edge probe](edge-ssh-probe.md) demonstrated browser control and separate SSH access. [M-13](../versions/plan-v1.1.md#progress-log) demonstrated protected native return, successful reply/recall and database correlation. [M-14](../versions/plan-v1.2.md#progress-log) demonstrated interrupted continuity without observed replay, not live canary coverage. `live` identifies the isolated application author, not a verified external account or cross-user isolation.

**Proposal:** Ask the SDK to assemble a harmless output canary from separate safe fragments. Compare in memory at the actual `sendAndWait` request and response so a sanitized echo cannot pass as output redaction. If the reply lacks the intended match, report missing evidence, not success.

## 8. Deferred decisions

Keep [member removal and repository disclosure](../target/design-v1.0.md#8-deferred-decisions) open.
