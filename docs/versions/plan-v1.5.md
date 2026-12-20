# Archon-Lite v1.5 — Author-bound scratch probe

**Goal:** Verify [§6 author-bound scratch access](../../design-docs/design.md#6-user-scenarios) through Identity without repeating either reported write. Retain earlier behavior and tests.

Status: completed

## Execution policy

One local `code-feature` handoff after explicit implementation approval, under [Environments](../../../AGENTS.md#environments) and the [proxy decisions](../../versions/decisions.md#v15). No Git or workflow actions, PRs, reviews, CI observation, merge, `ask_user`, live SDK tools, target/archive edits or new Edge proof. No live mutations or device codes. Keep grants on Ubuntu inside Identity; never print, transfer or commit them. Only GitHub HTTP 401 signals new sign-in; stop there. No refresh, host credentials, shared fallback or conformance claim.

## Test approach

Offline Node: retain imports and policy regressions; exercise real Identity over HTTP with only GitHub substituted via a test-only loopback base URL. Integrate the same protocol with M-16's disposable Ubuntu PostgreSQL admission and revoke proof. Retain its device/token/user double and polling clock for earlier tests. Live: arena contestant owns the original Ubuntu run; `code-feature` reconciles its sanitized evidence with read-only public GitHub data. Neither simulated success nor public data alone proves grant use.

## Roadmap

```mermaid
flowchart TD
  subgraph Access["Verified account and durable access"]
    M-16["M-16 GitHub device-flow sign-in · complete"]
  end
  subgraph Probe["Author-bound scratch access"]
    M-17["M-17 Verify the single attempt"]
  end
  M-16 --> M-17
```

## Milestones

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

### M-17 — Verify the single attempt

**Depends on:** M-16 (verified author and durable grant). Keep the binding, stop behavior and evidence together: a correct request body alone cannot establish who made the write.

**Owns:** `src/identity/index.js` (grant resolution and client), `src/store/access.js` and `src/store/index.js` (private access wiring), `test/device.js` (loopback protocol), `test/policy.test.js` (offline behavior), `test/database.js` (device correlation), planned `test/probe-evidence.js` (public reads only) and this progress log.

**Work:**

1. First verify the unconfirmed evidence path. Match the reported Ubuntu run below to the original sanitized record of `authorProbe` with stored grants, including the zero-call denial. Check both public refs and commits with the planned read-only command below. Never rerun the write-capable function live, even if a ref disappears. Missing attribution or unavailable data leaves live proof outstanding; record the gap and continue offline. A mismatch blocks completion, never authorizes repair.
2. Identity → PostgreSQL and Identity → GitHub (INV-3/7/8): reuse M-16 admission and `github_grants` by verified author, not a caller-supplied login/token or turn holder. Connect that lookup to `grantFailure` and `authorProbe` inside Identity. Existing Store `authorGrant` selects metadata only; do not expose tokens through it. Keep the [§3 probe](../../design-docs/design.md#author-bound-scratch-probe) separate from runs, tools and browser controls. Preserve product `https://api.github.com` without startup overrides or redirection to another origin.
3. Replace probe fetch stubs with the existing `deviceDouble` listener and real HTTP, injecting only the base URL in tests. Extend it for dropped replies after observed mutations. Exercise both admitted authors from disposable PostgreSQL before revoke and denial after revoke. Keep generated grant comparisons in memory. Reuse `probeBranch`, `probePath`, `probeBody`, `probeMessage` in product; compare wire data independently to §3. Distinguish actual HTTP denials from lost responses at every stage (INV-4/8).

**Done when:**

- §6 scratch bindings and stop cases (INV-2/3/4/7/8): isolated Windows worktree root, Node 24, `npm ci`, `node --test test/policy.test.js`, `npm test` all pass. Both authors send only their own generated grant to their own repository. Read the advertised default tip, distinguish the absent probe ref (404) from other failures, create `refs/heads/c2/v15-probe` at that tip and PUT only `c2/v15-probe.txt` with `archon-lite c2 v1.5 probe\n` (one LF), message `c2 v1.5 probe`, no author or committer override. Existing branch stops before mutation; lost create or commit stops immediately. Matching readback never rewrites; differing content blocks. No retry, force update or alternate branch. Only 401 signals sign-in; 403 and other 404s stop without it. No provider secrets in results, errors or diagnostics.
- §6 admitted access and denial (INV-1/3/7/8): same root, `node test/browser.js device` reuses M-16's protected launcher, readiness, offline Ubuntu suite and cleanup, not a new UI scenario. Use a fresh isolated stage and disposable database only; refuse occupied ports, never displace the live store. Both stored bindings work past the local cap. Alice targeting Bob, missing or revoked grants and unadmitted authors produce zero HTTP calls. A failed operation leaves browser access intact. Fail nonzero on wrong binding or leaks; close owned listeners on all exits, including dropped replies, and retain only safe stage/results.
- §6 live scratch evidence (INV-3/4/7/8): planned `node test/probe-evidence.js` from a fresh `homeserver-dev` Node 24 stage under `~/arena/c2/c2-UUID/`, staged via trusted SSH from the isolated worktree, remove stage even on failure. Use unauthenticated GET only at `https://api.github.com` for the two fixed repositories. Compare branch heads, commit attribution, message, sole changed path and exact decoded bytes with §3 and the reported commits. Exit nonzero with safe reason on unavailable or conflicting evidence; exercise a mismatching response offline via the same loopback double. Record results alongside the original stored-grant, default-tip, denial and repeat-stop observations, distinguishing reported from independently checked facts. No live pass without all three original calls accounted for.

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
