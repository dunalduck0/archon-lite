# Proxy decisions

## v0.1

- First useful slice? A durable single-user Sessions conversation. Where? Windows Node 24 baseline and Edge on loopback 4201.
- How to schedule and persist? One global FIFO on SQLite, idempotent submissions and polling. Close browser? Continue. Crash? Interrupt active work, drain queued tasks without replay.
- How to use Copilot? Real SDK, text only, all tools denied, full successful context or explicit overflow. How to isolate tests? Explicit deterministic adapter, never fallback.
- Exclusions? Shared access, deployment, Stop/Resume and repository automation. Publication? Agents edit locally; contestant pushes only the arena branch.
- Approve design, map and workflow? Yes, including the four components and SDK verification risk. Plan questions? None; approve M-01 with direct Ubuntu tests instead of hosted CI.

## v0.2

- Preserve SQLite data? No, run fresh synthetic PostgreSQL on Ubuntu, leaving the previous data untouched. Worker exclusion? One dedicated connection with a session advisory lock, fail closed on loss.
- Ports and Windows support? Approve Web 4201 and database 4202. Prefer Windows Edge to a second app deployment. CI? Keep credential-free checks separate from remote integration.
- Approve design, map and M-02? Yes. Plan questions? None. Attempt the real server SDK separately and record missing operator authorization as outstanding.
- SSH rejected forwarding. Change policy? No. Coordinator chose direct LAN on 192.168.1.55 only. Supersede tunnel assumptions with ephemeral HTTPS, pinned test certificate, per-run access header and loopback-only PostgreSQL. Require a browser submission independently observed in PostgreSQL.

## v0.3

- What changes? Ten synthetic accounts share all sessions. Creator starts with the turn. A claim transfers only future submission rights. Participants? Accepted authors, not readers or claimants.
- How to test identity? Explicit OAuth and per-author SDK stand-ins only. Keep the real single-user smoke separate. Start fresh rather than invent authors for anonymous data.
- What stays? PostgreSQL recovery and pinned LAN HTTPS. Approve design and map? Yes, including System theme and newest activity defaults.
- Approve two-profile proof first and both directions for activity, creation and title? Yes. Manifest and publication ownership? Contestant, after local code handoff. Independent review remains optional.

## v0.4

- Approve design and map? Yes. Which fences and scheduling? Monotonic versions, oldest eligible work, two distinct sessions, author-only controls. Keep saved answers waiting for capacity. Resume with fresh question IDs; preserve historical interruptions as detached blockers.
- Approve single M-04 and existing proofs? Yes, direct Ubuntu and Edge, contestant publication and optional review.

## v0.5

- Which secrets? Configured literals, GitHub tokens, labeled passwords/tokens/keys, authorization headers and PEM private keys. No promise to recognize arbitrary unlabeled secrets. Save scope before planning? Yes, flow 6 updated.
- Approve design, map and limits? Yes: 16 distinct calls per run, 4 KiB requests, 20 items and 8 KiB results, stable keyed fingerprints, version-checked updates and explicit fixture calls.
- Approve M-05? Yes. Who checks delivery? Contestant performs direct Ubuntu and Edge checks after source handoff, not a nonexistent hosted gate.

## v0.6

- Approve both documents and boundaries? Yes. Model binds synthetic author roots, Sessions confines reads, Store reserves display names. Keep raw file bodies out of PostgreSQL, logs and model context. Sanitize rendered previews.
- Plan questions? None. Approve M-06 and established rendering libraries; point the prior handoff at its archive.

## v0.7

- Approve design and map? Yes, immutable per-run edit revisions and disposable verification copies. No actual repository creation. Use synthetic flat files and fixed commands.
- Plan questions? None; approve M-07. Missing local image? Provision official Node 24 Alpine once by digest outside dispatch. Never pull or run on host as a fallback.

## v0.8

- Approve simulated delivery and map? Yes. Simulate remote state with separate durable commits so response loss is meaningful. Hide empty PR list; otherwise show worst status, count, repair usage and next action with simulated labeling.
- Plan questions? None. Approve M-08 with actual isolated retests, three shared repairs and no live GitHub actions.

## v0.9

- Condense existing proposals to stay under 3,000 words? Yes, including legacy blockers and stable keyed receipts, without weakening requirements.
- Approve revised design, map and M-09? Yes. Start at two, cap at ten, verify distinct synthetic grants and retirement. Plan questions? None.

## v1.0

- Approve final design? Yes. Preserve the v0.9 contract and evidence map in AGENTS, use the exact destination design, adapt only sibling UI links. Treat external integrations as stand-ins, not permission for live actions.
- Three local handoffs under one release instead of per-milestone PRs? Yes. Approve M-10 integrated operation, M-11 cold restore and M-12 measured scenario verification. One commit after all three.
- Intermittent overlap failure? Hold fake calls until both slots are observed, not for a fixed 10 ms. No scheduler change to satisfy that assertion.
- Restore boundary? Require current ownership and independent simulator evidence, block rather than invent missing state. No total-host-loss claim.
- Capacity? Use four for the measured Ubuntu deployment. Keep two as the compatibility setting. Open simulated PRs in protected local tabs, never on GitHub.

## v1.1

- Approve the evolved home design and map? Yes, keeping all target requirements by reference. Only isolated live text counts as SDK evidence here.
- Approve M-13 with native new-tab navigation and independent PostgreSQL correlation first? Yes. Keep authoring hook recognition separate? Yes; do not modify the hook.
- Bob? The second personal account supersedes the proposed mock. No shared sign-in or shared credential proof is claimed for either member.

## v1.2

- Approve live continuity design and map? Yes. Preserve only an unresolved request ID across browser closure, check acceptance without posting, block uncertain active work and require deliberate Resume.
- Approve M-14 with linked archive, real interruptions and dispatch evidence? Yes. Count SDK send invocations, not inferred remote provider effects.

## v1.3

- Approve content checks, map and output canary proposal? Yes. Use generated harmless values only and verify the actual SDK returned both matches before claiming redaction.
- Plan questions? None. Approve M-15 with the same single-user boundaries, direct Ubuntu evidence and no new stand-ins.

## v1.4

- Retry the refused live sign-in path? Yes. The user said "try again". Device flow is product code against GitHub's public endpoints, not a reason to stop.
- Approve the v1.4 design and map? Yes. Public client `Ov23lir7EqEd0valI9UY`, scope `read:user repo`, no secret and no refresh. One PostgreSQL grant per admitted user. Browser gets only the opaque session token.
- Show the user code only to the browser that started that flow, and discard the pending device record on expiry or completion? Yes.
- Replace the previous grant on a completed sign-in? Yes. Worker replacement ending browser sessions is not grant revocation.
- Who polls the token endpoint? Lite, not the page. Web never sees the token.
- Live codes? Do not start a real device flow until the coordinator says the user is present. Offline and Edge proof may use an injected test double. No live Alice/Bob grant claim in this version.
- Approve M-16 implementation? Yes. One local handoff. Contestant publishes the version commit. No PR.
- Shared OAuth quota? Reuse the stored grant. Ask for a new device sign-in only when GitHub returns 401, or a target scenario explicitly needs a fresh sign-in. Name that scenario. Keep the browser session at least one day and across worker replacement so a restart does not spend another code.

## v1.5

- Approve the author-bound scratch probe, map, and all five proposals? Yes. No new screen. One attempt, not a session run or agent tool. Identity alone presents the stored grant. Product code calls `https://api.github.com`. The loopback double stays inside tests and is not a product option.
- If `c2/v15-probe` already exists, or the create or commit response is lost? Stop. No second write, force update, or other branch. A later read may report the same file as already there and must not replace it. If that read does not match, it is a blocker, not another write.
- Live calls once grants exist? Both authors, each on their own scratch repository. Also prove Alice cannot write Bob's repository, on the double now and live when Alice's grant exists. Do not issue a device code for this. Do not claim the live call passed before it runs.
- Fixed file? Yes. Path `c2/v15-probe.txt`, body `archon-lite c2 v1.5 probe` plus a newline, message `c2 v1.5 probe`. No secret and no other file.
- Approve M-17 as written? Yes. Verify the single attempt. Do not issue another device code and do not repeat the live write.

## v1.6

- Approve one pull request per author from the existing `c2/v15-probe` head? Yes. Title `c2 v1.6 probe`. Body `archon-lite c2 v1.6 probe`. No new commit, force-push, review, comment, CI decision, or merge. If that head already has a pull request, stop.
- If the create response is lost? Stop. Do not open another. A later list may find the same head and must not open another. If none is visible, the result is outstanding, not a retry. A different head or an extra pull request is a blocker.
- Approve M-18 as written? Yes. Open once and reconcile without replay.

## v1.7

- Approve the three shortenings and the review-and-merge rules? Yes. Browser rules stay in the UI target and v1.1. Grant reuse and earlier evidence stay in the v1.6 snapshot.
- Bob pull request 2? Merge head `18e519341cb1112a6d04952fffea2eff8637cf3d`. No review and no CI gate. If the response is lost, read before retry.
- Alice pull request 8? Do not merge while behind. Merge `main` into `c2/v15-probe` first. No force-push and no rewrite of `fd15aeb796cd86d3d15f318c400e66f5e8c3f569` or the probe file. Observe the new head's test check. A failure is a blocker, not a repair. Approve only that new head with `gh workflow run review -R dunalduck0/archon-lite-arena -f pr=8 -f event=APPROVE -f body="c2 v1.7 probe review"`. Merge only if up to date, that check succeeded, and that review approved that head.
- Copilot rename comment? Do not rewrite the probe. A comment cannot change the task.
- HTTP 401 while the user is absent? Record it for morning and stop that author. Do not issue a device code.
- Approve M-19 and M-20 as written? Yes. Merge Bob first, then update Alice, observe the new test check, approve only that head, and merge with that SHA.

## v1.8

- Approve failed-check repair, including the three shortenings needed to stay under 3000 words? Yes. The removed v1.7 restatement stays in the v1.7 snapshot.
- Repair budget? Up to three attempts per pull request, shared by CI failures and in-scope review fixes. A fourth needed fix blocks and does not push. Polling the same failure, waiting, restarting, or a running check does not spend or reset an attempt.
- Live proof? One new Alice branch `c2/v18-repair` from the default tip, one failing `c2/v18-repair.test.js`, one pull request, one repair commit, then observe the new test check. Do not merge it. Do not repair the merged probe pull requests. Bob is not the live subject.
- Proposals? Yes. Sessions stores the count. Identity performs the GitHub read and repair commit. Title `c2 v1.8 repair`. Body `archon-lite c2 v1.8 repair`. Messages `c2 v1.8 repair` and `c2 v1.8 repair fix`. An unrelated required failure stops and does not spend the live repair.
- Approve M-21 and M-22 as written? Yes. Prove the budget offline, then one live Alice repair, and do not merge it.

## v1.9

- Approve the author-bound client, AGENTS.md scope, and the workflow sentence? Yes. Do not merge #19 or spend another repair. No new GitHub write and no device code.
- Grant handoff? Yes. Sessions holds the grant only long enough to pass it to Model. Model does not read Identity's tables.
- Token channel? Pass it only as client `gitHubToken` with `useLoggedInUser: false`. If that cannot authenticate, stop. Do not open a second token channel.
- Tool? Yes. `write_workspace_file` only, `{ kind: "approve-once" }`, file `c2-v19-tool.txt` with body `archon-lite c2 v1.9 tool` plus a newline, one Alice prompt. A missing grant makes zero SDK calls. Bob is not prompted.
- Approve M-23, M-24 and M-25 as written? Yes. Prove the clients and confinement offline, then one Alice prompt, and do not retry it.

## v1.10

- Approve the author-bound checkout, AGENTS.md scope, and the workflow sentence? Yes. No push, commit, pull request, merge, device code, or second SDK prompt.
- Who holds the checkout token? Identity. Sessions does not receive it. The v1.9 in-memory handoff stays only for a model call.
- Clone shape? Yes. `git clone --depth 1` of the remote default, no userinfo and no `--branch`. One authenticated commits read must return the same SHA. A mismatch stops with no second clone.
- Askpass? Yes. Username `x-access-token`, process-only helper, empty `credential.helper`, no host token. If that cannot authenticate, stop. Do not open a second token channel.
- Cleanup? Yes. Remove the directory after the branch name and SHA are recorded.
- Approve M-26, M-27 and M-28 as written? Yes. Prove the helper and denial offline, then one Alice clone, and do not retry it. An anonymous clone is not proof.
- Bare URL did not prompt? That attempt is stopped, not proof, and must not be replayed. It does not consume the revised clone.
- Revised URL? `https://x-access-token@github.com/<owner>/<repo>.git`, no password in the URL. Process-only `-c credential.helper=`, `-c core.askPass=<launcher>`, `GIT_ASKPASS`, and `GIT_TERMINAL_PROMPT=0`. Required evidence is one password prompt. A missing prompt stops. No anonymous fallback and no second token channel.
- Approve the revised M-26, M-27 and M-28? Yes. One revised live clone only. The stopped bare-URL attempt does not block it and must not be replayed.

## v1.11

- Approve the one Edge submission, AGENTS.md scope, and the workflow sentence? Yes. Do not retry either checkout. No pull request, merge, push, or device code.
- Which row matches the file? The existing `runs` row. The composer body is exactly `archon-lite c2 v1.11 tool` plus a newline, and the tool writes that same body. A mismatch stops. Do not submit again.
- Browser session for that proof? Do not mint one without device flow. The user is absent, so do not start a device flow. Withdraw the Edge proof and queue it for morning.
- Replacement proof? Yes. On Ubuntu only, one stored-grant read of Alice's default branch, then one zipball. Record the branch, the commits SHA, and that zip entry names include `README.md`. Do not unpack. Do not copy the grant to Windows. A missing name, mismatch, or lost response stops and is not retried.
- Archive directory? The commits response supplies the full SHA. Do not require that SHA in the zip directory name. Accept `README.md` or a name ending `/README.md`.
- Approve M-29, M-30 and M-31 as written? Yes. Prove the read offline, then one Ubuntu sequence, and do not retry it.

## v1.12

- Approve the stored-read tool, AGENTS.md scope, and the workflow sentence? Yes. Do not repeat the GitHub read. No clone, push, pull request, merge, or device code.
- Tool shape? Yes. Offer only `read_stored_repository` and approve it once. Prompt: `Use only read_stored_repository and return its stored result.` It reads the stored row and returns only branch, full SHA, and README result. The named values are the expected result, not a hardcoded substitute. A missing row stops with zero GitHub calls.
- Live proof? One Alice prompt on Ubuntu. If the tool is not called, or the values differ, stop. Do not send a second prompt. Do not prompt Bob.
- Evidence-row source? The already-recorded v1.11 result. Identity writes that result once into the evidence row before the prompt. That write is not a second GitHub read. The tool reads only that row. A missing row stops with zero GitHub calls. The named SHA is the expected comparison, not a hardcoded tool return. Approve the three repeated-sentence cuts that keep the design under 3,000 words.
- Approve M-32, M-33 and M-34 as written? Yes. Offline and synthetic proof first. The parent runs the one live Alice prompt. Do not push. Do not start a device flow.

## v1.13

- Approve the askpass push, AGENTS.md scope, and the workflow sentence? Yes. One push of new branch `c2/v113-probe` to `dunalduck0/archon-lite-arena` only. Do not clone, fetch, push `main`, open a pull request, request review, comment, or merge.
- Local commit? Yes. Create it in a fresh local repository. Do not clone. File `c2-v113-probe.txt`, body `archon-lite c2 v1.13 probe` plus a newline. Remove that directory after. Do not rewrite existing probe commits.
- Evidence? One password prompt answered by the existing askpass helper. A prompt-free push is not proof: stop and do not retry. A lost response stops and is not pushed again. A 401 stops that author. Do not start a device flow.
- Approve M-35, M-36 and M-37 as written? Yes. Offline and synthetic proof first. The parent runs the one live push. Do not clone. Do not start a device flow.

## v1.14

- Approve the probe pull request, AGENTS.md scope, and the workflow sentence? Yes. One pull request from existing head `c2/v113-probe` at `a51560c77551d02f0d93816a937599da1b2da8c9` to the default branch of `dunalduck0/archon-lite-arena` only. Title `c2 v1.14 probe`. Body `archon-lite c2 v1.14 probe`. No new commit or push.
- Stops? If a pull request from that same head already exists, stop and do not open another. If the create response is lost, stop. A later list must not open another. If none is visible, record outstanding, not a retry. A different head or an extra pull request is a blocker. Do not request review, comment, judge CI, or merge. A 401 stops that author. Do not start a device flow. Alice cannot open one in Bob's repository.
- Unrelated history? If GitHub rejects the pull request because the fresh root commit has no shared history, stop. Do not rewrite history, change the base, or retry.
- Approve M-38, M-39 and M-40 as written? Yes. Offline and synthetic proof first. The parent runs the one live create. Do not push. Do not start a device flow.

## v1.15

- Approve the parented push, AGENTS.md scope, and the workflow sentence? Yes. Do not retry the HTTP 422 create. Do not rewrite `a51560c77551d02f0d93816a937599da1b2da8c9` or force-update `c2/v113-probe`.
- Fetch? Public and unauthenticated, current default-branch tip only. No grant and no askpass. If credentials are required, stop. This is not a clone retry.
- Commit and push? One commit parented on that tip. File `c2-v115-probe.txt`, body `archon-lite c2 v1.15 probe` plus a newline. One askpass push of new branch `c2/v115-probe` to `dunalduck0/archon-lite-arena` only. One password prompt is required. A prompt-free push stops and is not retried. A lost response is not pushed again. A 401 stops that author. Do not open a pull request. Do not start a device flow.
- Approve M-41, M-42, M-43 and M-44 as written? Yes. Offline and synthetic proof first. The parent runs the one live public fetch, parented commit and askpass push. Do not push. Do not open a pull request. Do not start a device flow.

## v1.16

- Approve the parented-head pull request, AGENTS.md scope, and the workflow sentence? Yes. One pull request from existing head `c2/v115-probe` at `cc04307d00ff51b0973c8a08786ac66c7e94b86e` to the current default branch of `dunalduck0/archon-lite-arena` only. Title `c2 v1.16 probe`. Body `archon-lite c2 v1.16 probe`. No new commit or push.
- Stops? If a pull request from that same head already exists, stop and do not open another. If the create response is lost, stop. A later list must not open another. If none is visible, record outstanding, not a retry. A different head or an extra pull request is a blocker. HTTP 422 is a rejection, not sign-in, and is not retried. Do not change the base or rewrite history. Do not request review, comment, judge CI, or merge. A 401 stops that author. Do not start a device flow. Alice cannot open one in Bob's repository. Do not repeat the v1.14 create.
- Approve M-45, M-46 and M-47 as written? Yes. Offline and synthetic proof first. The parent runs the one live create. Do not push. Do not start a device flow.

## v1.17

- Approve the failed-check stop, AGENTS.md scope, and the workflow sentence? Yes. The required `test` check on `cc04307d00ff51b0973c8a08786ac66c7e94b86e` completed failure. `c5-live-15fba013.test.cjs` asserts `/^c5\//` and the checkout was `c2/v115-probe`. The head is one ahead of `main` and zero behind.
- Stops? Do not request the operator review. Do not merge #25 or #19. Do not push, update-branch, edit `c5-live-15fba013.test.cjs`, change settings, rules, or workflows, or open another pull request. A failed required check is a stop, not a retry and not a product pass. A running check would wait; this one is not running. A 401 stops Alice. Do not start a device flow. No new commit on the scratch branch. Bob is out.
- Approve M-48 and M-49 as written? Yes. Offline and synthetic proof only. The parent records the already-observed public failure without another GitHub call. Do not review, update-branch, or merge.

## v1.18

- Approve the permission callback, AGENTS.md scope, and the workflow sentence? Yes. One new Alice prompt only. Do not repeat the v1.9 or v1.12 prompts. Do not review, merge, push, or repeat the v1.17 observation.
- Hook? Yes. For that prompt only, `onPreToolUse` returns `{ permissionDecision: "ask" }` for `write_workspace_file` and `{ permissionDecision: "deny" }` for every other tool. `allow` is the removed pre-allow. `onPermissionRequest` returns `approve-once` only for the one fresh `custom-tool` request of that tool, and denies every other request.
- Live proof? One prompt, author `51274745`, stored grant, `useLoggedInUser: false`, Ubuntu only. File `c2-v118-permission.txt`, body `archon-lite c2 v1.18 permission` plus LF, in a new `c2-v118-` directory. If the callback does not fire, or the file does not match, stop. No second prompt. No Bob prompt. No token copy. No GitHub write. No `ask_user`. A 401 stops Alice. Do not start a device flow.
- Approve M-50 and M-51 as written? Yes. Offline and synthetic proof first. The parent runs the one live prompt after both gates. Do not run it during implementation.
- Live result? The one prompt returned `mismatch`. The SDK responded, the pre-tool decision was ask, and the file bytes did not match. Do not send a second prompt. Not a product pass.

## v1.19

- Approve the shared memory entry, AGENTS.md scope, and the workflow sentence? Yes. One new tool, `write_shared_entry`, no parameters and no grant. Body `archon-lite c2 v1.19 memory` plus LF, attributed to the run author and source run. Retrying the same request does not create a second entry. A query by author with no search term returns that entry. The tool cannot stop, resume, claim a turn, or change run state.
- Stops? A call that supplies parameters does not write. "The entry differs" includes an author query that does not return that body, author, and source run. If the tool is not called, the entry differs, or the callback does not fire, stop. No second prompt. No Bob prompt. No token copy. No GitHub write. No `ask_user`. A 401 stops Alice. Do not start a device flow. Do not repeat the v1.18 prompt.
- Hook? For that prompt only, `onPreToolUse` returns ask for `write_shared_entry` and deny for every other tool. `onPermissionRequest` returns approve-once only for the one fresh custom-tool request of that tool, and denies every other request.
- Approve M-52 and M-53 as written? Yes. Offline and synthetic proof first. The parent runs the one live prompt after both gates. Do not run it during implementation.
- Live result? The one prompt returned `omitted`. The SDK responded, the callback asked, and the tool was not invoked once. Do not send a second prompt. Not a product pass.

## v1.20

- Approve the presented memory read-by-id design? Yes. No new model tool, Copilot prompt, GitHub write, git operation, device flow, or browser screen. A known id attributed to the bound author returns the stored body, author, and source run. An unknown id returns none and writes nothing. A read retry does not write and cannot change run state. The read does not receive a grant.
- Cross-author and missing binding? Yes. Alice cannot read an entry attributed only to Bob, and Bob cannot read an entry attributed only to Alice. A missing author binding returns none and makes zero SDK and zero GitHub calls.
- Omitted attempt? It is not a committed entry and must not be invented. Do not send a second prompt. v1.20's live result is none.
- Assumptions? Yes. No current page lists memory, so do not attach the read to a page. Absence of a committed row is assumed from the tool not being invoked, not re-measured. Publication ids and the completed Edge sequence remain the user's record.
- Edge and sign-in? Done and out of this version. Do not issue another code. Alice is at the ten-token limit. The user is not present for a new sign-in.
- Approve M-54 and M-55 as written? Yes. Offline and synthetic proof only. The parent runs no live prompt after the gates. Do not run `shared-once`. If a test would send a prompt, stop.

## v1.21

- Approve the presented bound-author memory search? Yes. Search is the only new operation. No new model tool, Copilot prompt, GitHub write, git operation, device flow, or browser screen. A search term returns only that author's committed entries whose stored body contains the term. An empty term is the existing author query, not a second implementation. No match returns none and writes nothing. A retry does not write and cannot change run state. Search does not receive a grant.
- Match shape and term rule? Yes. A match returns the stored body, author, and source run, with no ranking. A non-empty term is a case-sensitive substring. Do not fold case, trim, treat spaces as empty, or adopt the 21-row cap.
- Cross-author and missing binding? Yes. Alice cannot receive an entry attributed only to Bob, and Bob cannot receive an entry attributed only to Alice. A missing author binding returns none and makes zero SDK and zero GitHub calls.
- Omitted attempt? It is not searchable and must not be invented. Unsafe stored text stays withheld. v1.21's live result is none. If a test would send a prompt, stop.
- Approve M-56 and M-57 as written? Yes. Offline and synthetic proof only. The parent runs no live prompt after the gates. Do not run `shared-once`.
- Simplification review? The author model family is unknown, so no different-family reviewer can be selected. The contestant retains that review. The verified `shared-test` is the version evidence. Mark M-56 and M-57 done on that basis.
- Alice GitHub quota? Exhausted until 19:12:14Z. That is throttling, not revocation. Do not request a new Alice sign-in. Do not poll GitHub as Alice before the reset. Live Alice proofs wait.
