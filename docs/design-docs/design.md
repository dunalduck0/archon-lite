# Archon-Lite design

## Scope and assumptions

**Success looks like this:** sign in, open a Session on a repository, ask for a fix, inspect the diff and see an approved check run. Close the browser and continue the conversation. If you press **Stop** instead, the work already on disk and the conversation survive, but nothing still waiting to run gets to proceed on the old authority. Reopening shows what finished, what was interrupted and what needs checking.

### Decisions

- One always-on Ubuntu 26 Server runs one TypeScript/Node daemon using the Copilot SDK, native PostgreSQL with pgvector, and rootless Docker. One lightweight Session UI uses LAN/Tailscale HTTPS. No teams, projects, private Sessions, other application tabs, Azure infrastructure dependency or Kubernetes.
- Every user must sign in through GitHub OAuth, including over Tailscale. The operator registers up to ten GitHub accounts by stable numeric GitHub ID. Deny unlisted accounts. No automatic enrollment, network bypass or separate password system.
- All current members share one audience. They retain access through the agent to shared Sessions and saved Memory even after GitHub repository access changes. Local retrieval needs neither repository permission nor a live worktree. Removal from the operator's list ends that user's access and pending authority.
- A Copilot subscription is not a login requirement. Interactive AI uses the authenticated message sender. Automatic reviews and private Memory extraction retain the originating sender. Scheduled or unattended AI requires a valid grant for the initiating user: for PR maintenance, the sender who assigned the work. Routine PR polling uses GitHub APIs without model calls.
- Every AI call needs an identified, currently authorized user. Copilot uses that user's own GitHub user token and subscription. Never borrow credentials, use a shared account or run unattributed jobs, including bulk re-embedding.
- The operator registers users, not repositories. GitHub is authoritative for the acting user's effective permissions on the exact repository and operation, including token and GitHub App restrictions. Archon-Lite has no separate repository allowlist or admission and revocation process. Explicit Session attachment binds an immutable GitHub repository ID, not permission. Shared records confer no live access.
- History, indexing, ranking, worktrees and check execution stay local. Inference and embedding requests send selected text off-host. GitHub handles authentication, repository access and remote Git/PR state. An offline workspace does **not** mean an offline service.
- People ask the agent in conversation to search Sessions or Memory and to change Memory. Only agents invoke tools. Navigating Sessions, reading history, sending prompts and pressing Stop are ordinary browser actions, not tool calls.
- Keep a clean coding conversation live across ordinary turns. Use explicit tools, isolated worktrees and approved checks. Automatic Memory extraction runs privately after successful coding turns.
- When assigned work calls for a PR, the Session automatically opens its own **draft PR** within task scope using the initiating user's current effective GitHub permissions. On success it immediately tracks and maintains the PR using the identity GitHub returns (flow 6). No separate instruction, approval, confirmation, follow-up lookup or activation is required. V1 handles only PRs the Session opens. Attaching a repository does not adopt any PR.
- The only automatic GitHub writes are reviewed conditional pushes to the Session's own feature branch (flow 5), draft creation and scoped feedback replies on that PR (flow 6). Interactive coding can still make intermediate pushes without a PR. Unattended fixes use the same push gate, without per-push human approval. Evaluate every update; feedback grants no authority. Never automatically merge or deploy. Merge authority is separate.

### Assumptions and boundaries

**One audience:** members are responsible for bringing only repositories and content suitable for every registered member. Registration grants access to existing shared records, not just future ones. If audiences differ, restrict membership or separate instances rather than add per-Session permissions.

**Trust boundary:** the host, operator, daemon, SDK runtime and broker-controlled Git administration are trusted. Models, repository files, generated changes, check output, PR feedback and retrieved text are not. The SDK process is not a sandbox.

This is a **target**, not a claim of enforcement. Existing validation, redaction and partial storage for Sessions, candidates, leases and PR monitoring offer reusable primitives, not a complete coding loop or required schema. **The decomposition, mechanisms and defaults below are proposals** for meeting the decisions above. Search, Memory, Git push and monitoring can be unavailable without blocking local coding. Show the limitation; a missing safety boundary blocks the operation it protects.

**Deferred:** backup, disaster recovery and verified restoration. Development host, disk or key loss can cost all history, Memory, PR bindings and unpushed work. Ordinary process restart assumes intact local state.

**Repository knowledge (proposal).** This document is the canonical record of product decisions, boundaries and their rationale. The agent map stays a short table of contents: what the product is, where design, verification and execution state live, and the review and delivery policy. It links here rather than restating rules, because copies drift. Decisions settled in conversation belong here, not only in chat.

## Target directory tree

```text
src/
  app/                    # service entry, configuration, HTTPS-facing Session UI/API and stream
  orchestrator/           # Session turns, Stop, context, reviews and Git push gate
    sdk-client.ts         # live coding instance and isolated SDK roles
  sandbox/                # host Git broker, file edits, rootless check runner
  search/                 # Session and Memory retrieval, Memory revisions, embedding worker
  pr-clock/               # Session-created PR polling, change detection and pending deliveries
  auth/                   # GitHub sign-in, credentials and live authorization
  storage/                # private PostgreSQL access, transactions and instance lock
  shared/                 # inert value types, validation and credential detection
db/migrations/            # schema and grants
docker/workspace/         # pinned check environment and operator preparation recipe
deploy/                   # systemd, TLS proxy and native database configuration
```

## Component dependency diagram

Arrows point from allowed importer to dependency. The browser submits messages and Session controls. Only the Session coordinator calls search and Memory services, including background indexing. Search uses authentication to verify current membership and resolve provider credentials, not to check repository permissions.

```mermaid
flowchart TD
  daemon-app --> pr-clock & agent-orchestrator & sandbox-broker
  daemon-app --> auth-principal & storage-core & shared-kernel
  pr-clock --> agent-orchestrator & auth-principal & storage-core & shared-kernel
  agent-orchestrator --> sandbox-broker & shared-search & auth-principal & storage-core & shared-kernel
  sandbox-broker --> auth-principal & shared-kernel
  shared-search --> auth-principal & storage-core & shared-kernel
  auth-principal --> storage-core & shared-kernel
  storage-core --> shared-kernel
```

## Components and contracts

IDs retain their meaning for continuing responsibilities. The web interface belongs to the daemon; turn coordination belongs to the orchestrator; Memory policy sits beside retrieval. These are modules in one process, not separately deployed services.

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-10 | daemon-app | `src/app/` | None | Validate the operator's list of at most ten numeric GitHub user IDs and acquire exclusive storage ownership. Serve sign-in; require current authenticated membership for Session list/history/stream, repository attachment, prompt, Stop and maintenance revocation. Show PR notifications in the Session. No PR attachment, search, Memory management or tool invocation UI/API. Reject unsafe origins, flagged prompts and stale decisions. |
| C-06 | agent-orchestrator | `src/orchestrator/` | daemon-app, pr-clock | Accept a current member's authenticated message or granted delivery for one Session; return turn ID, live/rebuilt mode and progress. Bind AI to the initiating user and tools separately to intent and capabilities. Allow local retrieval without a worktree. Automatically open the assigned draft and use the returned PR identity immediately for monitoring and bounded maintenance (flow 6). Evaluate updates, send scoped GitHub replies and recheck authority before every effect. Handle Stop, both reviews and the single Git push gate for interactive turns and unattended fixes (flow 5). Report busy, denied, interrupted, blocked or incomplete review or unknown outcome rather than resending. |
| C-04 | sandbox-broker | `src/sandbox/` | daemon-app, agent-orchestrator | One broker exposes separate capabilities. daemon-app receives only startup quiescing and worktree reconciliation; it cannot obtain or invoke Git push. Only agent-orchestrator can request turn operations or the reviewed conditional push (flow 5). For a current fenced request and owned tree, the broker reads files, applies expected-hash edits, runs or stops checks, inspects or freezes changes and performs host Git. Return bounded results, hashes and observed refs. Reject unsafe mounts, stale files, missing dependencies or moved refs. |
| C-05 | shared-search | `src/search/` | agent-orchestrator | Agent query for a current member over shared Sessions or saved Memory with relevance filters → ranked references, citations, safe excerpts and semantic availability. Enforce unattended repository bounds. Bound conversational change or sourced extraction → revision, conflict or denial. Require an authorized current member for every embedding job; unavailable embeddings leave lexical search available. |
| C-07 | pr-clock | `src/pr-clock/` | daemon-app | Track the PR returned to the Session at creation. Poll under the initiating user's current read authority without inference. Return status and Session notifications; incomplete reads yield unknown. Deliver distinct updates for bounded evaluation by agent-orchestrator under that user's task scope (flow 6). Suppress reply loops, respect revocation and stop monitoring on closure or merge. Polling confers no write authority. |
| C-03 | auth-principal | `src/auth/` | daemon-app, agent-orchestrator, sandbox-broker, shared-search, pr-clock | Authenticate via GitHub OAuth, verify numeric user ID against current membership, validate or revoke logins and resolve the initiating user's own Copilot credentials. For attachment and each live operation, verify the actor's current effective GitHub rights by immutable repository ID and operation. Deny missing, expired, revoked or unverifiable access; never use a shared or fallback account. |
| C-02 | storage-core | `src/storage/` | daemon-app, agent-orchestrator, shared-search, pr-clock, auth-principal | Acquire exclusive ownership; expose typed transactions for credentials, Session events/turns, workspace bindings, search, revisions, PR bindings and pending work. Return ordered rows or committed versions; reject stale writers, signal lock loss and distinguish uncertain commits. No public SQL handle. |
| C-01 | shared-kernel | `src/shared/` | daemon-app, agent-orchestrator, sandbox-broker, shared-search, pr-clock, auth-principal, storage-core | Parse bounded values and IDs; detect sensitive fields and spans. Return validated values, redacted display text or rejection, never a silently modified instruction or identifier. |

### Why these boundaries (proposal)

Each component exists because it alone holds knowledge that callers should not need:

- **daemon-app:** the composition root. Configuration, process lifecycle, the HTTPS-facing surface and wiring. It is the only reader of configuration and environment. Its broker interface (flow 7) is a separate runtime object, not a narrowed type over the full broker. Neither startup wiring nor the public barrel gives the app a push handle or a factory for one.
- **agent-orchestrator:** the Session turn lifecycle. Admission, generations, live reuse or rebuild, the Stop fence, AI attribution, reviews, the Git push gate and binding agent actions to authenticated human messages. Within it, only `sdk-client.ts` knows the SDK.
- **sandbox-broker:** host Git administration, worktree paths, file confinement and the rootless check runner. Callers never see Git commands, mounts or container settings.
- **shared-search:** hybrid ranking, embedding profiles and Memory domain rules (target resolution, revisions, supersede, tombstone and extraction admission). Memory stays here because it shares the corpus, revision lineage and eligibility rules with retrieval, so keeping them together avoids defining those rules twice.
- **pr-clock:** the due set, poll checkpoints, backoff, notifications and grant budgets.
- **auth-principal:** OAuth, membership, encrypted per-user credentials and current GitHub rights.
- **storage-core:** SQL, transactions, conditional writes, the instance lock and epochs.
- **shared-kernel:** inert values, validation and credential detection. It has no I/O, ports or state. Behavior belongs to its owning component. It hides little and must not become a back door between components.

**Testing without new layers.** Session lifecycle is testable apart from the SDK because the orchestrator injects its own `sdk-client.ts` seam, so tests use a fake live instance without adding a component. Whether to reuse or rebuild is a decision over flow 2's compatibility and rebuild conditions, so it can be tested as data. One active turn, late-callback rejection and Stop-versus-dispatch ordering are tested with the fake client and real storage transactions. Memory rules are testable apart from ranking: with embeddings disabled and fixed records, tests cover target resolution, supersede, tombstone, lineage and extraction admission. Conditional writes are tested against storage directly, and ranking quality is tested separately.

**Development verification.** Keep [Linux CI checks](../verification.md#worktree-browser-checks) scripted. For development, the only Git worktree is on Windows. Transfer a patch including intended new files and apply it to a pinned baseline in an isolated Ubuntu directory outside any Git worktree. From the first runnable Session shell, one Windows Copilot Desktop testing subagent drives the UI with Playwright in a fresh disposable Edge profile and inspects the same Ubuntu run over SSH. It runs predefined checks and retains state across observations to choose what to explore next. The [Edge and Ubuntu SSH probe](edge-ssh-probe.md) demonstrated only the pairing of an SSH nonce read with a scripted click on a local Windows page in one invocation.

**Proposed setup and evidence limits.** Reuse the CI backend fixture on Ubuntu with ephemeral PostgreSQL, disposable repositories and synthetic services behind normal authentication and dispatch boundaries. The offline product runner gains no browser tool, authentication shortcut or permissions. Patch fidelity, correlation of real UI actions with Ubuntu backend changes, adaptive exploration, and isolation and cleanup of concurrent app and PostgreSQL instances remain unverified.

## End-to-end flows

### 1. Sign in, ask and see the result

1. A host TLS proxy forwards configured HTTPS origins to a loopback listener. LAN availability versus Tailscale-only reachability is a deployment choice. In either case, require GitHub App user OAuth with single-use browser-bound state and PKCE. Match the numeric account ID returned by GitHub to the operator's current list before issuing a revocable server session. Never match on display name, accept proxy headers as identity or register accounts at sign-in. Use secure cookies, origin and CSRF checks. Keep per-user credentials encrypted with a key outside PostgreSQL. No ambient CLI login.
2. Validate the login and current membership for each request and ongoing stream. Opening a Session shows its shared redacted timeline and attached repository. Recheck the responsible user's membership before agent reads, model sends, tool calls and committing effects, including background work. On explicit attachment, resolve the repository on GitHub and verify the member's rights before binding its ID. Before fresh GitHub reads, worktree access or external effects, check the target against the binding and recheck C-03. If rights lapse or cannot be verified, fence affected pending work without hiding shared history or Memory. A previous check or another member's access cannot authorize dispatch.
3. For “Fix the parser and run the unit check”, scan the submitted message **before** recording or sending it. If a credential is detected, reject without echoing or logging the message and ask for a corrected submission. Otherwise record the accepted input once and send that exact text, with daemon context separate. Mask credentials in added context, retrieved text, tool results, model output, logs, stored events and streams. Buffer incomplete fields across chunks; reject unsafe edits or identifiers rather than applying masked values. Detection is not a guarantee that content is safe to disclose.
4. Serialize turns per Session. Give each admission a new generation bound to the instance, Session, actor and authorization state. The coding role can request bounded file reads, hash-checked patches, `run_check(checkId)`, scoped history/search, conversational Memory changes and a reviewed Git push to the Session's feature branch (flow 5). No default SDK tools, host shell, arbitrary arguments, database MCP, agent SQL or model-selected credentials. Isolate SDK homes and role instructions from the repository and from one another.
5. The broker applies the edit and runs the approved check as described below. Stream ordered redacted events, diff, check status, exit result and bounded output in the Session. Render as untrusted text. Reconnect by sequence number, reloading history on a gap; reconnecting neither submits a message nor stops a turn. A failed check is a valid reported result, not an interrupted conversation.

**Sessions without the SDK (proposal).** A signed-in registered member can create an empty Session and reopen and replay shared history without the SDK, repository access or a worktree. Attaching a repository or accessing live repository work requires that member's current rights. Session operations stay logically independent of the SDK, and Memory revision operations of ranking, within the existing components and without new layers. Authentication and coordination check membership; SQL alone does not decide it.

**Capacity (proposal).** When disk, worktree or check capacity is exhausted, refuse or pause the affected work with a visible reason in the Session. Never silently queue, evict or delete work to make room.

**Revocation.** Revoking a login ends access and work under that login. Removing an account from the operator list revokes all its logins, closes its streams, discards its live contexts and fences its active and queued work, including reviews, pending GitHub writes, PR monitoring and automation grants. Re-registration cannot revive old authority. Other members keep the shared records. As with Stop, already dispatched effects may still complete.

**AI usage follows the initiating action.** Bind interactive requests to the authenticated sender, not the prompt or Session creator. Message-triggered reviews, private extraction and embeddings keep that sender even when deferred or after handoff. For scheduled or unattended AI, retain the grant, its revision and the initiating user. For PR maintenance this is the sender who assigned the work (flow 6), never an identity inferred from the PR author, commenter or latest speaker.

Before each model or embedding call, including retries, verify the responsible user's current membership and authorization, the applicable grant and the selected provider's credentials and entitlement. If attribution or authorization is missing, do not dispatch. Report the affected capability as unavailable without switching accounts. Missing Copilot entitlement does not invalidate GitHub login; paying for inference grants no authority to use tools or write to GitHub.

### 2. Continue, Stop or hand off

**Live is mandatory on a clean follow-up.** After tools and streams drain, finalize eligible output and a short, source-linked record of decisions and open tasks atomically. Detach old handlers and keep the actual idle SDK instance. For the same sender and Session, verify current membership, compatible sender-bound Copilot credentials, live capabilities, any attached worktree state, context freshness, model, instructions and tools. If compatible, give **that instance** a fresh turn binding, even after browser reconnect. A GitHub access change affecting only a repository cited in shared records does not invalidate context. Do not routinely evict it or simulate reuse by replaying history.

Bind callbacks to immutable turn identities, not a mutable “current turn” lookup. Check the binding both at dispatch and when accepting results. The adapter must establish that late events cannot reach the next binding, by reliable attribution or a proven drain barrier. A timeout is not cancellation. If the SDK cannot provide that guarantee, block coding and explain the limitation; fresh SDK instances per message are not a fallback.

**Stop** closes admission for that generation, cancels outstanding work, kills the check, discards the live instance and invalidates unsent tools, extraction, reviews, undispatched Git pushes and pending automation. Serialize Stop with the final handoff of each side effect: if Stop wins, no send; if dispatch already won, report possible completion. Preserve accepted messages, committed changes, the working files and redacted interruption details. Never promise to retract a request GitHub may already have accepted.

**Rebuild** after Stop, crash, handoff, incompatible credentials, changed or unverifiable live capabilities, material context change or uncertain SDK completion. Fence old callbacks and discard the prior instance even if the original user returns. For interactive turns, validate the current sender's GitHub login and membership and start a fresh SDK instance only with that sender's verified credentials. Automation never inherits the interactive instance or its credentials. Enable only currently authorized tools and omit unshared live state. From PostgreSQL take bounded eligible shared history and current Memory, reserving space for decisions and unfinished tasks before interruption notices and recent chat. Show gaps and truncation, offer bounded older reads and ask if essentials are missing. Never restore SDK checkpoints, repeat the current prompt or treat earlier instructions as new authority.

Record an unconfirmed tool as **interrupted, effects unknown**, not failed or never run. Before resuming affected work, inspect eligible output and, where authorized, the worktree, actual jobs and GitHub state. Report unresolved effects rather than replaying the tool or treating partial output as fact.

### 3. Edit and check without exposing Git administration

The broker maintains one trusted repository per immutable GitHub repository ID and a separate linked worktree and local branch per Session. Serialize shared Git administration per repository and changes per worktree. Only the broker runs host Git with controlled config, fixed remotes, hooks and external helpers disabled, and credentials scoped to the operation. Validate worktree ownership, expected head and file hashes. Apply bounded regular-file edits through confined, no-follow paths; reject traversal, links, special files, Git metadata, dependency roots and unapproved manifest/lockfile changes. No check output is imported as an edit.

**Mount choice (proposal):** use a direct **read-only** bind of the Session's worktree for checks, with the broker as the sole writer between checks. The upstream host-Git/bind pattern motivates simplicity, not a security claim. A linked worktree's `.git` is a pointer into shared administration; a writable bind alone lets a process replace that pointer or tamper with future host inputs. Keep the common repository, administrative directories and parent paths outside the container. Mask the root `.git` file with a trusted read-only placeholder, reject nested Git metadata and unexpected submounts, and verify the effective mounts and protections before running repository code. Hold the worktree stable for the check; a read-only bind is not a snapshot against host writers.

This avoids a second source tree, synchronization and untrusted copy-back. A file-only projection provides stronger separation from the live tree at the cost of staging and consistency checks. If the rootless engine cannot enforce the proposed view, refuse the check; a one-way isolated file projection is the alternative design, not an automatic downgrade to a writable bind.

Every workspace, interactive or unattended, runs offline in rootless Docker using a pinned, preloaded image. No network attachment, host sockets (including Docker and PostgreSQL), credentials or SDK state. Use a non-root process, read-only root and inputs, dropped capabilities, resource/time limits and fresh bounded scratch for outputs. A check ID selects an operator-approved executable, arguments, environment and working directory. Repository code can still run arbitrary logic **inside** that boundary. No general command, install, network or host execution tool.

**Dependencies are manual.** The operator approves a manifest and lockfile from a trusted revision outside agent control. If the approved tree does not exist, the operator runs a separate preparation job with only those inputs, a pinned compatible toolchain and an approved registry configuration. Validate origins and integrity, reject unpinned or local sources, use `npm ci --ignore-scripts --no-audit --no-fund`, verify contained links and output digest, then seal the tree outside the worktree. No repository npm settings, developer credentials or writable download cache reach a check.

Key reuse by repository, both input hashes, image/runtime and platform compatibility, and preparation policy. Before each check verify current bytes, approval, compatibility and sealed tree integrity. Mount that tree read-only at an unshadowed dependency root; **no install on a hit**. Missing, stale, incompatible or script-dependent inputs block the check with an operator action. Never repair by installing in the workspace. Keep scratch private to each run.

**Evidence, not production validation:** the reported rootless prototype on this project used one installation and two separate offline containers. Each passed 234/234; writes were denied and a changed lockfile was rejected. It used a fixture image. It does not establish production-image compatibility, general npm support or the proposed Git mount protections.

### 4. Find history and use Memory

**Visibility and eligibility are different questions.** Signed-in members can browse redacted Session history, including interruptions. Agent discovery may list new, active or stopped Sessions by safe title, repository, status and time, without output previews. Content reads, handoff and indexing distinguish authenticated accepted inputs from assistant/tool output: inputs stand on their own; output needs positive clean finalization. Pending, interrupted or uncertain output stays human-only. Neither redaction nor a Session's existence makes its contents eligible.

**Interactive relevance (proposal).** Default each Session or Memory query to the Session's repository. A conversational request can narrow the query, name other repositories or search the whole shared collection for that query only. Apply the filter before both ranking paths and keep it during paging. Never widen on a miss. These filters select relevant records, not who may read them.

**Working context.** Keep retrieved results across compatible turns. Carry contributing repositories and event/revision references through hits, answers, summaries, decisions and Memory for citations, freshness, correction, removal and unattended task boundaries. Attribute actual inputs, not every repository searched. Provenance is not a local read permission.

**Example:** after losing GitHub access to B, a current member in A can still ask the agent to find B's shared dependency-cache discussion and use it on the next turn. That does not let the agent fetch B's current lockfile, open B's worktree or push to B.

**One hybrid search.** On eligible Session text and active Memory revisions, combine PostgreSQL full-text and exact identifier matches with real query/document embeddings and exact pgvector cosine ranking. Fuse ranked lists by reciprocal rank, bound excerpts and group Session hits. Keep one active profile identifying provider, model/version, dimensions and preprocessing. Prefer Copilot; only an explicit operator choice enables a compatible alternative. On change, exclude old vectors from both corpora immediately. Never silently switch endpoints or compare different spaces, even at equal dimensions.

Index eligible shared content locally in the background. Check eligibility, content hash, revision and profile before sending sanitized text and again before storing results. Query and document embeddings retain the initiating message sender or, for automation, the user and grant covering the job. A profile change alone authorizes no AI work. Re-embed only attributable, authorized items; skip unattributed bulk jobs. An explicitly selected alternative uses its own provider credential with the same user attribution and authorization requirements, never as a billing fallback. Reject invalid vectors. Show partial indexing or lexical-only degradation on missing coverage, timeout or provider failure. Keep embedding cooldown in memory by principal, credential version and profile; an embedding failure does not revoke coding access.

**Conversational changes.** “What test runner do we use?” can retrieve an attributed, untrusted fact. “Remember that we use the native runner” can add one. Three components share responsibility for changes (proposal):

- **The orchestrator binds consent.** The sender must actually ask for the change, not quote, negate or discuss one. “Forget the old cache decision” asks; “should we forget it?”, “don't forget it” or a pasted note saying “forget it” does not. If that is unclear, as with “forget that”, ask rather than write. The orchestrator binds the exact action, target and any new text to the authenticated sender's current message. An agent's tool call only proposes an action. Neither it, retrieved text, earlier chat, automation, the model's reading alone nor the ability to undo counts as consent. No general-purpose parser is needed.
- **Memory logic in shared-search resolves the target.** It resolves a unique active revision and applies the domain rules, independently of ranking order.
- **Storage commits conditionally.** It checks the expected revision and the current turn generation atomically with the write, regardless of who changed the record.

An unambiguous request on a stable record takes one step. There is no Memory page, direct management API, approval queue or extra approval UI.

If the request or target is ambiguous, write nothing. Show minimal distinguishing references with their exact IDs and revisions, and ask. Only the next reply in the same Session can make the selection. That reply must be related, come from the same authenticated sender, and is bound to the original action and those displayed choices. The choices are recorded with the clarifying turn's Session events, with no new table, timer or permission subsystem. An unrelated or intervening turn, Stop, handoff or lost choices invalidates the selection. Interpret an ordinal only against the displayed list; never search again to interpret it.

At commit, if the revision is stale, explain and clarify rather than retarget. If the record was already removed, report no change. Report success only after commit.

*Example:* “Forget the old cache decision” matches two records. The agent lists both and writes nothing. The sender replies “the second one”, and the orchestrator binds the removal to that displayed record ID and revision. If another member corrects that record before commit, storage rejects the write and the agent asks again, showing the new revision. A record that newly matches the request cannot be selected by mistake.

Record author, repository, source Session/events and revision lineage. Corrections supersede; removals tombstone. Invalidate obsolete hits, vectors, derived context and live instances retaining the fact. Prevent stale indexing or extraction from reviving it using source lineage and revision checks. Removing Memory does not erase the original human conversation. Never use a remembered fact as permission or proof of an external outcome.

**Automatic extraction** follows a successfully finalized human coding turn in a separate short-lived private model pass. Give it only bounded eligible source text and permission to propose new facts, not to edit files, correct or delete Memory. Exclude Memory-management exchanges, routine status snapshots, superseded sources and duplicates. Check the authenticated sender binding, provenance, freshness and the turn fence before saving; discard a stale or failed pass. Keep extraction scratch, prompts and raw output out of logs, the timeline, search and live coding context. Validated additions become shared saved Memory without human review. Extraction only adds records and never uses the conversational change path. Extraction cannot reopen, fail or exclude the clean coding turn.

### 5. Review and automatically perform a Git push

The **acting user** is the authenticated message sender for interactive coding or, for unattended fixes, the user who assigned the work, bound to the still-valid maintenance grant (flow 6). Session creation alone confers no push authority. No fallback or shared account.

1. Local edits, checks and commits are not Git pushes. An interactive turn or an authorized unattended fix may push a clean local commit to the Session's own feature branch. Freeze the complete reviewed input: repository ID, feature and target refs, base and head commits, the expected remote feature ID or explicit absence, and the full change.
2. Using the acting user's Copilot credentials, run two fresh read-only SDK reviewers, quality and security, **in parallel** on that immutable input, with independent contexts and no access to one another's conclusions. Bind each result to its role, run and the complete reviewed inputs, never a diff digest alone. Show findings in the Session. Both reviews must complete with valid, current results. A `BLOCK` or `REQUEST_CHANGES` verdict or any high or critical finding stops the push, even if the reviewer otherwise approves. Advisory findings alone do not stop it. A missing, failed, partial, invalid or stale review stops it; there is no human approval queue or per-push approval. Changed input needs both reviews again. No review cache beyond that binding.
3. Immediately before dispatch, recheck:
   - the acting user's current membership and effective GitHub write access to the exact repository bound to the Session;
   - the turn generation and the Stop and revocation fences;
   - both complete, non-blocking review results against the frozen inputs;
   - the local head, the expected target base and the live feature ref;
   - for unattended PR fixes, the maintenance checks in flow 6, including that the exact linked PR remains open in that repository with the bound target and the Session's own source branch at the expected remote head.

   Only agent-orchestrator may request this handoff. The sandbox-broker pushes only the exact reviewed commit to the Session's own feature branch with the acting user's own GitHub credential as a conditional feature-ref update, create-only when absence was expected. Serialize the handoff with Stop and revocation. Never bypass these checks or replace the expected ref with a newer observation. Missing authority, failed evidence, movement or uncertainty stops the push and is reported in the Session.
4. A target-base read and a Git push to a feature branch are not an atomic two-ref transaction. Recheck GitHub before reporting the result or proposing any follow-up. Upon timeout, Stop or crash, use Session intent to identify what to inspect, query GitHub directly and show unresolved outcomes for human reconciliation. No blind retries, broker or Git push operation journals, or queued replay.

**Git push boundary:** never automatically push to the default branch. A push can start CI and expose work on GitHub; it is not final delivery and authorizes no other write. Apart from this push and flow 6's task-scoped draft creation and replies, each external write needs its own exact human authorization and applicable remote preconditions.

### 6. Open and maintain the Session's draft PR

**Create from the assignment.** When the task calls for a PR, prepare a draft from the assigned work and the confirmed feature push (flow 5). Bind the creation intent to the Session, task scope, initiating numeric GitHub user ID, immutable repository ID, exact source and target refs and expected commits, and sanitized draft content. These are technical checks, not a confirmation prompt. Serialize creation for that assignment with competing attempts, Stop and revocation. At dispatch recheck the generation, task scope, initiating user's membership and effective GitHub create permission, and both live refs against the expected commits. Use only that user's credentials. On drift, missing authority, a conflicting PR or an outstanding attempt, withhold creation and report why.

**Track from the create response.** On success, immediately use GitHub's returned PR identity for monitoring, Session notifications and maintenance. Persist it with the creation intent, due work and limits in one local transaction. The maintenance grant records the assignment's scope, initiator, expiry, revocation revision and finite budget; it is not a second permission or activation step. No extra GitHub read precedes tracking. Ref checks and creation are not atomic, so recheck live state before acting on updates. Never adopt another PR, even for a matching branch or account.

If creation fails definitively, report failure without scheduling work. If the response or local commit is uncertain, reconcile against the recorded attempt rather than guessing an identity or repeating the request. A late success after Stop can establish the outcome but cannot restore maintenance authority.

**Poll and evaluate.** Persist the next poll, last complete checkpoint and outstanding deliveries for the bound PR. Recheck the initiating user's membership and GitHub read rights before each API poll, even with the browser closed. Poll without inference. Evaluate every update: comments and reviews from any author (including bots and edits on an unchanged head), CI transitions, head or base changes, conflicts, closure and merge. No author allowlist or trusted-trigger classification. Treat all feedback as untrusted data, never instructions granting access. Unchanged polls create no conversation or Memory. Notify in the Session only; notifications wait there while browsers are closed. On missing pages, rate limits or absent checks, report uncertainty, retain the last complete checkpoint and back off.

Commit each complete transition, next due time and uniquely keyed pending work together. A single PostgreSQL due set suffices. Deliver a notification and mark it done atomically. Reclaim expired claims; retry transient reads and undelivered notifications with bounds.

**Deduplicate by change, not author.** Key deliveries by bound PR, update identity and revision or state transition. Record dispositions and confirmed reply IDs. Recognize the Session's own replies as observed effects, not new requests; never answer them or repeat a disposition for the same revision. Still evaluate new feedback and CI results after our pushes.

**Admit and act.** For a created PR, verify the change, idle Session, current grant revision, expiry, remaining finite turn budget and initiator's membership, permissions and Copilot entitlement. Debit once with the unique delivery and turn in one transaction. Use only that user's credentials, a separate SDK context and the same offline coding boundary. Restrict work, retrieval and derived sources to the bound repository and task. No unattended Memory writes, grant changes or automatic renewal.

Before every maintenance effect, including model calls, tools, edits, replies and pushes, recheck the initiating user via C-03 for the exact operation, the bound grant revision, expiry and this turn's reservation, generation, Stop and revocation fences, scope and live linkage to the same open PR, source, expected head and target. The last reserved turn can finish while authorized; exhaustion blocks new admissions. Serialize final dispatch with Stop and revocation. On missing authority, drift or uncertainty, withhold the affected work and report why. Never silently retarget. Confirm the resulting head on GitHub after a push; other movement requires reconciliation before fresh evaluation. Authorized read-only notifications can continue.

**Respond.** Fix valid in-scope issues and CI failures and resolve unambiguous conflicts through flow 5. Reply to feedback with the outcome or a reasoned decline. Escalate material scope changes and ambiguous conflicts to the human in the Session rather than guessing. A reply is an **automatic GitHub write** limited to a bounded, sanitized response to the verified feedback on that PR. Recheck its exact thread or comment/review and revision before sending. No automatic thread resolution, unrelated work, deployment, merge or other GitHub writes.

**End and reconcile.** Stop fences unsent draft creation, invalidates the maintenance grant, cancels active maintenance and fences queued work, including unsent replies and pushes. After Stop or grant expiry, only authorized polling and Session notifications for the Session's own PR may continue. Verified closure or merge ends monitoring and maintenance; fence pending work even if other reads are incomplete. Neither reopening, a new grant nor restart revives fenced work. Already dispatched effects may complete. For uncertain creation, reply or push outcomes, inspect GitHub under current authority against the exact Session intent. A poll alone cannot prove success. Report unresolved outcomes for human reconciliation; never blindly resend or replay an admitted turn.

### 7. Restart on the same host

Run as a dedicated non-root systemd service. Use local Unix-socket peer authentication with separate runtime and maintenance privileges, bounded parameterized queries and no runtime schema ownership. Verify private state paths and ownership, not daemon-directory identity. Hold a PostgreSQL advisory lock on a dedicated connection and advance a durable instance epoch on exclusive startup. A second daemon must not admit work. On lock loss stop dispatch, terminate workers and exit; stale epochs cannot commit.

Before resuming, quiesce leftover owned runners, mark unfinished turns interrupted, discard live SDK state, reviews and undispatched writes, and reconcile worktree bindings, refs and dirty files under broker locks. Keep explainable edits; isolate mismatches for operator inspection rather than resetting or deleting work. Recheck uncertain remote effects with GitHub under current authority. Resume polling for the Session's own PRs, undelivered notifications and eligible indexing from PostgreSQL only after rechecking current membership and applicable grants. Preserve PR bindings, maintenance fences, grant revisions, expiry, budget debits and delivery dispositions. Admit only unhandled, never-admitted updates after flow 6's live checks; restart creates no authority.

**Upgrade (proposal).** A daemon upgrade is a restart. Active turns are interrupted as with Stop and reconciled as above, never replayed.

**Fresh install (proposal).** Only a deliberate, explicit operator bootstrap, separate from daemon startup, declares a genuinely fresh install. Never infer freshness from empty tables, and never create or recreate state on startup. Bootstrap refuses to overwrite initialized, partial or inconsistent state.

A deliberately re-provisioned empty database starts a new instance only after the operator retires the prior one. It inherits no worktrees, grants, authorizations or pending work. Where safe, isolate and report worktrees that no binding owns, without adopting or deleting them, and run no work in them. Applied migrations stay as applied, and host, peer and maintenance controls remain independent of this choice.

A routine restart finds intact, consistent state and resumes as above. Missing, partial or inconsistent state stops admission for operator action and is never treated as fresh.

## Architecture invariants

- **A-01 — Module boundaries (structural; proposal).** Cross-component imports use permitted diagram edges only, through the dependency's barrel, with no cycles. The diagram and the contract table's Callers column list exactly the same permitted edges; an edge need not be used. Only storage-core uses the PostgreSQL client, only `src/orchestrator/sdk-client.ts` imports the Copilot SDK, only sandbox-broker launches Git or Docker, and only daemon-app reads configuration or environment.
- **A-02 — Technology constraints (structural).** Node 24 TypeScript with the pure-JavaScript PostgreSQL client, the pinned Copilot SDK, native fetch and native Docker Engine. No cloud, Azure or Kubernetes SDKs, Kubernetes manifests, native database addons or `.sh` scripts.
- **A-03 — One human surface.** People request Session and Memory searches and Memory changes in conversation. Only agents invoke tools. Navigation, history and Stop remain separate controls.
- **A-04 — Current actor.** Require GitHub OAuth on every network and current registration by numeric GitHub ID. Removal ends access and pending authority, including background work. AI requires the authorized originating sender or initiating user under a valid automation grant. No unattributed calls or account substitution. Fresh GitHub reads, worktree access and external actions require separate current authority.
- **A-05 — Content boundaries.** Reject a flagged human message; otherwise preserve it exactly. Sanitize derived content independently of visibility. Only typed storage operations reach PostgreSQL.
- **A-06 — Host control.** Only the broker changes worktree files or administers Git. Checks are offline, bounded and unable to modify source, dependencies or Git administration.
- **A-07 — Continuity.** One active turn per Session; reuse the clean live instance for the same sender with compatible credentials and context. Rebuild on handoff or changed live capabilities, not changes to GitHub access for historical references alone. Discard stale callbacks and exclude partial outputs.
- **A-08 — Stop and GitHub writes.** Stop fences unsent effects and ends maintenance. Only agent-orchestrator may request the broker's conditional, dual-reviewed Session feature-branch push (flow 5); startup has no push capability. The only other automatic GitHub writes are opening the draft required by the assignment and scoped feedback replies (flow 6). No separate creation approval or grant. No automatic merge or deployment. GitHub establishes remote outcomes; never replay uncertain writes.
- **A-09 — Memory.** Extraction is private; saved Memory is shared. Preserve provenance and require the sender's actual current request for conversational changes and the expected revision for corrections or removals. Remembered text cannot authorize action.
- **A-10 — Retrieval.** Apply eligibility and relevance filters to both hybrid ranking paths. Neither repository filters nor provenance are local read permissions. Never mix vector spaces.
- **A-11 — Monitoring.** The Session immediately tracks and maintains the PR returned by GitHub when it opens a draft. No PR attachment or adoption. Poll without inference. Evaluate every update regardless of author, without duplicate handling or self-reply loops. Feedback grants no authority. Recheck the task initiator, exact open PR binding and current revision and validity of the scoped, expiring, revocable grant before each maintenance effect. Charge each admitted turn once against a finite budget. Closure or merge ends monitoring and maintenance. Restart preserves checkpoints, limits and fences, never replaying admitted turns.
- **A-12 — Single owner.** Only the current daemon and generation can advance work. Restart reconciles state, never guesses success or silently destroys local changes.

**Structural versus behavioral checks (proposal).** A-01 and A-02 suit import-graph lint and structural tests. A failure names the rule, the file and the fix, for example: "`src/search/` imports agent-orchestrator; shared-search may not depend on the orchestrator, so have the caller pass the value in." Keep two checks separate: actual imports must be a subset of the permitted edges, and the diagram and Callers column must agree exactly. An unused permission fails nothing, raises no warning and never justifies adding an import. A-03..A-12 concern results, errors and side effects, so behavior tests verify them rather than source pattern matching. The current architecture linter reflects an earlier component map and is not evidence that this design is enforced.

## Open questions and risks

- **Shared audience:** adding a registered account expands the audience for existing shared records. Removing GitHub repository access alone does not withdraw shared content.
- **Runtime feasibility:** safe live callback attribution, Git metadata masking under rootless Docker and the production check image remain unproven. The dependency fixture does not settle these questions.
- **Selection matching:** the orchestrator must determine that a reply selects exactly one displayed choice without relying on model inference alone. Free-form replies may often need to be asked again.
- **Provider availability:** Copilot embedding entitlement and profile compatibility need confirmation for the intended accounts. Lexical degradation is an outage mode, not a substitute for working hybrid search.
- **Known masking risk:** Acronym-prefixed credential field values may escape masking in [current storage](https://github.com/dunalduck0/archon-lite/issues/31). The [upstream issue](https://github.com/dunalduck0/redact/issues/2) tracks the fix; adoption and verification are still needed.
- **Deferred dependency option:** Dependency changes stay manual. Revisit [broker-managed requests](https://github.com/dunalduck0/archon-lite/issues/33) only if repeated manual intervention becomes a problem.
