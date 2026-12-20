# archon-lite
Sessions v0.1 is a single-user text conversation app for Windows. Use Node.js 24 and an existing local Copilot sign-in. From the repository root:

```sh
npm ci
npm start
```

Open **http://127.0.0.1:4201** in Edge. Choose New task, send a message, and return via Recent to see the reply or add a follow-up. Closing the browser does not stop the queue. After an unexpected shutdown, restart with `npm start`: queued tasks continue; interrupted messages must be resubmitted deliberately.

History is stored in `.archon-lite.sqlite` in your home directory. Run only one instance. Copilot receives the current text and prior successful turns in this conversation. Tools are disabled. The app rejects serialized context over 16 KiB rather than shortening it. Use New task to start over. Do not enter secrets.

## Checks

Stop the app first. All checks that serve HTTP require exclusive use of port 4201.

- `npm test` — offline architecture, SQLite, SDK boundary and HTTP checks with a deterministic SDK fixture.
- `npm run edge` — Windows headless Microsoft Edge, disposable profile and database, deterministic return and restart recovery.
- `npm run live` — separate Windows demonstration using the real SDK and existing local authentication. Sends only a generated synthetic label and a recall question. No simulated fallback.

Both browser commands accept `-- --force-failure` to exercise cleanup before sending messages. Rerun without that flag to verify recovery.

See the [current design](docs/design-docs/design.md). The [longer-term target](docs/target/README.md) is a local-first harness running on Ubuntu Server over LAN or Tailscale HTTPS. This version is loopback only.
