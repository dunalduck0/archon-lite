# Archon-Lite design

**Design draft · First self-hosted release**

This draft defines behavior and component contracts. UX and implementation planning are deferred.

## 1. Purpose and scope

An engineer signs in with GitHub, opens **Sessions** in Edge and requests a repository change. The agent designs, implements and tests it, then follows the pull request through merge. The engineer can close the browser and return later to see the result or the next action needed.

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
| Web | Browser requests, responses and live updates. |
| Identity | GitHub sign-in, roster membership and per-user credentials. |
| Sessions | Turns, history, queued tasks, SDK sessions, Stop, Resume and recovery. Tracks each run's worktree, GitHub actions, PR status and repair attempts. |
| Memory | Shared entries, attribution, search and structured queries. No run control. |
| Agent tools | Permission checks and execution of SDK tool requests, including worktree edits, builds, tests and GitHub writes. |

### 2.3 Component interactions

| Interaction | Guarantee |
|---|---|
| Web → Identity → GitHub | GitHub verifies the account. Identity checks admission before Web grants access. |
| Web → Sessions | Sessions checks submission and control rights. It acknowledges a task only after committing both message and queued run. |
| Sessions → Identity | Identity resolves the original author's credentials, not the turn holder's. Missing credentials fail the run without fallback. |
| Sessions → Copilot SDK | Sessions registers tools on creation and resume. Each user has a separate `CopilotClient`, SDK sessions, private files and tool bindings. |
| Copilot SDK → Agent tools | Handlers verify run permissions. The model cannot change the author or expand scope. |
| Agent tools → [Sessions](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/tools/session/query.ts#L199-L251) or [Memory](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/tools/memory.ts#L2206-L2221) | Both modules return redacted results and prevent duplicate writes on retry. |
| Agent tools → Dev container | Builds and tests run inside the container. Startup failure blocks execution; no host fallback. |
| Sessions → GitHub | Read CI and reviews for the current PR head. A changed head requires fresh validation. |
| Agent tools → GitHub | Write as the task author. Record intent and outcome through Sessions. Resolve uncertain results before retrying. |
| Identity, Sessions, Memory → PostgreSQL | Only these modules access PostgreSQL, each through its own tables. |

**SDK authentication.** Pass credentials explicitly and [disable host login](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/services/copilot-client.ts#L776-L802) (`useLoggedInUser: false`). When credentials change, retire the old client before assigning new work.

## 3. Functional design

### Shared sessions and memory

#### Who can see and act

Admit members by verified GitHub account ID. Check admission at sign-in, on protected requests and while streaming updates. An unadmitted browser cannot read history, search results or live events. Enforce the ten-account maximum even when two admissions race for the last place.

All admitted members see the same redacted workspace, including retained repository-derived content. There is no repository enrollment step or per-reader GitHub check for stored content. **This assumes contributors may share that content with the whole roster, including future members.** Reading it grants no access to the source repository. Direct GitHub operations use the task author's own permissions.

At most one member holds the turn in a session. Claiming it replaces the previous holder's right to submit, not their control over accepted runs. Only a run's submitter may stop or resume it. New tasks queue in submission order behind active work. Different sessions can progress concurrently.

#### Agent tools

Users request these operations in conversation. The names describe capabilities, not SDK method signatures.

| Operation | Sessions | Memory |
|---|---|---|
| **Search** | Find sessions and transcript passages by text. | Find shared entries by text. |
| **Query** | List sessions by structured filters such as repository, status or date. | List entries by filters such as author or date, without requiring a text search. |
| **Read** | Retrieve a session or a bounded portion of its history by ID. | Retrieve an entry and its attribution by ID. |
| **Write** | Append an agent note to the current session, attributed to the run and its author. | Create or update a shared entry, recording the acting author and source run. |

Sessions supplies the run's identity and scope, not the model. A note cannot impersonate a person, rewrite history, claim a turn, start work or change run state. Apply filters before limiting results. Return shared content only, never raw SQL access, credentials or private execution records. Acknowledge a write only after commit; retrying the same request must not duplicate it.

### Run lifecycle and recovery

Each accepted task creates one run bound to its authenticated author and target repository. Sessions sends the prompt through the author's SDK client and saves progress for replay and recovery. Closing the browser does not interrupt execution.

#### SDK session reuse

**Finish one send before the next.** Serialize sends within a session. Wait for successful SDK completion and idle, and for all tracked tool requests, handlers, asynchronous continuations and queued or in-flight stream processing to finish. A timeout is not cancellation.

**Reuse the same idle SDK session and tool handlers** for a compatible follow-up by the same authorized author, even after browser reconnect. Recheck credentials, repository and worktree, context, model, instructions and tools. Replaying history into a new session is not reuse. A change in access to a repository cited only in shared history does not by itself invalidate the session.

**Fence each action, not the handler.** Give each send a new execution generation. Reject stale callbacks and calls outside an active send. Capture the author and generation before any wait and recheck them and permission for the actual operation at dispatch and before accepting the result. An earlier action cannot borrow a later send's authority to update a memory revision or push a different commit or target. Ordinary sends require neither tool replacement nor a turn ID on every SDK callback or a guarantee about all future callbacks.

Retire the live SDK session on Stop, revoked access, interruption, author handoff, incompatibility or uncertain settlement. Discard stale results. Resume or recovery preserves the run, not the interrupted execution's authority. Rebuild under the original author's current permissions before continuing that run.

#### Run states

| Condition | What happens next |
|---|---|
| Queued | The task is durable. It starts when the session and host have capacity. Show the queue rather than silently refusing work. |
| Running | Only the current execution may advance the session. Late callbacks from a stopped or superseded execution cannot commit progress or initiate another action. |
| Waiting | The agent needs a user's answer, a CI result or a required review. Show what's pending. Release execution capacity and the model request. Continue when the answer or result arrives unless stopped. |
| Stopped | The run no longer holds the session. Only its author may resume it, when the session is free. |
| Blocked | Safe progress requires intervention. Show the last confirmed step, reason and next action. Do not loop or silently repeat the task. |
| Finished | Report verified success or a specific failure. An authorization failure identifies the affected service and tells the author how to restore access. |

**Duplicate submission and reconnect.** Repeating the same author's request returns the original run. Reject reuse of the request ID with different content. On reconnect, replay committed updates after the last visible event or reload history if the replay cursor is unavailable.

**Stop and Resume.** The submitter can press **Stop** while a run is running, waiting or blocked. Stop immediately prevents new actions. Cancel execution and pending waits. A late answer, CI result or review cannot restart the run. Record the outcome of any GitHub request already sent. Resume preserves the task, worktree, author and repair history.

**Crash or reboot.** Sessions checks committed progress, the worktree and outstanding actions. Recover eligible runs under the original author. Restore unanswered questions and pending checks or reviews without restarting stopped runs. Reconcile unconfirmed GitHub writes before another mutation.

**Queue after Stop.** Once execution has stopped, start the next queued task in submission order. Stop neither discards other tasks nor lets a resumed run interrupt them.

> **Failure example:** GitHub creates a PR, but the server crashes before saving the response. On restart, look for the PR associated with this run's repository, branch and intended change. Continue with the confirmed match. If the outcome is ambiguous, block rather than open a second PR.

### Pull request lifecycle

After local checks pass, the agent uses GitHub tools to push the tested commit and open a PR. Sessions records the repository, PR number and commit SHA. Before each GitHub write, the tool checks that the run may still act and records the intended operation through Sessions. It reports the outcome back to Sessions.

Sessions monitors the PR in the background. If feedback needs a code change, Sessions continues the original author's SDK session with the relevant findings. A new commit on the PR branch (the **head**) needs fresh validation. Never reuse a green CI result from a previous commit.

| What Sessions observes | Response |
|---|---|
| CI is still running or a required reviewer has not approved | Mark the run **waiting**. Show the pending check or review in the session. Release the execution slot and check GitHub again later. |
| CI fails or a reviewer requests an in-scope change | For a code fix, rebuild and retest in the dev container, push to the same PR branch and check CI for the new commit. Answer questions on the PR without an unnecessary commit. |
| A required change is outside the task, or the agent cannot resolve a failure | Mark the run **blocked**. Explain what failed and what someone must do next. A comment cannot authorize a different task, a different account or a change to branch rules. |
| All required checks and reviews pass, no blocking threads remain and branch rules permit merging | The merge tool rechecks these conditions and requests a merge with the tested head SHA. Report success only when GitHub confirms that the PR merged with that head. |

**Why send the SHA?** If CI passes for `A` but someone pushes `B` before merge, GitHub rejects the request naming `A`. Reassess `B`. If the response was lost instead, check whether GitHub merged the PR before retrying.

#### When does the agent stop trying to fix the PR?

The agent gets **up to three automatic repair attempts**. The proposed rule is to count attempts per PR, shared across CI failures and review feedback. One pass can fix several related problems. Seeing the same failure again while polling does not trigger another pass. Waiting, restarting the server or pushing a new commit does not reset the count.

If the third fix passes CI but needs human review, Sessions waits for approval and the PR can still merge. If a fourth fix is needed, Sessions blocks the run and reports the remaining failure.

## 4. System invariants

These rules hold across components, including during retries, handoffs and recovery.

| ID | What must always hold |
|---|---|
| INV-1 · Shared workspace | Every admitted member can read every session and shared memory entry. Only the turn holder can submit a task. Only the submitter can stop or resume their run. |
| INV-2 · Independence | Lite imports no Archon code, history, schemas, containers or runtime. Neither build nor runtime depends on Azure services, SDKs, credentials or private feeds. |
| INV-3 · Authorship | A run stays bound to its original author and repository. Use only that author's GitHub credentials and per-user Copilot client, including after restart. |
| INV-4 · Durability | Disconnecting does not stop work. Recover committed progress or explain the blocker. Stopped runs stay stopped. Never blindly repeat an uncertain external write. |
| INV-5 · Delivery | Automate routine delivery without extra approvals. Merge only the tested commit when GitHub's required checks, reviews and branch rules permit it. |
| INV-6 · Isolation | Local builds and tests run only in a dev container, without host control sockets, credentials or other runs' worktrees. |
| INV-7 · Admission | Admit at most ten GitHub accounts. Start with two until the workspace owner approves expansion. |
| INV-8 · Redaction | Redact secrets before storing content in PostgreSQL, writing logs or displaying output. If redaction fails, withhold the content. No user override. |

## 5. Non-functional requirements

### Security and isolation

- **Credentials.** GitHub sign-in, Copilot access and repository write permission are distinct. Use the author's grant at the relevant operation. No speculative login prompt or fallback account. If a service rejects authorization, stop the affected work and show a redacted, service-specific error. Browser controls remain available without a working model.
- **Untrusted material.** Repository files, CI logs, PR comments, shared notes and retrieved memory can inform a response. They cannot authorize tools, redirect a write, change the actor or relax merge rules.
- **Isolation.** Preserve edits in the worktree. Use a disposable, non-root dev container with a fixed trusted image, bounded resources and restricted networking. Deny access to private services. Reject arbitrary repository-supplied container configurations. If startup fails, block rather than execute on the host.
- **Disclosure.** Keep operational state and raw SDK errors out of shared history.

### Capacity and recovery

- **Capacity.** Choose concurrency from measured host capacity. There is no fixed product-wide run count or elapsed-time cutoff. Bound individual commands and workloads; do not expire a recoverable run merely because it waited for review.
- **Operations.** Expose only HTTPS. Keep PostgreSQL and container controls private. Back up the database, essential worktrees and protected deployment keys. Test restoration and reconcile outstanding GitHub effects before resuming writes. A single host provides restart recovery, not high availability.

Verify per-user identity and credential isolation before enabling unattended writes. Suspend admissions and GitHub writes if isolation or attribution fails. Record outcomes, interruptions, required reviews and blockers before setting targets.

## 6. User scenarios

| Scenario | Expected behavior |
|---|---|
| Alice and Bob open the same session in Edge on a fresh Ubuntu installation without Azure or Archon. | They see the same task and history. A non-member cannot read or subscribe. |
| Bob claims the turn while Alice's task is running and submits his own. | Bob's task queues. He cannot stop Alice's run. Her PR updates still use her account, including after restart. |
| Alice presses Stop while the agent is waiting for her answer. Bob's task is queued. | Bob's task starts once Alice's run stops. Alice can resume later when the session is free. |
| Alice loses Copilot access while Bob is working in another session. | Alice's next SDK call fails. Bob's separate client continues working. Neither falls back to the host login. |
| Alice asks the agent to find an earlier decision, record it and list her memory entries. | The agent can search, query, read and write in both domains. Retrying a session note creates no duplicate or new run. Filtering Memory by author needs no search term. |
| Alice closes Edge during a task. Later the server restarts or the host reboots. | Closing Edge does not stop work. Recovery preserves authorship and queued tasks. Stopped runs stay stopped. Stale callbacks cannot write. |
| Bob resumes work after the dev container was removed. | His edits survive. Builds and tests use a new isolated container without credentials or other worktrees. If startup fails, execution blocks instead of falling back to the host. |
| Alice's PR fails CI and a reviewer requests changes. | The agent fixes the same PR and merges when GitHub permits. Required review leaves capacity for other work. If a fourth repair is needed, Alice sees a blocker. |
| Someone pushes a new commit before merge, or GitHub's response is lost. | The agent never merges an unverified commit. It checks the remote outcome before retrying or reports a blocker. No duplicate or wrongly attributed write occurs. |

## 7. Design decisions

**One application server.** Sessions keeps working after the browser disconnects and recovers saved progress after restart. Neither requires a separate job service.

**Proposed, not required:** TypeScript on Node.js, server-rendered HTML, server-sent events, PostgreSQL full-text search and PR polling.

### Comparison with Archon

[Archon at `e2ca482`](https://github.com/health-futures/archon/tree/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c) informs these design choices. Lite must still verify them with its own credentials, host and SDK version.

| Decision | How Archon works | What Archon-Lite retains or changes |
|---|---|---|
| One application server | Archon's [chat route sends the prompt to the SDK](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/routes/chat.ts#L7807). Its server starts [PR observation](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/server.ts#L2497) and [session recovery](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/server.ts#L2680). | Sessions owns this work inside the application server. Prove that browser disconnects do not stop execution and server restarts recover it safely. |
| Sharing and identity | Archon separates [session read access](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/services/session-access.ts#L210) from [the current poster](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/services/session-poster-state.ts#L210). | One shared audience. Persist the author of each accepted task independently of later turn claims. |
| Per-user execution | Archon [tests refusal of shared credentials after revocation](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/services/__tests__/copilot-client.test.ts#L969) and separately [checks GitHub continuations](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/services/github-auth-continuation.ts#L238-L270). | Require per-user SDK clients for all runs. Verify Copilot access and GitHub write permissions independently. |
| Agent data access | Archon offers [session queries](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/tools/session/query.ts#L199), [attributed Arc notes](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/tools/session/arc-notes.ts#L46-L62) and [filtered memory lists](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/tools/memory.ts#L2250-L2276). | Adapt the note pattern to the current session without introducing Arcs. Store shared memory in PostgreSQL; structured query does not require a SQL tool. |
| Execution isolation | Archon separates [Git checkout](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/tools/repo.ts#L1913) from [dev container execution](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/tools/devcontainer.ts#L366-L379). | The worktree holds source changes. All local builds and tests run in the dev container. |
| Recovery and delivery | Archon separates [boot reconciliation from retry](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/services/recovery/process-lifecycle.ts#L30-L77), [bounds PR recovery](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/services/pr-observation.ts#L247-L269), [tests duplicate suppression](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/services/__tests__/pr-observation.test.ts#L274-L300) and [pins merge to a head](https://github.com/health-futures/archon/blob/e2ca48292d12b9bfaac4add80e2c6d9f901cbd3c/server/src/tools/github-pr/pr-crud.ts#L854-L873). | Apply the repair budget to both CI and review feedback. Verify the entire path through merge, including uncertain outcomes. |

## 8. Deferred decisions

- [Member removal](https://github.com/dunalduck0/archon-lite/issues/56): decide what happens to queued, active and waiting work before the first planned removal. Neither continuation nor automatic cancellation is assumed here.
- [Repository-derived content](https://github.com/dunalduck0/archon-lite/issues/57): revisit the shared audience if the roster or repositories no longer support the disclosure assumption. No additional access model is part of this release.
