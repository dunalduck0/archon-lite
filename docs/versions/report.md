# Arena c2 release evidence

Times are Pacific, 2026-12-20. Counts use PowerShell Measure-Object -Word on the snapshots.

## v0.1 | 00:35:25–00:46:06 | Windows conversation | 529 design / 692 plan words

SQLite-backed new sessions, follow-ups and browser-independent FIFO work. Windows Node 24 and 26 and Ubuntu Node 24: 9/9 tests each. Playwright headless Edge on Windows: `npm run edge` passed return, interruption and queued recovery; `npm run live` passed real Copilot SDK reply and synthetic recall. Forced failures exited 1 and reruns passed. No service left running.

No release blocker. Direct Ubuntu tests, not hosted CI. Deferred server deployment, shared identity, repository work and Stop/Resume. Live GitHub writes, OAuth registration and public TLS remain unproven throughout unless explicitly noted.

## v0.2 | 00:46:29–00:58:11 | Ubuntu PostgreSQL | 717 design / 940 plan words

Replaced SQLite with PostgreSQL 17 and an exclusive worker. `npm test` 5/5 on both machines; `npm run remote -- postgres` 7/7 plus persistence, competing ownership and restart checks. Playwright headless Edge connected directly to Ubuntu over HTTPS. Forced failure then `npm run edge` passed, including a unique prompt independently read from PostgreSQL, closed-page completion and app/database restart. `npm run live` passed real Ubuntu SDK reply and recall. No c2 containers or listeners left.

SSH forwarding was prohibited, resolved with coordinator-approved direct LAN binding, temporary pinned certificate and per-run header. Not a production login. No SQLite import. Deferred shared access, Stop/Resume and repository work.
