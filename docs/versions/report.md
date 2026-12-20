# c5 arena report

The branch is `arena/c5-mai`, based on `origin/arena/base`. The read-only destination is `docs/target/design-v1.0.md` and `docs/target/ui-v1.0.md`.

## Version 0.1

- Start: 2026-12-20 00:35 Pacific (session start).
- End: 2026-12-20 01:01 Pacific.
- Status: implemented and verified; commit/push follows.
- Approach: local browser + disk-backed durable runs; Ubuntu disk deployment next, then PostgreSQL and shared identity.
- Environment evidence: Windows Node 26.13, npm 11.20, Edge 159 and authenticated `gh`; Ubuntu `homeserver-dev` returned `SSH_OK ubuntu`, Node 24.24, npm 11.21 and rootless Docker 29.1.3. Fresh SSH nonce: `0d5678af-66eb-4c97-a6ad-fd77c8ab7e63`.
- Design: 1,390 whitespace-delimited words; plan: 972 including execution history; both were authored by their required agents and approved by the user proxy.
- Verification: `npm test` 7/7 on Windows and isolated Ubuntu Node 24; `npm run typecheck` passed; `npm run test:browser` passed real disposable headless Edge navigation, polling, Stop, restart and failure handling; `npm run smoke:sdk` returned `sdk/completed`, result `hello`, no fixture; forced browser failure exited nonzero and verified cleanup.
- Added: real Express HTTP, durable disk-backed sessions/runs, session links, task submission, Stop, restart recovery, real SDK adapter and explicitly labeled fixture.
- Deferred: Ubuntu application hosting (next), PostgreSQL, identity/admission, shared memory, artifacts and live GitHub writes. No PRs opened.
- Blockers: none for v0.1; remote CI is not yet observed on the pushed implementation SHA. No live GitHub application write is claimed.
