# Arena c4 proxy decisions

## v0.1

| Question or gate | Proxy answer |
| --- | --- |
| Approve the initial design and map, and use a custom local-only workflow instead of the repository default? | Yes. The only publication exception is the contestant's single commit and push per verified version, to `refs/heads/arena/c4-sol`. Subordinate agents do not publish; no PRs. |
| Approve the three saved artifacts? | Yes. Use loopback, one app-memory conversation, real Copilot by default, and independently verify its no-tools boundary. |
| Planning blocker: what deadline and what happens after an uncertain turn? | 60 seconds; visibly retire the context and use a fresh restricted session only on the next explicit turn, with no replay. This supersedes the initial proposal to require a restart. |
| Approve that revised design and its remaining proposals? | Yes. Use the proposed wire shapes, coarse error classes, and bounded pending-state refresh. Verify CLI compatibility, tool restrictions, and retention in implementation. |
| Approve implementation of M-01? | Yes. Keep deterministic checks, actual Edge verification, and live CLI restriction and conversation evidence distinct. |
| Can implementation change the version pair after the installed CLI and stable SDK disagree on the protocol? | Yes. Try official prereleases or a contestant-local pinned CLI without changing the installed CLI. Do not bypass the protocol guard or relax the tool restrictions. |
| Does the independent no-tools verification qualify v0.1? | Yes. The actual CLI's empty tool/MCP catalog and non-repo context are the primary evidence; the deny-all callback is tested directly as defense in depth. A CLI-originated callback was not observed; do not add an available tool to production to elicit one. |
| Do the production-oriented reviewer and named CI gates block this arena release? | No. The arena made independent reviews optional and the base lacks the named Docker/Postgres CI job. Record the isolated Linux and exact integrated Windows results as such, not as hosted CI. |

## v0.2

| Question or gate | Proxy answer |
| --- | --- |
| How should Edge reach Ubuntu if SSH forwarding is disabled? | Use direct LAN HTTPS on `192.168.1.55:4434`. Bind that address only, keep forwarding disabled, and pin the self-signed certificate's SPKI in disposable Edge. A trusted deployment certificate remains outstanding. |
| Approve the v0.2 design, including login and private disk behavior? | Yes. Use an in-memory opaque browser session and a private atomic disk snapshot. Persist admission before model send and settlement before reporting success. On restart retain history, mark pending turns interrupted, and never replay or restore model context. Invalid state blocks startup. |
| Approve M-02 as one milestone? | Yes. Test the exact candidate code on real Ubuntu and Windows Edge; preserve the Windows localhost path. No interim pushes or PRs. |
| Can the scoped Ubuntu Copilot authorization be substituted with a fake? | Initially considered as an operator-only stand-in, then superseded by the explicit proxy decision to use `copilot-dev`'s existing authorized login in place for the arena. Do not obtain, move or export the token or fall back. A real authenticated turn and restart in Edge are required; dedicated scoped production login and per-user credentials remain outstanding. |
| Do the updated design and plan match that authorization? | Yes. Existing-login use is explicit and limited to the arena, keeps the no-tools gate, and does not authorize off-arena runtime state or other GitHub writes. |
| Can the official Copilot CLI itself access the existing `gh` provider? | Yes, in place only, with SDK provider readback and no application token handling. The app does not invoke `gh auth token`. Keep the process write restrictions and disposable CLI state. |

## v0.3

| Question or gate | Proxy answer |
| --- | --- |
| Approve the design and map as saved? | Yes. Change hosted storage only. Keep private PostgreSQL 17, one versioned JSONB snapshot and advisory writer ownership, plus an idempotent explicit disk import that refuses merges. Restart on uncertain storage rather than retrying a possibly committed write. |
| Approve the single M-03 migration and runtime milestone? | Yes. Both share writer ownership and atomicity, so prove them together against actual Ubuntu PostgreSQL and the real Copilot/Edge path; preserve Windows and use no interim pushes. |
| Can the importer rewrite text PostgreSQL cannot store? | No. Reject unrepresentable text without changing the original or creating a partial import. Preserve Windows local behavior. |

## v0.4

| Question or gate | Proxy answer |
| --- | --- |
| Approve the design, map, no-PR workflow and proposed defaults? | Yes. Use two independent stand-in browser identities; only Alice has the authorized live provider. One active turn globally, at most four warm author-bound contexts, eight-hour and 16-cookie cap, opaque links, 120-character titles, and 64 KiB request limit. |
| How should storage recover and legacy history gain an owner? | Use exclusive PostgreSQL writer ownership, restart on storage uncertainty, and an explicit transactional singleton cutover with an admitted owner. Never infer ownership, merge, or replay. |
| Approve the Sessions work split? | Yes. Start T-01 cutover, then T-02 identity and claims and T-03 author-bound execution; ship only after the joint real Ubuntu and two-profile Edge acceptance. |

## v0.5

| Question or gate | Proxy answer |
| --- | --- |
| Approve the queue and control design, proposed capacities, idempotency, polling and Resume? | Yes. Use eight queued per session and 32 globally, canonical lowercase v4 UUID keys, and normalized input compared exactly. Stop revokes execution before acknowledgment. Resume is explicitly confirmed and always creates a fresh attempt. |
| How should recovery handle a crashed app and uncertain old CLI retirement? | Do not replay an uncertain send. An active attempt becomes interrupted; only never-started queued work may advance after positive retirement proof. If proof is unavailable, keep the durable execution block and require explicit operator-confirmed retirement. |
| Approve the execution plan? | Yes. Use independently verifiable tasks and one final release commit. Require matching actual Ubuntu PostgreSQL and Windows plus controlled and live disposable Edge acceptance; no production CI or reviews claimed. |
| Can in-process retirement proof survive an app restart? | No. A new app cannot trust an old receipt, elapsed time, or the database writer lock. Require explicit operator confirmation if the prior process identity and retirement cannot be established. |
| Can the browser use the claimant to show Stop and Resume? | No. Project the server-verified viewer on the protected response. Keep original-author enforcement in the API, never reveal the browser cookie or retirement confirmation. |

## v0.6

| Question or gate | Proxy answer |
| --- | --- |
| Approve the design and map? | Yes. Put explicit member-authored notes in Sessions, with no model context injection, tool access, or changes to Windows chat or the hosted queue. |
| Keep earlier text or only attribution? | Keep full attributed revisions; do not offer deletion or imply a retention or erasure guarantee. Reject stale edits and require refresh and reconciliation. |
| How should users recover a create with an uncertain outcome? | Reconcile explicitly with the same canonical UUIDv4 and exact normalized text scoped to the original author; never retry automatically or overwrite an accepted note. |
| Which search and size limits apply? | Use bounded case-sensitive literal search, with the drafted 20-row pages and 4,096-character body maximum. |
| Which secret-pattern assurance can the release claim? | Generically reject recognizable provider key shapes, PEM private key headers and URI credentials. Use synthetic fixtures only; do not claim comprehensive detection or erasure. |
| Approve M-06 implementation? | Yes. Use staged real PostgreSQL and controlled dual-profile Edge acceptance, then run the live queue regression on the same candidate before publishing. |

## v0.7

| Question or gate | Proxy answer |
| --- | --- |
| Can the active design shorten unchanged flows to stay within its word limit? | Yes. Link to immutable released submit/dispatch and historical upgrade contracts without changing their behavior or removing cross-cutting invariants. |
| Approve the design and safe defaults? | Yes. Share immutable member-authored plain text within its session. Render literal text, reconcile saves explicitly by key, and do not add file handling, repository access, downloads, model context or tools. |
| Approve M-07 and the staging plan? | Yes. One milestone; independently stage the released baseline and candidate under private c4 roots, prove the additive migration and controlled two-profile behavior, then run the parent-owned exact-candidate live regression before publishing. |

## v0.8

| Question or gate | Proxy answer |
| --- | --- |
| Approve the design and map as written? | Yes. Add an explicitly selected, labelled local OAuth-shaped fixture. Fixed callback, browser-bound one-use challenges, fixed roster mapping, bounded state and exchange, rotation, logout and no fallback. Do not call GitHub, expose provider tokens or use the arena model login in fixture mode. |
| Does v0.8 need a data migration or a second live provider credential? | No. Reuse released v0.7 PostgreSQL and actor IDs. The arena password and Alice’s authorized provider remain in a separate explicitly selected mode for regression only. |
| Approve M-08 implementation and release gates? | Yes. Prove callback races and authority, run controlled paired Edge against actual Ubuntu PostgreSQL, and prove the prior live arena mode separately on the same candidate. |

## v0.9

| Question or gate | Proxy answer |
| --- | --- |
| Approve the design and map? | Yes. Show bounded, inert synthetic delivery status only for an existing Session and admitted fixture-mode viewer. Distinguish empty from unavailable. No schema change, live GitHub, repository access, external links or fetching, background actions, or model tools. |
| Approve M-09 and its proofs? | Yes. Independently stage exact inputs and prove authorization, projection and manual reads in the controlled Ubuntu PostgreSQL and two-profile Edge path. Confirm that arena mode lacks the feature, and run the prior live chat regression separately before release. |

## v0.10

| Question or gate | Proxy answer |
| --- | --- |
| Approve the design and map as written? | Yes. A synthetic row owner must explicitly confirm the current verified head. Record at most one bounded receipt per row in the app process; refuse stale evidence and reconcile uncertain outcomes by reading, not automatic retry. No real PR updates, model access or automation. |
| Approve M-10 and its proofs? | Yes. Run direct authority/evidence checks and controlled two-profile Edge on Ubuntu with real PostgreSQL; test the live arena regression separately on the same candidate. This slice is not v1.0 target parity. |

## v0.11

| Question or gate | Proxy answer |
| --- | --- |
| Approve the design and map as written? | Yes. Add an operator-only check for a fixed synthetic Node workload on rootless Docker, not an execution feature or a claim about hostile workloads. Require a trusted locally prepared image and actual enforced isolation; no automatic fetch or host fallback. |
| Approve M-11 and its proofs? | Yes. Check daemon and image first. If any fixed boundary cannot be verified, report it rather than weakening the check. Otherwise run the exact-candidate container proof and controlled Edge pair, then separate live browser regressions. |
| Can creation use the exact official OCI index rather than the daemon's unresolved direct child reference? | Yes. Pin the independently verified index and explicit Linux AMD64 platform, disable pulling, and require the same verified platform image ID before creation and again on the exact owned container before startup. Do not use a tag or weaken runtime controls. |
| How should the exact owned container prove its selected platform before startup? | Require Docker's reported index in `.Image` and the independently verified child digest, Linux OS and AMD64 architecture in `.ImageManifestDescriptor`. An unstarted probe confirmed those fields; refuse missing or mismatched values without starting. |

## v0.12

| Question or gate | Proxy answer |
| --- | --- |
| Which real capability can be proved independently of per-user grants? | Run the designated public scratch repository's tests in a disposable, isolated container on an actual Git worktree. Prove a benign edit survives container replacement without exposing another run's files or Git metadata. This does not prove Sessions integration or per-user authorization. |
| Approve the saved design and M-12 plan? | Yes. Use credential-free remote reads only, a reviewed pinned commit and fixed test entry, and actual Ubuntu isolation and cleanup. The OAuth app is registered for a later version; do not use the historical operator login for product chat. |

## v0.13

| Question or gate | Proxy answer |
| --- | --- |
| Which part of real GitHub access should land first? | Verify both real GitHub accounts by numeric ID, admit them to one read-only Sessions workspace, and recover the same browser without a second consent. Leave Copilot and repository permissions for separate milestones. |
| Which GitHub account and scopes should be used? | Alice `51274745` and live Bob `371530974`, using their own app grants and no requested scope. Refuse broader returned grants. Do not retain or use the withdrawn Bob stand-in. |
| How far does recovery extend? | Only the same browser with an explicit recovery action and a stored, revalidated grant. Do not revive stale app sessions or infer identity from historic fixture rows. Outage is not revocation. |
| Approve the v0.13 design and plan? | Yes. Preserve prior flows by linking the immutable v0.12 snapshot where historical detail was shortened. Use fresh OAuth-only provisioning and prove the candidate with controlled gates before requesting live consent. |

## v0.14

| Question | Arena proxy decision |
|---|---|
| Put qualification in the browser, in the queue, or in an operator command? | Use one explicit authenticated **Test Copilot access** action on the OAuth Session detail. It proves caller-to-author binding without enabling queue dispatch, tools, repository work, or an operator acting as a user. |
| Reuse the live grants from v0.13 without another sign-in? | Use existing browser authority or explicit recovery only if valid. The prior profiles deliberately logged out, so new disposable profiles need fresh consent after both users are ready. The retained encrypted grants are not browser authority. |
| What distinguishes a pass from identity or a controlled test? | Independently prove the exact supplied token's GitHub numeric account, explicit-only credential source before model send, actual reply and confirmed local retirement, serially with one fixed prompt per author. No fallback, broader scope, stand-in, automatic retry or raw reply. Missing proof for either author blocks release. |
| Approve the saved design and plan? | Yes. Link prior decisions rather than deleting released behavior. Implement T-14 through T-17 in order; preserve exact-candidate arena gates, unchanged CI and the no-PR boundary. |
| Is the host's piped crash collector a release blocker? | No; coordinator accepts the residual host risk. `homeserver-dev` runs Apport via `core_pattern` with `suid_dumpable=2`. The shell soft core limit is zero; start the credentialed runtime with both soft and hard limits zero. Apport receives the crashed process limit via `%c` and normally ignores executables outside Ubuntu packages, including the arena-installed Node and Copilot CLI. This is not a guarantee against process-memory collection or later host-policy changes. Do not change shared kernel settings. Credential binding, no credentials in the dev container, and redaction before storage, logging and display remain required. |
| How should later live acceptance avoid churning the shared OAuth app? | Preserve valid grants and browser recovery authority. Do not log out real acceptance users or request new device consent unless GitHub rejects the stored grant with HTTP 401 or a named target scenario requires fresh sign-in. Keep live browser sessions usable for a day unless the design says otherwise. Tell the coordinator before any future private device dialog appears; do not put codes in chat or logs. |

## v0.15

| Question | Arena proxy decision |
|---|---|
| Is a recorded target enough, or must this increment prove GitHub repository permission? | A fixed recorded repository is enough. Select the corresponding scratch repository server-side for each verified author. Record its numeric ID and name; do not fetch contents, request scopes, or claim permission proof. |
| Approve the saved design and repository map? | Yes. Keep one serial execution slot shared with the probe. Prove both authors' bindings in controlled tests, then at most one live Alice prompt under existing authority. Bob's live queued work remains outstanding. Do not obtain fresh consent in this increment or turn a retained grant into browser authority. |

## v0.18

| Question | Arena proxy decision |
|---|---|
| Does claiming transfer control over accepted work? | No. Last committed explicit claim wins; same-holder claim is a no-op. Claim changes only the holder. |
| How should a browser handle an uncertain claim? | Read the currently committed holder through the protected route; never repeat the POST automatically. |
| Approve implementation and publication? | Yes, for the guarded handoff and readback only. Publish the exact candidate as a controlled checkpoint, not a release or independent review result. |

## v0.19

| Question | Arena proxy decision |
|---|---|
| Admit and execute a task in the same increment? | No. Record a pending request and show that it has not dispatched. Use an explicit additive OAuth migration; no execution slot or external effects. |
| Who may submit and reconcile? | Require the current holder at commit. Bind original author and fixed repository server-side. Only that author can reconcile the exact request, including after handoff; members see bounded status only. |
| Keep the design within its word ceiling? | Move the fixed validation contract verbatim to its own linked document. Approve flow 19, its plan and implementation for controlled publication only. |

## v0.20

| Question | Arena proxy decision |
|---|---|
| Does control follow the holder or browser? | Neither. Stop and Resume require current authority for the original author, including from another independently authorized browser. Peers still read shared status. |
| What does Stop mean while there is no dispatcher? | Record a durable stopped state for the same request; Resume returns it to pending. Require matching revision and reconcile uncertainty by protected readback, not replay. |
| Approve implementation and publication? | Yes, for undispatched requests, explicit additive migration, and controlled publication only. No cancellation or execution claim. |

## v0.21

| Question | Arena proxy decision |
|---|---|
| Enable free-text dispatch now? | No. Keep it off until runtime non-retention and no-retry behavior can be substantiated. Harden the existing fixed paths without changing their prompts. |
| Release the shared slot as soon as the runner returns? | No. Require proven retirement, no unresolved intent and confirmed settlement when needed. Preserve the fence on uncertainty. |
| Approve implementation and publication? | Yes, for fixed fencing with controlled verification only. Use public locked dependency reads if private offline metadata is incomplete; no live provider or release. |

## v0.22

| Question | Arena proxy decision |
|---|---|
| Can OAuth reuse existing legacy data or install during startup? | No. Explicitly install fresh, verified empty storage within the OAuth-only provision. No automatic repair, import, startup migration or fallback. |
| Who reads Memory? | Current verified workspace members only, not just the turn holder. Keep projections bounded and refuse unsafe retained fields before disclosure. |
| Approve implementation and publication? | Yes, read-only product behavior with synthetic harness seeds and controlled verification only. |

## v0.23

| Question | Arena proxy decision |
|---|---|
| Who creates and revises? | Current members can create; only the original author can revise the matching head. Holding the Session turn has no effect. |
| How is an uncertain revision confirmed? | Add an optional revision receipt UUID offline, unique by author, without changing existing rows. Match the exact submitted revision, not just its text or current head. No automatic replay. |
| Approve implementation and publication? | Yes, only with verified diagnostic privacy and controlled evidence. Fail closed without altering host policy. |

## v0.24

| Question | Arena proxy decision |
|---|---|
| Expose arbitrary author selectors? | Offer All/My only in the browser. Preserve legacy exact creator requests at the API boundary, mutually exclusive with the new author selector. |
| Filter before validating stored heads? | No. Validate the entire bounded snapshot before author, text or cursor selection. Refuse unsafe rows, overflow or incomplete reads without partial results. |
| Approve implementation and publication? | Yes, for controlled read-only behavior. Local exact-candidate evidence is not hosted CI or a release. |

## v0.25

| Question | Arena proxy decision |
|---|---|
| Which structured Session fact can be used now? | Only the recorded holder. Repository bindings belong to requests/runs, and the Session does not retain authoritative date, status or an unclaimed state. |
| Should a holder filter narrow authority? | No. Return screened protected links to members; filter only after whole-result validation. Keep literal search separate. |
| Approve implementation and publication? | Yes, for this read-only controlled slice, not target-level query parity or release. |

## v0.26

| Question | Arena proxy decision |
|---|---|
| Adopt the legacy artifact store or install at startup? | No. Use a separate verified empty OAuth store with an explicit offline operation, and harness-only synthetic seeds. |
| What does preview permit? | Read only from the addressed Session with current membership before read and disclosure. Screen whole fields, render literal text, and provide no download, mutation or model/tool behavior. |
| Approve implementation and publication? | Yes, for this controlled checkpoint, with unchanged bounded retries on synthetic pair failures and no live acceptance claim. |

## v0.27

| Question | Arena proxy decision |
|---|---|
| Can the app promise exactly one provider delivery? | No. Promise one prompt-bearing application RPC per authorized attempt and no replay after ambiguity. Treat SDK/provider retries and remote retention as outside that guarantee. |
| Is ordinary scratch and graceful deletion sufficient? | No. Require proven private volatile, swap-blocked scratch and confirmed retirement. The opt-in profile may accept canonical kernel random devices with positively verified namespace and device identity; fixed policy stays unchanged. |
| Approve implementation and publication? | Yes, for the offline-qualified runner and local checkpoint only. A separate increment connects pending dispatch. |

## v0.28

| Question | Arena proxy decision |
|---|---|
| Enable production dispatch from the LAN process? | No. Fail startup if enabled until a separately isolated author process and approved transport can be positively verified. Keep record-only admission and the fixed lanes unchanged when disabled. |
| Can the PostgreSQL, Edge and BYOK evidence be joined into a live claim? | No. They independently prove durable fencing, redacted readback and controlled runner behavior. None proves the production CAPI composition. Publish as partial only. |

## v0.29

| Question | Arena proxy decision |
|---|---|
| Share theme through the server or browser? | Browser preference only. Initialize before paint from a same-origin asset; keep identity and workspace data out of theme storage and leave CSP unchanged. |
| What does this UI slice claim? | Responsive OAuth workspace and verified theme behavior only, not renderers, PR menus, or release readiness. |

## v0.30

| Question | Arena proxy decision |
|---|---|
| Does observing a PR associate it with a run or prove write authority? | No. Verify exact author, repository and PR once and expose only a requester-local status and canonical link. No persistence, CI or permission inference, polling, or repository writes. |
| What does the checkpoint prove? | Actual controlled app boundaries with synthetic GitHub transport. Live provider observation and the delivery lifecycle remain separate. |

## v0.31

| Question | Arena proxy decision |
|---|---|
| How should the LAN worker reach the isolated runner? | Give one owned launcher a private per-attempt stdio stream. Qualify the SDK/CLI without the prompt, then send one bounded frame after durable intent and fresh exact author checks. No app Docker access, shared listener, inherited credential or fallback. |
| Does runner completion release the slot? | No. Require independent positive retirement of the exact child and confirmed original-attempt settlement. Keep uncertain results fenced and never replay a possible send. |
| Does this qualify production activation? | No. Publish only bounded offline composition evidence. Real author-bound CAPI and permitted egress, composed failure-injection gaps, and live acceptance remain separate. |

## v0.32

| Question | Arena proxy decision |
|---|---|
| Reject a possibly stale head or show a snapshot? | Show a requester-only, explicitly possibly stale snapshot for the exact observed PR head SHA. Do not fetch the PR again or reuse older evidence. Repeat the exact authority and cancellation check before disclosure. If check-run evidence is absent or unavailable, keep only the released PR observation while authority is current. |
| Show check names or aggregate counts? | Show bounded enum counts, not check names. Accept a nonnegative safe-integer total above 20 when the first page contains exactly `min(total_count, 20)` valid rows; any inconsistency makes evidence unavailable. No pagination. GitHub check runs omit external status contexts, reviews and rules; they do not prove CI green or merge readiness. |

This design starts from published `2f90d96`. The [v0.30 controlled PR read](../exec-plans/active/pr-observation.md#progress-log) and the [v0.31 controlled joined pair](../exec-plans/active/joined-runner.md#progress-log) remain separate evidence; neither demonstrates v0.32 check-run behavior or live provider acceptance.

## v0.33

| Question | Arena proxy decision |
|---|---|
| What is approved from `90c4351`? | Design only: [controlled durable PR association and local readback](../design-docs/design.md#31-recover-a-controlled-runs-unconfirmed-pr-open) and scoped editorial cross-links. Explicit fresh disposable install and immutable synthetic fixture context only; no product startup, import or route, manual link, real GitHub write, new consent or existing live profile use. No implementation or publication approval. |
| What happens after a lost open acknowledgment? | Consume the sole lookup allowance durably on the exact intent/version and confirm that claim before lookup. Crash or uncertainty cannot make another lookup or open eligible. Allow one exact, unique match in a declared-complete bounded candidate set; otherwise block. Already-committed settlement is readable locally. Actual provider correlation and completeness remain unproved. |
| What will qualify the slice? | Real disposable PostgreSQL and the unchanged Windows localhost Edge regression on the same candidate. No new or live browser proof, effective fixture delivery or claim of actual build, test or push. |
