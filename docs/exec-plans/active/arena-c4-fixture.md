# Arena c4 operator and OAuth cutover

**Goal:** Qualify the [delivery fixture](../../design-docs/arena-c4-fixture.md) and [Product cutover](../../design-docs/arena-c4-fixture.md#product-cutover) for Alice `51274745` and Bob `371530974`. [Product flows and invariants](../../design-docs/design.md) apply except for that explicit supersession. No v0.34 work, historical edits, product PR, scenario branches, merges or dispatch enablement.

## Execution policy

Planning only. Each task requires explicit approval to execute; operator access, code changes and live consent are separate. The coordinator owns operator evidence; `code-feature` owns isolated product changes. Serialize edits to shared files and use of hosted ports, including against other plans. Stop on contention; never stop the original deployment, inspect its grants, borrow a profile or use its app even after reset. Only the [bootstrap recipe](../../design-docs/arena-c4-fixture.md#recreate-from-the-empty-repository) permits separately authorized writes to the new repository. No GitHub traffic from controlled tests.

Use [Environments](../../../AGENTS.md#environments). For each product task stage the isolated worktree's package files, tsconfig, src and tests into fresh private Windows and Ubuntu roots with Node 24 and isolated caches; prefer `npm ci --offline --no-audit --no-fund` from populated caches. After a confirmed cache miss, a separate `npm ci --no-audit --no-fund` restore of the exact lock is allowed through a TLS-verified package registry before verification; no unlocked dependencies or registry fallback during tests. Compare `npm run candidate:id` before/after and run `npm run gate` on both hosts. Use unique c4 resources under `~/arena/c4`, real disposable rootless PostgreSQL 17, strict SSH, no forwarding. On every exit stop only owned processes, verify ports free, remove owned disposable profiles, containers, volumes and stages; retain private new live state under the supervisor's grant/uncertainty policy. Record only candidate, sanitized counts, stages, public identities and outcomes; no codes, credentials, private paths or raw logs.

## Test approach

Offline: startup refusal, device request serialization, quota regression and source policy. Actual Ubuntu HTTPS/PostgreSQL: author isolation, binding, persistence and refusal. Paired pinned Windows Edge: controlled observations and cutover rehearsal. Substitute only GitHub responses, SDK service and time in controlled runs. Real Ubuntu rootless Docker: replacement and teardown. Alice and Bob own separate GitHub permission evidence and one later live pair. Package CI is not fixture CI, permission, browser or live proof. The [ordinary M31 pair](joined-runner.md#progress-log) remains open.

## Roadmap

```mermaid
flowchart TD
  subgraph Operator["Fixture qualification"]
    T35["T-35 Publish seed"]
    T36["T-36 Protect main"]
    T37["T-37 Verify counterpart access"]
  end
  subgraph Product["Offline product prerequisites"]
    T38["T-38 Explicit device client"]
    T39["T-39 Shared repository, separate authors"]
    T41["T-41 Rehearse admission and metadata only"]
  end
  subgraph Source["Separate operator source qualification"]
    T40["T-40 Repin worktree"]
  end
  subgraph Live["Authorized pair"]
    T42["T-42 One joint sign-in"]
  end
  T35 --> T36 --> T37
  T35 --> T40
  T38 --> T41
  T39 --> T41
  T37 --> T42
  T41 --> T42
```

## Milestones

Operator commands below refer to the exact numbered Bash blocks in [Recreate](../../design-docs/arena-c4-fixture.md#recreate-from-the-empty-repository), in private scratch outside the product checkout. Use its fixed `R` and `URL`. Check `gh api user --jq '{login,id}'` under each actor's own authorization. Only observed values populate evidence; stop on ambiguity. These are fixture prerequisites for the [scenario matrix](../../design-docs/arena-c4-fixture.md#scenario-matrix-and-exact-head-evidence), not execution of its future PR or recovery scenarios.

### T-35 — Publish the reviewed seed once

**Depends on:** None. **Owns:** Alice, new repo initial `main` and only the [five seed paths](../../design-docs/arena-c4-fixture.md#seed-exactly-five-files) in separate scratch.

**Work:** First verify the unverified post-reset window (not before `19:12:14Z`), separate Alice admin/contents/workflow authority, exact public ID `1506026676`, `dunalduck0/archon-lite-arena-c4`, default `main` and empty heads/tags. Match staged bytes, package, modes, Actions pins and prior synthetic evidence to the reviewed seed. Use the existing reviewed commit if present, not another bootstrap. Preserve the full local SHA/tree for comparison.

**Done when:** Recreate steps 1–2 and `git ls-remote --exit-code origin refs/heads/main` in Alice's scratch prove one exact publication (matrix shared source; flow 11/A-13 input only). On lost acknowledgment read back first; unexpected refs, mismatch or uncertainty block without retry, reset or force.

### T-36 — Verify CI and enforce protection

**Depends on:** T-35. **Owns:** Alice, fixture repository settings and classic `main` protection; scratch `repo-settings.json`, `protection.json`.

**Work:** First prove unverified Actions publisher and exact seed result by paginating step 3. Bind the observed numeric App ID, not the consumer client, to the strict check. Apply steps 3–4 only to the verified target.

**Done when:** Alice runs both Bash blocks including `gh api "repos/$R/branches/main/protection"` and compares every field to the recipe. Exactly one completed successful `arena-c4-node` from GitHub Actions on the seed, merge-only settings, stale dismissal, one approval including non-last-pusher approval, resolved conversations, admin enforcement and no bypass/force/deletion must hold. Missing control, wrong SHA/source or pending result blocks. Matrix failed-CI and changed-head prerequisites only; A-31 observation cannot substitute for policy.

### T-37 — Verify counterpart eligibility

**Depends on:** T-36. **Owns:** Alice and Bob, exact fixture collaborator record and matching Bob invitation only.

**Work:** First verify identities and existing invitation/access state before creating a missing invitation. Execute step 5; only Bob accepts his unique match. Verify effective non-admin write and reviewer eligibility using the actual credential type and approved permission evidence for each actor, not public visibility or OAuth login. Alice reviews Bob; Bob reviews Alice. Do not open a test PR to fill an evidence gap.

**Done when:** Step 5 Bash readbacks including `gh api "repos/$R/collaborators/dunalduck2/permission"` plus each actor's `gh api "repos/$R" --jq '{id,full_name,permissions}'` and verified contents/PR write and check-read authorization establish matrix handoff prerequisites. Pending, wrong ID, unproven credential permissions or an ineligible reviewer block. No claim of an actual approval or product authority (A-14/A-31).

### T-38 — Require explicit consumer configuration

**Depends on:** None. **Owns:** `code-feature`, `src/server/{oauth-provider,start-oauth}.ts`, `tests/c4-hosted-{github-quota,oauth,oauth-start}.test.mjs`, `tests/c4-oauth-{access,controlled,controls,dispatch,joined,memory,pending,supervisor,validation-http}.ts` for client plumbing.

**Work:** First verify unverified offline dependency availability on both hosts. C-02/C-12: require validated explicit `C4_OAUTH_CLIENT_ID` before private inputs in hosted OAuth and live harness startup. Pass it through child environments and both device requests. No shared constant, secret, scope, implicit environment default or fallback. Give controlled callers explicit synthetic IDs. Preserve `githubQuotaFetch`, pending opt-in refusal and non-OAuth behavior.

**Done when:** Windows and Ubuntu `node --test tests/c4-hosted-oauth-start.test.mjs tests/c4-hosted-oauth.test.mjs tests/c4-hosted-github-quota.test.mjs` plus Ubuntu `node --test --test-concurrency=1 tests/c4-oauth-controls.ts tests/c4-oauth-pending.ts` prove flows 12–13/A-14–A-15 controlled only. Missing, empty, whitespace and malformed values fail before files/network without echo; distinct synthetic IDs serialize exactly once as `client_id` in each form with only the existing device grant fields. Valid configuration reaches existing private-input and no-CLI gates; no quota regression.

### T-39 — Bind both authors without conflating them

**Depends on:** None. **Owns:** `code-feature`, `src/server/{start-oauth,oauth-validation-queue}.ts`, planned shared binding under `src/server/`, `tests/c4-oauth-{controlled,controls,dispatch,edge,pending,supervisor,validation-http,validation-queue,validation-store}.ts` for binding and attribution. Serialize with T-38; neither needs the other's behavior.

**Work:** First verify offline stage availability if running first. C-02/C-12/C-15–C-17/C-19/C-21: replace both maps with one exact numeric `repositoryId` and string `repository` lookup for the two IDs only. Reuse it for submission, execution checks, metadata and PR reads. Update current positive API, storage, transport, worker and browser expectations independently of product constants. Keep historical migration inputs and intentional denials; never rewrite or promote old rows. Key authority, fixture replies and counts by original account/token, not shared URL.

**Done when:** Both hosts `npm run gate`; Ubuntu `node --test --test-concurrency=1 tests/c4-oauth-validation-http.ts tests/c4-oauth-validation-queue.ts tests/c4-oauth-validation-store.ts tests/c4-oauth-pending.ts tests/c4-oauth-controls.ts tests/c4-oauth-dispatch.ts`. For flows 15–16, 19–21, 28, 30/A-14/A-17/A-19/A-21/A-22/A-31 prove exact rows and requester-only URLs for both, original author after handoff, no metadata on ordinary reads, no authorization or send from outsiders, swapped authority, old or partially matching bindings. On Ubuntu `node tests/c4-oauth-supervisor.ts --pr-checks "$C4_TLS_DIR"` paired with Windows `node tests/c4-oauth-edge.ts --pr-checks` proves private exact links without visiting them. No broad-pair credit.

### T-40 — Qualify the credential-free source independently

**Depends on:** T-35. **Owns:** `code-feature`, `tests/c4-worktree-validation{,-source,.test,.integration,.disconnect}.ts`, `tests/c4-node-validation-{workload,worker}.ts` for worktree mode only.

**Work:** First verify offline staging and, only after public-read approval, prove current `main` equals the recorded seed and the fixed offline Node image accepts the exact nested test script with positive TAP totals (unverified). C-10/C-11: pin that SHA, fixed HTTPS URL, exact regular tree and package. Move the harmless marker, diff and in-container read to `src/greet.mjs`; ensure nested source/test directories readable under private umask. Preserve fixed rootless workload, no install, immutable tests, Git mask, deadlines and credential-free fetch only. Do not follow a moving ref.

**Done when:** Ubuntu `node --test tests/c4-worktree-validation.test.ts tests/c4-node-validation.test.ts`, then only after authorized public read `node tests/c4-worktree-validation.ts` and `node --test tests/c4-worktree-validation.integration.ts`. Matrix rebuild, flows 10–11/A-12–A-13: reject changed ref/tree/mode/scripts or missing isolation before execution; prove distinct edits, passing real tests after replacement and exact cleanup on success and stall. No hosted CI substitution or OAuth dependency.

### T-41 — Rehearse a no-send pair

**Depends on:** T-38, T-39. **Owns:** `code-feature`, `tests/c4-oauth-{supervisor,controlled,edge}.ts` paired modes and readiness checkpoints.

**Work:** First prove the unverified fresh provision and pinned endpoint available without touching the original. Existing `--live` requires CLI and serial sends, so add a bounded admission/metadata-only path with a controlled rehearsal and explicit live selection. Reuse C-01/C-02/C-12/C-13/C-16/C-20, fresh provision, no-CLI startup, readiness pause, logout and cleanup. Reject retained-profile or existing-grant inputs. Test live startup configuration refusal before provision and transport; rehearse with synthetic device IDs, not the consumer app.

**Done when:** Planned Ubuntu `node tests/c4-oauth-supervisor.ts --cutover-controlled "$C4_TLS_DIR"` and Windows `node tests/c4-oauth-edge.ts --cutover-controlled` prove flows 12–13/16, A-14/A-15/A-18/A-19. For all pairs wait for verified DB and direct `https://192.168.1.55:4434` readiness, match digest, set Windows `C4_OAUTH_RUN_ID` and `C4_TLS_SPKI` from that run only, use two new disposable Edge profiles pinned only to that SPKI. Pause/abort yields zero starts; simulated confirmation admits distinct authors to one Session and one explicit private metadata check each against only the new repo. Wrong proof, quota refusal or late authority loss withholds success without retry. No external traffic, CLI or sends; verify teardown on abort too.

### T-42 — One authorized joint sign-in

**Depends on:** T-37, T-41. **Owns:** coordinator, fresh private OAuth-only Ubuntu provision/key and two fresh Windows profiles; Alice and Bob each own their device approval.

**Work:** First verify unverified separate consumer app ID and enabled device flow, separate live authorization, current fixture/policy/access evidence and isolated environment. No old grant read, copy, recovery or fallback. Run the rehearsed pair with explicit new client ID. Only once both profiles are paused and ready send **one** joint readiness request, then await coordinator confirmation before either starts. Invitation acceptance is separate. On absence, refusal or uncertainty stop without a second prompt.

**Done when:** Planned Ubuntu `node tests/c4-oauth-supervisor.ts --cutover-live "$C4_TLS_DIR"` and Windows `node tests/c4-oauth-edge.ts --cutover-live` meet T-41 readiness/cleanup and flow 12/16, A-14/A-15/A-18/A-19 cutover subset. Each fresh sign-in proves its exact numeric account, shared Session and explicit matching requester-only metadata on the single target. Wrong identity, stale policy, mismatched response, quota or incomplete cleanup leaves acceptance open. No Copilot, write, dispatch, deferred release or wider recovery credit.

## Progress log

- 2026-12-21 — T-35 DONE: After the reported quota reset, verified the separately authorized operator's admin access, exact empty target, and reviewed five-file commit. Published only `dunalduck0/archon-lite-arena-c4` `main`; the unauthenticated ref read returned `38d4c97df35bd996443d9369d926a9763d4e63a0`. The synthetic fixture build/test and both official action tag pins were checked before the push.
- 2026-12-21 — Combined T-38/T-39 candidate `145 files: b7e09d007bb04ba16a0f8a106b9b8467bf3dac1569e1c0c3037f365cdff1fe0a` matched before and after independent Node 24.24.0 verification: Windows package gate 60/60, Ubuntu package gate 62/62, and actual Ubuntu PostgreSQL 44/44 serial controls, dispatch, pending, HTTP, queue and store checks, with no skips. Passed the frozen v0.14/v0.18/v0.19/dispatch digest gates from the named historical revisions. Ubuntu installed locked inputs offline after cache hydration. Windows needed its configured TLS-verified registry for the locked restore; offline dependency reinstall remains unproven, but verification ran locally. No live OAuth, provider, or dispatch activation evidence.
- 2026-12-21 — T-36 DONE: `arena-c4-node` passed on the exact seed from the verified GitHub Actions App (`15368`). Repository and `main` protection readback confirmed merge-commit-only settings, strict publisher-bound check, one approval by someone other than the latest pusher, stale dismissal, resolved conversations, admin enforcement and no bypass, force push or deletion. The API rejected supplying both `contexts` and `checks`; readback was performed after applying the corrected `checks`-only request. No scenario PR was opened.
- 2026-12-21 — T-37 BLOCKED: Bob had public read access only. Sent his exact account (`371530974`) write invitation `352999093`; counterpart eligibility remains unverified until accepted and independently read back. No authorized Bob operator grant was available and no product OAuth grant was used.
- 2026-12-21 — T-39 pinned Edge pair passed on `280ed501414adbd896736f9360016cff260cb783` (same candidate as above): six stable reads, two logout withholdings, two browser denials, eight account proofs, eight PR GETs and five checks GETs. No external browser requests, extra traffic or stable writes. Test TLS was separate from the candidate; the supervisor removed its app/database/volume/run and Edge removed both disposable profiles. This is requester-only controlled evidence, not live authorization or the ordinary M31 pair.
- 2026-12-21 — T-38 DONE and T-39 DONE on `280ed501414adbd896736f9360016cff260cb783`. The exact product `Linux tests` check also completed successfully. Parent reviewed the configuration and authority diffs independently of implementation. This closes the configuration and controlled binding prerequisites and supersedes their earlier staging and paired-check blockers; it does not qualify live sign-in, production dispatch, or a formal reviewer-family release.
- 2026-12-21 — T-40 DONE: final staged candidate `145 files: c538640c901a4d74d4ac8e8ed47bc4a7a8454bd8c3eb82b3e9b56fe1d7dcc725`, focused Windows and Ubuntu Node 24.24.0 tests 12/12 each. Actual Ubuntu credential-free preparation resolved the exact seed, and fixed rootless Docker ran two distinct worktrees and a replacement container with passing offline tests. The original edit survived replacement and the peer edit remained intact. The forced-stall integration passed (1/1), proving exact container and worktree teardown. No fixture writes, Git credentials in the container, host fallback, or claim that the pin follows `main`.

- 2026-12-21 — PLAN UPDATED IN PLACE. Coordinator reports base `1d871a0`, unpushed synthetic build/test and official action pins independently verified. Not evidence of publication, rootless replacement or hosted checks. Verified by inspection: duplicate maps in startup/queue, fixed provider ID, filtered supervisor child environment, send-bearing live sequence, old worktree pin and marker. External gates above unverified; no consumer ID supplied. No execution.
- 2026-12-21 — T-38 preflight on unchanged base `1d871a04d798d5319d5a71c3b48750966223b6a9`: `npm run gate` passed all 58 tests on the existing Windows Node 26 installation. This is not the staged Node 24 gate.
- BLOCKER: T-38 offline staging — fresh Windows and Ubuntu Node 24 stages both failed `npm ci --offline --no-audit --no-fund`; required locked tarballs, including the Copilot SDK and Playwright, were missing from the available caches. No network fallback, implementation, hosted ports or original-state access. T-39 and T-41 were not started.
- 2026-12-21 T-38 STARTED — dunalduck0-arena-c4-sol; base `1d871a04d798d5319d5a71c3b48750966223b6a9`. Proxy authorized local implementation and failing-first checks with the installed Windows dependencies; staged and hosted acceptance remain held.
- DECISION: Validate a nonempty ASCII alphanumeric client ID with at most one separating dot and a 128-character limit; this admits plain and prefixed app IDs without normalizing or echoing them. Account-only harnesses use the account lookup without acquiring device-flow configuration.
- 2026-12-21 T-38 local candidate — C-02/C-12, flows 12–13/A-14–A-15 (controlled startup and transport only). Three focused checks failed first (missing client reached private-input handling, and injected client forms failed), then passed. Windows Node 26 `npm run gate` (60), focused startup/OAuth/quota suite (35), `npm run typecheck` and `git diff --check` passed on the 144-input candidate `7c1e8c83406d2dba7e3a38588e19372c1e8b64320578f437b0ac22248ae43453`. No commit or publication. Staged Node 24, Ubuntu controls/pending, and named CI evidence remain outstanding; T-39 and T-41 were not started.
- BLOCKER: simplification review blocked — the implementation author model family could not be verified from runtime evidence. No independent review or DONE.
- 2026-12-21 T-39 STARTED — dunalduck0-arena-c4-sol; base `1d871a04d798d5319d5a71c3b48750966223b6a9` plus frozen T-38 working-tree inputs `7c1e8c83406d2dba7e3a38588e19372c1e8b64320578f437b0ac22248ae43453`. Coordinator confirms separately installed staged dependencies and owns staged/hosted qualification. This task uses port-free fail-first checks and the local package gate.
- 2026-12-21 — Coordinator separately reports the frozen T-38 digest matched both Node 24.24.0 stages before and after, Windows gate 60/60, actual Ubuntu gate 62/62, and Ubuntu controls/pending migration 2/2 on disposable PostgreSQL with verified historical baselines. Windows cache was insufficient for the exact offline reinstall and the coordinator restored locked dependencies from the configured registry. This evidence is not staged T-39 evidence, independent review, or named CI.
- 2026-12-21 T-39 local candidate — C-02/C-12/C-15–C-17/C-19/C-21: three fail-first checks exposed the old submission mapping, old-row handling, and refusal of matching new rows. Five focused port-free checks passed after implementation (submission, separate transport credentials and exact URLs, fixed queue and pending worker refusal of old rows, and correct original authors). Windows Node 26 `npm run gate` (60), typecheck, `git diff --check` and candidate ID passed: `145 files: b7e09d007bb04ba16a0f8a106b9b8467bf3dac1569e1c0c3037f365cdff1fe0a`. No hosted ports, original state, external traffic or Git writes. Frozen migration, intentional denial fixtures, historical worktree pin and v0.34 edits were left unchanged. README is outside T-39 ownership.
- BLOCKER: T-39 staged package gates, Ubuntu integration matrix, paired PR checks and exact-head Linux CI remain outstanding. Simplification review blocked — the implementation author model family could not be verified from runtime evidence. No independent review or DONE.
