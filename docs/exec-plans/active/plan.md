# Archon-Lite v1.4 — GitHub device-flow sign-in

**Goal:** Deliver [§6 sign-in and durable author grants](../../design-docs/design.md#6-user-scenarios) without exposing GitHub tokens. Retain earlier behavior and tests; prior evidence is linked below.

## Execution policy

One local handoff after explicit implementation approval. Direct verification only under [Environments](../../../AGENTS.md#environments). No workflow invocation, Git actions, secret commits, PRs on `dunalduck0/archon-lite` or elsewhere, reviews, `ask_user`, scratch writes, live SDK tool calls or target/archive edits. No real flow or user code before coordinator confirmation of user presence; neither is needed here. No conformance or live Alice/Bob grant claim.

## Test approach

Offline Node: real Identity protocol and authorization policy, existing import and regression checks. Substitute only GitHub's device, token and authenticated-user responses via a test-only loopback base URL and time for polling/expiry. Reuse that protocol double in the protected Ubuntu test deployment, never as a product option or live fake. Integrate real Web, Identity, Sessions and PostgreSQL for persistence, concurrency and recovery; use Windows Edge for browser boundaries. Keep earlier stand-ins and isolated text smoke separate.

## Roadmap

```mermaid
flowchart TD
  subgraph Access["Verified account and durable access"]
    M-16["M-16 GitHub device-flow sign-in"]
  end
```

## Milestones

### M-16 — GitHub device-flow sign-in

**Depends on:** None. One end-to-end result: the issuing browser, admitted identity and committed grant must agree.

**Owns:** `src/identity/index.js` (protocol, admission and grants), `src/store/access.js` and `src/store/index.js` (private persistence and fences), `src/sessions/index.js` (author checks and client retirement), `src/web/` (startup, routes and page), `README.md` (product versus test startup), `test/policy.test.js` (offline), planned `test/device.js` (shared protocol double), `test/browser.js`, `test/remote.js`, `test/database.js` and `test/fixture.js` (protected proof).

**Work:**

1. First prove the unverified test path: extend the existing Edge → remote → database → fixture harness with a planned `device` mode. Run the same Identity exchange offline and on Ubuntu against the double, including a refused endpoint with no external retry. Confirm the harness fails on missing issuance or a generated leak in memory, reports only a safe stage and cleans up. Never send provider payloads through SSH or assertion diffs.
2. Web → Identity → GitHub (INV-1/7/8): wire a product startup independent of `fixtureIdentity` and `singleUserSmoke`. Use [§3 device flow](../../design-docs/design.md#github-device-flow) endpoints, public `Ov23lir7EqEd0valI9UY`, `read:user repo`, no secret or refresh. Identity alone exchanges device and access tokens. Web polls Lite and retains theme and member controls. Apply the user-approved code visibility proposal: only the initiating page gets the user code; discard pending state on expiry or completion and prevent replay.
3. Identity → PostgreSQL (INV-3/4/7/8): adapt `bootstrap`, `browserAccess` and locked membership transactions without pre-seeding numeric IDs. Bind `dunalduck0` (owner) and `dunalduck2` to IDs only from authenticated GitHub user responses, independent of arrival order. Gate expansion by owner approval and the ten-ID limit. Commit admission, one grant per user (approved replacement proposal) and opaque browser session consistently. Recheck membership for protected requests and live updates. Keep sign-out and worker browser expiry separate from explicit grant revoke; commit denial before retiring clients.
4. Sessions → Identity (INV-3/8): reuse author and stale-client fences for separate sign-in, Copilot and repository-write decisions on the same grant. Bind future operations to the verified author and [§3 scratch mapping](../../design-docs/design.md#github-device-flow), never the holder. No shared credentials, host login, `useLoggedInUser: true` or `COPILOT_GH_ACCOUNT_*`. No new Memory or Agent tools behavior.

**Done when:** From an isolated Windows worktree root select Node 24 (not default 26), run `npm ci` and `npm test`, then planned `node test/browser.js device --force-failure` and `node test/browser.js device`. Each launcher uses trusted SSH to run `npm ci --no-audit --no-fund` and `npm test --if-present` in a fresh `~/arena/c2/c2-UUID/` stage on `homeserver-dev` (Ubuntu 26, Node 24) before protected proof.

- Offline (§6 polling and expiry, INV-2/3/8): both suites pass including earlier regressions. JSON and form exchanges reach authenticated identity; `authorization_pending` continues, `slow_down` increases delay, `expired_token`, `access_denied` and HTTP failures stop safely. Missing or rejected grants deny only the affected operation without fallback or refresh. A local eight-hour cap does not by itself deny a stored grant or spend another code; GitHub HTTP 401 is the fresh-sign-in signal. Alice cannot write Bob's repository.
- Deployment (§6 protected access, INV-4/7/8): refuse occupied resources; require exclusive Lite ownership and ready rootless PostgreSQL on `127.0.0.1:4202`. Use `c2-` names, ports 4200–4299, no tunnels. Forced failure exits nonzero; clean rerun succeeds. Even on interruption remove owned processes, listeners, profiles, keys, stage, container and volume.
- Edge (§6 anonymous denial and code, INV-1/7/8): pinned `https://192.168.1.55:4201` rejects missing key (403); exact-origin per-run `X-C2-Key` admits the page but not anonymous session reads or updates. One **Sign in with GitHub** button shows `https://github.com/login/device` and the double's code only in the initiating tab. No browser polling of GitHub, reusable expired/completed flow or provider token in browser, logs or evidence.
- Same deployment (§6 admission, sign-out, restart and revoke, INV-1/3/4/7/8): correlate with private PostgreSQL without exporting grants. Outsider sees denial only, no session or grant; non-owner approval fails and a last-place race stops at ten. Admitted completion returns only an opaque session credential; repeat replaces just that author's grant. Sign-out ends only that session. Separate worker and database restarts preserve grants, not replaced-worker sessions. Revocation survives restart; failed persistence cannot trigger retirement, and retired clients cannot act.

## Progress log

- [Prior log through M-15](../../versions/plan-v1.3.md#progress-log): retained home, recovery and redaction evidence, not GitHub authorization. Delivery and isolation (INV-5/6) retain [prior regression evidence](../../versions/plan-v0.8.md#progress-log).
- 2026-12-20 — PLAN UPDATED IN PLACE. M-16 designed, not enforced. Verified by source: fixture-only account lookup, locked admission, worker browser purge, explicit offline suite, SSH staging and Edge key scoping. Device-mode integration unverified; prove first above. Real provider behavior remains unverified outside this handoff.
- 2026-12-20 M-16 STARTED — arena/c2-astra — baseline 5523d051ce4f53b19c219e8d64f60f324c94b213 plus uncommitted design/plan/decision edits. Arena limit: do not invoke GitHub Actions `npm run gate`.
- 2026-12-20 M-16 verification — Node 24.24.0 `npm test` offline suite 29 pass. Red first: `githubSignIn` missing. Green: JSON and form device exchange, pending, slow_down, expired_token, access_denied, refused endpoint with no external retry, unadmitted denial, eight-hour cap, Alice cannot write Bob's repository. Ubuntu `node test/browser.js device --force-failure` exited 1 after `refused endpoint: pass` and owned cleanup. `node test/browser.js device` passed the sign-in page, missing-key 403, anonymous `/runs` 401, device-code screen, no browser call to GitHub token or user endpoints, leak check `absent`, and owned cleanup. Not run: deployment correlation of admission race, grant replacement, sign-out, worker/database restart and explicit revoke. Not DONE.
- DECISION: a provider token with no expires_in, or a longer expires_in, expires eight hours after issue because the design forbids refresh and requires that expiry to need a new sign-in.
- DECISION: `npm start` uses device flow unless `C2_OAUTH=standin`, which remains the fixture path, so product startup does not depend on stand-in accounts and earlier tests keep fixture identity.
- BLOCKER: simplification review blocked — arena contestant retains review
- 2026-12-20 M-16 DONE under the device-flow boundary. Node 24.24.0 `npm test` 29/29. Ubuntu `node test/browser.js device --force-failure` exited 1 after correlation pass and owned cleanup. `node test/browser.js device` passed correlation (`Admission, replacement, sign-out, restart and revoke: pass`), missing-key 403, anonymous 401, device-code screen, no browser call to GitHub token or user endpoints, leak check `absent`, and owned cleanup. No real device code issued. Live Alice and Bob grants remain outstanding.
