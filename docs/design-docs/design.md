# Archon-Lite design

## 1. Purpose and scope

An engineer signs in with GitHub, opens **Sessions** in Edge and requests a repository change. The agent designs, implements and tests it, then follows the pull request through merge. The engineer can close the browser and return later to see the result or the next action needed. Members can also have the agent build on earlier shared work, their own or another member's.

Deploy on one Ubuntu 26 server with HTTPS and open-source PostgreSQL. GitHub and Copilot remain external dependencies. Sessions is the only browser interface. There are no teams, projects, private sessions or anonymous links.

## 2. Architecture

### 2.1 Component diagram

Arrows point from caller to callee. The five modules inside **Archon-Lite** run in one application server.

```mermaid
flowchart LR
    subgraph App["Archon-Lite"]
        Web
        Identity
        Sessions
        Memory
        Tools["Agent tools"]
    end
    Browser -->|HTTPS| Web
    Web --> Identity
    Web --> Sessions
    Identity -->|Sign-in| GitHub
    Sessions -->|Author credentials| Identity
    Sessions -->|Create or resume session| SDK["Copilot SDK (per user)"]
    SDK -->|Invoke tool| Tools
    Tools --> Sessions
    Tools --> Memory
    Tools -->|Build and test| DevContainer["Dev container"]
    Tools -->|Git and PR operations| GitHub
    Sessions -->|Observe CI and reviews| GitHub
    Sessions --> PG[(PostgreSQL)]
    Memory --> PG
    Identity --> PG
```

### 2.2 Component responsibilities

| Component | What it owns |
|---|---|
| Web | Browser pages, requests, live updates, theme and safe rendering of conversations and artifacts. |
| Identity | GitHub sign-in, roster membership and per-user credentials. |
| Sessions | Turns, history, queued tasks, SDK sessions, Stop, Resume and recovery. Tracks each run's worktree, GitHub actions, PR status and repair attempts. Lists each session's PRs and artifacts. Searches shared history. |
| Memory | Shared entries, attribution and search. Design pending (§8). No run control. |
| Agent tools | Permission checks and execution of SDK tool requests, including worktree edits, builds, tests and GitHub writes. |

### 2.3 Component interactions

| Interaction | Guarantee |
|---|---|
| Web → Identity → GitHub | GitHub verifies the account. Identity checks admission before Web grants access. |
| Web → Sessions | Sessions checks submission and control rights. It acknowledges a task only after committing both message and queued run. |
| Sessions → Identity | Identity resolves the original author's credentials, not the turn holder's. Missing credentials fail the run without fallback. |
| Sessions → Copilot SDK | Sessions registers tools on creation and resume. Each user has a separate `CopilotClient`, SDK sessions and tool bindings. Files in `session-state/<sdk-session-id>/files/` inside that author's Copilot home are shared session artifacts. |
| Copilot SDK → Agent tools | Handlers verify run permissions. The model cannot change the author or expand scope. |
| Agent tools → [Sessions](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/tools/session/query.ts#L199-L251) or [Memory](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/tools/memory.ts#L2206-L2221) | Both modules return stored content and prevent duplicate writes on retry. |
| Agent tools → Dev container | Builds and tests run inside the container. Startup failure blocks execution; no host fallback. |
| Sessions → GitHub | Read CI and reviews for the current PR head. A changed head requires fresh validation. |
| Agent tools → GitHub | Write as the task author. Record intent and outcome through Sessions. Resolve uncertain results before retrying. |
| Identity, Sessions, Memory → PostgreSQL | Only these modules access PostgreSQL, each through its own tables. |

**SDK authentication.** Pass credentials explicitly and [disable host login](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/services/copilot-client.ts#L776-L802) (`useLoggedInUser: false`). When credentials change, retire the old client before assigning new work.

## 3. Functional design

### Shared sessions and memory

#### Who can see and act

Admit members by verified GitHub account ID. Check admission at sign-in, on protected requests and while streaming updates. An unadmitted browser cannot read history, search results or live events. Enforce the ten-account maximum even when two admissions race for the last place.

All admitted members see the same workspace, including retained repository-derived content. There is no repository enrollment step or per-reader GitHub check for stored content. **This assumes contributors may share that content with the whole roster, including future members.** Reading it grants no access to the source repository. Direct GitHub operations use the task author's own permissions.

At most one member holds the turn in a session. Claiming it replaces the previous holder's right to submit, not their control over accepted runs. Only a run's submitter may stop or resume it. New tasks queue in submission order behind active work. Different sessions can progress concurrently.

#### Agent tools

Users request these operations in conversation. The names describe capabilities, not SDK method signatures. Reading is a search by session ID or file path.

| Operation | Sessions | Memory |
|---|---|---|
| **Search** | Find sessions, transcript passages, agent notes and PR links by keywords, by filters such as repository, author, status or date, or both. A session ID pages through its history and lists its files; a file path pages through that file. | Find shared entries by keywords, filters or both. |
| **Write** | Append an agent note to the current session, attributed to the run and its author. | Create or update a shared entry, recording the acting author and source run. |

Sessions supplies the run's identity and scope, not the model. A note cannot impersonate a person, rewrite history, claim a turn, start work or change run state. Apply filters before limiting results. Return shared content only, never raw SQL access, credentials or private execution records. Acknowledge a write only after commit; retrying the same request must not duplicate it.

#### Building on earlier work

Members can ask the agent to build on earlier work, their own or another member's. The agent searches shared sessions, opens the matching ones in full, including their files, and decides what to use. It reports the earlier method, what was delivered and how much carries over to the new task.

The agent can open any artifact, including images and other non-text files that Edge does not display (UI §7). Proposed: non-text files return as binary content if SDK tool results allow it. Opening another member's files needs no credentials, because Sessions reads them on the server. Proposed: building on earlier work never writes to or starts a run in the referenced session.

### Run lifecycle and recovery

Each accepted task creates one run bound to its authenticated author and target repository. Sessions sends the prompt through the author's SDK client and saves progress for replay and recovery. Closing the browser does not interrupt execution.

#### Run states

| Condition | What happens next |
|---|---|
| Queued | The task is durable. It starts when the session and host have capacity. Show the queue rather than silently refusing work. |
| Running | Only the current execution may advance the session. Late callbacks from a stopped or superseded execution cannot commit progress or initiate another action. |
| Waiting | The agent needs the author's answer, a CI result or a required review. Show what's pending. Release execution capacity and the model request. Continue when the answer or result arrives unless stopped. |
| Stopped | The run no longer holds the session. Only its author may resume it, when the session is free. |
| Blocked | Safe progress requires intervention. Show the last confirmed step, reason and next action. Do not loop or silently repeat the task. |
| Finished | Report verified success or a specific failure. An authorization failure identifies the affected service and tells the author how to restore access. |

**Duplicate submission and reconnect.** Repeating the same author's request returns the original run. Reject reuse of the request ID with different content. On reconnect, replay committed updates after the last visible event or reload history if the replay cursor is unavailable.

**Stop and Resume.** The submitter can press **Stop** while a run is running, waiting or blocked. Stop immediately prevents new actions. Cancel execution and pending waits. A late answer, CI result or review cannot restart the run. Record the outcome of any GitHub request already sent. Resume preserves the task, worktree, author and repair history.

**Crash or reboot.** Sessions checks committed progress, the worktree and outstanding actions. Recover eligible runs under the original author. Restore unanswered questions and pending checks or reviews without restarting stopped runs. Reconcile unconfirmed GitHub writes before another mutation.

**Queue after Stop.** Once execution has stopped, start the next queued task in submission order. Stop neither discards other tasks nor lets a resumed run interrupt them.

> **Failure example:** After a lost PR-create response, reconcile by repository, branch and intended change. Continue only with a unique confirmed match; otherwise block rather than duplicate.

### Pull request lifecycle

After local checks pass, the agent uses GitHub tools to push the tested commit and open a PR. Sessions records the repository, PR number and commit SHA. Before each GitHub write, the tool checks that the run may still act and records the intended operation through Sessions. It reports the outcome back to Sessions.

Sessions monitors the PR in the background. If feedback needs a code change, Sessions continues the original author's SDK session with the relevant findings. A new commit on the PR branch (the **head**) needs fresh validation. Never reuse a green CI result from a previous commit.

| What Sessions observes | Response |
|---|---|
| CI is still running or a required reviewer has not approved | Mark the run **waiting**. Show the pending check or review in the session. Release the execution slot and check GitHub again later. |
| CI fails or a reviewer requests an in-scope change | For a code fix, rebuild and retest in the dev container, push to the same PR branch and check CI for the new commit. Answer questions on the PR without an unnecessary commit. |
| A required change is outside the task, or the agent cannot resolve a failure | Mark the run **blocked**. Explain what failed and what someone must do next. A comment cannot authorize a different task, a different account or a change to branch rules. |
| All required checks and reviews pass, no blocking threads remain and branch rules permit merging | The merge tool rechecks these conditions and requests a merge with the tested head SHA. Report success only when GitHub confirms that the PR merged with that head. |

**Why send the SHA?** A merge request naming tested head `A` cannot merge changed head `B`. Reconcile `B` or a lost response before any retry.

#### When does the agent stop trying to fix the PR?

The agent gets **up to three automatic repair attempts per PR**, shared across CI and review failures. One pass may fix several related problems. Polling, waiting, restart and a new commit do not reset the count.

If the third fix passes CI but needs review, wait. A fourth fix blocks the run.

### Browser interface

The [UI design](ui.md) defines the Sessions pages, theme, artifact browsing and rendering safety.

## 4. System invariants

These rules hold across components, including during retries, handoffs and recovery.

| ID | What must always hold |
|---|---|
| INV-1 · Shared workspace | Every admitted member can read every session and shared memory entry and list every artifact. Only the turn holder can submit a task. Only the submitter can stop or resume their run. |
| INV-2 · Independence | Lite imports no Archon code, history, schemas, containers or runtime. Neither build nor runtime depends on Azure services, SDKs, credentials or private feeds. |
| INV-3 · Authorship | A run stays bound to its original author and repository. Use only that author's GitHub credentials and per-user Copilot client, including after restart. |
| INV-4 · Durability | Disconnecting does not stop work. Recover committed progress or explain the blocker. Stopped runs stay stopped. Never blindly repeat an uncertain external write. |
| INV-5 · Delivery | Automate routine delivery without extra approvals. Merge only the tested commit when GitHub's required checks, reviews and branch rules permit it. |
| INV-6 · Isolation | Local builds and tests run only in a dev container, without host control sockets, credentials or other runs' worktrees. |
| INV-7 · Admission | Admit at most ten GitHub accounts. Start with two until the workspace owner approves expansion. |
| INV-8 · Redaction | Redact secrets once, as content enters Archon-Lite, before it is stored in PostgreSQL or written to logs. Conversations and live updates show only that redacted content. If redaction fails, withhold the content. No user override. Artifact files are never redacted, in Edge or for the agent; Sessions stores which file the agent opened, not its content. |

## 5. Non-functional requirements

### Security and isolation

- **Credentials.** GitHub sign-in, Copilot access and repository write permission are distinct. Use the author's grant at the relevant operation. No speculative login prompt or fallback account. If a service rejects authorization, stop the affected work and show a redacted, service-specific error. Browser controls remain available without a working model.
- **Untrusted material.** Repository files, CI logs, PR comments, shared notes, earlier sessions and their files, and retrieved memory can inform a response. They cannot authorize tools, redirect a write, change the actor or relax merge rules.
- **Isolation.** Preserve edits in the worktree. Use a disposable, non-root dev container with a fixed trusted image, bounded resources and restricted networking. Deny access to private services. Reject arbitrary repository-supplied container configurations. If startup fails, block rather than execute on the host.
- **Disclosure.** Keep operational state and raw SDK errors out of shared history.

### Development verification

Keep Linux CI browser checks scripted. For development, patch a pinned isolated Ubuntu directory from the sole Windows worktree. From the first Session shell, one Windows Copilot Desktop subagent drives a disposable Edge profile and inspects that run over SSH, retaining state for predefined and adaptive checks. The [SSH probe](edge-ssh-probe.md) proves only nonce-to-click pairing.

### Capacity and recovery

- **Capacity.** Choose concurrency from measured host capacity. There is no fixed product-wide run count or elapsed-time cutoff. Bound individual commands and workloads; do not expire a recoverable run merely because it waited for review.
- **Operations.** Expose only HTTPS; keep PostgreSQL and container controls private. Back up database, worktrees and deployment keys. Test restoration and reconcile GitHub effects before writes. One host supplies restart recovery, not availability.

Verify per-user identity and credential isolation before enabling unattended writes. Suspend admissions and GitHub writes if isolation or attribution fails. Record outcomes, interruptions, required reviews and blockers before setting targets.

## 6. User scenarios (acceptance criteria)

| Scenario | Actor or event | Preconditions | Action | Expected observable result |
|---|---|---|---|---|
| S-1 · Isolated coding check | Authorized operator | Owned worktree and disposable fixture | Interrupt or invalidate a bounded brokered check. | Return the expected result, touch no unrelated work, and reap owned resources. |
| S-2 · Safe Session work | Alice | Valid login and repository rights | Create, reopen, send, Stop, edit or attach. | Only permitted work occurs; redacted history, fences and durable edits survive revocation and restart. |
| S-3 · Shared history and Memory | Alice | Eligible session and shared records | Search, read, supersede or tombstone. | Return bounded cited results; never revive or disclose stale or ineligible lineage. |
| S-4 · Reviewed PR delivery | Session PR coordinator | Confirmed assignment and draft PR | Inspect CI and feedback, fix or stop. | Use the assigned actor and one reviewed push path; report uncertain authority or effect. |
| S-5 · Host recovery | Host or loss event | Persisted state and marker | Restart, recover or lose the daemon. | Fail unsafe state closed, preserve isolation and valid state, and revive no old grant or resource. |
| S-6 · Queued task and Stop | Bob | Alice is running | Submit Bob's task, then Alice stops. | Bob cannot stop Alice; his task waits durably, then starts in order with its own author. |
| S-7 · Credential and recovery isolation | Alice and Bob | Alice loses access; Bob runs; host restarts | Alice calls the SDK; operator restarts. | Alice fails without host login, Bob continues, stale callbacks cannot write, and queued work recovers. |
| S-8 · Tested-head merge and repair bound | Session | CI/review feedback; head may change; response may be lost | Fix, wait, Ready and merge the tested head. | Merge only that head, reconcile uncertainty, wait after a third passing fix, and block before a fourth repair. |
| S-9 · Safe artifact browsing | Bob | Admitted browser, Markdown/HTML artifacts, escaping path | Browse and open files, then request the escaping path. | Render safely in a tab, load no remote resources or scripts, return not found, and keep conversation text redacted. |
| S-10 · Session navigation and sign-out | Alice | Two tabs, OS theme change, active task | Filter, open another tab, change theme and sign out. | Preserve URL filters, update without reload, end only this sign-in and keep admitted task access. |
| S-11 · Admission and removal | Visitor and Alice | Visitor is absent; Alice can be removed | Read, subscribe and hold a stream. | Deny the visitor, close Alice on removal, reject the eleventh account and keep the initial two-account roster. |
| S-12 · Dev-container loss and failure | Bob | Edits survive; container/image fails | Run the check again. | Replace with a credential-free isolated container or block; never use the host or another worktree. |
| S-13 · Idempotent Session note and Memory query | Alice | Eligible records exist | Retry an attributed note, then query Memory by author. | Return cited eligible results without duplicate notes, new runs or filter-then-limit errors. |
| S-14 · Confined testing driver | Operator | Disposable fixture and channel | Choose typed observations and an action, then interrupt. | Retain state, reject unsafe requests, stay isolated and reap owned processes. |
| S-15 · Architecture boundary probe | Verifier | A wrong owner, importer or config path | Run the focused structural fixture. | Reject the invalid boundary with rule and location; preserve valid owner behavior. |

## 7. Design decisions

**One application server.** Sessions keeps working after the browser disconnects and recovers saved progress after restart. Neither requires a separate job service.

**Proposed, not required:** TypeScript on Node.js, server-rendered HTML, server-sent events and PR polling.

Component interactions link [Archon at `e2ca482`](https://github.com/health-futures/archon/tree/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c) evidence without making it a source, runtime or build dependency.

**Search (keywords and filters).** Searches apply filters first, then rank matches by BM25 keyword relevance; filters alone return newest first. BM25 comes from the open-source [pg_textsearch](https://github.com/timescale/pg_textsearch) extension (proposed). It indexes text after INV-8 redaction inside PostgreSQL, so search calls no outside service and needs no credentials. **To verify:** pg_textsearch needs PostgreSQL 17 or later.

[Comparison with Archon](archon-comparison.md): Archon's code informs these decisions; Lite has not yet demonstrated them.

## 8. Deferred decisions

- [Member removal](https://github.com/dunalduck0/archon-lite/issues/56): decide what happens to queued, active and waiting work before the first planned removal. Neither continuation nor automatic cancellation is assumed here.
- [Repository-derived content](https://github.com/dunalduck0/archon-lite/issues/57): revisit the shared audience if the roster or repositories no longer support the disclosure assumption. No additional access model is part of this release.
- Memory design: what memory holds and how entries are written awaits the user's research. Until then §3 fixes only search and write.
