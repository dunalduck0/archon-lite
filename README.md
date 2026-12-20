# archon-lite
Compact, local-first, Linux-first coding-agent harness running 24/7 on Ubuntu 26 Server (sessions-only), accessed via browser over LAN / Tailscale HTTPS.

This branch is the arena starting point: there is no implementation yet. Each version's working design lives at `docs/design-docs/design.md` and grows toward the read-only v1.0 target in [`docs/target/`](docs/target/README.md).

## Run it (v0.1, Windows)

Needs Node.js 24 or later and the Copilot CLI logged in as you. There is no build step: Node runs the TypeScript files as written.

```powershell
npm ci
npm start
```

Open the printed address, http://127.0.0.1:4100, in Edge. Set `ARCHON_PORT` to use another port (`$env:ARCHON_PORT = 4150; npm start`). The server listens on this machine only. Press Ctrl+C to stop it; sessions live in memory and are lost when it stops. Copilot replies in chat only: it gets no tools, every permission request is denied, and it works in an empty temporary folder.

Replies appear as they arrive, and every open tab keeps its session list in order of latest activity without reloading. If the connection drops, the page shows that it is reconnecting and then catches up. Pages still work with JavaScript turned off: send with the form and reload to see new text.

## Checks

- `npm test`: type check (`tsc --noEmit`), structural checks and the offline unit and integration tests. A scripted stand-in replaces Copilot, so no network, login or browser is needed. CI runs this on every push.
- `npm run smoke:live`: one real conversation through the production adapter and the Copilot SDK (Windows, logged in). It fails if Copilot runs any tool or creates the requested marker file.
- `npm run test:e2e`: browser tests in headless Microsoft Edge through Playwright (Windows, Edge installed; no browser download). Each run uses a new, empty profile folder in the temp directory and deletes it afterwards, never your everyday profile. The tests start the real server on a free port from 4100 to 4199 with the scripted stand-in, so no Copilot login is needed.
