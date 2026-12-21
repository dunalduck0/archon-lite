# Repository map

## Documents

- [Active design](docs/design-docs/design.md): scope, component responsibilities, authority, invariants and user scenarios.
- [Decisions](docs/versions/decisions.md): recorded approvals, including [author-bound Copilot access](docs/versions/decisions.md#v19).
- [Plan](docs/exec-plans/active/plan.md): assignments, dependencies, verification and progress.
- [PR workflow](docs/pr-workflow.md): local-only rules for this arena task.
- [README](README.md): starting point and longer-term deployment goal.
- [Target index](docs/target/README.md), [design](docs/target/design-v1.0.md) and [UI](docs/target/ui-v1.0.md): immutable destination.
- [Sibling UI](docs/design-docs/ui-v1.0.md): use the immutable UI for relative design and screenshot references.
- [Edge probe](docs/design-docs/edge-ssh-probe.md): browser evidence and limits.
- [Version report](docs/versions/report.md): demonstrated outcomes and remaining gaps, not authorization to repeat live actions.

## Retained scope

- [v1.19](docs/versions/design-v1.19.md): shared-entry prompt returned omitted. Published as `905d3c4`; do not repeat.
- [v1.18](docs/versions/design-v1.18.md): permission prompt returned mismatch. Published as `5bba1e3`; do not repeat.
- [v1.17](docs/versions/design-v1.17.md): failed required check. Done as `8a4da1b`; do not observe again.
- [v1.16](docs/versions/design-v1.16.md): parented-head pull request. Done; do not open another.
- [v1.13](docs/versions/design-v1.13.md): askpass branch push. Done; do not repeat.
- [v1.12](docs/versions/design-v1.12.md): stored repository tool. Done; do not repeat.
- [v1.11](docs/versions/design-v1.11.md): authenticated repository read. Done; do not repeat.
- [v1.10](docs/versions/design-v1.10.md): author-bound git checkout. Stopped; do not retry.
- [v1.9](docs/versions/design-v1.9.md): author-bound Copilot client and one confined file.
- [v1.8](docs/versions/design-v1.8.md): failed-check repair and shared budget.
- [v1.7](docs/versions/design-v1.7.md): probe review and merge.
- [v1.6](docs/versions/design-v1.6.md): probe pull requests.
- [v1.5](docs/versions/design-v1.5.md): author-bound scratch probe.
- [v1.4](docs/versions/design-v1.4.md): device-flow sign-in.
- [v1.3](docs/versions/design-v1.3.md): live text checks.
- [v1.2](docs/versions/design-v1.2.md): continuity.
- [v1.1](docs/versions/design-v1.1.md): Sessions home.
- [v0.9 baseline](docs/versions/design-v0.9.md): retained flows, contracts and prior modes.
- [Handoff](docs/versions/plan-v0.3.md#progress-log) and [recovery](docs/versions/plan-v0.4.md#progress-log): historical session evidence.
- [Artifacts](docs/versions/plan-v0.6.md#progress-log) and [isolated checks](docs/versions/plan-v0.7.md#progress-log): historical file and container evidence.
- [Delivery](docs/versions/plan-v0.8.md#progress-log) and [admission](docs/versions/plan-v0.9.md#progress-log): simulated evidence only.
- [Isolated text](docs/versions/plan-v0.2.md#progress-log): earlier smoke evidence, not shared authentication.

## Layout

<!-- The repository's folders and what each one holds. Only `code-feature` maintains this section: it updates it to match the folders before publishing each milestone. No other agent edits it. -->

- `src/web/` — loopback HTTP, protected LAN HTTPS, GitHub device-flow page, operator startup and private fixture socket, bookmarkable Sessions home, cross-tab live acceptance recovery, queue and attempt history, shared responsive sidebar, simulated PR dropdown, checked Markdown and isolated file views.
- `src/identity/` — simulated OAuth candidates, GitHub device-flow exchange, browser access, one PostgreSQL grant per admitted user, attribution checks, the one-time recorded repository import, one askpass push of a fresh local branch, one public-fetch parented askpass push of `c2/v115-probe`, one pull request from that existing head, and one pinned required-check classification that does not review, update-branch, or merge.
- `src/sessions/` — submission validation, queue, conversation context, confined files, private revisions, isolated checks, synthetic delivery policy, the guarded stored-repository prompt, the guarded branch push, the guarded parented push, the guarded parented pull request, the guarded failed-check stop, and the guarded v1.18 permission write.
- `src/store/` — PostgreSQL ownership, membership, browser revocation, isolation suspension, SDK and repository bindings, write-once repository evidence, distinct push claims, distinct parented claims, distinct parented-pull claims, distinct permission attempts, fenced receipts, checkpoints, independent operator simulator, reserved paths and recovery.
- `src/model/` — text-only Copilot SDK boundary, final live prompt and reply checks, interactive synthetic clients, shared fixture session identity, file and stored-repository tool callbacks, and the v1.18 ask/deny permission gate.
- `test/` — offline checks, device-flow protocol double, SDK fixture, disposable PostgreSQL and container integration, SSH deployment, protected backup and restore commands, rollback and capacity measurements, remote Edge launchers, native-tab history, stored-repository rehearsal, loopback receive-pack and upload-pack fixtures, branch-push rehearsal, parented-push rehearsal, probe-pull rehearsal, parented-pull rehearsal, failed-check rehearsal, permission-callback rehearsal, and isolated live restart proof with in-memory SDK request and reply comparisons.

## Environments

- [Active scope](docs/design-docs/design.md#1-purpose-and-scope): retain earlier tests; do not retry the stopped checkout, the completed repository read, the completed stored prompt, the completed askpass push of `c2/v113-probe`, or the rejected v1.14 create; the Edge sign-in proof is done and out of this version: unauthenticated denial HTTP 403, the sign-in page, and a device-code screen; code `1C6C-F398` was approved; the grant for `dunalduck0` / `51274745` is stored, unexpired, and not revoked; do not issue another code; do not copy the grant to Windows; `c2-grants-db` stays up; do not open that pull request, rewrite `a51560c77551d02f0d93816a937599da1b2da8c9`, or force-update that branch; the parented push is done and must not be repeated: `c2/v115-probe` at `cc04307d00ff51b0973c8a08786ac66c7e94b86e`, parent `8b25cfc8ec8ac616a28bc7d6246f6d262104a128`; a credentialed fetch, a prompt-free push, or a lost response was not retried; the parented-head pull request is done as [dunalduck0/archon-lite-arena#25](https://github.com/dunalduck0/archon-lite-arena/pull/25) and must not be opened again; v1.17's observation of the failed required `test` check on `cc04307d00ff51b0973c8a08786ac66c7e94b86e` is done as `8a4da1b` and must not be repeated; #25 stays open; do not review, merge #25 or #19, push, update-branch, edit `c5-live-15fba013.test.cjs`, or change settings, rules, or workflows; no pull request in `dunalduck0/archon-lite`; no Bob prompt, push of `main`, device code, new token channel, grant copy, or product fake-GitHub option. v1.18 is published as `5bba1e3`. Its one permission prompt returned `mismatch` and must not be repeated. v1.19 is published as `905d3c4`. Its one Alice prompt returned `omitted`: the SDK responded, the permission callback asked, and `write_shared_entry` was not invoked. That is a stop, not a committed entry and not a product pass. Do not send a second prompt. Do not invent that entry. Do not repeat the v1.9, v1.12, or v1.18 prompts. v1.20 adds a Sessions/Memory read of one shared entry by stored id. No new model tool, Copilot prompt, GitHub write, git operation, device flow, or browser screen. A known id attributed to the bound author returns the stored body, author, and source run. An unknown id, a cross-author entry, or a missing author binding returns none and writes nothing. A missing binding makes zero SDK and zero GitHub calls. A query by author with no search term returns only committed entries. Retrying a read does not create or update an entry and cannot stop, resume, claim a turn, or change run state. The read does not receive a grant. Offline and synthetic proof only. v1.20's live result is none, because no prompt is sent. If a test would send a prompt, stop. Alice is at GitHub's 10-token limit. A new sign-in is only for GitHub HTTP 401, and only after the coordinator says the user is present. The user is not present for a new sign-in. Do not issue a device code. Alice targeting Bob makes zero git calls and zero GitHub calls. A missing grant makes zero client calls. A 401 stops that author.
- [Windows development](package.json): Node 24, offline tests and headless Edge with separate profiles for retained protected proof.
- [Ubuntu CI](.github/workflows/ci.yml): Node 24, `npm ci` and `npm test --if-present`, database-independent and offline.
- [Offline boundaries](docs/design-docs/design.md#author-bound-git-checkout): tests may inject a base URL, loopback double, client factory and git spawn; no product fake-client or fake-GitHub option.
- [Deployment](test/remote.js): only `homeserver-dev`, Ubuntu 26, Node 24; trusted SSH, fresh `~/arena/c2/c2-UUID/`, `src`, `test` and package manifests only.
- [Isolation](test/database.js): `c2-` names, ports 4200–4299, rootless Docker ≤1 GB per container; only disposable synthetic test data on free loopback 4203–4299.
- [Live store](docs/design-docs/design.md#4-system-invariants): leave Ubuntu `c2-grants-db` running at `127.0.0.1:4202`; never export grants.
- [Web proof](test/browser.js): loopback backend or direct pinned `https://192.168.1.55:4201` with random per-run `X-C2-Key` via SSH on every LAN request; that header is not identity; no tunnels.
- [Edge proof](docs/design-docs/design.md#headless-edge-proof): done and out of this version. Unauthenticated denial HTTP 403, the sign-in page, and a device-code screen. Code `1C6C-F398` was approved. The grant for `dunalduck0` / `51274745` is stored, unexpired, and not revoked. Do not issue another code. Do not copy the grant to Windows. `c2-grants-db` stays up. Do not add a browser screen, a live SDK tool call, or a token display. The user is not present for a new sign-in.
- [Repository read](docs/design-docs/design.md#authenticated-repository-read): already recorded branch `main`, SHA `95c1b492b4fe038317ae32aaa50712eefe0011e2`, and `README.md` accepted by entry name. A second sequence is forbidden. Do not unpack. Bob is not read live.
- [Stored repository tool](docs/design-docs/design.md#stored-repository-tool): already demonstrated on the Ubuntu host; do not repeat that prompt; do not copy the grant to Windows; the tool makes zero GitHub calls.
- [Branch push](docs/design-docs/design.md#author-bound-branch-push): done; do not repeat the push of `c2/v113-probe`; do not copy the grant to Windows; do not replay `51274745 bare stopped` or `51274745 revised stopped`; a prompt-free push or a lost response is not retried.
- [Parented probe push](docs/design-docs/design.md#author-bound-parented-push): done; do not repeat the push of `c2/v115-probe` at `cc04307d00ff51b0973c8a08786ac66c7e94b86e`, parent `8b25cfc8ec8ac616a28bc7d6246f6d262104a128`; do not copy the grant to Windows; a credentialed fetch, a prompt-free push, or a lost response is not retried; a 401 stops that author; no device flow; do not open the rejected pull request.
- [Parented-head pull request](docs/design-docs/design.md#author-bound-parented-pull-request): done as [dunalduck0/archon-lite-arena#25](https://github.com/dunalduck0/archon-lite-arena/pull/25); do not open another from `c2/v115-probe` at `cc04307d00ff51b0973c8a08786ac66c7e94b86e`; do not copy the grant to Windows; HTTP 422 is not retried and is not sign-in; Alice targeting Bob makes zero HTTP and git calls.
- [Failed required check](docs/design-docs/design.md#failed-required-check): the required `test` check on `cc04307d00ff51b0973c8a08786ac66c7e94b86e` completed failure; the head is one commit ahead of `main` and zero behind, so update-branch is not the remedy; that observation is done and must not be repeated; #25 stays open; do not review or merge; a running check would wait, and this one is not running; a 401 stops Alice; no device flow.
- [Permission callback](docs/design-docs/design.md#permission-callback): the one Alice prompt returned `mismatch` and is published as `5bba1e3`; do not repeat it; do not copy the grant to Windows; no second prompt; no device flow.
- [Shared memory entry](docs/design-docs/design.md#shared-memory-entry): the one Alice prompt returned `omitted`; the SDK responded, the callback asked, and the tool was not invoked; that is a stop, not a committed entry; do not send a second prompt; do not invent the entry; do not copy the grant to Windows; no device flow; no GitHub write.
- [Memory read-by-id](docs/design-docs/design.md#memory-read-by-id): Sessions/Memory read of one shared entry by stored id; no new model tool, prompt, GitHub write, git operation, device flow, or browser screen; a known id attributed to the bound author returns the stored body, author, and source run; an unknown id returns none and writes nothing; Alice cannot read a Bob-only entry and Bob cannot read an Alice-only entry; a missing author binding makes zero SDK and zero GitHub calls; a query by author with no search term returns only committed entries; a read retry does not write and cannot change run state; the read does not receive a grant; offline and synthetic proof only; live result is none because no prompt is sent; if a test would send a prompt, stop.
- [Live boundary](docs/design-docs/design.md#author-bound-git-checkout): the bare-URL clone of `https://github.com/dunalduck0/archon-lite-arena.git` and the revised askpass clone into `c2-v110-` on Ubuntu both stopped; do not retry either; those clones are not proof; the completed read is not a git checkout; no Bob clone and no askpass retry; record 401 and stop that author; no device flow.
- [Artifact and Markdown proof](docs/versions/plan-v0.6.md#milestones): Ubuntu integration and Windows Edge commands and expected outcomes.
- [Container proof](docs/versions/plan-v0.7.md#milestones): isolated non-root checks with pinned image, no network, secrets or host fallback.
- [Deployment and restore](docs/versions/plan-v1.0.md#milestones): retained protected operator modes, measured capacity, recovery and cleanup.
- [Verification](docs/exec-plans/active/plan.md#test-approach): current checks and owned cleanup on every exit; historical modes are not live permissions.
