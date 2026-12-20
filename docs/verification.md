# Verification procedures

[Design](design-docs/design.md) · [UI](design-docs/ui.md) · [Plan and evidence](exec-plans/active/plan.md) · [Repository delivery](pr-workflow.md)

## Repository gate

Run at an isolated revision's root on the Ubuntu server, one non-interactive `ssh homeserver-dev '<command>'` invocation at a time. The owner supplies the revision and private directory; never run tests on Windows or use a deployed data directory. Require Node 24, Docker/Compose and access to the [pinned test image](../README.md). Run `npm ci`, `npm run check:linux`, focused commands, then `npm run gate`. CI uses `ubuntu-latest` and runs the gate on pushes and PRs. The owning session runs `npm run check:plan-log -- <base-commit>` with the actual base; CI also checks PRs and updates to existing main. Keep every previous log line unchanged.

Command key (same root, including planned additions):

- **Arch**: `npm run lint:arch && npm run test:arch`. **Unit**: `npm run typecheck && npm run test:unit`.
- **DB**: `npx vitest run --project integration tests/integration/storage`. **Box**: `npx vitest run --project integration tests/integration/sandbox`.
- Planned selectors, delivered with their first owners: **App**: `npx vitest run --project integration tests/integration/app`; **Auth**: `npx vitest run --project integration tests/integration/auth`; **Run**: `npx vitest run --project integration tests/integration/orchestrator`; **Mem**: `npx vitest run --project integration tests/integration/search`; **Host**: `npx vitest run --project integration tests/integration/deploy`.
- **Browser** (planned): `npx vitest run --project integration tests/integration/app/browser.test.ts`. From browser provisioning onward run `npx playwright install --with-deps chromium` after `npm ci` on an authorized test installation and in CI before the gate. Keep Chromium development-only. Use the same integration discovery and global setup, not a separate optional job.

Require exit zero and nonempty selected checks, including applicable failure paths. Verify denied operations cause neither disclosure nor unauthorized calls or durable changes. Never weaken architecture, credential, peer, migration or isolation coverage to admit new wiring. Preserve relevant diagnostics on otherwise valid examples, not incidental unknown-path failures.

## Worktree fixture

Extend the existing Compose guard and disconnected peer fixture, not a second product stack. The focused command owns the lifetime, including startup and shutdown. These extensions are planned.

1. Allocate a unique run, private state, temporary keys, synthetic accounts, SDK homes, worktrees and loopback endpoints. Keep the guarded Compose smoke database separate. Stage Node, the compiled module graph and locked runtime dependencies alongside peer PostgreSQL in the private disconnected fixture. Preserve shipped peer files, distinct bootstrap/migration/runtime identities and socket ACLs. Do not publish PostgreSQL or mount its socket. Exercise fresh and populated upgrades with checksum, grant, rollback, repeated migration and lost-commit readback.
2. Bound startup and shutdown independently. Require a matching lease and authenticated peer read before accepting process readiness. When Web lands, relay fixture HTTPS over isolated loopback/exec transport, require the correct sign-in response and complete normal OAuth and CSRF flows. No seeded browser identities, public test routes, production endpoint overrides or intercepted Lite responses. Only fixture origins can receive test traffic.
3. Drive real handlers, then disposable Chromium profiles. Correlate UI changes with independent committed events, file bytes, runner state and external call records. Use raw HTTP for traversal that browser URL parsing would normalize. For preview checks record automatic traffic separately from deliberate clicks to a controlled destination. Compare first paint, computed contrast and narrow layouts with the UI requirements, not pixel equality with reference screenshots.
4. For coding, stage trusted Git and a bare fixture remote. Only the isolated application fixture may gain verified run-private worktree and sealed-input mappings plus the dedicated rootless engine endpoint restricted to the runner. Match effective paths and identities on both sides. Neither the dev container nor the ordinary storage fixture gets that endpoint. Inspect the effective container before executing repository code.
5. Register cleanup on acquisition. On partial start, timeout, cancellation, crash or success, reap only owned children, browsers, relays, jobs, engines and containers; remove owned profiles, sockets, state and scratch. Bound lifetime even after disconnect. Prove one failed run leaves its concurrent sibling healthy and a fresh rerun clean. Fail on unverifiable cleanup. Retain only bounded sanitized phase, run identifier, status and diagnostic excerpts, never credentials, raw artifacts, DOM, traces or repository data.

## Continuity and external effects

Keep the following checks cumulative as callers land. Command keys expand above. Reuse one observation across applicable rows; these are expected results, not claims of availability. Do not infer a member-removal policy.

| Rule / contract | Positive case | Negative case | Command | Expected result |
|---|---|---|---|---|
| Owners · INV-2 | Build with public dependencies and permitted module imports. | Wrong SDK or database owner, cycle, deep import, Archon or Azure dependency. | Arch, Unit | Legal wiring passes; violation identifies rule, location and allowed alternative. |
| Peer and upgrade · INV-1, INV-4 | Stage shipped peer files; migrate populated catalog and reacquire lease. | Wrong UID, TCP fallback, changed checksum, interrupted upgrade or holder loss. | DB | Preserve data and immutable history; no extra grant, partial migration or stale commit. |
| Mask · INV-8 | Persist benign `tokenCount` alongside synthetic `HTTPAuthorizationHeader`, `HTTPPrivateKeyPem` and `APIAccessTokenValue`. | Split canary across chunks; force masking failure. | Unit, DB, App | Check events, cache, projections, logs and conversation; preserve counter, mask values or withhold. |
| Identity · INV-3, INV-7 | Two initial numeric accounts; approved expansion, current grants and refreshed client. | Race for last slot; substitute login name, replay OAuth state, swap grant or lose entitlement. | Auth, Run | At most ten admitted. No borrowed identity or host login. Service-specific refusal leaves unrelated client working. |
| Web · INV-1, INV-7 | Share history, bookmark filters and follow updates in two tabs. | Unadmitted direct URL, stale stream, forged sign-out, cursor gap. | App, Browser | No unauthorized bytes. Recover committed sequence once; sign-out ends only that browser login, not active or queued work. |
| Rendering · INV-1, INV-8 | Open unchanged Markdown, image and static HTML; click across sessions. | Unsupported binary, escaped path, misleading type, swapped link, active content or automatic remote resource. | App, Browser | No unsupported bytes, outside reads, script or automatic request. Keep artifact canary out of logs, database and chat. |
| Sessions · INV-1, INV-3, INV-4 | Change holder while a run waits; queue another task and restart. | Repeat request with different content, race Resume with queued work, deliver late answer after Stop. | DB, Run, Browser | Preserve author, FIFO and original acceptance. No unauthorized control, preemption or revival. |
| Fence · INV-3, INV-4 | Capture real handoff to SDK, tool or deferred effect and record already-sent outcome. | Race Stop or lease loss either side of handoff. | Run, App | No new sends after fencing; stale callbacks cannot commit progress. Sign-out is not a run fence. |
| Agent tools → Sessions or Memory · INV-1, INV-8 | Filter before limiting, retrieve bounded results and retry committed note or revision. | Forged actor, private data, raw SQL, stale execution or failed commit. | Run, Mem, DB | Only shared redacted data, one attributed effect, no run control or false acknowledgement. |
| Agent tools → Dev container · INV-6 | Recreate from trusted image, retained edits and sealed inputs. | Credential, control socket, other tree, private service, startup failure or resource overrun. | Box, Browser | Block unsafe launch or terminate owned workload only; never execute on host. |
| Agent tools → GitHub · INV-3, INV-4, INV-5 | For push, open, reply and merge compare durable intent, exact target, author and remote result. | Denied grant, definite rejection, lost response, crash before persistence or lookalike. | Run, App | Record confirmed effect once or block before further mutation; never infer success from similarity. |
| Sessions → GitHub · INV-4, INV-5 | Observe current head through CI, review, repair and approval with browser closed. | Repeated failure, fourth repair, changed head, unresolved thread or prohibiting rule. | Run, App, Delivery | Wait without holding capacity. Revalidate new head; block excess repair. Automatically request merge only for eligible tested SHA and report only GitHub-confirmed matching merge. |

## Live evidence

The workspace owner separately authorizes disposable accounts, a scratch repository, a private Ubuntu test instance and any reboot or remote mutation. Never run live commands from CI. The [Edge experiment](design-docs/edge-ssh-probe.md) is not application proof. Use the same root on Ubuntu. The SDK command exists but its expanded proof and the remaining commands are planned:

- **SDK**: `npx tsx tests/spikes/spike-1-sdk-oauth-resume.ts --live` with matching CLI and isolated homes.
- **Service**: `npx tsx tests/spikes/service.ts --live` provisions the test profile, reports verified HTTPS readiness, coordinates an owner-observed Edge session from Windows and checks reboot recovery. After an authorized reboot repeat the same command against its saved run to verify recovery and teardown. Require a disposable profile and a matching independently persisted change.
- **Identity**: `npx tsx tests/spikes/identity.ts --live` checks the two authorized principals through deployed sign-in, SDK and GitHub read paths without writes.
- **Restore**: `npx tsx tests/spikes/restore.ts --live` restores a disposable backup into separate private state with dispatch held.
- **Delivery**: `npx tsx tests/spikes/delivery.ts --live` drives the scratch change under actual branch protections. Humans supply only required external review decisions and authorize live effects.

Each driver owns preflight, bounded execution, automatic comparison, cleanup even on failure and a sanitized result. Refuse production targets, missing authorization, absent tooling and unmatched run identities before effects. Never count a recipe, simulated account or failed cleanup as a live pass.
