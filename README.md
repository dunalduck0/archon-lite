# archon-lite
Compact, local-first, Linux-first coding-agent harness running 24/7 on Ubuntu 26 Server (sessions-only), accessed via browser over LAN / Tailscale HTTPS.

Each version's working design lives at `docs/design-docs/design.md` and grows toward the read-only v1.0 target in [`docs/target/`](docs/target/README.md).

## Running locally

Requires Node.js 24+. By default the server binds to loopback `127.0.0.1:4301` and uses the deterministic offline adapter stand-in when no live Copilot token is configured:

```bash
npm start
```

Open `http://127.0.0.1:4301/` in Microsoft Edge.

### Configuration environment variables

- `HOST`: Listen address (default: `127.0.0.1`).
- `PORT`: Listen port (default: `4301`; use ports in `4300–4399`).
- `ARCHON_COPILOT_MODE`: Optional `"offline"` or `"live"`. Without a token, startup selects `"offline"`. Setting `"live"` without `ARCHON_COPILOT_TOKEN` fails explicitly (host login fallback is disabled, `useLoggedInUser: false`).
- `ARCHON_COPILOT_TOKEN`: Explicit GitHub token for live `@github/copilot-sdk` runs.

## Development and verification commands

```bash
npm ci
npm run typecheck
npm test
npm run test:e2e
```

`npm test` runs offline architecture, core, and loopback HTTP/SSE tests without launching a browser (matching `.github/workflows/ci.yml`). `npm run test:e2e` launches Playwright headless Microsoft Edge (`channel: "msedge"`) against a fresh disposable user-data directory on a loopback port in `4310–4329`.

To verify a clean offline install once your npm cache is populated:

```bash
npm ci --offline
```
