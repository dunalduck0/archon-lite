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

## Arena c4: Ubuntu HTTPS chat

On `homeserver-dev`, deploy under `~/arena/c4` without sudo. Use Node 24+, the installed arena CLI at `~/arena/c4/c4-tools/node_modules/.bin/copilot`, and the pinned SDK. Set these variables to absolute paths within the arena:

| Variable | Input |
| --- | --- |
| `C4_STATE_DIR` | Private `0700` directory for the durable transcript. |
| `C4_RUNTIME_DIR` | Separate private `0700` directory for disposable CLI state. |
| `C4_TLS_CERT_FILE`, `C4_TLS_KEY_FILE` | Owner-only TLS files; the certificate must identify `192.168.1.55`. |
| `C4_OPERATOR_SECRET_FILE` | Owner-only file containing a random web login secret. |

For the authorized arena only, set `C4_COPILOT_AUTH_SOURCE=arena-existing` as `copilot-dev` and leave `C4_COPILOT_LOGIN_DIR` unset. It uses the existing `gh` login through the official CLI, in place, without importing a token. The default `scoped` source instead needs its own private `C4_COPILOT_LOGIN_DIR`; that production login is not qualified.

Start with `node src/server/start-hosted.ts` (`npm run start:hosted` uses the same entry point; pass a contestant-local npm cache when using npm). Open `https://192.168.1.55:4434` over the LAN and sign in. Do not trust TLS broadly: the disposable Edge runner accepts only the supplied test certificate's SPKI. Stop the app with Ctrl+C or SIGTERM. Restart requires another web login; visible history returns, but Copilot context does not. A pending turn interrupted by restart is not replayed. Preserve the intended state directory and remove only owned disposable runtime data. [Release evidence](docs/versions/report.md) distinguishes live acceptance, local CLI logs, and unknown service retention.
