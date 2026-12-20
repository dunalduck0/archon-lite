# archon-lite
Compact, local-first, Linux-first coding-agent harness running 24/7 on Ubuntu 26 Server (sessions-only), accessed via browser over LAN / Tailscale HTTPS.

Each version's working design lives at `docs/design-docs/design.md` and grows toward the read-only v1.0 target in [`docs/target/`](docs/target/README.md).

## Arena c4: Windows localhost chat

Requires Node 24 or newer, Windows, and the authenticated `copilot.exe` 1.0.129 on `PATH`. The project pins `@microsoft/copilot-sdk` 2.0.13-preview.3; this official preview supports the installed CLI's protocol 4. The older `@github/copilot-sdk` stable package supports only protocol 3.

```powershell
npm ci --cache .\node_modules\.cache\c4-npm
npm start
```

Open the exact `127.0.0.1` URL printed on startup. The server prefers port 4401 and stays in 4400–4499. Stop it with Ctrl+C. Tabs share a single conversation, and restoring a pending turn does not send the prompt again. If Copilot is missing, unauthenticated, or cannot be safely restricted, the app reports unavailability without a fallback. A timed-out or uncertain turn keeps visible history but discards model context. Only your next explicit submission starts a fresh context.

The app keeps its transcript in memory. The CLI/SDK was observed writing synthetic conversation content to a local event log inside the disposable runtime directory. The app removes that directory when it retires the runtime during normal cleanup. An abrupt termination may leave it behind. Copilot service-side retention was not verified.

### Verification

```powershell
npm run gate                 # Credential-free typecheck and deterministic HTTP and lifecycle tests
npm run test:edge            # Windows: deterministic app fixture in fresh headless Microsoft Edge
npm run verify:restrictions  # Windows: production restriction readback without using login or sending a prompt
npm run verify:live          # Windows: authenticated synthetic first reply and contextual follow-up
```

The restriction check reads back the empty tool and MCP registries, manual permission posture, and non-Git workspace from the actual CLI. It exercises the configured denial callback directly; it does not observe a permission request from the CLI. The live runner uses only synthetic text and is separate from the credential-free gate.
