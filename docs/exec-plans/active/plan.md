# Shared artifacts and Markdown v0.6

**Goal:** Bob can still open Alice’s report after another author adds one at the same path. Deliver [design flow 7](../../design-docs/design.md#7-shared-artifacts-and-markdown) for files and checked conversation Markdown while retaining flows 1–6.

## Execution policy

After explicit implementation approval, deliver one local change under [Environments](../../../AGENTS.md#environments). Keep shared rendering, confined reads and browser proof together: exposing raw files before proving isolation would break the redaction boundary. Direct Ubuntu and Edge tests; reviews optional. Contestant handles commits, release and publication. No PR lifecycle, new tools or live SDK changes.

## Test approach

Offline: extend import fixtures and exercise naming and rendering policy in Ubuntu CI. Ubuntu integration: real Web, Sessions, Model, Store, filesystem and disposable Docker PostgreSQL for admission, confinement and restart. Two Windows Edge profiles over pinned HTTPS for live updates, navigation and browser isolation. Substitute only deterministic OAuth and per-author SDK clients with explicit synthetic homes; intercept public destinations without contacting them. Keep `npm run live` separate.

## Roadmap

```mermaid
flowchart TD
  subgraph Shared["Safe shared reading"]
    M-06["M-06 Shared artifacts and Markdown"]
  end
```

## Milestones

### M-06 — Shared artifacts and Markdown

**Depends on:** None outstanding; [delivered baseline and prior progress](../../versions/plan-v0.5.md#progress-log).

**Owns:** `src/web/`, `src/sessions/`, `src/store/`, `src/model/`, `test/` including fixtures and launchers, `package*.json` (manifest and lock for established rendering libraries as needed and offline check selection), `README.md`.

**Work:**

1. First prove the unverified fixture and browser controls. Extend the existing controller to create distinct synthetic homes in staging, add files during a run and confirm different contents survive app/database restart. Demonstrate Edge observes a controlled new tab and detects an attempted off-origin request before the existing route aborts it, without forwarding the LAN key. Start with failing shared-tree and unsafe-rendering regression cases. Document selection, readiness and cleanup in `README.md`.
2. C-04/C-02, A-01–A-04: extend the injected shared SDK fixture only. Bind `session-state/<sdk-session-id>/files/` to the saved author and actual SDK sessions used by each run, not the holder, prompt, reply or browser. Reuse execution fences and cancellation; no new callback authority or live permissions.
3. C-02/C-03, A-02/A-03/A-05/A-06: merge all bound sources per Session. Use Store’s serialized mutations for durable unique display paths, never retargeting old links. Resolve mapped regular files within the destination roots at open time, excluding symlinks. Keep original file content out of application records, logs and model context. Preserve flow 6 for stored metadata.
4. C-01/C-02, A-03/A-05/A-06: reuse verified identity and polling for the Files panel, updates and new-tab `/sessions/<id>/files/<path>` views. Apply admission on each request, including cross-Session destinations. Keep unsupported binaries visible but inaccessible. Clear displayed data on sign-out.
5. C-01, A-01/A-04–A-06: implement [UI §§6–8, files only and conversation Markdown](../../target/ui-v1.0.md#6-session-page) with local rendering dependencies. Share the sanitized Markdown path, not the raw artifact exception, with checked conversation content. Preserve attribution, controls and fixed errors. Isolate static HTML with sandbox and CSP; separate deliberate navigation from automatic loads. Limit any import fixture allowances to needed Web dependencies.

**Done when:**

From an isolated Windows Node 24 worktree root after `npm ci`, run existing launchers serially. Reuse fresh SSH staging, occupied-port refusal, `npm start` checks, fixture `ready` and nonce confirmation. On success or failure remove owned services, homes, storage, profiles and staging; retain only sanitized evidence. Retain existing flows 1–6 checks (A-01–A-05). Planned flow 7 outcomes:

- `npm run remote -- postgres` runs `npm test --if-present` then `npm run test:postgres` on homeserver-dev. Offline (A-01/A-05/A-06): preserve SDK isolation and dependency direction; skip occupied suffixes, escape embedded HTML and permit only `http`, `https` and `mailto` Markdown links.
- Same Ubuntu integration (A-01–A-06): no fixture output from ordinary prompts or disabled fixtures. After handoff, simultaneous polls and restart, `report.md` and `report-2.md` still identify distinct originals; removal and later collisions cannot redirect a link. Reject signed-out, revoked and nonmember page, update and file access. Return “not found” for unmapped, removed, escaping, symlinked and unsupported files. Confirm original synthetic secret text only in source and dedicated view, absent from database, logs, conversation and SDK input.
- Windows `npm run edge -- --force-failure` exits nonzero at forced cleanup; `npm run edge` then passes against protected homeserver-dev HTTPS (A-03–A-06). Both profiles see the live collapsible tree alone in the panel, hover author/time, unlinked binary, new tabs including cross-Session links, Markdown and HTML Preview/Code, highlighted text and pictures. Checked conversation Markdown renders without restoring secrets. Verify sandbox restrictions, no scripts, forms, same-origin access, automatic external requests or application actions; user-followed public links target separate tabs. Confirm browser activity and absence of unintended writes independently in PostgreSQL.

## Progress log

- 2026-12-20 — PLAN UPDATED IN PLACE. M-06 designed, not enforced. Verified from source and archived evidence: shared author injection, checked history, lock-backed mutations, SSH staging, restart and two protected profiles exist. Web polls literal text; import checks restrict external packages and the Edge route aborts foreign requests. Unverified: isolated fixture homes across restart and observing popup/request attempts independently of route denial. Prove first in M-06.
- 2026-12-20 M-06 STARTED — arena/c2-astra
- DECISION: Select C2_FILES=fixture only with injected shared clients and a staged homes root. Use pinned Linux directory descriptors for confined reads. Keep SameSite=Strict; a user-opened sandbox tab receiving no cookie gets only a 401 shell and rechecks /me before retrying. Render UTF-8 text and PNG/JPEG/GIF/WebP; keep unsupported files unlinked.
- 2026-12-20 M-06 local source handoff — base fdd1294a142a10e8fa0a1ccece4071e48b6aa53f, C-01–C-04/A-01–A-06. Windows Node 24 npm ci and npm test 15/15; npm run remote -- postgres Ubuntu offline 15/15, integration 14/14 plus restart and artifact checks. npm run edge -- --force-failure exited 1 at forced cleanup; npm run edge passed both profiles, preview isolation, sign-out, cross-Session navigation and PostgreSQL checks. Services and storage removed. Syntax and git diff --check passed.
- BLOCKER: M-06 delivery only — assignment ends before commits. Contestant owns remaining reviews, exact-SHA verification and publication; no DONE claimed.
- M-06 DONE under direct arena verification; live single-user Ubuntu recall also passed.
