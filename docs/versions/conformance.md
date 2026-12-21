# v1.0 target conformance — interim matrix

**2026-12-21 · Evidence through M-33 controlled PR-open recovery · Not release readiness.** The immutable [design target][D] and [UI target][U] are the requirements; the [full arena evidence report][R] and checkpoint logs are the evidence. v0.14 (`572d146`) is the last live-accepted release: two real authors each sent one fixed Copilot prompt, serially. Later controlled checkpoints do not extend that live claim. [M-31][C31] joins the hosted worker to the isolated offline SDK/CLI; production activation remains refused. [M-32][C32] adds partial, exact-head check-run evidence, not authoritative CI. [M-33][C33] demonstrates durable open-intent recovery against a stand-in, not real delivery, execution provenance or a product PR list.

- **Real** — the exact, bounded requirement in the row is implemented and supported by evidence of the actual mechanism. Controlled runs with real PostgreSQL, HTTPS, Edge or Docker can prove local behavior, not a live-provider claim.
- **Stand-in** — the behavior exists only on a fixed, synthetic, legacy or operator-only path that substitutes for the target capability. A fixed prompt is still a stand-in for a general task even if the provider is real.
- **Missing** — absent, incomplete or unproven as a whole. Narrowly proven parts get their own rows; a partial result does not pass its parent contract or scenario.

The **Controlled / source** column includes code inspection, fixtures and actual infrastructure with controlled inputs; **Live** cites historical real service use only, not a rerun on `b0df558`. A dash means no applicable evidence cited. An evidence link on a Missing row supports the stated limitation, not conformance. Nothing was requalified for this matrix.

**Coverage:** 177 rows — 35 Real, 29 Stand-in, 113 Missing — including all 8 invariants, 9 design scenarios and 5 UI scenarios. These counts describe the matrix, not a readiness score.

## Architecture and scope

[Design §§1–3, 7][D]

| ID | Target requirement | Grade | Controlled / source | Live |
|---|---|---|---|---|
| A01 | One application server hosts Web, Identity, Sessions and Memory, without a separate job service for those components | Real | [OAuth entry][App], [Memory][C22] | — |
| A02 | Integrated fifth component: Agent tools, mediating SDK work and writes inside that application | Missing | [Runner][C27] has no task tool bridge | — |
| A03 | Edge → Web on Ubuntu over HTTPS; hosted state on open-source PostgreSQL | Real | [PostgreSQL][C03], [pinned Edge][C26] | [Sign-in][L13] |
| A04 | Fresh Ubuntu **26** deployment qualified for the whole target | Missing | [Actual 26.04.1 queue gates][Ubuntu] and [runner][C27] are bounded proofs, not a fresh full-target deployment | — |
| A05 | Sessions is the only hosted workspace UI; no teams, projects, private Sessions or anonymous links | Real | [OAuth Web][Web], [shared read][C25] | [Sign-in][L13] |
| A06 | Web owns pages, requests and safe literal display of stored conversation and text artifact data | Real | [Session read][C17], [literal artifact preview][C26] | [Shared view][L13] |
| A07 | Web owns live updates, theme and the full safe conversation/file rendering contract | Missing | [OAuth Web][Web]; see UI rows below | — |
| A08 | Web → Identity → GitHub: verify the GitHub account, then admit before granting access | Real | [Admission][Identity] | [Two accounts][L13] |
| A09 | Identity owns roster and distinct per-user grants | Real | [Admission][Identity], [grant storage][Grants] | [Grant persistence][L13] |
| A10 | Web → Sessions: check holder and control rights for retained pending records | Real | [Claim][C18], [admission][C19], [controls][C20] | — |
| A11 | Web → Sessions: acknowledge a general task only after atomically committing its message and executable queued run | Missing | [Pending record][C19] is executable only in the [controlled composition][C31] | — |
| A12 | Sessions → Identity: original-author credentials, not holder credentials, with no fallback for general runs | Stand-in | [Fixed fence][C21], [joined synthetic author proof][C31] | [Fixed author probe][L14] |
| A13 | Sessions owns retained history and per-session artifact read/list | Real | [History][C17], [artifact list][C26] (literal text only) | [Read-only workspace][L13] |
| A14 | Sessions owns executable queues, SDK sessions, Stop/Resume and recovery for general tasks | Stand-in | [Legacy queue][C05], [fixed queue][C15], [undispatched controls][C20] | [Legacy queue][L05] |
| A15 | Sessions tracks each run's worktree, GitHub actions, PR status and repair attempts; lists its PRs | Missing | [Operator worktree][C12], [synthetic PR status][C09] do not track real runs | — |
| A16 | Memory owns shared entries, attribution, text search and structured queries without run control | Real | [Reads][C22], [saves][C23], [All/My and literal text][C24]; browser/API only | — |
| A17 | Sessions → SDK: per-user `CopilotClient` and SDK sessions for create and resume | Stand-in | [Fixed fence][C21], [runner][C27]; no general resume | [Two serial probes][L14] |
| A18 | Sessions registers per-user run-scoped tools on SDK creation **and** resume | Missing | [Runner][C27] | — |
| A19 | Each SDK session's `files/` feeds shared artifacts | Missing | [PostgreSQL text artifacts][C26] are not SDK files | — |
| A20 | SDK → Agent tools: each handler verifies permission; the model cannot replace author or extend scope | Missing | [Runner][C27] does not expose the target tools | — |
| A21 | Agent tools → Sessions: return redacted shared results and prevent duplicate writes on retry | Missing | [Session search][C17] is not a model tool; no agent-note write | — |
| A22 | Agent tools → Memory: return redacted shared results and prevent duplicate writes on retry | Missing | [Memory read/save][C22] and [receipts][C23] are browser/API paths | — |
| A23 | Agent tools → dev container: worktree edits, build/test and block on startup failure, never use host | Stand-in | [Operator Docker checks][C11], [operator worktrees][C12] | — |
| A24 | Sessions → GitHub: observe current-head CI and reviews, revalidating changed heads | Stand-in | [Manual synthetic status][C09], [synthetic head check][C10]; no observation loop | — |
| A25 | Agent tools → GitHub: write as author, record intent/outcome through Sessions, reconcile uncertainty before retry | Stand-in | [Fixed simulation][C10] has a process-local receipt, no GitHub write; [metadata][C16] is read-only | — |
| A26 | Identity, Sessions and Memory alone own PostgreSQL access, through their own table boundaries | Missing | [Grants][Grants], [cutover][C04] and [Memory][C22] show persistence, not the full exclusive module contract | — |
| A27 | Explicit credential selection and `useLoggedInUser: false` on the OAuth access path | Real | [SDK config][Access], [controlled fence][C21] | [Explicit-source proof][L14] |
| A28 | Retire the prior client on credential changes before assigning new work | Missing | [Fixed slot/retirement][C21] does not prove general credential rotation | [Serial local retirement only][L14] |

## Functional design

[Design §3][D]

| ID | Target requirement | Grade | Controlled / source | Live |
|---|---|---|---|---|
| F01 | Verify numeric GitHub ID against the roster at sign-in | Real | [Admission][Identity] | [Two accounts][L13] |
| F02 | Recheck admission on protected reads/controls; unauthenticated/nonmember browsers cannot read history or search | Real | [Search and authority loss][C17], [controls][C20] | [Sign-in][L13] |
| F03 | Recheck admission during streaming and deny nonmember subscriptions/events | Missing | [Web][Web] has manual reads, not target streaming | — |
| F04 | Reject a configured roster over ten; accepted live roster starts with two | Real | [Roster guard][Identity] | [Two accounts][L13] |
| F05 | Enforce the ten-account cap under racing admissions and require owner-approved expansion | Missing | [Static roster guard][Identity] is not a qualified expansion/race flow | — |
| F06 | Shared history, Memory and artifact list accessible regardless of holder | Real | [Sessions][C25], [Memory][C22], [artifacts][C26] | [Read-only shared Session][L13] |
| F07 | Share retained repository-derived results with roster, including future admitted members, without enrollment or reader-side repository permission checks; sharing conveys no source access | Missing | [Repository metadata][C16] is a private, read-only result; no repository-derived result path | — |
| F08 | Direct GitHub operations use the task author's own repository permissions | Stand-in | [Synthetic per-request metadata][C16], no live repository permission or write qualification | — |
| F09 | One holder; Claim replaces submission rights, not the accepted author or their control | Real | [Claim][C18], [admission][C19], [controls][C20] on pending records | — |
| F10 | Only the submitter can Stop/Resume an executing or recoverable run regardless of later Claim | Stand-in | [Undispatched controls][C20], [legacy chat queue][C05] | [Legacy chat only][L05] |
| F11 | Executable tasks queue FIFO behind active work within a Session | Stand-in | [Legacy FIFO][C05], [fixed queue][C15]; free text only records [C19] | [Legacy chat only][L05] |
| F12 | Different Sessions can progress concurrently | Missing | [Shared fixed slot][C21] serializes fixed work; [runner][C27] is unwired | — |
| F13 | Agent Sessions Search: find Sessions and transcript passages by text | Missing | [Browser literal search][C17], no SDK tool | — |
| F14 | Agent Sessions Query: filter by repository, status or date without search text | Missing | [Browser holder-only filter][C25] | — |
| F15 | Agent Sessions Read: retrieve Session/bounded history by ID | Missing | [Protected browser reads][C17], no SDK tool | [Read-only browser][L13] |
| F16 | Agent Sessions Write: append an attributed note to current Session with the run/author | Missing | [Legacy human notes][C06], no agent append | — |
| F17 | Agent Memory Search: find shared entries by text | Missing | [Browser search][C24], no SDK tool | — |
| F18 | Agent Memory Query: filter by author/date without requiring text | Missing | [Browser All/My][C24], no date or SDK tool | — |
| F19 | Agent Memory Read: retrieve attributed entry by ID | Missing | [Browser note and revision reads][C22], no SDK tool | — |
| F20 | Agent Memory Write: create/update entry with acting author and source run | Missing | [Human saves][C23] have author, not agent run | — |
| F21 | Sessions not model supplies tool identity/scope; agent notes cannot impersonate, rewrite history, claim, submit or change run state | Missing | [Human authority][C23] is not agent authority | — |
| F22 | Both model-facing domains filter before limits and expose only shared data, no raw SQL, credentials or private run state | Missing | [Browser Memory][C24], [Session projection][C17] only | — |
| F23 | Agent writes acknowledge after commit and repeat of the same request cannot duplicate a write | Missing | [Human save reconciliation][C23], no agent writes | — |
| F24 | Durable pending request retains exact original author and server-selected repository through handoff/restart | Real | [Pending admission][C19], [controls][C20]; no execution | — |
| F25 | Each accepted task is an executing repository-bound run, sent via its author's SDK with progress saved for replay/recovery | Missing | [Joined offline attempt][C31] proves protected status and no replay after possible send, not author-bound CAPI, SDK resume or repository work | [One fixed prompt only][L14] |
| F26 | Work survives closing the browser | Stand-in | [Fixed queue disconnect/logout][C15], [legacy][C05] | [Legacy chat][L05] |
| F27 | Queued: durable visible queue starts tasks when Session and host have capacity | Stand-in | [Pending list][C19], [legacy queue][C05], [fixed queue][C15] | [Legacy chat][L05] |
| F28 | Running: only current execution may advance; stale callbacks cannot commit or initiate actions | Stand-in | [Legacy fences][C05], [shared fixed slot][C21] | — |
| F29 | Waiting: display author question, CI or required review; free the execution slot and model request; continue unless stopped | Missing | [Synthetic PR read][C09] is not a wait/resume mechanism | — |
| F30 | Stopped: relinquish the Session, then allow only original author to resume when free | Stand-in | [Legacy queue and controls][C05], [undispatched controls][C20] | — |
| F31 | Blocked: show last confirmed step, reason and next action without looping/repeating work | Stand-in | [Legacy ambiguous retirement][C05], [fixed fencing][C21] | — |
| F32 | Finished: report verified success or specific failure; identify denied service and restoration steps | Stand-in | [Fixed validation][C15] and [synthetic metadata][C16], not general run results | [Fixed access outcome][L14] |
| F33 | Exact same-author pending request ID/content resolves to original record; conflicting content rejected | Real | [Pending admission/reconciliation][C19] | — |
| F34 | Repeating a general task submission returns its original executable run; conflicting content is rejected | Stand-in | [Legacy request keys][C05], [pending record][C19] | — |
| F35 | Reconnect: replay committed events after cursor or reload history if unavailable | Missing | [Protected history/readback][C17], [queue readback][C19]; no event replay | [History reload only][L13] |
| F36 | Stop works for running, waiting and blocked tasks, fences new actions, cancels work/waits and ignores late answers/CI/reviews | Missing | [Legacy running Stop][C05], [undispatched Stop][C20]; no target waits | — |
| F37 | Record outcome of GitHub write already sent when stopped | Missing | [Synthetic receipt][C10], no write | — |
| F38 | Resume preserves task, worktree, author and repair count | Missing | [Pending author/state][C20], [separate worktree proof][C12] | — |
| F39 | Restart checks committed progress and worktree, recovers eligible work under original author and leaves stopped runs stopped | Missing | [Legacy recovery][C05], [pending restart][C20], [separate worktree proof][C12] | [Legacy no-replay][L05] |
| F40 | Restart restores unanswered questions, pending CI/reviews and reconciles unconfirmed GitHub writes before another mutation | Missing | [Durable recovery of a stand-in open][C33], no actual GitHub mutation, question or CI/review recovery | — |
| F41 | After Stop, next FIFO task starts; others survive and a resumed run cannot preempt | Stand-in | [Legacy queue][C05], no OAuth general dispatch [C27] | — |
| F42 | Lost PR-create response: match repository, branch and intended change after restart, or block rather than duplicate | Missing | [Simulation][C10] does not create PRs | — |
| F43 | Push tested commit after local checks, open PR, persist repository, number and SHA | Missing | [Operator checks][C12]; no delivery | — |
| F44 | Check run authority before each GitHub write, persist intent and report result | Stand-in | [Durable original-attempt intent and exact stand-in settlement][C33]; no real author/tool or tested-head proof | — |
| F45 | Observe current PR CI and reviews in background and continue original SDK with feedback | Missing | [Explicit head-specific check snapshot][C32], no background polling, reviews or SDK continuation | — |
| F46 | Invalidate old green CI when head changes; require fresh checks | Stand-in | [Synthetic stale-head refusal][C10]; [partial check runs][C32] are tied to the observed SHA and explicitly not a current CI verdict | — |
| F47 | Mark CI/review pending as waiting, display what is pending, free capacity and poll again | Missing | [Synthetic manual status][C09] | — |
| F48 | For in-scope CI/review fix, rebuild/retest in container and push to same PR branch; recheck new commit | Missing | [Operator checks][C12], no PR mutations | — |
| F49 | Answer PR questions without unnecessary commits | Missing | [Delivery simulation][C10] has no PR comments | — |
| F50 | Block on unresolved/out-of-scope change with actionable reason; PR comment cannot authorize different task/account or branch rules | Missing | [Synthetic PR state][C09], no feedback ingestion or repair | — |
| F51 | Recheck checks, reviews, blocking threads and branch rules before merging; send tested head and verify confirmed merge of that head | Missing | [Exact synthetic head][C10] is not the GitHub merge contract | — |
| F52 | Reassess newer head and query remote outcome before retry after lost merge response | Stand-in | [Synthetic stale-head/readback][C10], no remote effect | — |
| F53 | Up to three automatic repairs per PR across CI and reviews; one pass can group findings, repeat polls do not spend another attempt | Missing | [Status fixture][C09] has no repairs | — |
| F54 | Repair count survives waits, restart and new heads; third fix may still wait and merge; fourth needed fix blocks and explains | Missing | [Status fixture][C09] has no repair accounting | — |

## Invariants and non-functional requirements

[Design §§4–5][D]. Each invariant is graded as a whole, not averaged from its subrequirements.

| ID | Target requirement | Grade | Controlled / source | Live |
|---|---|---|---|---|
| INV-1 | Shared workspace: every member reads Sessions/Memory/lists artifacts; holder submits; only submitter stops/resumes | Missing | [Workspace][C25], [Memory][C22], [artifacts][C26] and [pending-only controls][C20]; executable controls unproven | [Shared read only][L13] |
| INV-2 | Independent build/runtime: no Archon code/history/schema/container/runtime; no Azure dependency, credentials or private feeds | Real | [Dependency manifest][Pkg], [CI][CI], independent [schema][C03] and [operator image][C11] | [Standalone deployment][L13] |
| INV-3 | Immutable run author/repository and exclusively their GitHub credentials/per-user SDK including restart | Missing | [Durable binding][C19], [joined synthetic proof][C31]; real author credentials do not enter the offline SDK | [Fixed serial probes][L14] |
| INV-4 | Disconnect continuity, committed recovery or explained block, stopped runs stay stopped, no blind external retries | Missing | [Legacy queue][C05], [fixed fences][C21], [volatile no-resend][C27]; no real GitHub write recovery | [Legacy no replay][L05] |
| INV-5 | Routine delivery without extra approvals; merges only tested commit under GitHub rules | Missing | [Manual confirmation simulation][C10] is not automated delivery | — |
| INV-6 | Builds/tests only in dev container without control sockets, credentials or other worktrees | Stand-in | [Real operator-only container][C11] and [worktree check][C12]; no product workload path | — |
| INV-7 | Ten GitHub accounts maximum; start at two until owner-approved expansion | Missing | [Static roster cap][Identity]; owner-controlled expansion/racing admissions unqualified | [Two only][L13] |
| INV-8 | Redact before PostgreSQL, logs and conversation display; fail closed with no override | Missing | [Memory refusal][C24], [literal Session projection][C17], [volatile runner][C27]; no end-to-end redactor proof | [Fixed redacted outcome][L14] |
| N01 | GitHub sign-in is distinct from Copilot entitlement | Real | [Admission][Identity], [access action][Access] | [Sign-in][L13], [access][L14] |
| N02 | Use author grant per operation, independently check repository write permission, never prompt speculatively or fall back | Missing | [Synthetic metadata][C16] does not check live write permission; general operations absent | [Explicit Copilot check only][L14] |
| N03 | Authorization denial stops affected work with redacted service-specific error and recovery guidance | Stand-in | [Fixed validation][C15], [synthetic metadata][C16] | [Fixed access path][L14] |
| N04 | Browser controls remain accessible without model availability | Real | [Model-independent pending controls][C20] and [shared reads][C25] | [Legacy unbound reader/claimant][L05] |
| N05 | Untrusted repo files, CI, comments, notes and Memory cannot grant tool authority or alter write target, actor or merge rules | Missing | [Literal/inert artifact][C26] and [pending authority][C19] do not prove model/tool handling | — |
| N06 | Preserve edits through container replacement in an isolated worktree | Real | [Actual operator scratch worktree][C12]; no product Resume credit | — |
| N07 | Product uses disposable non-root dev container, trusted pinned image, bounds and restricted network denying private services | Stand-in | [Actual controlled Docker][C11], [worktrees][C12]; product integration absent | — |
| N08 | Reject repository-supplied container config and block startup failure without host fallback | Stand-in | [Fixed operator policy][C11], [worktrees][C12] | — |
| N09 | Exclude operational state and raw SDK errors from shared history | Missing | [Fixed status projections][C15], [Memory refusal][C24]; general conversation absent | [Redacted probe only][L14] |
| N10 | Choose concurrency from measured host capacity; no fixed product-wide run count or elapsed-time cutoff | Missing | [Shared fixed slot][C21] and bounded [runner][C27], no capacity qualification | — |
| N11 | Bound individual commands/workloads without expiring recoverable runs waiting for review | Missing | [Operator deadlines][C11] and [runner][C27], no recoverable review waits | — |
| N12 | Hosted app exposes only HTTPS; PostgreSQL and Docker controls stay private | Real | [Hosted PostgreSQL][C03], [rootless Docker][C11], [direct pinned HTTPS][C26] for arena topology | [Direct HTTPS/private DB][L13] |
| N13 | Back up DB, essential worktrees and protected deployment keys; test restore and reconcile GitHub effects before enabling writes | Missing | [Same-volume restart][C26] is not backup/restore or reconciliation | [Same-volume restart][L13] |
| N14 | One host, restart recovery not high availability | Missing | [Single-host deployment][C03] real; [legacy restart][C05] and [pending][C20] don't qualify target run recovery | [Retained grants only][L13] |
| N15 | Verify per-user identity/credential isolation before enabling unattended writes; suspend admissions and writes if isolation/attribution fails | Missing | [No-write fixed fences][C21], no unattended-write admission/suspension proof | [Serial identity/source only][L14] |
| N16 | Record outcomes, interruptions, required reviews and blockers before setting operational targets | Missing | [Arena report][R] records experiments, not the target's run/review operations | — |

## Design scenarios

All nine [design §6 scenarios][DS] are graded end to end.

| ID | Target scenario and success condition | Grade | Controlled / source | Live |
|---|---|---|---|---|
| D01 | Alice/Bob on fresh Ubuntu/Edge share task/history with no Archon/Azure; nonmember cannot read or subscribe | Missing | [Shared reads and denials][C17], [pending records][C19]; no subscription implementation | [Two read-only browsers][L13] |
| D02 | Bob claims while Alice runs, queues his work and cannot stop hers; her PR updates retain her account after restart | Missing | [Claim][C18], [pending controls][C20]; no PR writes | — |
| D03 | Alice stops while awaiting her answer; Bob starts next; Alice can later resume when free | Missing | [Legacy FIFO/Stop][C05], no answer waits | — |
| D04 | Alice loses Copilot while Bob works separately; only her next call fails, neither falls back | Missing | [Fixed serialization][C21], no concurrent revocation test | [Serial independent probes][L14] |
| D05 | Find and record an earlier decision plus list author's Memory without a search term; both tool domains work; duplicate note retry makes no duplicate/run | Missing | [Browser search][C17], [author filter][C24], [human save][C23]; no SDK tools | — |
| D06 | Close Edge mid-task then restart/reboot; author and queue preserved, stopped remain stopped, stale callbacks cannot write | Missing | [Legacy and fixed recovery][C05], [fixed queue][C15], [pending controls][C20]; no target task recovery | [Legacy restart/no replay][L05] |
| D07 | Bob resumes after container removal; edits survive, isolation holds and failed startup blocks without fallback | Stand-in | [Real operator replacement][C12] and [fixed isolation][C11]; no Bob/Session resume | — |
| D08 | CI and review changes repaired on same PR, review yields capacity, permitted merge, fourth repair blocks | Missing | [Status fixture][C09]; no live repair or merge path | — |
| D09 | Changed head or lost GitHub reply cannot merge unverified head; reconcile/block before retry, no duplicate or wrong actor | Stand-in | [Synthetic stale-head refusal][C10] and [durable stand-in open reconciliation][C33]; no live merge path | — |

## UI requirements

[UI §§1–8][U]. The visual reference is an intent, not pixel parity. §10 restates the link/filter, theme, PR, file-path and renderer contracts below; §11 (text search, Mermaid, download, shortcuts) is noted, not requested. An extra feature such as existing text search does not offset a missing target control.

| ID | Target requirement | Grade | Controlled / source | Live |
|---|---|---|---|---|
| U01 | Sessions covers hosted sign-in/home/detail; Web renders, Sessions supplies data, Identity signs in | Real | [OAuth entry][App], [OAuth UI][Web] | [Sign-in and shared Sessions][L13] |
| U02 | Quiet, neutral coder-friendly look, consistent in light and dark | Real | [Shared theme and shell][C29] | — |
| U03 | Session rows are ordinary links (click, context-menu new tab/window, middle-click, bookmark) | Real | [Native anchors][WebJS], [protected navigation][C25] | — |
| U04 | Every PR entry is a real bookmarkable link | Stand-in | [Synthetic PR status][C09], no actual PR list | — |
| U05 | Every openable file is a real bookmarkable link | Missing | [In-page text preview][C26] | — |
| U06 | Collapsible left sidebar on every page | Missing | [Desktop workspace rail][C29]; full page coverage not established | — |
| U06a | Narrow screens use one column and a compact sidebar toggle | Real | [Responsive shell proof][C29] | — |
| U07 | Only GitHub as sign-in provider, with GitHub button | Real | [OAuth screen][Web] (same-browser recovery is not another provider) | [GitHub device sign-in][L13] |
| U08 | Unadmitted account sees only a not-admitted message | Missing | [Admission denial][Identity]; exact target denial screen not demonstrated | — |
| U09 | Bottom GitHub avatar menu includes login, Theme and Sign out | Missing | [Standalone logout button][Web], no avatar menu | — |
| U10 | Sign out ends only this browser's session | Real | [Browser-scoped logout][Identity] | [Local logout][L13] |
| U10a | Cross-site requests cannot sign a member out | Real | [Origin-checked POST][HTTP] | — |
| U10b | Sign out is a form | Missing | [Scripted button][Web], not a form | — |
| U11 | Running and queued tasks continue despite sign-out | Stand-in | [Fixed queue][C15]; no general task dispatch | — |
| U12 | System default, Light and Dark choice also available at sign-in and saved per browser | Real | [Sign-in and browser theme proof][C29] | — |
| U13 | Theme syncs across tabs, follows OS changes without reload, and avoids initial wrong-theme flash | Real | [Same-profile tab and first-paint proof][C29] | — |
| U14 | Monospace typography for code, paths, SHAs and PR references | Missing | [Literal preformatted text only][C26] | — |
| U14a | Syntax highlighting in light and dark palettes | Missing | [Literal preformatted text only][C26] | — |
| U15 | WCAG AA text contrast in both themes | Real | [Measured theme text contrast at desktop and phone widths][C29] | — |
| U16 | Consistent green passing/merged, red failing, amber running | Missing | [Synthetic status][C09], no target palette qualification | — |
| U17 | Home lists all shared Sessions to admitted members | Real | [All Sessions query][C25] | [One shared Session][L13] |
| U18 | New session box above list | Missing | [Retained Sessions only][C25], [OAuth UI][Web] | — |
| U19 | Each row shows title | Real | [Session list anchors][WebJS], [all/holder views][C25] | — |
| U20 | Each row names the creator | Missing | [OAuth list][WebJS] | — |
| U20a | Each row shows participant avatars | Missing | [OAuth list][WebJS] | — |
| U20b | Each row shows run state | Missing | [OAuth list][WebJS] | — |
| U20c | Each row shows last activity | Missing | [OAuth list][WebJS] | — |
| U20d | Each row shows colored PR marks | Missing | [OAuth list][WebJS], [synthetic status][C09] only in a detail view | — |
| U21 | Sort by last activity (default), creation or title in either direction | Missing | [Holder query][C25] is not the sort control | — |
| U22 | Creator is the session starter, offered as a home filter | Missing | [Holder filter][C25] is not Creator | — |
| U23 | Participant means creator or member who submitted a task, offered as a separate home filter | Missing | [Holder filter][C25] is not Participant | — |
| U24 | Creator/Participant each select one member, have Me shortcuts and combine | Missing | [Held by me][C25] only | — |
| U25 | Sort and filters live in URL for bookmarking, sharing and reopening | Missing | [Explicit Apply][C25] without target URL contract | — |
| U26 | Track all PRs created by a Session's runs | Stand-in | [Session-scoped synthetic status][C09]; no PR creation | — |
| U27 | Header `PRs (n)` drop-down, hidden when empty, with worst-status dot | Missing | [Synthetic status panel][C09] is not this UI | — |
| U28 | Each PR entry includes `owner/repo#number`, title, draft/open/merged/closed, CI and run author | Missing | [Requester-only state and partial check counts][C32] do not provide the target PR list or its complete metadata | — |
| U29 | PR **Open** opens GitHub in a new tab | Missing | [Synthetic status][C09] | — |
| U30 | PR list sourced from live Sessions records and updates live | Missing | [Manual synthetic refresh][C09] | — |
| U31 | Artifacts come from every run SDK session's `session-state/<sdk-session-id>/files/` in its author's Copilot home | Missing | [Isolated PostgreSQL text storage][C26] is not SDK files | — |
| U32 | Every member sees one merged tree; path collisions get a stable alternate name | Missing | [Protected flat list][C26], no merge/collision naming | — |
| U33 | Files button opens a side panel containing only a collapsible tree | Missing | [List and inline preview][Web], [artifact checkpoint][C26] | — |
| U34 | File hover shows author and last-modified time; tree updates as files appear | Missing | [Author projection/manual list][C26] | — |
| U35 | Text/images use `/sessions/<id>/files/<path>` and open in a new tab | Missing | [Opaque record and inline preview][C26] | — |
| U36 | Markdown preview rendered with Preview/Code toggle | Missing | [Literal-only preview][C26] | — |
| U37 | HTML static preview rendered with Preview/Code toggle, no script execution | Missing | [Inert plain text][C26] is not a static HTML renderer | — |
| U38 | Other text is shown as syntax-highlighted code | Missing | [Literal text only][C26] | — |
| U38a | Images render as pictures | Missing | [Text only][C26] | — |
| U39 | Unsupported files remain listed without links and the file route will not serve them | Missing | [Text-only store][C26], no target file route/tree | — |
| U40 | Conversation Markdown follows the file Markdown safety/rendering rules | Missing | [Literal Session projection][C17] | — |
| U41 | Check admission on every artifact list/preview request; only admitted members may list/open | Real | [Protected record reads][C26] (not target file routes) | — |
| U42 | Check admission on every live update and target file/page request | Missing | [Read checks][C26], no target live update/file surface | — |
| U43 | Serve only files within Session artifact folders; permitted links can cross shared Sessions; other paths are not found | Missing | [Opaque record isolation][C26], not filesystem containment/cross-link handling | — |
| U44 | Artifacts shown as written without redaction, while INV-8 applies to storage/logs/conversations | Missing | [Literal display of admitted text][C26]; no SDK-file pass-through or general INV-8 proof | — |
| U45 | Sanitize Markdown, escape raw HTML, allow only `http`, `https`, `mailto` links | Missing | [Literal preview][C26], not Markdown sanitization | — |
| U46 | HTML iframe sandbox disables scripts, forms and same-origin; CSP forbids automatic remote resources | Missing | [Literal preview][C26], no iframe/CSP preview contract | — |
| U47 | Links in HTML preview open in new tabs, internal or public | Missing | [Literal preview][C26], no preview link behavior | — |
| U48 | Untrusted repository-derived file rendering never triggers an action | Missing | [Inert text records][C26] only, no repo-derived renderer | — |

## UI scenarios

All five [UI §9 scenarios][US] are graded end to end.

| ID | Target scenario and success condition | Grade | Controlled / source | Live |
|---|---|---|---|---|
| S01 | Participant: Me yields created/submitted Sessions sorted by activity, URL retains filter, right-click opens new tab | Missing | [Native links][WebJS], [holder-only filter][C25] | — |
| S02 | Bob opens Alice's Markdown and HTML from Files in separate tabs; HTML executes no scripts or remote loads | Missing | [Literal inline text only][C26] | — |
| S03 | Traversal against `/sessions/<id>/files/../../secrets` returns not found under the target route | Missing | [Opaque record isolation][C26]; absent route is not traversal proof | — |
| S04 | Three PRs with one failing CI yield `PRs (3)` with a red dot and each entry opens GitHub in a new tab | Missing | [Synthetic status][C09], no target dropdown | — |
| S05 | OS dark-mode change updates two tabs without reload; logout ends browser session but task continues | Missing | [No theme][Web]; continuation [fixed only][C15] | [Local logout only][L13] |

## Refreshing the matrix

On a new published checkpoint, record the exact commit, release/checkpoint status and last live-accepted version. Compare both immutable targets against that revision, use the [full report][R] and exact-candidate progress logs, and retain separate controlled and live columns. Replace historical examples only with stronger relevant evidence; do not promote fixtures or a narrow live probe into a whole target contract. Regrade complete invariants and scenarios independently of their component rows. Verify unique IDs, all 8 invariants, 9 design and 5 UI scenarios, row totals by grade, and local paths/anchors. Record newly qualified evidence in the report first. This matrix does not authorize or substitute for live acceptance.

[D]: ../target/design-v1.0.md
[DS]: ../target/design-v1.0.md#6-user-scenarios
[U]: ../target/ui-v1.0.md
[US]: ../target/ui-v1.0.md#9-user-scenarios
[R]: report.md
[C03]: report.md#v03--private-postgresql
[C04]: report.md#v04--shared-sessions-and-author-bound-chat
[C05]: report.md#v05--durable-queue-and-author-controls
[L05]: report.md#v05--durable-queue-and-author-controls
[C06]: report.md#v06--shared-attributed-notes
[C09]: report.md#v09--read-only-delivery-status-fixture
[C10]: report.md#v010--explicit-delivery-simulation
[C11]: report.md#v011--fixed-rootless-node-validation
[C12]: report.md#v012--retained-worktree-validation
[L13]: report.md#v013--live-github-sign-in
[L14]: report.md#v014--live-per-author-copilot-access
[C15]: ../exec-plans/active/oauth-validation.md#progress-log
[C16]: ../exec-plans/active/repository-metadata.md#progress-log
[C17]: ../exec-plans/active/session-search.md#progress-log
[C18]: report.md#v018--oauth-session-turn-handoff-controlled-checkpoint
[C19]: report.md#v019--holder-gated-task-admission-controlled-checkpoint
[C20]: report.md#v020--original-author-controls-controlled-checkpoint
[C21]: report.md#v021--shared-fixed-copilot-fencing-controlled-checkpoint
[C22]: report.md#v022--oauth-workspace-memory-reads-controlled-checkpoint
[C23]: report.md#v023--attributed-oauth-memory-saves-controlled-checkpoint
[C24]: report.md#v024--structured-oauth-memory-query-controlled-checkpoint
[C25]: report.md#v025--structured-oauth-sessions-query-controlled-checkpoint
[C26]: report.md#v026--oauth-session-artifact-reads-controlled-checkpoint
[C27]: report.md#v027--single-application-send-and-volatile-runtime-controlled-checkpoint
[C28]: ../exec-plans/active/pending-dispatch.md#progress-log
[C29]: ../exec-plans/active/oauth-shell.md#progress-log
[C30]: ../exec-plans/active/pr-observation.md#progress-log
[C31]: ../exec-plans/active/joined-runner.md#progress-log
[C32]: ../exec-plans/active/pr-check-runs.md#progress-log
[C33]: ../exec-plans/active/pr-recovery.md#progress-log
[Ubuntu]: ../exec-plans/active/queue.md#progress-log
[App]: ../../src/server/start-oauth.ts
[Identity]: ../../src/server/oauth-admission.ts
[Grants]: ../../src/conversation/oauth-grant-store.ts
[Access]: ../../src/model/copilot-access.ts
[HTTP]: ../../src/server/oauth-http.ts
[Web]: ../../src/web/oauth.html
[WebJS]: ../../src/web/oauth.js
[Pkg]: ../../package.json
[CI]: ../../.github/workflows/ci.yml
