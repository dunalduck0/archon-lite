# Archon-Lite v1.21 — Bound-author memory search

**Goal:** Let Sessions search committed Memory entries for the bound author only. [Design §3](../../design-docs/design.md#bound-author-memory-search) · [v1.21 approval](../../versions/decisions.md#v121), including the match shape and term rule labelled proposals in §§3 and 7.

## Execution policy

M-56 and M-57 are done. Their outcomes are in the [progress log](#progress-log). All earlier assignments and handoffs are historical. Search is the only new operation; retain read-by-id. Never fabricate an entry for the v1.19 `omitted` stop.

Follow [Environments](../../../AGENTS.md#environments) and design §§1, 3, 8. Offline and synthetic proof only. No Copilot prompt, live SDK call, new model tool, GitHub write, git operation, PR, device code, grant copy, browser screen or new Edge proof. Leave `c2-grants-db` running and untouched. If a test would send a prompt, stop; do not write or run it. **The parent runs no live prompt after the gates. Live result: none.**

## Test approach

Retain CI's offline Node 24 regressions and [prior evidence](../../versions/report.md) plus the log for unchanged §6 scenarios and INV-1–INV-8. Extend the disposable PostgreSQL integration with real Memory, then Sessions and admission. Only external stand-ins: the existing fail-on-use SDK factory and GitHub and git call detectors.

**Verified** by launcher inspection and M-54/M-55 evidence: `shared-test` stages a unique `~/arena/c2/c2-UUID/` on `homeserver-dev` (Ubuntu 26), runs `npm ci --no-audit --no-fund` and `npm test --if-present`, then waits for SQL readiness on rootless `c2-` PostgreSQL (512 MiB, free loopback 4203–4299). Require `shared: pass` and exit 0; failures exit nonzero with sanitized evidence. Keep forced-failure cleanup: close connections and listeners, release ports and remove only owned containers, volumes and stage on every exit.

## Roadmap

```mermaid
flowchart TD
  subgraph Search["Committed Memory"]
    M-56["M-56 Match literal terms for one author"]
  end
  subgraph Authority["Sessions authority"]
    M-57["M-57 Return safe matches without dispatch"]
  end
  M-56 --> M-57
```

## Milestones

### M-56 — Match literal terms for one author

**Depends on:** None.

**Owns:** `src/store/actions.js`, `src/store/index.js`, `test/database.js` (Memory checks and shared recall fixtures).

**Work:** Memory → PostgreSQL (§§2–4, INV-3/4/7/8). **Verified:** `boundMemoryAuthor` checks admission and account binding without grants. Reuse it before lookup and reuse the committed `memory` projection, not receipt-backed actions. Delegate `""` to `queryAuthorEntries` unchanged. Its `searchMemory` helper permits a null author, folds case and limits results to 21; do not inherit those semantics for non-empty terms. Match literal substrings of stored body under mandatory stored-author equality, without trimming, folding, ranking or a row cap. Extend the existing 22-row fixture for M-57.

**Done when:** §6 match, empty term, miss, isolation, omitted attempt and retry (INV-3/4/7/8): from the isolated Windows worktree root `npm exec --offline --package=node@24 -- node test/remote.js shared-test` passes on Ubuntu. Recover more than 21 matching rows including a late hit with stored `text`, `author` and `runId`. Distinguish case, surrounding spaces, spaces alone and literal `%` or `_` from wildcards. Empty matches the existing author page. Neither author sees the other's rows or stopped attempts. Misses return none; `persisted()` shows no entry or receipt writes across hits, misses and retries.

### M-57 — Return safe matches without dispatch

**Depends on:** M-56.

**Owns:** `src/sessions/index.js`, `test/database.js` (Sessions checks using M-56 fixtures).

**Work:** Sessions → Memory (§§2–4, INV-3/4/7/8). **Verified:** `recallMemory` binds the actor via `admit` and `store.check`; `recalledEntry` checks attribution and withholds unsafe content. Reuse these guards for both term paths without doing an id read. Pass the unchanged term and trusted author to Memory, never a grant or caller-selected author, filter or holder. Return only safe stored body, author and source run, without ranking. Keep search internal, outside SDK tools and run control.

**Done when:** §6 bound search, denial, withholding and retry (INV-3/4/7/8): from the isolated Windows worktree root `npm exec --offline --package=node@24 -- node test/remote.js shared-test` passes on Ubuntu. With grants deleted, Alice and Bob each get their own matches only, even under opposite-author overrides. Check a late match, empty-term parity with safe recall, and misses. Missing actor or removed account binding returns none for either path. No omitted attempt, matching unsafe canary or secret escapes in results or errors. Observe zero SDK, GitHub and git calls throughout. Compare `persisted()` across repeated hits, misses and denials: no writes, new run, Stop, Resume, turn claim or state change. Stop after synthetic proof.

## Historical assignments — v1.20, not executable

**Goal:** Let Sessions recall one committed Memory entry by stored id for its bound author, without dispatch or mutation. [Design §3](../../versions/design-v1.20.md#memory-read-by-id) · [Approved decisions](../../versions/decisions.md#v120). Offline proof recorded below; live result none.

### Historical execution policy

M-54 → M-55 covered read-by-id. The v1.19 `omitted` stop is final, not a committed entry or a product pass.

Follow [Environments](../../../AGENTS.md#environments) and design §§1, 3, 8. No prompt, live SDK call, new tool, GitHub write, git operation, PR, device code, grant copy, browser screen or Edge proof. Leave `c2-grants-db` running and untouched. Never repeat `shared-once`, `permission-once`, earlier creates, pushes, observations, reviews or merges. #25 stays open; neither #25 nor #19 may be merged. Leave `c5-live-15fba013.test.cjs`, targets and workflows untouched. If a test would send a prompt, stop; do not write or run it. **The parent runs no live prompt after the gates. Live result: none.**

### Historical test approach

Keep the offline Node import, policy and synthetic Model regressions. Extend the existing Ubuntu disposable PostgreSQL proof with real Memory, then real Sessions and admission. Only external stand-ins: SDK factory and GitHub request detector, counting unexpected calls without sending. No new dispatch rehearsal. Retain [prior evidence](../../versions/report.md) and the log for unchanged §6 scenarios and INV-1–INV-8, not broad workspace visibility for this read.

Both gates start at the isolated Windows worktree root. **Verified:** `test/remote.js`, `test/database.js` and M-52/M-53 evidence show `shared-test` stages a fresh `~/arena/c2/c2-UUID/` via trusted SSH on `homeserver-dev` (Ubuntu 26, Node 24), runs `npm ci --no-audit --no-fund` and `npm test --if-present`, then checks SQL readiness on unique rootless `c2-` PostgreSQL (512 MiB, free loopback 4203–4299). Keep forced-failure cleanup: close owned connections and listeners, release ports and remove only owned containers, volumes and stage on every exit. Require exit 0 and `shared: pass`; failures must exit nonzero with sanitized evidence only.

### Historical roadmap

```mermaid
flowchart TD
  subgraph Recall["Committed Memory"]
    M-54["M-54 Read by stored id and author"]
  end
  subgraph Binding["Sessions authority"]
    M-55["M-55 Prove bound recall without dispatch"]
  end
  M-54 --> M-55
```

### Historical milestones

### M-54 — Read by stored id and author

**Depends on:** None.

**Owns:** `src/store/actions.js`, `src/store/index.js`, `test/database.js` (Memory fixtures and checks).

**Work:** Memory → PostgreSQL (§§2–4, INV-3/4/7/8). **Verified:** `memory.read` in `act` filters only by id and uses receipts; `queryAuthorEntries` uses `searchMemory` with empty text and a 21-row limit. Preserve legacy operations. Reuse the `memory` projection for a fresh, read-only lookup constrained by both stored id and bound author, independent of list limits. Reuse the no-term query with the same author boundary. Neither path takes a grant. Seed distinct synthetic committed rows and a stopped `shared_attempts` record without a memory row. Live absence remains unmeasured and is not a prerequisite.

**Done when:** §6 known, unknown, cross-author, omitted and retry scenarios (INV-3/4/7/8): from Windows root `npm exec --offline --package=node@24 -- node test/remote.js shared-test` passes on Ubuntu. Match stored `text`, `author`, `runId` even beyond the first query page. Wrong author in either direction or unknown id returns none. The no-term query returns only that author's committed rows, never the stopped attempt. Independent SQL checks show no inserts or updates to entries or receipts on hits, misses or retries.

### M-55 — Prove bound recall without dispatch

**Depends on:** M-54.

**Owns:** `src/sessions/index.js`, `src/sessions/content.js`, `src/store/index.js` (binding checks), `test/database.js` (Sessions integration).

**Work:** Sessions → Memory (§§2–4, INV-3/4/7/8). Bind both operations to the original admitted author, never a caller-supplied filter, entry owner or turn holder. Reuse `admit` and store membership checks, not grant lookup or a running-turn claim. Apply existing content policy to stored results without assuming the fixed v1.19 body. **Verified:** `src/web` has no memory list; expose the operation to tests only, not a page or SDK tool.

**Done when:** §6 bound recall, isolation, retry and withholding (INV-3/4/7/8): from Windows root `npm exec --offline --package=node@24 -- node test/remote.js shared-test` passes on Ubuntu. Through Sessions, each author recalls their own stored body, author and source run without a grant. Unknown id, both cross-author directions and absent binding return none; no filter override widens the query. No omitted row or unsafe canary escapes. Count zero SDK and GitHub calls including missing binding. Compare persisted entries, runs and session holder before and after repeated reads: no entry write, new run, Stop, Resume, turn claim or state change. Stop after synthetic proof.

## Historical assignments — v1.19, not executable

**Goal:** Prove the [shared memory entry](../../versions/design-v1.19.md#shared-memory-entry) offline, then hand the parent one Alice observation under the [approved decisions](../../versions/decisions.md#v119). The one observation returned `omitted`; do not repeat.

### Historical execution policy

Only M-52 → M-53 are current. Implement only after explicit approval, one independently verified change each, appending sanitized results here. M-01–M-51, including every earlier command and parent handoff, are historical and non-executable. Preserve regressions, not live permissions. The v1.18 `mismatch` is final. No prior prompt or operation may be repeated.

Follow [Environments](../../../AGENTS.md#environments) and design §§1, 3, 8. No Bob prompt, `ask_user`, device flow, host login, grant copy, GitHub write, repository operation, PR, review, merge, target, settings or workflow change. Edge and `runs` stay queued. Never export credentials or touch live `c2-grants-db` in implementation. Record only safe stage, author ID, counts, permission, match flags and disposition; no raw errors, payloads or diffs.

### Historical test approach

Keep CI's offline Node import, policy, redaction and Model regressions. Use real Sessions, Identity, Agent tools, Memory and PostgreSQL for commit, retry, query, authorization and restart. Substitute only the Copilot SDK client via the existing factory and loopback GitHub detector where needed. No product double. Only the parent can observe a real SDK callback. Retain [prior evidence](#progress-log) for unchanged §6 browser, admission, recovery and redaction scenarios and [reported scope](../../versions/report.md) for INV-1–INV-8; no conformance claim.

Launch each command from an isolated Windows Node 24 worktree root. Reuse trusted SSH staging on `homeserver-dev` (Ubuntu 26, Node 24), only `src`, `test` and package manifests in fresh `~/arena/c2/c2-UUID/`, `npm ci --no-audit --no-fund`, then CI's `npm test --if-present` before synthetic integration. Always close owned clients, listeners, processes and connections and remove only owned stages, temporary directories, disposable containers and volumes, including on failure.

### Historical roadmap

```mermaid
flowchart TD
  subgraph Entry["Offline entry proof"]
    M-52["M-52 Commit and query through the gated tool"]
  end
  subgraph Dispatch["Single dispatch rehearsal"]
    M-53["M-53 Prove Alice isolation and hand off"]
  end
  M-52 --> M-53
```

### Historical milestones

### M-52 — Commit and query through the gated tool

**Depends on:** None.

**Owns:** `src/store/actions.js`, `src/store/index.js`, `src/sessions/content.js`, planned `src/sessions/shared-entry.js`, `src/model/index.js`, `test/model.test.js`, `test/database.js`, `test/remote.js` (planned `shared-test`).

**Work:** First prove the new mode reaches SQL and synthetic run readiness and releases resources on forced failure. Reuse the permission rehearsal's unique `c2-` rootless PostgreSQL, 512 MiB, free loopback 4203–4299. **Verified:** `actions.js` already projects `author` and `runId`, filters before limiting and defaults omitted text to empty. `act` receipts key on request **and call**, not request alone. `store.action` authorizes inside a transaction. Use the existing Memory table and transaction boundary, binding this fixed operation to the trusted run request independently of SDK call IDs. Don't restrict legacy writes. Return the committed stored entry, not an echo. Provide a fresh author-only query, not a cached write receipt.

Copilot SDK → Agent tools → Memory → PostgreSQL (§§2–3, INV-1/3/4/7/8). Give M-53 a distinct internal invocation through `generate`, not a text trigger. Reuse inventory checks, content policy and the scoped permission gate. Offer only `write_shared_entry`, no parameters, grant or run controls. Enforce [both hook decisions and exact return objects](../../design-docs/design.md#shared-memory-entry) only here, no `skipPermission: true`. Bind execution to the fresh approval during this send. Use the run author and source run, fixed `archon-lite c2 v1.19 memory` plus LF. Expose independent callback, invocation and stored-result evidence. Preserve all other hooks.

**Done when:** §6 memory, retry, author query, denial and withholding (INV-1/3/4/7/8): planned `node test/remote.js shared-test` from Windows root passes the Ubuntu checks above. Exercise the registered tool against a real claimed synthetic run. Observe ask, one approval, commit visible independently before return and the same entry by author without text, excluding another author's rows. Race and retry the underlying same request after response loss with different call IDs: one identical row, no second run. Failed commit cannot report success. Other tools get deny; wrong kind/name, malformed, stale or repeated permission requests get no approval. Supplied parameters, bypass, missing callback, stale run and late execution cannot write. No change to turn or run state by the tool, no leaked canaries. Verify cleanup on both exits.

### M-53 — Prove Alice isolation and hand off

**Depends on:** M-52.

**Owns:** `src/sessions/index.js`, `src/store/index.js`, `test/database.js`, `test/remote.js`, planned `test/probe-shared.js`.

**Work:** First prove a fresh v1.19 attempt coexists with spent permission and stored-tool claims and cannot re-enter normal queue dispatch or Resume after interruption. **Verified:** `provePermission` uses exclusive access, `copilotReady`, `acceptCopilotGrant`, `claimToolRun` and version confirmation; `permission_attempts` has specific queue and control exclusions. Reuse that pattern, not the claim, old prompt or workspace. Persist the single-use guard before dispatch; Sessions alone owns run transitions.

Sessions → Identity and Sessions → Copilot SDK via Model (§§2–3, INV-3/4/7/8). Only `51274745` / `dunalduck0`, stored grant in memory to client `gitHubToken` only, `useLoggedInUser: false`. Send `Use only write_shared_entry and return its stored result.` once. Require actual approval and tool execution, compare committed result and independent no-term author query to the exact body, author and source run. Neither an assistant claim nor ask proves approval. Reuse the permission launcher's isolated rehearsal and safe exit reporting, not its file comparison.

**Done when:** §6 Alice-only prompt, stop, query mismatch, recovery, 401 and redaction (INV-1/3/4/7/8): extended `node test/remote.js shared-test` from Windows root passes M-52 and Ubuntu disposable dispatch. One client, send, approval, invocation and matching entry; no git or GitHub calls. Bob, wrong binding, denied admission, missing/revoked grant and caller overrides yield zero clients or external calls. Race, restart and Resume cannot replay. Omitted tool or callback, supplied arguments, incorrect result, missing or differing query row (including attribution), lost response and 401 stop without resend or sign-in. Exercise launcher success and nonzero stops including cleanup failure synthetically, with no canary exposure. Implementer stops here.

**Parent only after both gates:** **Unverified:** live grant usability and actual SDK callback/tool behavior. Measure only within planned `node test/remote.js shared-once` from Windows root, running planned `node test/probe-shared.js --alice-once` on `homeserver-dev` against in-place `127.0.0.1:4202`. Leave the database running. Log the single match or sanitized stop here. Any uncertainty or failed condition above stops; 401 stops Alice. No second prompt, even to diagnose failure. Not a product pass.

## Historical assignments — v1.18, not executable

**Goal:** Prove that the [permission callback](../../design-docs/design.md#permission-callback) gates a confined write, then hand the parent one Alice prompt to observe whether the SDK actually asks. [Design and plan approved](../../versions/decisions.md#v118). The one live prompt returned `mismatch` and was not repeated. That observation is not a product pass.

Retain [recorded scopes](../../versions/report.md) only: shared turns, memory, artifacts and isolated delivery (INV-1/2/4/5/6), home, tabs, recovery and redaction through M-15, M-16 anonymous denial and admission, M-17–M-25 author isolation and prior actions, M-26–M-28 offline checkout and live stops, M-29–M-31 completed read and M-32–M-34 stored tool (INV-3/7/8). Preserve tests, not live permissions. See [history](#progress-log) for proof and review limits. No conformance claim.

### Historical execution policy

Only M-50 and M-51 are current, one independently verified change each after explicit approval in [Environments](../../../AGENTS.md#environments). Each owns its sanitized progress entry. M-01–M-49 and their commands and handoffs are historical and non-executable. Preserve regressions, not live permissions. No v1.9 or v1.12 prompt, stopped checkout, repository read, v1.17 observation or other replay. No git operation, GitHub write, PR, review, repair, update-branch, merge (#25 or #19), target, archive, workflow, settings or rule change. No Bob prompt, `ask_user`, device flow, minted session or browser change. Edge and `runs` remain queued.

Implementers stop after synthetic proof. Only the parent may invoke the live handoff below. Neither a synthetic callback nor the prior file write with permission `none` proves live approval. No product pass.

Keep Ubuntu `c2-grants-db` on `127.0.0.1:4202` running and in place. Never export grants, including to Windows. No refresh, host login, anonymous fallback, second channel or retry. Record 401 by author and stage and stop that author. Failures retain only safe stage/status/counts, never redirect URLs, headers, protected values, raw errors, payloads or assertion diffs.

### Historical test approach

Offline Node checks exercise SDK configuration, callbacks and filesystem confinement alongside CI import, policy and redaction regressions. Ubuntu integration exercises real Sessions, Identity, Model and disposable PostgreSQL with synthetic grant rows. Substitute the Copilot SDK client via the existing test factory and retain the stored-tool fixture’s GitHub call detector. No product fake option. One parent-only Ubuntu observation uses the real SDK and stored grant.

Launch trusted SSH from an isolated Windows Node 24 worktree root. Stage only `src`, `test` and package manifests under fresh `~/arena/c2/c2-UUID/` on `homeserver-dev` (Ubuntu 26, Node 24). Run `npm ci --no-audit --no-fund` there; synthetic mode runs CI's `npm test --if-present`. On every exit close owned clients, listeners, processes and connections; remove only owned temporary directories, stages, disposable containers and volumes. No browser launcher.

### Historical roadmap

```mermaid
flowchart TD
  subgraph Offline["Offline permission boundary"]
    M-50["M-50 Gate the confined write"]
  end
  subgraph Rehearsal["Synthetic dispatch and handoff"]
    M-51["M-51 Rehearse one Alice prompt"]
  end
  M-50 --> M-51
```

### Historical milestones

### M-50 — Gate the confined write

**Depends on:** None.

**Owns:** `src/model/index.js`, `src/sessions/workspace-file.js`, `test/model.test.js` including its SDK fixture.

**Work:** Sessions → Copilot SDK via Model; Copilot SDK → Agent tools → Sessions (§§2–3, INV-3/7/8). **Verified:** installed SDK 1.0.34 `dist/types.d.ts` permits `ask`; `generate` currently pre-allows the file tool and its handler does not require approval. The existing file test calls the handler before the callback. Preserve that legacy path and the stored and text hooks. Provide a distinct internal v1.18 invocation for M-51, not a prompt-text trigger. Reuse `defineTool`, inventory validation, tool counts, checked writes and no-follow byte reads. Scope workspace creation and removal to a new `c2-v118-` directory without changing v1.9 defaults.

For this invocation only, `onPreToolUse` returns `{ permissionDecision: "ask" }` for `write_workspace_file`, `{ permissionDecision: "deny" }` otherwise. Leave `skipPermission` unset. `onPermissionRequest` returns `{ kind: "approve-once" }` only for the one fresh `custom-tool` request of that tool; every other request gets `{ kind: "denied-interactively-by-user" }`. Only the approved call may write, once, to `c2-v118-permission.txt` with `archon-lite c2 v1.18 permission` plus LF. Return safe callback and invocation evidence separately from file equality. No grant in tool inputs.

**Done when:** §6 permission, denial, missing callback, mismatch and withholding (INV-3/7/8): `node test/remote.js offline` from the Windows Node 24 worktree root passes Ubuntu `npm test --if-present`. Drive the registered hooks in order during the synthetic send. Observe ask, one approval, one write and exact bytes; other tools get deny. Wrong kind/name, malformed, repeated or stale requests cannot approve; bypass, wrong arguments, traversal and duplicate or late handlers cannot write or overwrite. No callback means no write even if the SDK invokes the handler. Unsafe content is withheld, cleanup survives failure and existing hook regressions still pass.

### M-51 — Rehearse one Alice prompt and hand off

**Depends on:** M-50.

**Owns:** `src/sessions/index.js`, `src/store/index.js`, `test/database.js`, `test/remote.js`, planned `test/probe-permission.js`.

**Work:** First prove the planned `permission-test` mode can start a unique `c2-` rootless PostgreSQL (≤1 GB, free loopback 4203–4299), wait for SQL and fixture readiness, and release port, container and volume on forced nonzero exit. Reuse `failed-check-test` cleanup and `stored-test` grant setup. **Verified:** M-49 logged that harness pattern; `proveStored` checks exclusive use, admission, login and grant version; `copilot_tool_prompts` is keyed by author and already spent for Alice. Do not call either old proof or reset its claim.

Sessions → Identity and Sessions → Copilot SDK (§§2–3, INV-3/4/7/8): reuse `copilotReady`, `acceptCopilotGrant` and `copilotHandoff` for `51274745` / `dunalduck0` only. Reserve a distinct durable v1.18 attempt before dispatch using the existing conflict-safe claim pattern. Prevent concurrent, restarted or uncertain work from resending, including through the normal queue. Pass only that stored grant in memory to Model for client-only `gitHubToken`, `useLoggedInUser: false`. Send one fixed request for M-50’s file. Verify approval, invocation and actual bytes before cleanup, never infer success from reply text. Share the guarded dispatch and sanitized reporting between rehearsal and a separate explicit parent launcher patterned on `probe-stored.js`; no live fallback.

**Done when:** §6 Alice-only prompt, denial, 401, no replay, mismatch and redaction (INV-3/4/7/8): planned `node test/remote.js permission-test` from the Windows Node 24 worktree root passes CI tests and the disposable rehearsal on `homeserver-dev`. With prior claims present, observe one Alice client and send, one approval and invocation, exact file match and no prior claim changes. Bob, wrong binding, denied admission, missing/revoked grant or caller credential, repository or prompt overrides make zero SDK, git or GitHub calls. No git or GitHub operations during dispatch. Lost response, absent callback, missing/wrong bytes or 401 stops without another send or sign-in. Race and restart cannot replay. Exercise the launcher's success and nonzero stop reporting synthetically; verify no canary leakage and owned cleanup on both exits. Leave the live store untouched. Hand off; do not run live.

**Parent only, after both gates:** **Unverified:** whether removing pre-allow yields a real callback; SDK types do not prove server behavior or the cause of v1.9. The parent’s sole measurement is planned `node test/remote.js permission-once` from the Windows Node 24 worktree root, executing `node test/probe-permission.js --alice-once` only on `homeserver-dev` against the existing local store. Record only Alice ID, stage, safe permission/counts, match and disposition in this log. Require observed approval before the single write and exact byte match. Missing callback, mismatch, 401 or uncertainty: record stop, never issue another prompt. Apply the same cleanup even on failure; leave the grant database running.

## Historical assignments — v1.17, not executable

### M-48 — Classify the pinned check

**Depends on:** None.

**Owns:** `src/identity/index.js`, `test/policy.test.js`, `test/device.js` (fixture only).

**Work:** Identity → GitHub (§§2–3, INV-3/5/7/8). **Verified by inspection:** `parentedPullBinding` pins `dunalduck0/archon-lite-arena`, `c2/v115-probe` and `cc04307d00ff51b0973c8a08786ac66c7e94b86e`; the existing merge path reads check runs but continues to other endpoints. Reuse the binding, Alice validation and read machinery, not merge or repair dispatch. For admitted, bound `51274745` / `dunalduck0` only, classify `test` from one `GET /repos/dunalduck0/archon-lite-arena/commits/{head}/check-runs` at `https://api.github.com` for that full head. Supply only safe status and pinned evidence to M-49. Do not infer failure cause, current branch distance or a new merge verdict from this response.

**Done when:** §6 failed-check stop, isolation, authorization and redaction (INV-3/5/7/8): `node test/remote.js offline` from Windows Node 24 worktree root passes Ubuntu `npm test --if-present`. The existing SHA-keyed loopback route sees exactly that GET for valid input. Completed failure stops; running waits. Missing, ambiguous, wrong-head, malformed or unexpected evidence cannot establish this failure or enable action. Redirect, lost response and HTTP errors stop without retry; 401 stops Alice, 403/404 do not request sign-in. Invalid author, login, repository (including Bob), missing binding or absent/revoked grant makes zero requests. No protected value in output or errors.

### M-49 — Record the stop through Sessions

**Depends on:** M-48.

**Owns:** `src/sessions/index.js`, `src/store/index.js`, `src/identity/index.js` (stored-author boundary), `test/database.js`, `test/remote.js`.

**Work:** Sessions → Identity → GitHub; Identity → PostgreSQL (§§2–3, INV-3/4/5/7/8). **Verified:** `proveParentedPull` filters inputs and results; `dispatchParentedPull` supplies `loadProbeGrant` and claim callbacks; `verifyBoundPull` loads inside Identity. Reuse the guards and loader only, never the create callbacks. Feed M-48 from the original author’s stored grant without exposing it to Sessions. Record the sanitized Alice, repository, #25, branch, full SHA, `test`, completion, conclusion and stopped disposition in Sessions’ result and synthetic evidence, not a new write to the grant or prior claims. Withhold inconsistent results. Keep this path separate from automatic delivery and repair.

**Done when:** §6 stop without repeat, no Bob call, denial, 401 and withholding (INV-3/4/5/7/8): planned `node test/remote.js failed-check-test` from Windows Node 24 worktree root passes on `homeserver-dev`. Reuse `parented-pull-test` staging, `withGitHub` test-only routing and unique `c2-` rootless PostgreSQL ≤1 GB on free loopback 4203–4299. Wait for database and listener readiness. Verify release of port and owned resources on success and forced nonzero failure. Through real dispatch, missing/revoked grant, denied admission, wrong binding, Alice targeting Bob or caller endpoint/credential override yields zero HTTP. Valid failure records a stop, not success or waiting; running waits, 401 stops Alice and response loss ends the operation. At most the pinned GET; no review, update-branch, merge, git, SDK, device flow, repair spend, replay or changed prior claims. No canary leakage. Stop after synthetic proof.

## Historical assignments — v1.16, not executable

### M-45 — Verify head, base and prior pulls

**Depends on:** None.

**Owns:** `src/identity/index.js`, `test/device.js`, `test/policy.test.js`.

**Work:** Identity → GitHub (§2–3). Verified by inspection: `readOpenPull`, `classifyOpen`, `verifiedBase` and `openPullProtocol` already support all-state pagination and current `base.repo.default_branch` metadata but the path pins v1.14. Reuse them with a distinct fixed v1.16 binding, preserving old tests without retargeting old commands. Accept only admitted, bound `51274745` / `dunalduck0` / `dunalduck0/archon-lite-arena` with its stored grant. Verify `c2/v115-probe` at `cc04307d00ff51b0973c8a08786ac66c7e94b86e` through the existing client (`https://api.github.com` only). Supply the classification and verified current default to M-46, never a caller override, historical base or replay of the v1.11 read.

**Done when:** §6 Alice isolation, authorization stops, non-repetition and redaction (INV-3/7/8): Windows Node 24 worktree root `node test/remote.js offline` passes Ubuntu CI's offline suite. No writes. Alice targeting Bob, wrong id/login/repository or absent/revoked grant makes zero HTTP and git calls. Unrelated history permits a non-`main` default; one same-head pull even closed on a later page stops with its number. Different head or extra match blocks. Incomplete list, missing/conflicting base metadata, redirect or read error cannot authorize creation. Only 401 stops the author for authentication, not 403/404. No protected output.

### M-46 — Open once and reconcile

**Depends on:** M-45.

**Owns:** `src/sessions/index.js`, `src/identity/index.js`, `src/store/index.js`, `src/store/access.js`, `test/device.js`, `test/database.js`, `test/remote.js` (synthetic mode).

**Work:** Sessions → Identity (§2.3), Identity → GitHub and PostgreSQL. Verified: `proveOpenPull` filters evidence, `openVerifiedPull` loads the grant inside Identity, and `github_probe_attempts` keys claims by `(author, repository, head)` but store dispatch pins the old SHA. Reuse the guarded path with M-45's binding, independent of the unresolved v1.14 attempt and both push claims. Serialize a durable claim before POST; send only the verified base, fixed branch, title `c2 v1.16 probe` and body `archon-lite c2 v1.16 probe`. Validate acceptance against those coordinates and retain the positive number. Never replace a recorded number with another. Keep list-only reconciliation incapable of creating. No token in Sessions, Web or results.

**Done when:** §6 pull request (synthetic), no Bob call, grant stops and no replay (INV-3/7/8): planned `node test/remote.js parented-pull-test` from Windows Node 24 worktree root passes on `homeserver-dev`. Reuse `pull-test` isolation: unique `c2-` disposable rootless PostgreSQL ≤1 GB on free loopback 4203–4299, wait for database and double readiness, verify forced-failure cleanup and port release. Real dispatch denies mismatches and missing/revoked grants before HTTP, never invokes git or SDK, rejects endpoint overrides, and leaves prior claims intact. Race and restart yield at most one exact POST; existing match yields none. Lost response stops; later list records the matching number or outstanding if absent, even with no pulls. Different head, mismatched acceptance or extra pull blocks. Claim failure prevents POST; failed recording after POST cannot enable replay. HTTP 422 records rejection, not sign-in; 401 records an author stop. Neither retries, changes base nor starts device flow. No canary in evidence or errors.

### M-47 — Rehearse and hand off

**Depends on:** M-46.

**Owns:** planned `test/probe-parented-pull.js`, `test/remote.js`, `test/database.js` (operator rehearsal).

**Work:** Verified: `test/probe-pull.js` and remote `pull-once`/`pull-list` are v1.14-specific. Reuse their restricted Ubuntu setup, not their live modes. Exercise the new fixed operator through real Sessions and M-46's disposable fixture, including cleanup failure. Keep synthetic execution separate from live grant access. Provide only the following parent handoff for §3; no browser or Model path.

**Done when:** §6 pull request rehearsal, withholding and no repeat (INV-3/7/8): Windows Node 24 worktree root `node test/remote.js parented-pull-test` (planned in M-46) also passes operator rehearsal on Ubuntu. Only validated created/existing/reconciled observations emit the fixed Alice tuple, head and number as success. Unsafe or inconsistent evidence, overrides, lost response, outstanding, rejection, blocker and cleanup failure exit nonzero without secrets or another POST. Confirm release on both exits without touching `c2-grants-db`. Hand off and stop.

**Parent only, not an implementer gate:** Live grant usability, current ref/default, pull visibility and GitHub acceptance are **unverified**. First verify them within the single guarded Ubuntu run, not a separate probe: planned `node test/remote.js parented-pull-once` from Windows Node 24 root, after synthetic success and parent authorization. Use the in-place Ubuntu grant; stop on any failed precondition. Record the number and observation or sanitized stop. Never rerun. After response loss only, the parent may use planned `node test/remote.js parented-pull-list` from the same root for read-only reconciliation under M-46. No visible match means outstanding, not permission to create. Only GitHub acceptance proves the live create; no CI decision.

## Historical assignments — v1.15, not executable

### M-41 — Prepare one child of the public tip

**Depends on:** None.

**Owns:** `src/identity/`, `test/push.js`, `test/policy.test.js`.

**Work:** First prove **unverified** public git transport with a ready loopback fixture advertising a non-`main` default, existing files and a changed tip; also serve a credential challenge. **Verified:** `routeGit` rewrites the fixed remote but `receivePack` only implements push. Extend the fixture for fetch, refusing unexpected network routes. Reuse `gitEnv`, `runGit` and `push.js` private configuration and empty hooks, not its root commit or single-file tree check.

Identity → GitHub (§§2–3, INV-3/7/8): in an internal preparation step for the gated Alice operation, fetch only the current remote default tip once from `https://github.com/dunalduck0/archon-lite-arena.git`. No clone, API, recorded SHA, inherited login, helper, grant, askpass, redirects or interactive input. Produce one secret-free commit with that sole parent and only `c2-v115-probe.txt` changed to `archon-lite c2 v1.15 probe` plus LF. Keep the private repository and verified parent/child pair available only for the operation's lifetime; no runnable live entry point.

**Done when:** §6 ancestry, no repeat and withholding offline (INV-3/7/8): Windows Node 24 root `node test/remote.js offline` passes Ubuntu `npm test --if-present`. Inspect real ancestry, preserved tree and exact bytes, no authentication or push. Credential demand, missing tip, redirect, loss or setup failure stops without fallback or retry; no usable child on failure. Verify removal on completion and failure.

### M-42 — Create only the new ref through askpass

**Depends on:** M-41.

**Owns:** `src/identity/`, `test/push.js`, `test/policy.test.js`.

**Work:** First prove **unverified** create-only behavior against an existing `c2/v115-probe` at the fetched parent (a normal push could fast-forward it) and competing creation. **Verified:** `createdBranch` checks porcelain after mutation, not protection before it. Reuse `bindAskpass`'s private socket and password/extra counters, scoped to push alone. Preserve v1.13 behavior and fixtures.

Identity → GitHub (§3, INV-3/7/8): consume M-41's verified child and Alice's validated stored grant inside Identity. Permit one push creating only `refs/heads/c2/v115-probe` at the same fixed remote; never update an existing ref. Return sanitized parent, child, branch, prompt evidence and outcome to the guarded caller. Distinguish the initial authentication challenge from a terminal 401; stop on uncertainty without inventing status.

**Done when:** §6 authenticated push, 401 and redaction offline (INV-3/7/8): Windows root `node test/remote.js offline` passes on Ubuntu. Receiver confirms exact child and synthetic Alice authentication with one helper password during push only. Existing refs remain unchanged. Prompt-free exit zero, username only, extra password, rejection, redirect, dropped response after receipt or cleanup failure cannot prove success or cause another push. Check helper/socket/repository teardown and no canary in URLs, argv, environment, config, files, commit, logs, errors or evidence.

### M-43 — Authorize once before any git

**Depends on:** M-42.

**Owns:** `src/sessions/index.js`, `src/identity/`, `src/store/index.js`, `test/database.js`, `test/remote.js` (synthetic mode).

**Work:** First prove **unverified** planned `parented-test` reaches ready disposable PostgreSQL and the loopback fixture with prior Alice attempts present, never the live store. Reuse `push-test` synthetic seeding, free loopback 4203–4299, unique `c2-` rootless Docker resources ≤1 GB each, collision refusal and forced-failure cleanup. **Verified:** `provePush`, `pushGate` and serialized `loadProbeGrant` supply admission and grant checks; `push_attempts` is keyed only by author and Alice's old claim must neither block this operation nor be cleared.

Sessions → Identity and PostgreSQL (§2.3, INV-3/4/7/8): under exclusive idle `githubProduct`, validate `51274745` / `dunalduck0` / `dunalduck0/archon-lite-arena`, reject caller credentials and routing overrides, and commit a distinct v1.15 claim before even local git setup. Identity alone resolves the current grant and runs M-41–M-42. Return no token to Sessions. Reuse unresolved/accepted/stopped exclusion across races and restart; preserve historical rows, stored evidence and repair counts.

**Done when:** §6 denial, revoke, 401, recovery and no repeat (INV-3/4/7/8): Windows root planned `node test/remote.js parented-test` passes offline checks then planned `node test/database.js parented-test` in the Ubuntu stage. Alice targeting Bob, Bob author, wrong login/ID, missing admission, binding or grant, revocation, busy or unavailable store make zero git, GitHub and SDK calls. Racing callers allow only one eligible fetch and push. Restart after claim interruption, fetch challenge, acceptance, prompt-free completion, terminal 401, loss or finalization failure allows neither again. Prior rows remain intact. Forced fixture failure exits nonzero and releases owned resources.

### M-44 — Rehearse and hand off the sole push

**Depends on:** M-43.

**Owns:** planned `test/probe-parented.js`, `test/remote.js` (parent mode), `test/database.js` (rehearsal), this progress log.

**Work:** First prove **unverified** Ubuntu caller and output filtering through `parented-test` with disposable data, including denial, fetch challenge, prompt-free push, 401, loss, re-entry and cleanup failure. **Verified:** `test/probe-push.js` supplies host-local exclusive setup but pins the old branch; reuse the pattern and SSH staging, not that launcher. Bind only M-43 with fixed Alice inputs, no live endpoint, spawn or credential override.

Parent verifies **unverified** idle access and eligibility inside the one invocation before git. Public availability, current tip, new-ref availability, grant acceptance and helper challenge remain **unverified** until their respective stages in that invocation; no separate probe or follow-up.

**Done when:** §6 live parented push, isolation, no replay and withholding (INV-3/4/7/8): implementer passes Windows root `node test/remote.js parented-test` and hands off without live execution. **Parent only**, same root, planned `node test/remote.js parented-once` invokes planned `node test/probe-parented.js --alice-once` once in the Ubuntu stage. Exit zero only for verified public ancestry, confirmed new-branch acceptance, exactly one helper password during push and successful cleanup. Append safe author, branch, parent/child SHAs, count and outcome here when known. Otherwise exit nonzero or record uncertainty; retain known acceptance even on cleanup failure. Stop without retry, including SSH loss. A terminal 401 stops that author.

## Historical assignments — v1.14, not executable

<details>
<summary>M-38–M-40 original scope; the create returned HTTP 422. Do not retry.</summary>

### M-38 — Verify the existing head and classify pulls

**Depends on:** None. M-37's [recorded push](../../versions/plan-v1.13.md#progress-log) is evidence, not a step.

**Owns:** `src/identity/index.js`, `test/device.js`, `test/policy.test.js`.

**Work:** First prove the **unverified** default-branch input with a non-`main` loopback response and missing/conflicting metadata. Use current target repository metadata available on the PR path (e.g. `base.repo.default_branch` on listed pulls); stop if indeterminate. Do not replay any [§3 import calls](../../design-docs/design.md#authenticated-repository-read) or assume the recorded `main` is current.

**Verified:** `authorPull` already checks a ref and paginates all states with manual redirects, but reads repository metadata separately and `classifyPulls` binds to the old branch. Reuse that client and `pullProtocol`, preserving v1.6 inputs and tests. Identity → GitHub (§2, INV-3/7/8): after checking the admitted, bound Alice tuple `51274745` / `dunalduck0` / `dunalduck0/archon-lite-arena` and stored grant, verify `c2/v113-probe` at `a51560c77551d02f0d93816a937599da1b2da8c9`. Supply the verified base and same-head classification to the later guarded operation, not caller-selected coordinates. Product origin `https://api.github.com` only.

**Done when:** §6 Alice isolation, 401, withholding and no repeat (INV-3/7/8): Windows Node 24 root `node test/remote.js offline` passes Ubuntu `npm test --if-present`. Observe no write; wrong binding, Bob target or missing/revoked grant means zero HTTP. Unrelated history is ignored; a single matching pull even closed on a later page stops with its number; changed head or extra match blocks. Incomplete pages, unusable base, redirect or HTTP failure cannot authorize creation. Only 401 stops the author for authentication, not 403/404. No canary in results or errors.

### M-39 — Open once and reconcile without replay

**Depends on:** M-38.

**Owns:** `src/sessions/index.js`, `src/identity/index.js`, `src/store/index.js`, `test/device.js`, `test/database.js`, `test/remote.js` (synthetic mode).

**Work:** First prove **unverified** planned `pull-test` reaches ready disposable PostgreSQL and M-38's loopback service without live access. Reuse `push-test` synthetic seeding, free loopback 4203–4299, unique `c2-` rootless Docker resources ≤1 GB each, collision refusal and forced-failure cleanup. Reproduce a dropped response after receipt and count POSTs across restart with empty visibility.

**Verified:** `provePush` supplies exclusive idle admission patterns; `probePull` serializes `loadProbeGrant` with lookup, claim and finish. `src/store/access.js` keys `github_probe_attempts` by author, repository and full SHA, commits `unresolved` before dispatch and stores the accepted number. Reuse it without clearing v1.6 rows or touching checkout, push, import or repair state.

Sessions → Identity → PostgreSQL/GitHub (§2.3, INV-3/4/7/8): under exclusive idle `githubProduct`, reject caller credentials and routing overrides. Identity alone resolves the current grant. Only first eligible absence with committed claim permits one `POST /repos/dunalduck0/archon-lite-arena/pulls` using M-38 head and default base, title `c2 v1.14 probe`, body `archon-lite c2 v1.14 probe`. Reuse v1.6 response checks and number recording. Return sanitized outcome, not token or response. Keep create, durable exclusion and later list-only reconciliation together.

**Done when:** §6 denial, revoke, 401, recovery and single open offline (INV-3/4/7/8): Windows root planned `node test/remote.js pull-test` passes offline tests then planned `node test/database.js pull-test` in the Ubuntu stage. Alice → Bob, Bob author, wrong login/ID, absent admission/binding/grant, revocation, busy or unavailable store make zero HTTP, git and SDK calls. Concurrent starts yield at most one exact Alice POST; valid 201 records the positive number. Existing or conflicting history prevents POST. Mismatched success blocks; 401, rejection including 422, interruption, loss or persistence failure never trigger replay. No immediate follow-up after loss. Restart and later list permit no POST: one match reconciles, none remains outstanding, changed head or extra pull blocks. Verify prior rows intact and forced fixture failure exits nonzero with owned resources released.

### M-40 — Rehearse and hand off the sole create

**Depends on:** M-39.

**Owns:** planned `test/probe-pull.js`, `test/remote.js` (parent modes), `test/database.js` (rehearsal), this progress log.

**Work:** First prove the **unverified** Ubuntu caller and output filter through `pull-test` with disposable data, including lost response, list-only restart, denial, 401, rejection and cleanup failure. **Verified:** `test/probe-push.js` supplies host-local exclusive setup and `remote.js` SSH staging; `test/probe-pr.js` targets both historical authors and must not run. Invoke only M-39 with fixed Alice inputs, no endpoint or credential option.

Parent checks **unverified** idle store access, current authorization, head, base and visibility inside the one invocation before POST. Acceptance is **unverified** until GitHub responds: `src/identity/push.js` initialized a fresh repository, so the demonstrated root commit may lack shared history with the default branch. Rejection ends the proof; do not manufacture ancestry, change base or retry.

**Done when:** §6 live PR, isolation and redaction (INV-3/4/7/8): implementer passes Windows root `node test/remote.js pull-test` with only safe stage/status, author, repository, head and number when known; failures exit nonzero without leaks. Hand off without live execution. **Parent only**, same root, planned `node test/remote.js pull-once` invokes planned `node test/probe-pull.js --alice-once` once in the Ubuntu stage. Record confirmed acceptance and number here, distinguish pre-existing from created, and retain known results even on cleanup failure. No number means no success. On ambiguous create or SSH loss stop; only a later parent list, planned `node test/remote.js pull-list` → `node test/probe-pull.js --list-only`, may reconcile under M-39 stops. Never rerun create. No follow-up for a stopped 401 author.

</details>

## Historical assignments — v1.13, not executable

<details>
<summary>M-35–M-37 original scope; the push is complete and must not run again.</summary>

### M-35 — Create and authenticate one new branch

**Depends on:** None.

**Owns:** `src/identity/`, `test/policy.test.js`, planned `test/push.js` (reusable loopback fixture).

**Work:** First prove the **unverified** real git exchange on Ubuntu: route only the fixed push through test spawn to a disposable loopback receiver, challenge for a synthetic grant, inspect the received ref and commit, then repeat on separate fixtures without a challenge and with rejected authentication. Distinguish a terminal 401 from the initial credential challenge; stop on ambiguous failure without guessing status. **Verified:** `checkout.js` already isolates git configuration, serves one password over a private socket and tracks extra prompts, but `runGit` discards stderr and `authorCheckout` clones and reads. Share the helper, not that operation.

Identity → GitHub (§§2–3, INV-3/8): after Alice validation only, create a fresh private local repository with one secret-free root commit containing only `c2-v113-probe.txt`, body `archon-lite c2 v1.13 probe` plus LF. No inherited credentials, hooks or remotes. Scope askpass to the sole push creating `refs/heads/c2/v113-probe` at `dunalduck0/archon-lite-arena` over GitHub HTTPS. Never amend, rebase, force-update or alter any existing ref, including Alice's `fd15aeb796cd86d3d15f318c400e66f5e8c3f569`. Return only safe outcome and helper evidence to the guarded caller. Remove repository, helper and socket on all exits.

**Done when:** §6 push and withholding offline (INV-3/8). Windows Node 24 worktree root `node test/remote.js offline` passes Ubuntu `npm test --if-present`. Confirm only the new branch and exact tree/bytes, one answered password prompt during that push and matching synthetic authentication. Exit zero from git alone, username only, extra password request, existing branch, redirect, terminal rejection, dropped response, spawn or cleanup failure cannot prove success or trigger another push. Check no canary in URL, argv, environment, config, helper files, commit, logs, errors or evidence; verify teardown even on failure.

### M-36 — Deny before git and exclude replay

**Depends on:** M-35.

**Owns:** `src/sessions/index.js`, `src/identity/`, `src/store/index.js`, `test/database.js`, `test/remote.js` (synthetic mode).

**Work:** First prove **unverified** planned `push-test` reaches ready disposable PostgreSQL and M-35's receiver with no live store or device correlation. Reuse `stored-test` startup, synthetic membership and grant seeding, free loopback 4203–4299, unique `c2-` rootless Docker resources ≤1 GB each, collision refusal and forced-failure cleanup. **Verified:** `proveRead`, `readGate`, serialized `loadProbeGrant` access and `claimRead` provide local authorization and separate durable exclusion patterns, not a push claim.

Sessions → Identity → PostgreSQL/GitHub (§2.3, INV-3/4/7/8): expose one guarded operation under exclusive idle `githubProduct`. Reuse `admit`, `occupied` and Identity's tuple and grant checks for `51274745` / `dunalduck0` / `dunalduck0/archon-lite-arena`. Reject caller credentials and destination overrides. Commit a distinct push claim before dispatch; Identity alone resolves the current binding and stored grant for M-35. No token in Sessions, Model construction or Web change. Preserve all prior attempts, repair count and stored evidence without importing again.

**Done when:** §6 denial, revoke, 401, recovery and no repeat (INV-3/4/7/8). Windows root planned `node test/remote.js push-test` passes offline checks then planned `node test/database.js push-test` in the Ubuntu stage. Alice targeting Bob, Bob as author, wrong login/ID, missing admission, binding or grant, revocation, busy or unavailable storage: zero git (including setup), GitHub and SDK calls. Concurrent starts allow only one Alice dispatch using her synthetic grant. Restart after acceptance, stop or unresolved loss permits none, including after process interruption. Verify `51274745 bare stopped` and `51274745 revised stopped` unchanged. Fixture failure exits nonzero with owned resources released.

### M-37 — Rehearse and hand off the sole push

**Depends on:** M-36.

**Owns:** planned `test/probe-push.js`, `test/remote.js` (live mode), `test/database.js` (rehearsal), this progress log.

**Work:** First prove the **unverified** operator path through `push-test` with M-36 and disposable data: exercise success, denied binding, prompt-free completion, 401, loss, re-entry and cleanup failure through the real caller and output filter. **Verified:** `probe-read.js` has Linux/Node and host-local store setup; `remote.js` stages only source, tests and manifests with cleanup. Reuse those boundaries, not the read. No live CLI target or credential override. Parent checks **unverified** exclusive idle access and local eligibility inside the sole invocation before git. Branch availability, live grant usability and helper challenge remain **unverified** until that push; no separate probe.

**Done when:** §6 live push, no replay and withholding (INV-3/4/7/8). Implementer passes `node test/remote.js push-test` at the Windows root and hands off without running live. **Parent only**, from that root, planned `node test/remote.js push` once invokes planned `node test/probe-push.js --alice-once` once in the Ubuntu stage. Exit zero only for confirmed new-branch acceptance with exactly one password prompt answered by the helper during that push and successful cleanup. Append sanitized author, branch, outcome and count here. Otherwise exit nonzero or record uncertainty, leave proof outstanding and never retry, even on lost SSH response. Record any terminal GitHub HTTP 401 and stop that author. Preserve the running grant store.

</details>

## Historical assignments — v1.12, not executable

<details>
<summary>M-32–M-34 original scope; the stored prompt must not run again.</summary>

### M-32 — Store and retrieve the recorded result

**Depends on:** None.

**Owns:** `src/identity/`, `src/store/access.js`, `src/store/index.js`, `test/database.js`, `test/remote.js` (synthetic mode).

**Work:** First prove the **unverified** planned `stored-test` mode reaches ready disposable PostgreSQL without device correlation or live storage. Reuse `read-test` startup, synthetic membership/account rows, free loopback 4203–4299, unique `c2-` rootless Docker resources ≤1 GB each, collision refusal and teardown. Force failure to verify cleanup.

Identity → PostgreSQL (§2.3, §3; INV-3/4/8). **Verified:** the [v1.11 log](../../versions/plan-v1.11.md#progress-log) and [report](../../versions/report.md) agree on §3's three values; `finishRead` saves only state. Use that record as one-time Identity import data in the staged source, not a runtime docs dependency or tool fallback. Bind it to `51274745` / `dunalduck0` / `dunalduck0/archon-lite-arena`. Reuse serialized Store access and Identity's author mapping. Provide separate write-once preparation before dispatch and read-only retrieval for Sessions; no grant or provider access in retrieval. Preserve all prior attempts. Never overwrite conflicting evidence or recreate missing data during lookup.

**Done when:** §6 stored result, Alice isolation and withholding (INV-3/4/8). Windows root, planned `node test/remote.js stored-test` runs planned `node test/database.js stored-test` in the Ubuntu stage after offline checks. Concurrent preparation and restart leave one unchanged row. Verify only branch, full SHA and README entry-name result come from storage by varying disposable data independently of the expected values. Missing, foreign, unsafe or malformed data cannot yield a successful match. No SDK, GitHub or git calls. Harness failure exits nonzero and releases owned resources.

### M-33 — Prove one guarded tool call

**Depends on:** M-32.

**Owns:** `src/sessions/`, `src/model/index.js`, `src/store/index.js`, `test/model.test.js`, `test/database.js`.

**Work:** First prove the **unverified** stored-tool round trip through exclusive `githubProduct` and the SDK factory against M-32. **Verified:** `generate` currently wraps the prompt as JSON and requires a file tool; Sessions checks workspace bytes and the old prompt claim is author-keyed. Capture actual send and invoke the registered handler, not a substitute result.

Sessions → Identity → PostgreSQL and Sessions → Copilot SDK via Model (§2.3; INV-3/4/7/8). Reuse admission, `readGate`'s local tuple check, `acceptCopilotGrant`, version/lease checks and `claimToolPrompt` transaction pattern. Give this proof separate durable exclusion before dispatch, independent of v1.9. Refuse busy or unavailable storage. Bind M-32 preparation and the sole send to Alice; no resumable second send. Only Model passes the transient grant as client `gitHubToken` with `useLoggedInUser: false`.

Copilot SDK → Agent tools → Sessions (§3). Send exactly `Use only read_stored_repository and return its stored result.` Offer only `read_stored_repository` via `defineTool`; align inventory, exclusions, instructions, hooks, execution and `approve-once` policy. Deny other or repeated use. No caller-selected author, repository, grant or file capability. Read M-32's row at invocation. Correlate actual handler output and checked assistant return independently with §3, not assistant claims or permission callback presence. Retain `contentPolicy`, cancellation, cleanup and existing file/no-tool behavior.

**Done when:** §6 stored tool, denial, 401, recovery and redaction (INV-3/4/7/8). Windows root `npm ci`, `npm test`, then `node test/remote.js stored-test` as in M-32. Observe one matching client, exact send, authorized invocation and matching reply even without a permission callback; exercise approval and denial offline. Missing/revoked grant, admission or binding failure, Bob or wrong target: zero clients. Missing row, invented matching reply without invocation, altered field, unsafe content, unexpected tool, stale callback, 401 or lost response cannot succeed. Concurrent starts and restart after unresolved, stopped or accepted dispatch never send again. No git, GitHub, file write, leaked canary or fallback.

### M-34 — Rehearse and run Alice once

**Depends on:** M-33.

**Owns:** planned `test/probe-stored.js`, `test/remote.js` (live mode), `test/database.js` (caller rehearsal), this progress log.

**Work:** First prove the **unverified** operator caller through `stored-test` using M-33's real operation and disposable data, including safe output, missing row, missing grant, 401, mismatch, loss, re-entry refusal and failed cleanup. Reuse `probe-tool.js`'s exclusive `liveClient` factory and `probe-read.js`'s Linux/Node and local store checks, not either prior action. **Verified:** `remote.js` stages only source, tests and manifests and removes its unique directory. Live idle access, binding, grant usability and SDK behavior remain **unverified**: verify exclusive idle access and local preparation first; establish authentication and tool use only within the single send. No preflight prompt or GitHub request.

**Done when:** §6 live stored tool, no replay, 401 and withholding (INV-3/4/7/8). From Windows root pass `node test/remote.js stored-test` first. Then the arena contestant invokes planned `node test/remote.js stored` once there, executing planned `node test/probe-stored.js --alice-once` once from the Ubuntu stage. Exit zero only for M-33's single correlated match and successful cleanup. Record author, counts and verified three values here, otherwise a sanitized stop. Missing invocation, mismatch, rejection, loss, uncertainty or cleanup failure exits nonzero; leave proof outstanding and never repeat. Preserve evidence, attempt and running grant store.

</details>

## Historical assignments — v1.11, not executable

<details>
<summary>M-29–M-31 original scope; the repository read must not run again.</summary>

### M-29 — Accept the advertised branch and README by entry name

**Depends on:** None.

**Owns:** `src/identity/`, `test/device.js`, `test/policy.test.js`; if a ZIP dependency is needed, `package.json`, `package-lock.json` and its Identity-only import permission and fixtures in `test/imports.test.js`.

**Work:** First prove the **unverified** binary path with real ZIP bytes from `deviceDouble`, including a separate loopback download origin, a short directory suffix and a missing-name archive. Reuse `commitsProtocol` and extend the existing Identity API client, not the checkout or write operations. Keep authentication inside Identity (§2.3; INV-2/3/8). Use the three [§3 GETs](../../design-docs/design.md#authenticated-repository-read) in order on `https://api.github.com`, encoding the advertised branch for both subsequent paths. Preserve redirect refusal for metadata; confine any required archive handoff to GitHub archive delivery without forwarding credentials across origins or recording the URL. Inspect names only, never extract. Return checked branch, full commits-response SHA and README presence or sanitized stop.

**Done when:** §6 Alice read, no writes, authorization failure and withholding offline (INV-2/3/8). From the Windows root run `node test/remote.js offline`. Ubuntu suite passes with one authenticated request per API stage for `release/2026`; accept `README.md` or any name ending `/README.md` without SHA suffix comparison. Reject lookalikes alone, unreadable ZIP, unsafe redirect, mismatched repository, incomplete SHA and unsafe evidence. Drop at each stage, 401, 403 or 404 stops there without repetition; distinguish 401. No extracted files, retained archive, credential at the download origin or leak on either outcome.

### M-30 — Permit only one stored-author dispatch

**Depends on:** M-29.

**Owns:** `src/identity/index.js`, `src/sessions/index.js`, `src/store/index.js`, `test/database.js`, `test/remote.js` (synthetic mode).

**Work:** First prove the **unverified** browser-free harness: planned `read-test` mode in both launchers must reach ready disposable rootless PostgreSQL (unique `c2-` resources, ≤1 GB, free loopback 4203–4299) and M-29's double without entering device correlation. Reuse database startup, readiness, collision refusal and teardown, not the default 4202 path. Seed synthetic admission, account and grant rows directly, no sessions or codes. Demonstrate cleanup on forced failure.

Sessions → Identity → PostgreSQL/GitHub (§2.3, INV-3/4/7/8): use exclusive `githubProduct`, `admit`, serialized Store resolver and `loadProbeGrant`. Identity itself checks `51274745` / `dunalduck0` / `dunalduck0/archon-lite-arena`, current admission, binding, nonempty grant and `grantFailure` before M-29. No caller credential or token returned to Sessions. Reuse `occupied` and `claimCheckout`/`finishCheckout` transaction patterns for a distinct durable read claim before HTTP; never consume, reset or reinterpret either checkout stop. Expose only the guarded operation to the caller.

**Done when:** §6 Alice denial, revoke, 401, recovery without replay and redaction (INV-3/4/7/8). Windows root, planned `node test/remote.js read-test` runs planned `node test/database.js read-test` on Ubuntu after offline checks. Fail nonzero on fixture failure or collision. Correlate actual requests with generated Alice grant in memory. Alice targeting Bob, wrong ID/login, unbound, missing, denied or revoked, busy or unavailable store: zero GitHub, git and SDK calls. No Model construction or repair activity. Concurrent starts permit one sequence; restart after accepted, stopped or unresolved dispatch (including process loss) permits none. Dropped reply and 401 stop without fallback; prior `bare` and `revised` stops remain intact. Verify teardown even on failure.

### M-31 — Demonstrate the single Ubuntu read

**Depends on:** M-30.

**Owns:** planned `test/probe-read.js`, `test/remote.js` (live mode), `test/database.js` (caller rehearsal), this progress log.

**Work:** First prove the **unverified** caller using M-30's synthetic mode and the same guarded Sessions operation, including output filtering, lost archive response, missing README, 401, second invocation refusal and cleanup. Reuse `test/probe-checkout.js`'s Ubuntu-only exclusive startup and close pattern, not git, and the SSH stage lifecycle. Fix live inputs to Alice and the existing local store. Live readiness, grant usability and provider responses are **unverified**: establish exclusive idle access locally first, then authentication and archive acceptance only within the sole sequence, no preflight GitHub call.

**Done when:** §6 live Alice read, 401 stop, no replay or disclosure (INV-3/4/7/8). From the Windows root pass planned `node test/remote.js read-test` first. Then the arena contestant invokes planned `node test/remote.js read` once there, staging and executing planned `node test/probe-read.js --alice-once` once from the Ubuntu root above. Exit zero only with the safe default branch, full commits SHA and confirmed README name match after archive disposal. Append that evidence here. Any loss, mismatch, missing name, rejected authorization, cleanup failure or uncertainty stops nonzero without another attempt; log only the safe stop, leave proof outstanding and preserve durable state. Never use the checkout launcher.

</details>

## Historical assignments — v1.10, stopped and not executable

<details>
<summary>M-26–M-28 original scope; neither checkout may run again.</summary>

### M-26 — Verify one confined default tip inside Identity

**Depends on:** None.

**Owns:** `src/identity/checkout.js`, `test/policy.test.js`. Reuse the `test/device.js` commits double.

**Work:** First prove the unverified password-only path with injected spawn and the real Ubuntu launcher using generated data. The previous offline proof covered both prompts; `authorCheckout` still requires a username response and allows repeated password answers. Require exactly one helper-answered password prompt for `askpass: true`. A username prompt is neither required nor proof.

Revise Identity's verified scratch checkout (§3, §5; INV-3/8) in a new empty stage-local `c2-v110-` directory. Use `git -c credential.helper= -c core.askPass=<launcher> clone --depth 1 https://x-access-token@github.com/<owner>/<repo>.git` without `--branch`. Set `GIT_ASKPASS` to that same token-free launcher and `GIT_TERMINAL_PROMPT=0` for this process only. Reuse the one-shot channel and remove the launcher on exit. Exclude inherited credentials, config overrides and tracing; no `git config`, `gh`, second channel or reading host `GH_TOKEN`, `GITHUB_TOKEN`, `COPILOT_GITHUB_TOKEN`.

Retain local default branch discovery and `git rev-parse HEAD`, then one same-grant `GET /repos/{owner}/{repo}/commits/{branch}` on `https://api.github.com`. Release only safe evidence on exact agreement. Keep the existing live caller idle until M-28.

**Done when:** §6 checkout comparison, 401 and redaction offline (INV-3/8). Windows root `npm ci`, `npm test`, `node test/remote.js offline` pass. Check the revised argv and process settings. Password alone permits one encoded read for `release/2026`; no second password answer. Exit 0 with no prompt or username alone stops before any read, without anonymous fallback. Non-empty or escaping destinations make zero calls; failed spawn, failed auth or invalid metadata makes no read. Redirect, 401, lost response or SHA mismatch stops without retry or push. Overlapping helpers remain isolated and are removed even on failure. No password or token in URL, argv, git config, credential stores, environment, helper files, logs or evidence.

### M-27 — Bind checkout to the original author or deny before dispatch

**Depends on:** M-26.

**Owns:** `src/sessions/index.js`, `src/identity/index.js`, `src/store/index.js`, `test/database.js` (device correlation).

**Work:** Recheck the previously verified Sessions path with both admitted synthetic users: adapt the device harness to M-26's password-only challenge against real PostgreSQL, including revoke and restart. Use exclusive `githubProduct` startup without worker dispatch. Keep the §2.3 Sessions → Identity request limited to non-secret author and checkout context. Identity itself resolves the row through serialized Store access using `loadProbeGrant`, checks admission, binding, revocation, nonempty grant and exact §3 ID/login/`scratchRepositories` tuple before calling M-26. Reuse `grantFailure`, not local expiry or the Model handoff. Return only checked evidence or a safe refusal; no token to Sessions, Web, Model or Agent tools.

**Done when:** §6 sign-in boundaries, Bob binding, Alice denial, 401 and withholding (INV-3/7/8). Windows root `npm ci`, `npm test`, `node test/browser.js device`. Each author uses only their own generated grant for both operations. Alice → Bob, wrong ID/login, unbound, denied, missing or revoked yields zero git, GitHub and SDK calls. A rejected grant stops only that operation; 401 is distinguished from 403/404 without reauthentication. Other author and browser controls remain usable. No checkout constructs an SDK client or changes repair state; retained admission race, replacement and sign-out checks pass.

### M-28 — Demonstrate Alice's default tip once

**Depends on:** M-27.

**Owns:** `test/probe-checkout.js`, `test/database.js` (caller rehearsal after M-27), `src/store/index.js` and `src/sessions/index.js` (exclusive one-attempt guard). Reuse `test/remote.js` staging and teardown.

**Work:** First prove the unverified guard transition against disposable PostgreSQL and M-27's injected externals. Seed the prior `checkout_attempts` shape with `51274745 stopped`: the author-only key currently blocks `claimCheckout`. Preserve that bare-URL stop unchanged, never replay it or count it as proof or as the revised attempt. Adapt `proveCheckout`, `claimCheckout` and `finishCheckout` so only one revised dispatch can be claimed durably before git. No general reset of stopped attempts. Retain refusal on contention, unavailable storage or unrelated pending work.

Rehearse simultaneous starts, failure and restart: the old stop survives alongside the revised outcome; revised `unresolved` (including process loss), `stopped` and `accepted` each prevent another dispatch. Rehearse recording M-26's password evidence without prompt text or response before cleanup. Then verify Ubuntu git and exclusive existing Store access at `127.0.0.1:4202` without external probes. Alice `51274745` / `dunalduck0` only; never clone Bob live. Grant usability, actual password challenge and matching tip remain **unverified** until the sole revised attempt.

**Done when:** §6 live Alice checkout, no replay, 401 stop and redaction (INV-3/4/7/8). Windows root `npm ci`, `npm test`, `node test/browser.js device` pass including one revised claim after the preserved stop, zero repeat calls and failure cleanup. Then the arena contestant runs `node test/remote.js checkout` once there: trusted SSH stages only `src`, `test` and package manifests, installs with `npm ci --no-audit --no-fund` and invokes `node test/probe-checkout.js --alice-once` once from that fresh Ubuntu stage.

Require M-26's shallow default clone of `https://x-access-token@github.com/dunalduck0/archon-lite-arena.git`, one helper-answered password prompt and one matching authenticated commits read. Record prompt evidence, branch and HEAD only on agreement, then remove checkout and stage. Missing password prompt stops even on exit 0, without a read, success claim or anonymous fallback. Lost response, SHA mismatch or any failure or uncertainty exits nonzero with cleanup, never a second clone. Preserve both attempts and the running grant store.

</details>

## Historical assignments — v1.9, not executable

<details>
<summary>M-23–M-25 original scope; prior live permissions expired.</summary>

### M-23 — Run as the original author or stop before dispatch

**Depends on:** None beyond the existing stored-grant baseline.

**Owns:** `src/identity/index.js`, `src/store/access.js`, `src/store/index.js`, `src/sessions/index.js`, `src/model/index.js`, `test/model.test.js`, `test/database.js`, `test/device.js`, `test/policy.test.js`.

**Work:**

1. First prove the unverified product call path in device correlation: submit admitted authors' runs with generated grants through `githubProduct` and real Sessions, observing construction and dispatch via a test-only factory. Reproduce the empty client map failure. Reuse that boundary for the Ubuntu caller without exposing a token or adding a browser control.
2. [§2.3](../../design-docs/design.md#23-component-interactions), INV-1/3/4/7: reuse serialized private grant lookup and account/admission checks in Identity, not repository permission or local age. Keep `generation` and lease fences on non-secret versions. Sessions passes the original author's current grant transiently to Model only; missing or revoked stops before Model. Replace fixture-only post-call checks on this path. Recheck before send, fence replacements and late results, persist revoke before retiring the affected client.
3. [§3 client](../../design-docs/design.md#author-bound-copilot-client), INV-2/3/8: Model alone constructs separate `CopilotClient` instances with client `gitHubToken` and `useLoggedInUser: false`; omit session `gitHubToken`, `gitHubTokenProvider` and custom `env`. Keep tools denied here. Apply complete `contentPolicy` checks at actual request and reply boundaries, including injected clients. Preserve cancellation, size limits and cleanup. Distinguish 401 from generic failures without surfacing SDK diagnostics.

**Done when:** §6 authorization, offline Bob, missing grant, recovery and redaction (INV-1–4/7/8). Run `npm ci`, `npm test`, `node test/browser.js device` at the Windows root above. Interleave Alice/Bob and restart: distinct clients, matching option values and sends even after handoff; missing, unadmitted or revoked makes zero SDK calls. Rotation and Stop prevent stale delivery; failed revoke persistence does not retire. Inject SDK 401 and retain GitHub 401 checks: no retry, device flow or impact on other author or browser controls. Unavailable auth fails closed. Generated canaries and malformed input cannot leak via prompts, results, persistence or errors. Existing import and text-only regressions pass.

### M-24 — Authorize and confine the session tool

**Depends on:** M-23 (author-bound session and cancellation fences).

**Owns:** `src/model/index.js` (SDK registration), `src/sessions/index.js` and planned `src/sessions/workspace-file.js` (Agent tools), `test/model.test.js`, `test/database.js`.

**Work:**

1. First prove the unverified handler and permission round trip with the factory capturing real session options and invoking the registered tool against a fresh directory, including an escaping link on Ubuntu. This does not establish live SDK behavior.
2. [§3 file tool](../../design-docs/design.md#confined-file-tool), INV-3/6/8: Model registers `defineTool('write_workspace_file')` on `tools` for author-bound sessions only. `availableTools` contains only that name; `excludedTools` retains `builtin:*` and `mcp:*`. Align pre-tool hook, inventory validation, execution events and system message with this sole exception. Approve only that custom tool with `{ kind: "approve-once" }`, otherwise `{ kind: "denied-interactively-by-user" }`; omit `approvedInteractively` and `skipPermission`.
3. Give Agent tools only the confined operation, never credentials. Separate each new empty `c2-v19-` `workingDirectory` from SDK state. Check full arguments and content before writes; withhold unsafe data. Fence stale callbacks and prevent escapes at write time. Provide sanitized invocation and file verification before cleanup, independent of assistant claims.

**Done when:** §6 file operation and withholding, offline portion (INV-3/4/6/8). Windows root `npm ci`, `npm test`, `node test/browser.js device`. Observe exact allowed bytes only in that session. Absolute paths, `..`, escaping parent or destination links, protected content and cancelled calls cannot modify outside or unauthorized files. Unknown permissions, lookalike names, unexpected inventory or tool execution fail closed. Verify cleanup after failure, isolated concurrent directories and unchanged no-tool smoke behavior.

### M-25 — Demonstrate one Alice write

**Depends on:** M-24 (verified confined handler on M-23's author path).

**Owns:** planned `test/probe-tool.js`, `test/database.js`, `src/sessions/index.js` (shared invocation and safe observations), `src/store/index.js` (attempt fencing).

**Work:**

1. First prove the unverified caller on disposable PostgreSQL with M-23's factory. Use the same Sessions operation as production, not a second SDK client. Reuse the exclusive startup/cleanup pattern of `test/probe-repair.js`, never its actions. Prove overlapping starts, loss after send and restart cannot spend a second prompt; reuse durable request/claim patterns. Fail on missing or wrong bytes even with a success reply. Refuse unrelated queued work, unavailable storage and missing Alice binding before dispatch.
2. [§6](../../design-docs/design.md#6-user-scenarios), INV-3/4/7/8: current grant availability, client-only authentication and real tool invocation are unverified. Check local binding first; establish authentication and tool use together only in the one permitted send. No preliminary prompt or fallback. Correlate actual dispatch, authorized handler and exact file readback before teardown.

**Done when:** §6 Alice live proof and 401 stop (INV-3/4/6–8). Windows root `npm ci`, `npm test`, `node test/browser.js device` pass including caller failure cases. Then the contestant stages only `src`, `test` and package manifests by trusted SSH to a fresh `~/arena/c2/c2-UUID/` on `homeserver-dev` (Ubuntu 26, Node 24). From that root run `npm ci --no-audit --no-fund`, then planned `node test/probe-tool.js --alice-once` once. Require exclusive access without displacement or reset to `127.0.0.1:4202`. Only `dunalduck0` / `51274745`, one prompt, one new workspace, one `c2-v19-tool.txt` containing `archon-lite c2 v1.9 tool` followed by one LF. Record only author, counts, permission and byte-match outcome or safe stop reason. Missing evidence, failed authentication, uncertainty or mismatch exits nonzero; never retry. Close owned sessions and store connections and remove workspace and stage even on failure; preserve the grant store and attempt evidence.

</details>

## Historical assignments — not executable

<details>
<summary>Original M-16–M-22 scopes, superseded by the active policy. See the v1.8 snapshot for historical context.</summary>

### M-21 — Repair the same PR without replay

**Depends on:** M-20 (current-head GitHub observations and recovery fixtures).

**Owns:** `src/sessions/` (repair decisions and isolated verification), `src/store/index.js` and `src/store/delivery.js` (serialized access and Sessions persistence), `src/identity/` (author-bound reads and commit), `test/device.js`, `test/policy.test.js`, `test/database.js` and this log.

**Work:**

1. First prove the unverified recovery and retest path in device mode. Seed an accepted synthetic Alice PR, drop a repair reply after the double changes the branch, restart against the same disposable data and detect any duplicate mutation. Also drop before application. Demonstrate that `runCheck` can reject failing and accept corrected test bytes under its fixed entry points; adapt the isolated fixture, not host execution. Fail closed on unavailable storage or container.
2. Sessions → Identity → GitHub (INV-3/5/7/8): reuse `loadProbeGrant`, the verified-author resolver, redirect refusal and paginated check/review reads, not the legacy hard-coded merge gates. Revalidate admission, original numeric author, repository, open PR, branch and current SHA. Return only safe observations to Sessions. Reject merged probes, stale or incomplete evidence and scope expansion. A new head needs its own required `test`.
3. Sessions → PostgreSQL (INV-1/4/5): reuse delivery decision and intent patterns, not simulator state. Persist the shared per-repository/PR count and distinguish a new actionable finding from polling or an unresolved pass. Fence overlapping callers, Stop and stale callbacks. A required failure or in-scope reviewer code request can start one pass for related fixes. Release capacity while waiting. Preserve progress across push, restart and author Resume; report the remaining failure and next action on exhaustion.
4. For a permitted pass, rebuild and retest in isolation (INV-6), then have Identity commit only the verified fix on the same branch after checking freshness. Record intent before dispatch and reconcile a lost reply by reading the branch and matching the expected change before any further commit. Keep ambiguity blocked. No live invocation here.

**Done when:** §6 failed CI, review, recovery and author denial (INV-1–8). From an isolated Windows Node 24 worktree root run `npm ci`, `node --test test/policy.test.js`, `npm test`, then `node test/browser.js device`. These are also M-22's regression commands.

- Offline, alternate CI and review fixes through three pushes; related findings count once. Running checks, repeated polls, review waits and out-of-scope comments spend nothing. Third success awaiting approval waits; a fourth fix blocks without a push. Another PR has its own budget. Old success cannot clear a new head. No change of task, account or branch rules.
- Device launcher stages via trusted SSH on `homeserver-dev` (Ubuntu 26, Node 24), runs `npm test --if-present` and requires exclusive, ready disposable PostgreSQL on free loopback 4203–4299. Correlate persisted attempts and double traffic across races, Stop/Resume, restart and both drops: no reset, late action or duplicate. Failed retest or head drift prevents commit. Alice → Bob, missing admission or missing/revoked grant make zero HTTP calls. Only 401 signals sign-in; 403/404 and redirects stop without it. Browser access survives. Fail nonzero on replay, leak or misbinding. Clean owned listeners, profiles, containers, volume and unique stage even on failure.

### M-22 — Create once and demonstrate one Alice repair

**Depends on:** M-21 (durable repair, current-head validation and isolated retest).

**Owns:** `src/identity/`, `src/sessions/`, `src/store/index.js`, `src/store/access.js`, `src/store/delivery.js`, `test/device.js`, `test/policy.test.js`, `test/database.js`, planned `test/probe-repair.js` (Ubuntu caller), this log and only the authorized arena test file below.

**Work:**

1. First prove the unverified caller and failure attribution against the double and disposable database. Exercise the same entry point through creation, check observation, M-21 and readback. Contrast the intended test failure with an unrelated failure and insufficient diagnostic evidence on that SHA. Require positive attribution before spending the live repair; withhold raw diagnostics. Live grant, branch availability, CI discovery and diagnostic visibility remain unverified: establish each at its first read below, never infer them from v1.7.
2. Sessions → Identity (INV-3/4/7/8): reuse `probe-merge.js` startup/cleanup and the probe ref, contents, all-state pull listing and durable claim patterns, not the old write commands. Bind the accepted number and head to Alice. Protect branch, first commit and PR creation against concurrent calls and restart. Existing branch or PR at setup, incomplete reads or lost create response stop; no alternate or replay. Separate read-only observation from mutation. Enforce one live repair across invocations regardless of the general budget.

**Done when:** §6 new Alice PR, lost responses, denial and 401 (INV-2–8). Repeat `npm ci`, `node --test test/policy.test.js`, `npm test`, `node test/browser.js device` at M-21's Windows root with the same Ubuntu isolation and cleanup. Verify exact wire payloads, non-`main` default, all stop paths including closed PR, dropped creates and competing starts, unrelated failure with zero attempts, and no second live-mode fix even after restart. No merge or Bob traffic.

Only after green, contestant stages `src`, `test` and package manifests via trusted SSH to fresh `~/arena/c2/c2-UUID/` on `homeserver-dev` (Ubuntu 26, Node 24). Run `npm ci --no-audit --no-fund` there. **Planned commands** from that root require exclusive `openStore` access without reset or displacement:

1. `node test/probe-repair.js open` once. Verify Alice's stored binding and absence of both ref and PR. From the advertised default tip in `dunalduck0/archon-lite-arena` create `c2/v18-repair`, add only harmless secret-free failing `c2/v18-repair.test.js`, message `c2 v1.8 repair`. Open one PR to default, title `c2 v1.8 repair`, body `archon-lite c2 v1.8 repair`.
2. `node test/probe-repair.js status` observes that head's required `test`. Only after confirmed probe failure, `node test/probe-repair.js fix` once rechecks eligibility and fixes only that test with message `c2 v1.8 repair fix`. On lost repair response use status only for branch reconciliation.
3. `node test/probe-repair.js status` observes a fresh `test` on the confirmed repair SHA. Repeat only reads while pending. Record repository, number, SHAs, check IDs, conclusions and safe reason only. Distinguish waiting from blocked/unknown (nonzero); claim passing repair only on fresh success. Stop even on failure: no second repair or merge. Close owned connections on every exit and remove staging even on failure, preserving durable evidence.

### Historical scope

M-16 through M-20 below are [v1.7 history](../../versions/plan-v1.7.md#milestones), **not instructions to rerun**. Their progress entries remain authoritative for evidence and review limits.

### M-16 — GitHub device-flow sign-in (complete)

Historical scope against [v1.4](../../versions/design-v1.4.md); see [archived milestone](../../versions/plan-v1.4.md#milestones). Current §3 supersedes historical expiry and browser replacement notes: neither local age nor worker replacement requires another code; product sessions survive replacement.

**Depends on:** None. One end-to-end result: the issuing browser, admitted identity and committed grant must agree.

**Owns:** `src/identity/index.js` (protocol, admission and grants), `src/store/access.js` and `src/store/index.js` (private persistence and fences), `src/sessions/index.js` (author checks and client retirement), `src/web/` (startup, routes and page), `README.md` (product versus test startup), `test/policy.test.js` (offline), planned `test/device.js` (shared protocol double), `test/browser.js`, `test/remote.js`, `test/database.js` and `test/fixture.js` (protected proof).

**Work:**

1. First prove the unverified test path: extend the existing Edge → remote → database → fixture harness with a planned `device` mode. Run the same Identity exchange offline and on Ubuntu against the double, including a refused endpoint with no external retry. Confirm the harness fails on missing issuance or a generated leak in memory, reports only a safe stage and cleans up. Never send provider payloads through SSH or assertion diffs.
2. Web → Identity → GitHub (INV-1/7/8): wire a product startup independent of `fixtureIdentity` and `singleUserSmoke`. Use [§3 device flow](../../versions/design-v1.4.md#github-device-flow) endpoints, public `Ov23lir7EqEd0valI9UY`, `read:user repo`, no secret or refresh. Identity alone exchanges device and access tokens. Web polls Lite and retains theme and member controls. Apply the user-approved code visibility proposal: only the initiating page gets the user code; discard pending state on expiry or completion and prevent replay.
3. Identity → PostgreSQL (INV-3/4/7/8): adapt `bootstrap`, `browserAccess` and locked membership transactions without pre-seeding numeric IDs. Bind `dunalduck0` (owner) and `dunalduck2` to IDs only from authenticated GitHub user responses, independent of arrival order. Gate expansion by owner approval and the ten-ID limit. Commit admission, one grant per user (approved replacement proposal) and opaque browser session consistently. Recheck membership for protected requests and live updates. Keep sign-out and worker browser expiry separate from explicit grant revoke; commit denial before retiring clients.
4. Sessions → Identity (INV-3/8): reuse author and stale-client fences for separate sign-in, Copilot and repository-write decisions on the same grant. Bind future operations to the verified author and [§3 scratch mapping](../../versions/design-v1.4.md#github-device-flow), never the holder. No shared credentials, host login, `useLoggedInUser: true` or `COPILOT_GH_ACCOUNT_*`. No new Memory or Agent tools behavior.

**Done when:** From an isolated Windows worktree root select Node 24 (not default 26), run `npm ci` and `npm test`, then planned `node test/browser.js device --force-failure` and `node test/browser.js device`. Each launcher uses trusted SSH to run `npm ci --no-audit --no-fund` and `npm test --if-present` in a fresh `~/arena/c2/c2-UUID/` stage on `homeserver-dev` (Ubuntu 26, Node 24) before protected proof.

- Offline (§6 polling and expiry, INV-2/3/8): both suites pass including earlier regressions. JSON and form exchanges reach authenticated identity; `authorization_pending` continues, `slow_down` increases delay, `expired_token`, `access_denied` and HTTP failures stop safely. Missing or rejected grants deny only the affected operation without fallback or refresh. A local eight-hour cap does not by itself deny a stored grant or spend another code; GitHub HTTP 401 is the fresh-sign-in signal. Alice cannot write Bob's repository.
- Deployment (§6 protected access, INV-4/7/8): refuse occupied resources; require exclusive Lite ownership and ready rootless PostgreSQL on `127.0.0.1:4202`. Use `c2-` names, ports 4200–4299, no tunnels. Forced failure exits nonzero; clean rerun succeeds. Even on interruption remove owned processes, listeners, profiles, keys, stage, container and volume.
- Edge (§6 anonymous denial and code, INV-1/7/8): pinned `https://192.168.1.55:4201` rejects missing key (403); exact-origin per-run `X-C2-Key` admits the page but not anonymous session reads or updates. One **Sign in with GitHub** button shows `https://github.com/login/device` and the double's code only in the initiating tab. No browser polling of GitHub, reusable expired/completed flow or provider token in browser, logs or evidence.
- Same deployment (§6 admission, sign-out, restart and revoke, INV-1/3/4/7/8): correlate with private PostgreSQL without exporting grants. Outsider sees denial only, no session or grant; non-owner approval fails and a last-place race stops at ten. Admitted completion returns only an opaque session credential; repeat replaces just that author's grant. Sign-out ends only that session. Separate worker and database restarts preserve grants, not replaced-worker sessions. Revocation survives restart; failed persistence cannot trigger retirement, and retired clients cannot act.

### M-17 — Verify the single attempt (complete)

**Depends on:** M-16 (verified author and durable grant). Keep the binding, stop behavior and evidence together: a correct request body alone cannot establish who made the write.

**Owns:** `src/identity/index.js` (grant resolution and client), `src/store/access.js` and `src/store/index.js` (private access wiring), `test/device.js` (loopback protocol), `test/policy.test.js` (offline behavior), `test/database.js` (device correlation), planned `test/probe-evidence.js` (public reads only) and this progress log.

**Work:**

1. First verify the unconfirmed evidence path. Match the reported Ubuntu run below to the original sanitized record of `authorProbe` with stored grants, including the zero-call denial. Check both public refs and commits with the planned read-only command below. Never rerun the write-capable function live, even if a ref disappears. Missing attribution or unavailable data leaves live proof outstanding; record the gap and continue offline. A mismatch blocks completion, never authorizes repair.
2. Identity → PostgreSQL and Identity → GitHub (INV-3/7/8): reuse M-16 admission and `github_grants` by verified author, not a caller-supplied login/token or turn holder. Connect that lookup to `grantFailure` and `authorProbe` inside Identity. Existing Store `authorGrant` selects metadata only; do not expose tokens through it. Keep the [§3 probe](../../versions/design-v1.5.md#author-bound-scratch-probe) separate from runs, tools and browser controls. Preserve product `https://api.github.com` without startup overrides or redirection to another origin.
3. Replace probe fetch stubs with the existing `deviceDouble` listener and real HTTP, injecting only the base URL in tests. Extend it for dropped replies after observed mutations. Exercise both admitted authors from disposable PostgreSQL before revoke and denial after revoke. Keep generated grant comparisons in memory. Reuse `probeBranch`, `probePath`, `probeBody`, `probeMessage` in product; compare wire data independently to §3. Distinguish actual HTTP denials from lost responses at every stage (INV-4/8).

**Done when:**

- §6 scratch bindings and stop cases (INV-2/3/4/7/8): isolated Windows worktree root, Node 24, `npm ci`, `node --test test/policy.test.js`, `npm test` all pass. Both authors send only their own generated grant to their own repository. Read the advertised default tip, distinguish the absent probe ref (404) from other failures, create `refs/heads/c2/v15-probe` at that tip and PUT only `c2/v15-probe.txt` with `archon-lite c2 v1.5 probe\n` (one LF), message `c2 v1.5 probe`, no author or committer override. Existing branch stops before mutation; lost create or commit stops immediately. Matching readback never rewrites; differing content blocks. No retry, force update or alternate branch. Only 401 signals sign-in; 403 and other 404s stop without it. No provider secrets in results, errors or diagnostics.
- §6 admitted access and denial (INV-1/3/7/8): same root, `node test/browser.js device` reuses M-16's protected launcher, readiness, offline Ubuntu suite and cleanup, not a new UI scenario. Use a fresh isolated stage and disposable database only; refuse occupied ports, never displace the live store. Both stored bindings work past the local cap. Alice targeting Bob, missing or revoked grants and unadmitted authors produce zero HTTP calls. A failed operation leaves browser access intact. Fail nonzero on wrong binding or leaks; close owned listeners on all exits, including dropped replies, and retain only safe stage/results.
- §6 live scratch evidence (INV-3/4/7/8): planned `node test/probe-evidence.js` from a fresh `homeserver-dev` Node 24 stage under `~/arena/c2/c2-UUID/`, staged via trusted SSH from the isolated worktree, remove stage even on failure. Use unauthenticated GET only at `https://api.github.com` for the two fixed repositories. Compare branch heads, commit attribution, message, sole changed path and exact decoded bytes with §3 and the reported commits. Exit nonzero with safe reason on unavailable or conflicting evidence; exercise a mismatching response offline via the same loopback double. Record results alongside the original stored-grant, default-tip, denial and repeat-stop observations, distinguishing reported from independently checked facts. No live pass without all three original calls accounted for.

### M-18 — Open once and reconcile without replay

**Depends on:** M-17 (stored-author resolver and verified heads). Keep the write, no-replay protection and proof together: a separately shippable create without recovery could spend the sole attempt.

**Owns:** `src/identity/index.js` (author-bound client and result), `src/store/access.js` and `src/store/index.js` (private admission, grant and attempt state), `test/device.js` (GitHub protocol), `test/policy.test.js` (offline checks), `test/database.js` (durable correlation), planned `test/probe-pr.js` (Ubuntu caller, not another client), and this progress log.

**Work:**

1. First prove the unverified recovery path on disposable PostgreSQL: reproduce a dropped create after the double observes it, restart the caller with the same data and an empty list, and show the check catches a second POST. Prove the planned caller can reach the same Identity operation with synthetic admitted accounts and fail safely on unavailable storage. Live connectivity, current heads, PR visibility and grant permissions remain unverified; establish the read-only prerequisites in the live step before any POST. Only GitHub acceptance proves creation.
2. Identity → PostgreSQL (INV-3/7/8): reuse `probeAuthor`'s resolver boundary, `loadGithubGrant`, `grantFailure` and the verified-author checks, **not** `authorProbe`'s branch/file operation. Verify current admission and the original numeric author's binding, not just row existence. Keep `authorGrant` metadata-only. No caller-supplied grant/login, browser, Sessions, Memory or Agent tools token access. No new session entry point required.
3. Identity → GitHub (INV-3/4/8): use `scratchRepositories`, `probeBranch`, the [§3 repository/SHA pairs and exact payload](../../versions/design-v1.6.md#author-bound-probe-pull-request) and existing manual redirect protection. Fix product origin to `https://api.github.com`; no startup override. Read repository default, verify `c2/v15-probe` and list matching pulls across all states and pages before creation. Incomplete reads cannot authorize a write. Only a first eligible attempt may POST to `/repos/{owner}/{repo}/pulls` with that head, default base, title `c2 v1.6 probe` and body `archon-lite c2 v1.6 probe`. Check returned identity, head, base and number before reporting acceptance.
4. Protect the single attempt across overlapping calls, process loss and later invocations using durable per-author/repository/head evidence before dispatch (INV-4/8). Keep confirmed numbers and unresolved attempts distinguishable. A lost or unreadable create stops immediately; later reconciliation is list-only, never a second create even if nothing appears. Report only sanitized status, binding, number if known and safe reason. No provider payloads or headers in diagnostics.

**Done when:**

- §6 both opens, denial, 401 and lost create (INV-2/3/4/7/8): isolated Windows Node 24 worktree root, `npm ci`, `node --test test/policy.test.js`, `npm test` pass. Observe both distinct grants and exact requests against independent wire expectations, including a non-`main` default. Alice → Bob, missing/revoked grants and wrong author make zero HTTP calls. Only 401 signals fresh sign-in and stops; 403, 404, redirects and failed reads stop without sign-in. Existing same head (even closed) stops; different head or extra matching PR blocks. Drop after receipt stops without follow-up; later one match records its number, none stays outstanding. No other writes or leaked generated values.
- §6 stored access and recovery (INV-1/3/4/7/8): same root, `node test/browser.js device` reuses existing SSH staging, Ubuntu Node 24 `npm test --if-present` and device regression without new UI steps. Require ready isolated `c2-` PostgreSQL on free 4203–4299 while 4202 is occupied. Correlate both stored authors past local age, cross-repository denial, absent admission and revoke with request counts; failed authorization leaves browser controls intact. Concurrent first requests and restart after lost response permit at most one POST per binding even with delayed visibility. Fail nonzero on replay, leak or wrong binding. Close listeners and remove only owned fixtures, stage and containers even on failure.
- §6 live numbers (INV-3/4/7/8): only after both checks pass, stage `src`, `test` and manifests via trusted SSH into fresh `~/arena/c2/c2-UUID/` on `homeserver-dev` (Ubuntu 26, Node 24). Run `npm ci --no-audit --no-fund`, then planned `node test/probe-pr.js --open-once` once. Require the existing local grant store, safe exclusive access without reset or worker displacement, both admitted bindings and Alice → Bob denial at zero calls. Verify both repositories read-only before opening. Use only Identity with the stored Ubuntu grants. Record each accepted number against its repository and unchanged §3 SHA; distinguish pre-existing observations from fresh success. On uncertainty stop; only planned `node test/probe-pr.js --list-only` may follow, from the same environment. Missing evidence stays outstanding, conflict blocks, neither authorizes repair or replay. Exit nonzero on incomplete or conflicting proof with safe stage only. Close owned connections and remove staging on every exit, preserving the store and attempt evidence.

### M-19 — Bob: pinned merge and reconciliation

**Depends on:** M-18 (accepted numbers and verified-author resolver).

**Owns:** `src/identity/index.js` (GitHub policy and requests), `src/store/index.js` (private resolver wiring), `test/device.js` (protocol), `test/policy.test.js` (offline), `test/database.js` (stored bindings), planned `test/probe-merge.js` (operator caller) and this log.

**Work:**

1. First prove the unverified lost-response path: have `deviceDouble` apply a merge then drop the reply. Restart the planned caller on disposable PostgreSQL and detect any second merge request. Also exercise a drop before application. Reuse `test/probe-pr.js`'s store startup and cleanup pattern, not its two-author preview or open path.
2. Identity → PostgreSQL (INV-3/7/8): reuse `listProbeAuthors`, `loadProbeGrant`, `readProbeAttempt` and the `pullVerifiedAuthor` binding checks under serialized exclusive ownership. Match the accepted original head and number without changing creation evidence. No caller credentials or grant export. Keep Sessions, Web, Memory and Agent tools outside this operation.
3. Identity → GitHub (INV-4/5): read and validate `dunalduck2/archon-lite-arena-bob` #2, same repository, `c2/v15-probe`, default base and `probeHeads` value `18e519341cb1112a6d04952fffea2eff8637cf3d`. Use the existing redirect refusal. For the eligible open PR send `PUT /repos/{owner}/{repo}/pulls/{number}/merge` with `sha`, no CI or review prerequisite. Provide read-only status and explicit merge modes. Rejection stops. After loss, read before any retry, including across restarts; already merged means no write, ambiguous stays outstanding, only confirmed open/unmerged and freshly eligible permits a deliberate retry. Share this behavior with M-20.

**Done when:**

- §6 Bob merge, lost response and denial (INV-2/3/4/5/7/8): isolated Windows Node 24 worktree root, `npm ci`, `node --test test/policy.test.js`, `npm test` pass. Observe exact grant binding and SHA on the wire, no review/check traffic, no write on drift, closed PR or incomplete read, no replay after acceptance or rejection. Only 401 signals sign-in; 403/404 and redirects stop without it. Generated secrets never appear in output or errors.
- §6 stored access and recovery (INV-1/3/4/7/8): same root `node test/browser.js device` passes M-18's SSH deployment, Ubuntu Node 24 `npm test --if-present` and owned cleanup. Use ready disposable loopback PostgreSQL on free 4203–4299; seed independent matching acceptance evidence (the existing recovery fixture uses #8 for Bob). Exercise the real caller, including restart and overlapping requests. Alice targeting Bob, missing admission, mismatched binding and revoked grant make zero calls. Storage unavailable stops safely; failed authorization leaves browser controls intact. Fail nonzero on replay, leak or wrong binding. No live write.

### M-20 — Alice: update, test and operator approval

**Depends on:** M-19 (shared pinned merge, recovery, caller and protocol fixtures).

**Owns:** `src/identity/index.js`, `src/store/index.js`, `test/device.js`, `test/policy.test.js`, `test/database.js`, `test/probe-merge.js` and this log, after M-19. Private persistence if needed: `src/store/access.js`.

**Work:**

1. First prove the unverified handoff on loopback: change Alice's head between update, successful check, operator review and merge. Show the caller can resume observation across invocations without accepting unrelated approvals or stale evidence. Live access, update permissions and workflow attribution remain unverified: establish each by the corresponding live read below before relying on it; never infer approval from dispatch.
2. Identity → GitHub (INV-3/4/5/8): bind `dunalduck0/archon-lite-arena` #8 to M-18's original `fd15aeb796cd86d3d15f318c400e66f5e8c3f569`. From that behind head merge `main` into `c2/v15-probe` with expected head protection. Read back the actual new SHA, verify original history, unchanged probe and current base; distinguish this update from unrelated movement. An uncertain update requires observation, not blind repeat. Keep original `probeHeads` intact.
3. Enforce [Alice's ruleset and operator sequence](../../versions/design-v1.7.md#3-functional-design). Report review eligibility only for the current updated head's successful `test`. Before M-19's conditional merge recheck freshness, required check and effective approval by that workflow on that SHA. Correlate the operator run and resulting review, not just approval count or comment text. Respect GitHub's extra approval rule; no bypass. On missing or conflicting evidence withhold the write.

**Done when:**

- §6 Alice merge and authorization (INV-2/3/4/5/7/8): repeat M-19's Windows and Ubuntu gates from the isolated Windows Node 24 root: `npm ci`, `node --test test/policy.test.js`, `npm test`, `node test/browser.js device`. Both authors use their own stored grants. Observe update before review eligibility, no product review call and only the new SHA sent for merge. Old success, behind, stale or unrelated approval, rename comment and changed head cannot authorize merge. Running or dismissed stays pending without sign-in; failed `test` blocks without repair. Rejection stops and loss follows M-19. All owned listeners, disposable data and stages cleaned even on failure.
- §6 one live exercise for both authors (INV-3/4/5/7/8): after passing both milestones' offline and integration checks, contestant stages `src`, `test` and manifests over trusted SSH into fresh `~/arena/c2/c2-UUID/` on `homeserver-dev` (Ubuntu 26, Node 24), runs `npm ci --no-audit --no-fund` there, then the **planned** commands below from that root. Require exclusive `openStore` access on 4202 without displacement or reset. Each status checks current admission and PR identity before action.
  1. `node test/probe-merge.js bob status`, then if eligible `node test/probe-merge.js bob merge`. No operator action for Bob.
  2. `node test/probe-merge.js alice status`, then for the recorded behind head `node test/probe-merge.js alice update`. Repeat status reads only while awaiting the updated head and its check. Confirm exact successful head and operator workflow access before dispatch.
  3. Only then the authorized operator, from the Windows worktree with operator `gh` access, not Alice's grant: `gh workflow run review -R dunalduck0/archon-lite-arena -f pr=8 -f event=APPROVE -f body="c2 v1.7 probe review"`. Back on Ubuntu use `node test/probe-merge.js alice status` to confirm that approval and all gates, then `node test/probe-merge.js alice merge` with the validated head pinned through dispatch.
  4. Confirm outcomes with the respective status reads; distinguish fresh acceptance from prior merge. On loss use only status until reconciled under M-19. On absent-user 401 record for morning and stop that author. Report pending separately from failure; blocked or uncertain actions exit nonzero with safe reason. Record only repository, number, SHAs, check/review identifiers and sanitized outcomes. Never claim completion without both confirmed merges. Close owned connections and remove only owned staging on every exit, including waits and failures.

</details>

## Progress log

- [Prior log through M-15](../../versions/plan-v1.3.md#progress-log): retained home, recovery and redaction evidence, not GitHub authorization. Delivery and isolation (INV-5/6) retain [prior regression evidence](../../versions/plan-v0.8.md#progress-log).
- 2026-12-20 — PLAN UPDATED IN PLACE. M-16 designed, not enforced. Verified by source: fixture-only account lookup, locked admission, worker browser purge, explicit offline suite, SSH staging and Edge key scoping. Device-mode integration unverified; prove first above. Real provider behavior remains unverified outside this handoff.
- 2026-12-20 M-16 STARTED — arena/c2-astra — baseline 5523d051ce4f53b19c219e8d64f60f324c94b213 plus uncommitted design/plan/decision edits. Arena limit: do not invoke GitHub Actions `npm run gate`.
- 2026-12-20 M-16 verification — Node 24.24.0 `npm test` offline suite 29 pass. Red first: `githubSignIn` missing. Green: JSON and form device exchange, pending, slow_down, expired_token, access_denied, refused endpoint with no external retry, unadmitted denial, eight-hour cap, Alice cannot write Bob's repository. Ubuntu `node test/browser.js device --force-failure` exited 1 after `refused endpoint: pass` and owned cleanup. `node test/browser.js device` passed the sign-in page, missing-key 403, anonymous `/runs` 401, device-code screen, no browser call to GitHub token or user endpoints, leak check `absent`, and owned cleanup. Not run: deployment correlation of admission race, grant replacement, sign-out, worker/database restart and explicit revoke. Not DONE.
- DECISION: a provider token with no expires_in, or a longer expires_in, expires eight hours after issue because the design forbids refresh and requires that expiry to need a new sign-in.
- DECISION: `npm start` uses device flow unless `C2_OAUTH=standin`, which remains the fixture path, so product startup does not depend on stand-in accounts and earlier tests keep fixture identity.
- BLOCKER: simplification review blocked — arena contestant retains review
- 2026-12-20 M-16 DONE under the device-flow boundary. Node 24.24.0 `npm test` 29/29. Ubuntu `node test/browser.js device --force-failure` exited 1 after correlation pass and owned cleanup. `node test/browser.js device` passed correlation (`Admission, replacement, sign-out, restart and revoke: pass`), missing-key 403, anonymous 401, device-code screen, no browser call to GitHub token or user endpoints, leak check `absent`, and owned cleanup. No real device code issued. Live Alice and Bob grants remain outstanding.
- 2026-12-20 — PLAN UPDATED IN PLACE. M-17 designed, not enforced. Verified by inspection: Identity exports the probe and constants; policy tests inject fetch, not loopback; no production caller resolves the row for it. M-16's device correlation already admits both users and revokes Bob. `npm test` includes policy and imports; Ubuntu CI uses Node 24 and `npm test --if-present`. Prior home, continuity and redaction evidence: [M-13](../../versions/plan-v1.1.md#progress-log), [M-14](../../versions/plan-v1.2.md#progress-log), [M-15](../../versions/plan-v1.3.md#progress-log).
- 2026-12-20 — Proxy report, unverified here: policy 14/14. Ubuntu stored-grant run: Alice → Bob `Repository denied`, zero calls; `dunalduck0/archon-lite-arena` `fd15aeb796cd86d3d15f318c400e66f5e8c3f569` and `dunalduck2/archon-lite-arena-bob` `18e519341cb1112a6d04952fffea2eff8637cf3d`, six calls each. Repeat `branch-exists` at three calls each. Public contents reported 26 bytes, blob `e54175c4c18fe8d7ebb9375eb1bd5669d27c338a` on both. Reconcile only; no replay.
- 2026-12-20 M-17 STARTED — arena/c2-astra — baseline 52e228c4bad6582609c82b75b0a662ec0e4806a6 plus uncommitted approved design and the existing probe export. Live grant store `c2-grants-db` is listening on 127.0.0.1:4202; this proof must not bind or stop it.
- DECISION: Store does not import Identity. `probeAuthor` passes the grant row only into an Identity resolver argument; `authorGrant` still selects metadata and does not return the token. Product probe calls stay on `https://api.github.com`; tests inject a base URL only.
- DECISION: when 4202 is held by `c2-grants-db`, the disposable device proof binds a free loopback port in 4203–4299 and sets `PGPORT` for that process. Unset `PGPORT` still opens 4202. The proof does not stop or remove `c2-grants-db`.
- 2026-12-20 M-17 verification — Red first: probe-ref HTTP 403 was `response-lost`. Node 24.24.0 `npm ci`, `node --test test/policy.test.js` 16/16, and `npm test` 33/33. Ubuntu Node 24.24.0 `node test/probe-evidence.js --offline` passed; unauthenticated `node test/probe-evidence.js` passed on Windows and from a fresh `~/arena/c2/c2-UUID/` stage that was removed. `node test/browser.js device` passed correlation, the device-code screen, leak check, and owned cleanup while `c2-grants-db` stayed up on 4202. No device code issued. `authorProbe` was not called against api.github.com.
- Reported stored-grant run, not re-executed: Alice targeting `dunalduck2/archon-lite-arena-bob` was `Repository denied` with 0 calls; Alice write `dunalduck0/archon-lite-arena` sha `fd15aeb796cd86d3d15f318c400e66f5e8c3f569` in 6 calls; Bob write `dunalduck2/archon-lite-arena-bob` sha `18e519341cb1112a6d04952fffea2eff8637cf3d` in 6 calls; repeat stopped `branch-exists` at 3 calls each.
- Independent public read, not a new write: both branch heads equal those SHAs; message `c2 v1.5 probe`; GitHub author and committer are dunalduck0/51274745 and dunalduck2/371530974; sole file `added:c2/v15-probe.txt`; blob `e54175c4c18fe8d7ebb9375eb1bd5669d27c338a`, size 26, decoded `archon-lite c2 v1.5 probe\n`. Git display names were Mei and dunalduck2; the account objects match, so that is not a conflict. Public read alone does not prove grant use.
- 2026-12-20 M-17 DONE — gate: pass — verified: INV-1, INV-2, INV-3, INV-4, INV-7, INV-8 — commands: Node 24.24.0 npm ci, node --test test/policy.test.js, npm test, node test/probe-evidence.js --offline, node test/probe-evidence.js, node test/browser.js device — notes: hosted CI not invoked per approved execution policy; no PR; review retained by the contestant; c2-grants-db untouched; write-capable probe not replayed.
- 2026-12-20 — PLAN UPDATED IN PLACE. M-18 designed, not enforced. Verified by inspection: [v1.5 report](../../versions/report.md) and M-17 establish historical heads, not PRs. `probeAuthor` delegates to a resolver; `loadGithubGrant` reads by ID without checking admission. `deviceDouble` can drop replies; device mode already switches ports and exercises both grants and revoke. `npm test` includes policy and imports; Ubuntu CI uses `npm test --if-present`. Durable no-replay and current live access unverified; prove in M-18. No live open attempted.
- 2026-12-20 M-18 STARTED — arena/c2-astra — baseline fd1c66d934efd20e3a0b323242ae5f184122fcde. Live grant store must stay on 127.0.0.1:4202. No authorProbe against api.github.com.
- DECISION: a pull list stops after 20 pages or a full page without a next link; that incomplete read cannot authorize a create. The create body is title, body, head, then base. An unresolved `github_probe_attempts` row is committed before POST and is distinct from an accepted number.
- 2026-12-20 M-18 verification — Red first: `authorPull` was not a function. Node 24.24.0 `npm ci`, `node --test test/policy.test.js` 17/17, and `npm test` 34/34. Ubuntu `node test/browser.js device` passed refused endpoint, probe-pull recovery, admission correlation, device-code screen, leak check, and owned cleanup. `c2-grants-db` stayed up on 127.0.0.1:4202. No device code issued. `authorProbe` was not called against api.github.com.
- Live `node test/probe-pr.js --open-once` from a fresh `~/arena/c2/c2-UUID/` stage, removed after exit 0. Read-only preview was absent for both heads. Fresh acceptance: `dunalduck0/archon-lite-arena` `fd15aeb796cd86d3d15f318c400e66f5e8c3f569` number 8; `dunalduck2/archon-lite-arena-bob` `18e519341cb1112a6d04952fffea2eff8637cf3d` number 2. No list-only follow-up and no second open.
- BLOCKER: simplification review blocked — author model family is unknown, so no different-family reviewer can be selected. Contestant retains that review, as on M-16. The verified open is the version evidence.
- 2026-12-21 — PLAN UPDATED IN PLACE. M-19/M-20 designed, not enforced. Verified by inspection: M-18 records #8/#2; `probePull` serializes grant and attempt access but `authorPull` expects the original SHA. `deviceDouble` supports dropped replies; policy runs in `npm test` and Ubuntu CI. Separate Bob's reusable recovery proof from Alice's asynchronous review gate; defer both live writes to one contestant exercise. Current permissions, workflow evidence and live merges unverified. No live action taken.
- 2026-12-21 M-19 STARTED — arena/c2-astra — baseline 6f9f91c29652d65cf88f6b645e67b8e275c66e9a plus uncommitted approved design and plan edits. Live grant store must stay on 127.0.0.1:4202. No device code.
- 2026-12-21 M-20 STARTED — arena/c2-astra — same baseline, after M-19 in this assignment. No device code and no operator review until Alice's updated head has a successful test.
- DECISION: Alice's operator approval is an APPROVED review by github-actions[bot] with body `c2 v1.7 probe review` whose submitted_at falls inside a successful workflow_dispatch run of `.github/workflows/review.yml`, on the current head. That workflow uses the repository token, so a human or Copilot comment cannot satisfy it. Unattributed commits require a second distinct APPROVED review on that SHA; otherwise the write is withheld. Merge sends `merge_method` merge and the validated SHA. Update uses PUT update-branch with `expected_head_sha` and does not repeat while the attempt is watching.
- 2026-12-21 M-19/M-20 verification — Red first: `authorMerge` was not a function. Node 24.24.0 `npm test` 35/35. `node test/browser.js device` passed Ubuntu `npm test`, refused endpoint, admission correlation including probe-merge recovery, device-code screen, leak check, and owned cleanup. `c2-grants-db` stayed up on 127.0.0.1:4202. No device code issued.
- Live from fresh `~/arena/c2/c2-cffe5af1-ee4d-4ec1-873f-b6832d08f77f`, removed after exit. Bob status `eligible` `dunalduck2/archon-lite-arena-bob` 2 `18e519341cb1112a6d04952fffea2eff8637cf3d`. Bob merge fresh `merged` that SHA, exit 0. Later status `existing`. No review and no CI gate. Alice status `behind` `dunalduck0/archon-lite-arena` 8 `fd15aeb796cd86d3d15f318c400e66f5e8c3f569`. Alice update returned `pending` on that SHA, exit 2, and was not repeated. Later status head `37e4c5e6105b26f0ed778d3f38ef0ac3560934d9` check `156676737198` conclusion success. Probe blob `e54175c4c18fe8d7ebb9375eb1bd5669d27c338a` size 26 unchanged. Operator `gh workflow run review` run `50772128463` succeeded. Status then correlated review `6437855260` workflow `50772128463` on that head. Alice merge fresh `merged` SHA `37e4c5e6105b26f0ed778d3f38ef0ac3560934d9`, exit 0. Later status `existing`. GitHub: Alice merge commit `e07b62821103cb57b1cecb93ba625d989ef0702e`; Bob merge commit `935bd7698ebafa3913d6f430b3e3c946daaa60bf`. Both pulls closed and merged. No second merge, no rename, no device code.
- BLOCKER: simplification review blocked — author model family is unknown, so no different-family reviewer can be selected. Contestant retains that review, as on M-16 and M-18. The verified merges are the version evidence.
- 2026-12-21 — PLAN UPDATED IN PLACE. M-21/M-22 designed, not enforced. Verified by inspection: Sessions `decision` caps simulated repairs; Store serializes probe access but its probe tables track opens, updates and merges, not shared repair usage. Identity's check reads are tied to v1.7. `deviceDouble` can drop replies; device mode selects an alternate database port. Node 24 CI already runs policy and import checks. Prove recovery before creating a live PR; keep creation and the one live exercise together. No v1.8 live action taken.
- 2026-12-21 M-21 STARTED — arena/c2-astra — baseline 74eecfb8770aef7c899bdb6eef7b91d20c21636a plus uncommitted approved design and plan edits. No device code. No live repair until offline proof.
- 2026-12-21 M-22 STARTED — arena/c2-astra — same baseline, after M-21 in this assignment. Live open stays blocked until offline checks pass. No device code.
- DECISION: the isolated supervisor may create only a safe relative parent for a fixture path such as `c2/v18-repair.test.js`; the fixed entry point remains `test.js`. A pending poll does not downgrade an accepted repair. Fresh required-test success on the stored head is `passed`; success on a different head stays withheld. Product calls stay on `https://api.github.com`; tests inject a base URL only.
- 2026-12-21 M-21/M-22 verification — Red first: `authorRepair` was not a function. Node 24.24.0 Windows `npm ci`, `node --experimental-vm-modules --test test/imports.test.js test/model.test.js test/policy.test.js` 37/37, and `node test/browser.js device` passed Ubuntu `npm test` 37/37, refused endpoint, repair recovery including both drops, restart, one live-mode fix, `runCheck` fail then pass, admission correlation, device-code screen, leak check, and owned cleanup. `c2-grants-db` stayed up. No device code issued. No source-repository PR and no push.
- Live from fresh `~/arena/c2/c2-3a7b88f8-f9f8-42cc-9ff8-da900217cf4e`, removed after the readback. `node test/probe-repair.js open` once: `created` `dunalduck0/archon-lite-arena` number 19 sha `10f78d077f2a801d469f37fb79e0dd88d7735c8f`, exit 0. Status first `pending` check `156699279095`, then `failed` that check on that SHA, exit 0. `node test/probe-repair.js fix` once: `fixed` sha `ea4d9336cae77edeb57c7a5f1dd422ebc8907285` attempts 1, exit 0. Status then `pending` check `156699835871`, then a corrected read `passed` that check conclusion success on the repair SHA, exit 0. No second fix and no merge. No 401.
- BLOCKER: simplification review blocked — author model family is unknown, so no different-family reviewer can be selected. Not marked DONE.
- 2026-12-21 M-26 STARTED — arena/c2-astra — baseline 40b75819e8ac9b0ebe0a353103cc3bdad8056142. No source Git operations. Live clone stays blocked until offline checks pass.
- 2026-12-21 M-27 STARTED — arena/c2-astra — same baseline, after M-26 in this assignment. Sessions must not receive the grant.
- 2026-12-21 M-28 STARTED — arena/c2-astra — same baseline, after M-27 in this assignment. One Alice clone stays blocked until offline checks pass. No device code.
- 2026-12-21 — PLAN UPDATED IN PLACE. M-26–M-28 designed, not enforced. Verified by inspection: v1.10 approvals recorded; `loadProbeGrant` joins admission and account binding; exclusive Sessions suppresses wake; prior client handoff and tool proof are not checkout. Device mode selects a spare port with 4202 occupied; policy runs in Node 24 CI. No checkout caller or live proof yet. Isolate helper verification before grant integration and reserve the one live action for the rehearsed caller. No runtime action taken.
- 2026-12-21 — PLAN UPDATED IN PLACE. M-23–M-25 designed, not enforced. Verified by inspection: `githubProduct` has no clients, `authorGrant` returns a version, `generate` denies tools and collapses SDK errors. `loadProbeGrant`, `lifecycle`, device correlation and content checks provide reuse points. Installed SDK 1.0.34 declarations confirm client options, tool export and permission kinds, not live acceptance. Package scripts and Ubuntu CI cover imports, Model and policy. Keep author isolation and confinement independently reviewable before the one-shot caller. Prior review limits stand. No runtime or live action taken.
- 2026-12-21 M-26 verification — Red first: importing `src/identity/checkout.js` failed `ERR_MODULE_NOT_FOUND`. Node 24.24.0 Windows `npm ci` and `npm test` 41/41. `node test/remote.js offline` Ubuntu `npm test` 41/41. The real helper answered both prompts and did not contain the secret. Anonymous exit 0 stopped `askpass` with zero reads. Redirect, 401/403/404, lost response, SHA mismatch, failed auth, spawn failure, invalid metadata, destination escape and overlapping helpers stopped without another clone, read or push. `release/2026` reached one encoded commits path. No live caller in this proof. Hosted CI not invoked.
- 2026-12-21 M-27 verification — Windows Node 24.24.0 `node test/browser.js device` passed Ubuntu `npm test` 41/41, refused endpoint, author checkout correlation, admission, replacement, sign-out, restart, revoke, device-code screen and owned cleanup. Each author used only that author's generated grant. Alice to Bob, wrong ID or login, unbound, denied, missing and revoked made zero git and zero GitHub calls. 401 was `sign-in`; 403 and 404 were not. Browser access stayed usable. No checkout constructed an SDK client or changed the repair count. `c2-grants-db` stayed up on 127.0.0.1:4202. No device code issued.
- DECISION: after the occupied-checkout refusal, the disposable device database stops fixture runs left `running` by the prior tool proof. That is test cleanup, not product displacement. The product still refuses occupied work before claiming.
- 2026-12-21 M-28 rehearsal — same `node test/browser.js device` run. Occupied work refused with no claim. Process-loss author `9` stayed `unresolved` across a sessions restart and was refused again. Alice's failed spawn consumed one attempt; a second dispatch was refused with zero reads. Concurrent Bob starts accepted one askpass comparison and refused the other. Branch and SHA were checked before destination cleanup. No live clone in the rehearsal.
- 2026-12-21 M-28 live — `node test/remote.js checkout` once. Trusted SSH staged `src`, `test` and package manifests to `~/arena/c2/c2-e5641219-d7d7-4ad0-890a-900256f633f1`, ran `npm ci --no-audit --no-fund`, then `node test/probe-checkout.js --alice-once` once. Result `askpass`, exit 1. Git exited 0 without username or password prompts, so there was no commits read and no branch or SHA to record. Askpass was not used. No retry, no second token channel, no Bob clone, no push. Stage removed. `c2-grants-db` still up. Preserved attempt `51274745 stopped`.
- BLOCKER: live checkout stopped — askpass was not used. An anonymous clone is not proof. Do not replay or clear the preserved attempt.
- 2026-12-21 PLAN UPDATED IN PLACE — §3 resolves the prior stop's effect on eligibility, not proof. M-26 revises password evidence; M-27 retains denial rules; M-28 preserves `51274745 stopped` separately from one revised attempt. No implementation or live action; explicit approval still required.
- BLOCKER: simplification review blocked — author model family is unknown, so no different-family reviewer can be selected. Not marked DONE.
- 2026-12-21 M-26 revised verification — Node 24.24.0 Windows `npm ci --no-audit --no-fund` and `npm test` 41/41. `node test/remote.js offline` Ubuntu `npm test` 41/41. Password alone reached one encoded `release/2026` read. Username alone and a second password stopped `askpass` with zero reads. No token in the URL, argv, helper, or evidence. No live clone in this proof.
- 2026-12-21 M-27/M-28 rehearsal — `node test/browser.js device` first failed at the clone URL argument index, then passed after that test-only correction. Correlation, admission, replacement, sign-out, restart, revoke, device screen, and owned cleanup passed. The preserved bare stop stayed beside one revised claim. Occupied work inserted no revised row. Revised unresolved, stopped, and accepted each refused another dispatch. `c2-grants-db` stayed up. No device code.
- 2026-12-21 M-28 revised live — `node test/remote.js checkout` once. Trusted SSH staged `src`, `test`, and package manifests to `~/arena/c2/c2-170491a6-5727-4fee-99a0-2c8990f0a1a6`, ran `npm ci --no-audit --no-fund`, then `node test/probe-checkout.js --alice-once` once. Result `askpass`, exit 1. No branch or SHA recorded. The required password prompt was not observed, so there was no commits read. No second revised clone, no anonymous fallback, no Bob clone, no push. Stage removed. Rows remain `51274745 bare stopped` and `51274745 revised stopped`. `c2-grants-db` still up.
- BLOCKER: revised live checkout stopped — the password prompt did not happen. Do not replay the revised attempt or claim success.
- 2026-12-21 M-23 STARTED — arena/c2-astra — baseline 973753077594c626d0b8de3b40899fd3da30412a plus uncommitted approved design and plan edits. No device code. No live prompt until offline checks pass.
- 2026-12-21 M-24 STARTED — arena/c2-astra — same baseline, after M-23 in this assignment. Tool registration stays on the author-bound path only.
- 2026-12-21 M-25 STARTED — arena/c2-astra — same baseline, after M-24 in this assignment. One Alice prompt stays blocked until offline checks pass. No device code.
- 2026-12-21 M-23/M-24/M-25 verification — Node 24.24.0 Windows `npm ci --no-audit --no-fund` and `npm test` 39/39. `node test/browser.js device` passed Ubuntu `npm test` 39/39, refused endpoint, author-bound tool correlation, admission/replacement/revoke, device-code screen, leak check, and owned cleanup. `c2-grants-db` stayed up. No device code. No push.
- Live once from fresh `~/arena/c2/c2-6997f08a-3348-4474-89a7-640e58430bd6`, removed after the run. `node test/probe-tool.js --alice-once` exit 0. Author `51274745`, approved 0, denied 0, invocations 1, permission none, byte-match true. No second prompt. No GitHub write. Stage and workspace removed. `c2-grants-db` still running.
- DECISION: the live SDK invoked the confined handler without calling `onPermissionRequest`, so the recorded permission is none while the file bytes matched. That is evidence, not a retry.
- BLOCKER: simplification review blocked — author model family is unknown, so no different-family reviewer can be selected. Not marked DONE.
- 2026-12-21 PLAN UPDATED IN PLACE — M-29 → M-30 → M-31 designed, not enforced. Verified by inspection: §3 settles host, calls and entry-name acceptance; M-28 recorded two stops. Identity already checks author tuples; `loadProbeGrant` joins membership and account binding; exclusive Sessions suppresses worker wake. Node 24 CI includes policy and import fixtures. SSH supports offline staging, but only device mode selects spare database ports with 4202 occupied. Separate binary acceptance from stored-author exclusion; rehearse the operator caller before spending the sole sequence. No runtime or live action. Explicit implementation approval required.
- 2026-12-21 M-29 STARTED — arena/c2-astra — baseline 2253fe3d001f4f46dce31abdd5d81a77c97e0850 plus uncommitted approved design and plan edits. No device flow. No live read until offline checks pass.
- 2026-12-21 M-30 STARTED — arena/c2-astra — same baseline, after M-29 in this assignment. Sessions must not receive the grant. Neither checkout stop is consumed.
- 2026-12-21 M-31 STARTED — arena/c2-astra — same baseline, after M-30 in this assignment. One Alice read stays blocked until the synthetic caller passes. No preflight GitHub call.
- 2026-12-21 M-29/M-30/M-31 verification — Windows Node 24.24.0 `node --experimental-vm-modules --test test/imports.test.js test/model.test.js test/policy.test.js` 42/42. `node test/remote.js read-test` passed Ubuntu `npm test` 42/42, then `node test/database.js read-test`: repository read pass, owned containers and volume removed, ports released. Disposable port was not 4202. No device correlation. No checkout launcher.
- Live once from Windows `node test/remote.js read`: Ubuntu `npm ci --no-audit --no-fund`, then `node test/probe-read.js --alice-once` once. Exit 0. Line: `read main 95c1b492b4fe038317ae32aaa50712eefe0011e2 README.md`. README.md accepted by central-directory entry name. Archive removed with the stage. No second sequence. No device flow. No grant copy. `c2-grants-db` still running.
- DECISION: close releases advisory lock 4201 before disconnect so a later exclusive open does not race a dying backend. The factory denial uses its own Sessions only after the first is closed.
- BLOCKER: simplification review blocked — author model family is unknown, so no different-family reviewer can be selected. Not marked DONE.
- 2026-12-21 PLAN UPDATED IN PLACE — v1.12 M-32 → M-33 → M-34 designed, not enforced. Saved §3 resolves evidence provenance. Isolate the one-time import, prove guarded dispatch before the operator rehearsal, then reserve the only live send for the arena contestant. Inspection only; no live action. Explicit implementation approval required.
- 2026-12-21 M-32 STARTED — arena/c2-astra — baseline d13c02cfc15bfafd30affbb57ecf8d65a9c7ccd4 plus uncommitted approved v1.12 docs. No GitHub read, no device flow, no live prompt.
- 2026-12-21 M-33 STARTED — arena/c2-astra — same baseline, after M-32 in this assignment. Tool registration stays off the file-tool path.
- 2026-12-21 M-34 STARTED — arena/c2-astra — synthetic rehearsal only. The live Alice prompt stays with the parent. No `stored` launcher and no `--alice-once`.
- 2026-12-21 M-32/M-33/M-34 synthetic verification — Windows Node 24.24.0 `npm exec --offline --package=node@24 -- node test/remote.js stored-test` passed Ubuntu `npm test` 43/43, then disposable PostgreSQL stored repository: pass, owned containers and volume removed, ports released. Recorded import is staged source, write-once, not a GitHub call. Tool returns storage only. No live prompt, no device flow, no grant copy. `c2-grants-db` untouched.
- DECISION: open the store before seeding so `members` exists; restore evidence by delete-then-insert so a later raw insert does not collide with the write-once row. Product import stays `ON CONFLICT DO NOTHING`.
- BLOCKER: simplification review blocked — author model family unknown. Not marked DONE. Live M-34 remains outstanding for the parent.
- Live once from Windows Node 24 `npm exec --offline --package=node@24 -- node test/remote.js stored`. Ubuntu `npm ci --no-audit --no-fund`, then `node test/probe-stored.js --alice-once` once. Exit 0. Line: `51274745 0 0 1 none match main 95c1b492b4fe038317ae32aaa50712eefe0011e2 README.md`. Invocations 1, permission none, GitHub calls 0. No second prompt. No device flow. No grant copy. `c2-grants-db` still running.
- 2026-12-21 PLAN UPDATED IN PLACE — v1.13 M-35 → M-36 → M-37 designed, not enforced. Approved decisions settle local creation. Separate real git/helper evidence from durable author gating before rehearsing the parent-only push. Inspection only; no implementation or live action.
- 2026-12-21 M-35 STARTED — arena/c2-astra — baseline c4ad887e4c1302bce937f74767e48417c120c618 plus uncommitted approved v1.13 docs. No live push. No clone. No device flow.
- 2026-12-21 M-36 STARTED — arena/c2-astra — same baseline, after M-35 in this assignment. Sessions must not receive the grant. Neither checkout stop is consumed.
- 2026-12-21 M-37 STARTED — arena/c2-astra — synthetic rehearsal only. The live push stays with the parent. No `push` launcher and no `--alice-once`.
- 2026-12-21 M-35/M-36/M-37 synthetic verification — Windows Node 24.24.0 `npm test` 44/44. `npm exec --offline --package=node@24 -- node test/remote.js offline` passed Ubuntu `npm test` 44/44. `npm exec --offline --package=node@24 -- node test/remote.js push-test` passed Ubuntu `npm test` 44/44, then disposable `push-test`: forced failure exited nonzero and removed owned containers; `branch push: pass`; ports released. One loopback push, one helper password, exact tree. Prompt-free, 401, loss, existing ref, redirect, extra password, cleanup failure, and denial made no second push. Checkout rows stayed `51274745 bare stopped` and `51274745 revised stopped`. No live push, no clone, no fetch, no device flow, no grant copy. `c2-grants-db` untouched.
- DECISION: only a parsed terminal HTTP 401 is returned as status. Any other parsed HTTP status stops without a status so an ambiguous failure is not treated as sign-in.
- BLOCKER: simplification review blocked — author model family unknown
- Live M-37 remains outstanding for the parent. Do not mark the live proof DONE. Parent command, from the Windows worktree root, once: `npm exec --offline --package=node@24 -- node test/remote.js push`.
- Live once from Windows Node 24 `npm exec --offline --package=node@24 -- node test/remote.js push`. Ubuntu `npm ci --no-audit --no-fund`, then `node test/probe-push.js --alice-once` once. Exit 0. Line: `51274745 c2/v113-probe a51560c77551d02f0d93816a937599da1b2da8c9 askpass 1`. A public read of that branch returned the same SHA, message `c2 v1.13 probe`, and file `c2-v113-probe.txt`. No second push. No clone. No device flow. No grant copy. `c2-grants-db` still running.
- 2026-12-21 PLAN UPDATED IN PLACE — v1.14 M-38 → M-39 → M-40 designed, not enforced. Read-only eligibility before atomic create/recovery, then synthetic rehearsal and parent-only live proof. Inspection only; no live action.
- 2026-12-21 M-38 STARTED — arena/c2-astra — baseline 988ab5b2577b16e6eb69a1e490192fe40e167090 plus uncommitted approved v1.14 docs. No live create. No push. No device flow.
- 2026-12-21 M-39 STARTED — arena/c2-astra — same baseline, after M-38 in this assignment. Sessions must not receive the grant. No product endpoint switch.
- 2026-12-21 M-40 STARTED — arena/c2-astra — synthetic rehearsal only. The live create stays with the parent. No pull-once launcher and no --alice-once.
- 2026-12-21 M-38/M-39/M-40 synthetic verification — Windows Node 24.24.0 `npm exec --offline --package=node@24 -- node test/remote.js offline` passed Ubuntu `npm test` 45/45. `npm exec --offline --package=node@24 -- node test/remote.js pull-test` passed Ubuntu `npm test` 45/45, then disposable `pull-test`: forced failure exited nonzero and removed owned containers; `probe pull: pass`; ports released. One loopback POST used base `release` from listed `base.repo.default_branch`. No repository GET. Existing, lost response, 401, 422, mismatch, and cleanup failure made no second POST. Prior probe number 8 and checkout stops stayed intact. No live create, no push, no device flow, no grant copy. `c2-grants-db` untouched.
- DECISION: the create base is only a single non-empty `base.repo.default_branch` from the completed pull list. Tests use `release`. Recorded `main` is not assumed, and an empty or conflicting value stops as `unusable-base` with no POST.
- DECISION: HTTP 422, including no shared history, is a rejection. It is not sign-in and is not retried. Only HTTP 401 sets sign-in and stops that author.
- DECISION: Store does not import Identity. The v1.14 repository and full head are repeated as store literals so the attempt key matches Identity without an A-01 edge.
- BLOCKER: simplification review blocked — author model family unknown
- Live M-40 remains outstanding for the parent. Do not mark the live proof DONE. Parent command, from the Windows worktree root, once: `npm exec --offline --package=node@24 -- node test/remote.js pull-once`.
- Live once from Windows Node 24 `npm exec --offline --package=node@24 -- node test/remote.js pull-once`. Exit 1. Line: `51274745 dunalduck0/archon-lite-arena c2/v113-probe a51560c77551d02f0d93816a937599da1b2da8c9 http 422`. A public list of that head returned no pull request. Not retried. No second POST. No push. No device flow. No grant copy. `c2-grants-db` still running.
- 2026-12-21 PLAN UPDATED IN PLACE — v1.15 M-41 → M-42 → M-43 → M-44 designed, not enforced. Public ancestry and authenticated new-ref protection have separate offline proofs before durable dispatch and parent-only handoff. Inspection only; no implementation or live operation.
- 2026-12-21 M-41 STARTED — arena/c2-astra — baseline 3c26579dbb3bd8579e02a9fedb8750516edb8257 plus uncommitted approved v1.15 docs. No live fetch. No askpass. No device flow.
- 2026-12-21 M-42 STARTED — arena/c2-astra — same baseline, after M-41 in this assignment. Askpass stays on the push only. No force-update.
- 2026-12-21 M-43 STARTED — arena/c2-astra — same baseline, after M-42 in this assignment. Distinct claim. Sessions must not receive the grant. The v1.13 push claim stays.
- 2026-12-21 M-44 STARTED — arena/c2-astra — synthetic rehearsal only. The live fetch, commit and push stay with the parent. No parented-once launcher and no --alice-once.
- 2026-12-21 M-41–M-44 synthetic verification — Windows Node 24.24.0 `npm exec --offline --package=node@24 -- npm test` passed 47/47. `npm exec --offline --package=node@24 -- node test/remote.js offline` passed Ubuntu `npm test` 47/47. `npm exec --offline --package=node@24 -- node test/remote.js parented-test` passed Ubuntu `npm test` 47/47, then disposable `parented-test`: forced failure exited nonzero and removed owned containers; `parented push: pass`; ports released. Distinct parented claim left the accepted v1.13 push claim in place. No live fetch, no live push, no `parented-once`, no `--alice-once`, no device flow, no grant copy. `c2-grants-db` untouched.
- DECISION: a fetch that demands credentials stops as `credential`, not sign-in, and is not retried. A terminal push HTTP 401 remains sign-in and stops that author.
- DECISION: `parented_attempts` is separate from `push_attempts`, so Alice's accepted v1.13 claim neither blocks this operation nor is cleared.
- DECISION: the child message is `c2 v1.15 probe`. The public fetch is one `HEAD` advertisement, not a recorded SHA and not `refs/heads/main`.
- DECISION: harness suggestion — Windows `spawnSync` of the src/test archive exceeds the 1 MiB default and reports ENOBUFS; the remote archive read uses an 8 MiB maxBuffer.
- Simplification review is retained by the contestant. The author model family is unknown, so a different-family reviewer was not selected. This is not a product blocker.
- Live parented-once remains with the parent and is not claimed here. Parent command, from the Windows worktree root, once: `npm exec --offline --package=node@24 -- node test/remote.js parented-once`.
- 2026-12-21 M-41 DONE — gate: pass — verified: ancestry withholding — commands: Node 24 npm test; node test/remote.js offline — notes: synthetic only; live fetch not run; no commit; review retained by contestant
- 2026-12-21 M-42 DONE — gate: pass — verified: create-only askpass — commands: Node 24 npm test; node test/remote.js offline — notes: synthetic only; live push not run; no commit; review retained by contestant
- 2026-12-21 M-43 DONE — gate: pass — verified: denial and distinct claim — commands: Node 24 node test/remote.js parented-test — notes: synthetic only; no live store; no commit; review retained by contestant
- 2026-12-21 M-44 DONE — gate: pass — verified: rehearsal and handoff — commands: Node 24 node test/remote.js parented-test — notes: synthetic only; parented-once not run; no commit; review retained by contestant
- Live once from Windows Node 24 `npm exec --offline --package=node@24 -- node test/remote.js parented-once`. Ubuntu `npm ci --no-audit --no-fund`, then `node test/probe-parented.js --alice-once` once. Exit 0. Line: `51274745 c2/v115-probe 8b25cfc8ec8ac616a28bc7d6246f6d262104a128 cc04307d00ff51b0973c8a08786ac66c7e94b86e askpass 1`. A public read returned the same child, parent `8b25cfc8ec8ac616a28bc7d6246f6d262104a128`, message `c2 v1.15 probe`, and file `c2-v115-probe.txt` body `archon-lite c2 v1.15 probe` plus LF. `c2/v113-probe` stayed `a51560c77551d02f0d93816a937599da1b2da8c9`. No second push. No pull request. No device flow. No grant copy. `c2-grants-db` still running.
- 2026-12-21 PLAN UPDATED IN PLACE — v1.16 M-45 → M-46 → M-47 designed, not enforced. M-44 supplies recorded input only. Inspection and planning only; no implementation or live operation.
- 2026-12-21 M-45 STARTED — arena/c2-astra — baseline fbf69379c6dfc764b78969cb80107fea39240886 plus uncommitted approved v1.16 docs. No live create. No push. No device flow.
- 2026-12-21 M-46 STARTED — arena/c2-astra — same baseline, after M-45 in this assignment. Distinct head claim. Sessions must not receive the grant. The v1.14 attempt stays unresolved.
- 2026-12-21 M-47 STARTED — arena/c2-astra — synthetic rehearsal only. The live create stays with the parent. No parented-pull-once, no parented-pull-list, and no --alice-once.
- 2026-12-21 M-45/M-46/M-47 synthetic verification — Windows Node 24.24.0 `npm exec --offline --package=node@24 -- node test/remote.js offline` passed Ubuntu `npm test` 48/48. `npm exec --offline --package=node@24 -- node test/remote.js parented-pull-test` passed Ubuntu `npm test` 48/48, then disposable `parented-pull-test`: forced failure exited nonzero and removed owned containers; `parented pull: pass`; ports released. One loopback POST used base `release` from listed `base.repo.default_branch`. No repository GET. Existing, lost response, empty later list, 401, 403, 422, mismatch, different head, and cleanup failure made no second POST. The unresolved v1.14 attempt, accepted push claim, accepted parented claim, and checkout stops stayed intact. No live create, no push, no device flow, no grant copy. `c2-grants-db` untouched.
- DECISION: Store repeats the v1.16 repository and full head as literals so the attempt key matches Identity without a Store to Identity import.
- DECISION: HTTP 422 stays stopped `http` with status 422 and sign-in false. It is a rejection, not sign-in, and is not retried. Only HTTP 401 sets sign-in and stops that author.
- DECISION: a completed empty list on v1.16 list-only reconciliation is outstanding, not a create. v1.14 commands stay unchanged.
- Simplification review is retained by the contestant. The author model family is unknown, so a different-family reviewer was not selected. This is not a product blocker.
- Live parented-pull-once remains with the parent and is not claimed here. Parent command, from the Windows worktree root, once: `npm exec --offline --package=node@24 -- node test/remote.js parented-pull-once`. After response loss only, `npm exec --offline --package=node@24 -- node test/remote.js parented-pull-list`.
- 2026-12-21 M-45 DONE — gate: pass — verified: head, base and prior pulls — commands: Node 24 node test/remote.js offline — notes: synthetic only; no live create; no commit; review retained by contestant
- 2026-12-21 M-46 DONE — gate: pass — verified: one create and reconcile — commands: Node 24 node test/remote.js parented-pull-test — notes: synthetic only; no live store; no commit; review retained by contestant
- 2026-12-21 M-47 DONE — gate: pass — verified: rehearsal and handoff — commands: Node 24 node test/remote.js parented-pull-test — notes: synthetic only; parented-pull-once not run; no commit; review retained by contestant
- Live once from Windows Node 24 `npm exec --offline --package=node@24 -- node test/remote.js parented-pull-once`. Exit 0. Line: `51274745 dunalduck0/archon-lite-arena c2/v115-probe cc04307d00ff51b0973c8a08786ac66c7e94b86e created 25`. A public read of [dunalduck0/archon-lite-arena#25](https://github.com/dunalduck0/archon-lite-arena/pull/25) returned open, title `c2 v1.16 probe`, body `archon-lite c2 v1.16 probe`, head `c2/v115-probe` at `cc04307d00ff51b0973c8a08786ac66c7e94b86e`, base `main`. No second create. No review, comment, or merge. No device flow. No grant copy. `c2-grants-db` still running.
- 2026-12-21 PLAN UPDATED IN PLACE — v1.17 M-48 → M-49, designed, not enforced. Public evidence supplied in §3, not a product call: #25 `cc04307d00ff51b0973c8a08786ac66c7e94b86e` required `test` completed failure. `c5-live-15fba013.test.cjs` expects `/^c5\//`; checkout `c2/v115-probe`, one ahead of `main`, zero behind. Stop, not update-branch, review or merge. No new observation or implementation.
- 2026-12-21 M-48 STARTED — arena/c2-astra — baseline 2e8302e021999c7c5790fdcd519d917e81be0aab. No GitHub call, no device flow, no grant copy.
- 2026-12-21 M-49 STARTED — arena/c2-astra — same baseline, after M-48 in this assignment. Sessions asks Identity; Identity loads the grant. No Model, no repair spend, no new grant, no prior-claim write.
- 2026-12-21 M-48/M-49 offline proof — Windows Node 24.24.0 `npm exec --offline --package=node@24 -- node test/remote.js offline` passed Ubuntu `npm test` 49/49, including the pinned check classification. `npm exec --offline --package=node@24 -- node test/remote.js failed-check-test` passed Ubuntu `npm test` 49/49, then disposable `failed-check-test`: forced failure exited nonzero and removed owned containers; `failed check: pass`; ports released. Valid input made one GET of `/repos/dunalduck0/archon-lite-arena/commits/cc04307d00ff51b0973c8a08786ac66c7e94b86e/check-runs` and recorded a stopped failure for Alice, `dunalduck0/archon-lite-arena`, #25, `c2/v115-probe`, that SHA, check `test`, completion `completed`, conclusion `failure`. Running waited. 401 stopped Alice without sign-in. 403 did not request sign-in. A lost response ended the operation. Bob, a missing or revoked grant, and caller endpoint or credential overrides made zero HTTP calls. Prior claims and the grant row were unchanged. No review, update-branch, merge, git, SDK, device flow, or repair spend. No token in the result. `c2-grants-db` untouched. This is not a live product observation and not a product pass.
- DECISION: one check-runs GET does not follow a next link. A next link, a second `test` run, a wrong `head_sha`, or a non-failure conclusion cannot establish this failure or enable review, update-branch, or merge.
- Simplification review is retained by the contestant. The author model family is unknown, so a different-family reviewer was not selected. This is not a product blocker.
- The already-observed public failure stays with the parent. No additional GitHub call was made here.
- 2026-12-21 M-48 DONE — gate: pass — verified: INV-3, INV-5, INV-7, INV-8 — commands: Node 24.24.0 npm exec --offline --package=node@24 -- node test/remote.js offline — notes: synthetic classification only; public observation not claimed; no commit; review retained by contestant
- 2026-12-21 M-49 DONE — gate: pass — verified: INV-3, INV-4, INV-5, INV-7, INV-8 — commands: Node 24.24.0 npm exec --offline --package=node@24 -- node test/remote.js failed-check-test — notes: synthetic stop only; public observation not claimed; no commit; review retained by contestant
- 2026-12-21 PARENT OBSERVATION — no GitHub call. Already-observed public result: dunalduck0/archon-lite-arena#25 head cc04307d00ff51b0973c8a08786ac66c7e94b86e required test completed failure because c5-live-15fba013.test.cjs asserts /^c5\// and the checkout was c2/v115-probe. Head is one ahead of main and zero behind. Not a product pass. No review, update-branch, or merge.
- 2026-12-21 PLAN UPDATED IN PLACE — v1.18 M-50 → M-51, designed, not enforced. M-01–M-49 historical only. Offline hook proof precedes disposable rehearsal; sole live prompt reserved for the parent after both pass. No implementation or live action.
- 2026-12-21 M-50 STARTED — synthetic permission gate only. No live prompt, no device flow, no GitHub call, no grant copy.
- 2026-12-21 M-51 STARTED — disposable rehearsal only, after the M-50 gate in this assignment. No permission-once, no --alice-once, no live store.
- 2026-12-21 M-50/M-51 offline and synthetic proof — Windows Node 24.24.0 `npm exec --offline --package=node@24 -- node test/remote.js offline` passed Ubuntu `npm test` 50/50, including the v1.18 ask/deny/approve-once gate. `npm exec --offline --package=node@24 -- node test/remote.js permission-test` passed Ubuntu `npm test` 50/50, then disposable `permission-test`: `permission: pass`; owned containers and volume removed; ports released. Alice `51274745` / `dunalduck0` only. One client, one send, one approval, one invocation, exact `c2-v118-permission.txt` bytes. Bob, wrong binding, missing or revoked grant, and caller overrides made zero SDK, git, and GitHub calls. Absent callback, lost response, 401, and mismatch stopped without another send. Race and queue resume could not resend. Grant stayed in memory. `c2-grants-db` untouched. `permission-once` and `--alice-once` were not run. This is not a live product observation and not a product pass.
- 2026-12-21 PARENT OBSERVATION — one live prompt, not repeated. `npm exec --offline --package=node@24 -- node test/remote.js permission-once` exited 1. Line: `mismatch`. The SDK responded, the pre-tool decision was ask, and the file bytes did not match. Not a product pass. No second prompt. No 401. No device flow.
- Simplification review is retained by the contestant. The author model family is unknown, so a different-family reviewer was not selected. This is not a product blocker.
- The live prompt stays with the parent. No GitHub call, no device flow, no grant copy, no commit.
- 2026-12-21 PLAN UPDATED IN PLACE — v1.19 M-52 → M-53 designed, not enforced. M-01–M-51 historical only. Inspection confirmed existing Memory projections, receipt scope, SDK ask support, dispatch guards, CI and disposable rehearsal. New mode cleanup and replay exclusion require synthetic proof; one live observation reserved for the parent. No implementation or live action.
- 2026-12-21 M-52 STARTED — arena/c2-astra — baseline 5bba1e37c3821ba0f6586f9ca88231710327c513. Synthetic shared-entry gate only. No live prompt, no device flow, no GitHub write, no grant copy.
- 2026-12-21 M-53 STARTED — arena/c2-astra — same baseline, after the M-52 gate in this assignment. Disposable rehearsal only. No shared-once, no permission-once, no live store.
- 2026-12-21 M-52/M-53 synthetic verification — Windows Node 24.24.0 `npm exec --offline --package=node@24 -- node test/remote.js shared-test` exit 0. Ubuntu `npm test` 51/51, then disposable `shared-test`: forced failure exited nonzero and removed owned containers; `shared: pass`; ports released. Alice `51274745` / `dunalduck0` only. One client, one send, one approval, one invocation, one stored row, author query matched. Bob, wrong binding, denied admission, missing or revoked grant, and caller overrides made zero SDK, git, and GitHub calls. Absent callback, omitted tool, supplied arguments, stale run, lost response, and 401 stopped without another send. Same-request retry with different call ids kept one row. Race, restart, and Resume could not replay. Prior permission and stored-tool claims stayed. No shared-once, no permission-once, no live store, no device flow, no grant copy. Not a live product observation and not a product pass.
- 2026-12-21 M-52 DONE — gate: pass — verified: INV-1, INV-3, INV-4, INV-7, INV-8 — commands: Node 24.24.0 npm exec --offline --package=node@24 -- node test/remote.js shared-test — notes: synthetic commit and author query only; shared-once not run; no commit; review retained by contestant
- 2026-12-21 M-53 DONE — gate: pass — verified: INV-1, INV-3, INV-4, INV-7, INV-8 — commands: Node 24.24.0 npm exec --offline --package=node@24 -- node test/remote.js shared-test — notes: synthetic Alice isolation and launcher only; shared-once not run; no live prompt; no commit; review retained by contestant
- 2026-12-21 M-53 LIVE — `node test/remote.js shared-once` exit 1. Line: `omitted`. The SDK responded, the callback asked, and the tool was not invoked once. No second prompt. No 401. No device flow. The grant was not copied. Not a product pass.
- 2026-12-21 PLAN UPDATED IN PLACE — v1.20 M-54 → M-55 awaiting approval, designed not enforced. M-01–M-53 historical only. Inspected store, Sessions, web, CI and synthetic harness. No implementation, gate or live action. No parent prompt.
- 2026-12-21 M-54 STARTED — arena/c2-astra — baseline 905d3c4289c45bdc8452f37df38de5947182b8cc. Read-only Memory lookup only. No live prompt, no shared-once, no device flow, no grant copy.
- 2026-12-21 M-55 STARTED — arena/c2-astra — same baseline, after the M-54 lookup in this assignment. Sessions binding only. No live prompt, no shared-once, no SDK tool, no browser screen.
- DECISION: the author-bound read is a fresh Memory lookup, not `act` `memory.read`, because that legacy path filters only by id and writes a receipt. Neither the lookup nor the no-term author query takes a grant.
- DECISION: stored text that content policy would change is withheld, so a canary cannot escape and the fixed v1.19 body is not required.
- 2026-12-21 M-54/M-55 synthetic verification — Windows `npm exec --offline --package=node@24 -- node test/remote.js shared-test` exit 0. Ubuntu `npm test` 51/51, then disposable `shared-test`: `shared: pass`; owned containers and volume removed; ports released. Known id returned stored text, author, and source run beyond the first query page. Unknown id and both cross-author directions returned none. The no-term query returned only that author's committed rows, never the stopped omitted attempt. Missing binding returned none. Repeated reads did not insert or update entries, receipts, runs, holders, attempts, or sources. Zero SDK and zero GitHub calls, including missing binding and deleted grants. No shared-once, no prompt, no device flow, no grant copy. Live result: none. `c2-grants-db` untouched.
- 2026-12-21 M-54 DONE — gate: pass — verified: INV-3, INV-4, INV-7, INV-8 — commands: Node 24.24.0 npm exec --offline --package=node@24 -- node test/remote.js shared-test — notes: synthetic read and author query only; no live prompt; review retained by contestant
- 2026-12-21 M-55 DONE — gate: pass — verified: INV-3, INV-4, INV-7, INV-8 — commands: Node 24.24.0 npm exec --offline --package=node@24 -- node test/remote.js shared-test — notes: Sessions binding only; shared-once not run; live result none; review retained by contestant
- BLOCKER: simplification review blocked — author model family is unknown, so a different-family reviewer cannot be selected. Not marked DONE.
- 2026-12-21 PLAN UPDATED IN PLACE — v1.21 M-56 → M-57 pending approval, designed not enforced. M-54/M-55 moved to history. Inspected binding, query, content guards, fixtures, launcher and CI. No implementation, gate or live action. No parent prompt.
- 2026-12-21 M-56 STARTED — arena/c2-astra — baseline 97b5cca09e52bffa3546781e35172ce5d5486a5b plus uncommitted approved design and plan edits. Literal author match only. No live prompt, no shared-once, no device flow, no grant copy.
- 2026-12-21 M-57 STARTED — arena/c2-astra — same baseline, after the M-56 match in this assignment. Sessions binding only. No live prompt, no shared-once, no SDK tool, no browser screen.
- DECISION: a non-empty miss returns null, not an empty page, so none stays distinct from the existing author query. Matches keep stored-id order, not a relevance rank.
- DECISION: an empty term calls `queryAuthorEntries` unchanged. A non-empty term uses a separate literal `strpos` match and does not reuse `searchMemory`.
- 2026-12-21 M-56/M-57 synthetic verification — Windows `npm exec --offline --package=node@24 -- node test/remote.js shared-test` exit 0. Ubuntu `npm test` 51/51, then disposable `shared-test`: `shared: pass`; owned containers and volume removed; ports released. More than 21 literal matches included the late stored text, author, and source run. Case, surrounding spaces, spaces alone, and literal `%` and `_` stayed distinct from folding, trimming, empty, and wildcards. Empty term matched the existing author page. Neither author received the other's rows or the omitted attempt. Misses returned none. Unsafe canary and tokens stayed out of results. Missing actor and removed account binding returned none for both term paths. Repeated hits, misses, and denials wrote no entry, receipt, run, Stop, Resume, turn claim, or other state. Zero SDK, GitHub, and git calls. No shared-once, no prompt, no device flow, no grant copy, no browser screen. Live result: none. `c2-grants-db` untouched.
- BLOCKER: simplification review blocked — author model family is unknown, so a different-family reviewer cannot be selected. Contestant retains that review, as on M-54 and M-55.
- 2026-12-21 M-56 DONE — gate: pass — verified: INV-3, INV-4, INV-7, INV-8 — commands: Node 24.24.0 npm exec --offline --package=node@24 -- node test/remote.js shared-test — notes: literal author match only; no live prompt; review retained by contestant
- 2026-12-21 M-57 DONE — gate: pass — verified: INV-3, INV-4, INV-7, INV-8 — commands: Node 24.24.0 npm exec --offline --package=node@24 -- node test/remote.js shared-test — notes: Sessions binding only; shared-once not run; live result none; review retained by contestant
