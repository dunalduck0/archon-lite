# Observe pull request delivery · v0.30

**Goal:** Deliver [flow 30](../../design-docs/design.md#30-observe-pull-request-delivery) without conferring delivery authority.

## Execution policy

Follow the [index](plan.md#execution-policy) and [Environments](../../../AGENTS.md#environments). Proxy approval includes the saved proposal and fresh exact account proof. Await implementation approval. Synthetic authority only; no real providers, consent, Git or PR operations.

## Test approach

Offline package checks exercise bounded transport, projection and HTTP isolation. Windows Edge covers localhost regression. Extend the paired headless Edge run over actual Ubuntu HTTPS and PostgreSQL for protected behavior, disclosure races and side effects. Substitute GitHub at fetch, the clock for expiry and the existing external SDK client for controlled regressions only.

## Roadmap

One independent [phase](plan.md#roadmap): the private response and the browser that clears it need the same held-response proof. No separate transport or harness handoff.

## Milestones

### M-30 — Observe pull request delivery

**Depends on:** None. The [shell checkpoint](oauth-shell.md#progress-log) supplies inputs, not review approval.

**Owns:** `src/web/oauth.{html,js,css}`, `src/server/{oauth-http,oauth-admission,start-oauth}.ts`, planned private `src/server/oauth-pr-observation.ts`; `tests/c4-hosted-{oauth,oauth-start,boundary}.test.mjs`, `tests/c4-http.test.ts`, `tests/c4-oauth-{controlled,supervisor,edge}.ts` and this log.

**Work:**

1. **Unverified — prove inputs and runtime first.** Match supplied `48b1c3c3a823a284d9c40cc751e3468f1afe0661` via `npm run candidate:id` at isolated source and fresh private Windows and actual Ubuntu stages: `134 files: f6f0bbd2bd810224d43dc89f67e342da0f44392bda94acae6d41f4ef6059bc73`. Check Node ≥24, installed Edge, strict SSH without forwarding, free ports and rootless image. Only if dependencies are missing use `npm ci --no-audit --no-fund` with private caches and public locked reads. Confirm unchanged controlled pair below fits bounds; stop on drift or failure. Show the absent explicit action fails the new check before product changes.
2. **Verified by inspection:** C-01 `chat-ui` → C-02 `local-web` → C-12 `oauth-admission` already carries the separate [flow 16](../../design-docs/design.md#16-check-repository-metadata) action. Reuse protected same-origin POST, private no-store disclosure, abort and literal UI patterns, not C-16's GET or permission projection (A-19). Only authorized OAuth detail accepts a PR number; strictly bound positive safe integer, no extra selectors, URL, account, repository or credentials. Suppress duplicate in-flight actions. Clear state and link on replacement, failure, authority loss, logout and navigation including history restoration; ignore late completions. Keep links inert until user navigation, without referrer or opener access. Preserve keyboard access and AA in both themes (A-30).
3. Reuse C-12's `repositoryMetadata` authority sequence, C-05 Session membership read, C-13 exact recovery and `oauthRepositoryBinding` with injected fetch. Before external calls validate browser/session, roster, membership, expiry, unique binding and exact grant generation. Require fresh matching numeric `provider.account` proof for this action only; no shared proof refresh. Recheck local authority including identical token, generation, binding, Session and proof under five minutes before PR GET and again before disclosure, guarding the final write against cancellation or expiry. No second provider proof. Deny lost authority privately without result (A-14).
4. Inside C-12 use only authenticated `GET https://api.github.com/repos/{owner}/{repo}/pulls/{number}` once, no redirects or retry. Reuse the metadata transport pattern for deadline through body consumption, byte cap, cancellation and strict decoding. Require exact `base.repo.id` and `base.repo.full_name` against `RepositoryBinding`, matching PR `number` and consistent `state`/`merged`. Construct `https://github.com/{owner}/{repo}/pull/{number}` only from verified coordinates. Never trust provider URLs or expose raw fields. Apply [A-31](../../design-docs/design.md#architecture-invariants) across UI, responses, diagnostics and storage.
5. **Verified harness:** controlled fetch, supervisor call allowlist, DB checks and Edge peer/logout barriers already exercise metadata. Extend them with distinct PR counts and held replies, keeping existing metadata counts and restart checkpoints intact. Bracket observation separately from fixture setup, deliberate revocation and fixed actions so unrelated activity cannot mask mutations.

**Done when:** From candidate roots require matching new `npm run candidate:id` before and after on source and both stages, zero exits and no required skips.

- **Flows 1, 12, 16, 30; A-14, A-19, A-31:** Windows and Ubuntu `npm run gate` and `node --check src/web/oauth.js`; Windows `npm run test:edge`. Prove mode isolation and strict input refusal. Exercise actual transport against synthetic responses including redirect, 404, rate limit, interrupted/oversized/stalled body, invalid encoding/JSON, mismatched identity, missing or contradictory fields and hostile URLs. Verify bounded cancellation, no retry and no provider text or returned URL disclosure.
- **Flows 12–13, 16, 29–30; A-14, A-18–A-19, A-30–A-31:** Serialize under `~/arena/c4` with disposable private c4 OAuth-only rootless `postgres:17-alpine` on `127.0.0.1:4435` (≤1 GB), fresh private `cert.pem` and `key.pem` outside checkout, `C4_OAUTH_REHEARSAL` unset. Ubuntu `node tests/c4-oauth-supervisor.ts --controlled "$C4_TLS_DIR"` (absolute TLS directory, 240 s). At `OAuth direct HTTPS ready` match digest and `https://192.168.1.55:4434`; pass run ID and SPKI as Windows `C4_OAUTH_RUN_ID` and `C4_TLS_SPKI`. Windows `node tests/c4-oauth-edge.ts --controlled` (210 s), two fresh disposable headless profiles direct with only test SPKI pinned. Require both completions:
  - Show `open/false` → **Open**, `closed/false` → **Closed**, `closed/true` → **Merged**, each with only the exact canonical link, even with hostile returned URLs. Check each requester's own binding including nonholder, peer isolation, accessible desktop/phone display and failure replacing success with **Unavailable** and no link. Inspect links without following them.
  - Deny anonymous, wrong-browser, nonmember, missing Session or binding before provider traffic. Failed or wrong account proof yields no PR GET. Hold replies across logout or grant change to prove server withholding; independently delay browser completion across navigation to prove clearing and no stale repaint. No replay after reload or restart.
  - Reconcile browser requests and controlled transport order: one fresh exact account check then one matching GET per admitted observation, no observation traffic otherwise. Compare DB state and write activity, storage, redacted diagnostics and SDK/metadata counts across success and failure. No observation-induced mutation, dispatch, external navigation or other calls. Retain existing controlled regressions without claiming live or runner evidence.

Abort both sides on failure; never widen deadlines. On every exit verify owned processes, profiles, listeners, DB/container/volume, TLS, caches and stages removed without disturbing unrelated resources. Retain only sanitized digest, stage, timings, counts, outcomes and cleanup status.

## Progress log

- 2026-12-21 — Planned M-30; prior matching digest and paired timings are historical evidence only.
- 2026-12-21 M-30 STARTED — dunalduck0-arena-c4-sol; proxy-approved checkout only, pre-change `48b1c3c3a823a284d9c40cc751e3468f1afe0661`.
- 2026-12-21 — Source and private Windows/Ubuntu stages matched `134 files: f6f0bbd2bd810224d43dc89f67e342da0f44392bda94acae6d41f4ef6059bc73`. Windows 26.13.0 gate 41/41 and headless Edge 159.0.4402.72 localhost passed; actual Ubuntu 24.24.0 gate 43/43 and OAuth JS syntax passed. Strict SSH without forwarding; free 4434/4435 and installed rootless `postgres:17-alpine` verified. The focused authorized-detail check failed for the missing explicit PR action.
- 2026-12-21 — The unchanged controlled pair exited zero on actual Ubuntu/PostgreSQL and direct SPKI-pinned Edge within 240 s / 210 s. Both runners verified cleanup.
- DECISION: The private POST uses only `{"number":<positive safe integer>}` as a literal decimal and allows no selection of repository, account or destination. The observation does not refresh shared proof or assert PR authorship, permission or delivery.
- 2026-12-21 — Controlled implementation candidate `135 files: f229ee349d01b35086c0fcf8f2dd41aee468c9c8beb0d503899276d807af2836` matched source and both stages before and after. `npm run gate` passed Windows 45/45 and Ubuntu 47/47, zero skips; OAuth JS syntax, Windows localhost Edge and actual Ubuntu legacy/fixture HTTPS mode isolation passed. Offline transport/admission covered interrupted, oversized and stalled bodies, cancellation, strict decoding, exact coordinates, missing binding/nonmember, and binding, generation, membership or proof loss during a held read.
- 2026-12-21 — Direct Ubuntu/postgres:17-alpine supervisor exited zero in 97.11 s and pinned headless Edge exited zero in 82.59 s. Five bracketed PR GETs each immediately followed one exact account proof; two failed/wrong proofs issued no GET. A sixth GET was held across second-tab logout and withheld. Real HTTPS refused anonymous, malformed, missing-Session and wrong-browser requests; canonical status/link display, requester isolation, failure clearing and delayed navigation/history clearing passed. No replay on restart; read-only bracket had identical rows, PostgreSQL write counters and browser storage, with metadata and fixed SDK regressions preserved.
- 2026-12-21 — Both disposable Edge profiles and each owned supervisor's app, DB/container/volume and control directory were removed. Verified Ubuntu 4434/4435 unbound; removed owned Windows and Ubuntu stages, TLS, archives and dependency caches. No real providers, Desktop chat/workspace, Git or PR publication, or hosted CI claim.
- BLOCKER: simplification review blocked — the implementation author model family could not be verified from runtime evidence. Controlled checkout preserved; no independent review or DONE recorded.
