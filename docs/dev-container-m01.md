# M-01 First-Use Isolated Dev Container & Operator Sign-In Guide

## Operator sign-in configuration (no embedded credentials)

Configure these environment variables on the HTTPS deployment host before starting the server:

| Variable | Required | Description |
|---|---|---|
| `ARCHON_GITHUB_CLIENT_ID` | Yes | GitHub OAuth App client ID registered for sign-in only (no Copilot or `repo` scope). |
| `ARCHON_GITHUB_CLIENT_SECRET` | Yes | Protected OAuth client secret supplied by the operator at runtime. |
| `ARCHON_GITHUB_CALLBACK_URL` | Yes | Full callback URL (`https://<host>/auth/github/callback`; `https://` enforced when `NODE_ENV=production`). |
| `ARCHON_INITIAL_MEMBER_IDS` | Yes | Comma-separated pair of two distinct numeric GitHub user IDs (for example `10001,10002`). |
| `ARCHON_PG_HOST` | Yes | Private PostgreSQL host or socket path. |
| `ARCHON_PG_PORT` | No | PostgreSQL port (default `5432`). |
| `ARCHON_PG_USER` | Yes | PostgreSQL role for Identity's tables (`identity.*`). |
| `ARCHON_PG_PASSWORD` | Optional | Password if TCP auth is used in isolated tests (never committed). |
| `ARCHON_PG_DATABASE` | Yes | PostgreSQL database name. |
| `ARCHON_BIND_HOST` | No | Bind address (default `127.0.0.1`). |
| `ARCHON_BIND_PORT` | No | Bind port (default `3000`). |

## Running the M-01 one-server check from clean inputs (INV-2, INV-6)

### Recorded runtime, image, PostgreSQL, and dependency sources

- **Runtime:** Node.js `24.x` (`engines.node >= 24.0.0` in `package.json`).
- **Disposable PostgreSQL image:** `ghcr.io/dunalduck0/archon-lite/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30` (pinned by digest in `docker-compose.test.yml`, running with `tmpfs` at `/var/lib/postgresql/data` on an isolated non-production bridge network).
- **Dependencies:** Installed strictly from public `package-lock.json` via `npm ci --ignore-scripts --no-audit --no-fund`. Zero Archon code/schemas/containers, zero Azure services/SDKs/credentials, and zero private feeds (`INV-2`).

### Isolated non-root dev container command (Linux, no host fallback)

1. Verify Linux environment and start disposable PostgreSQL via `tests/integration/global-setup.ts` (`docker-compose.test.yml` with ephemeral `127.0.0.1:0:5432` port and `tmpfs` storage). If Docker or PostgreSQL is unavailable, the check fails closed — never fall back to host execution or a mock roster (`INV-6`).
2. Run the full M-01 admission check exercising the real `Web` -> `Identity` -> `identity.roster_members` PostgreSQL tables:

```bash
npm ci --no-audit --no-fund
npm run lint:arch
npm run lint
npm run typecheck
npx vitest run --project unit tests/unit/auth/admission.test.ts
npx vitest run --project integration tests/integration/admission/admission.test.ts
```

3. For a bounded, non-root one-shot container run (without mounting `/var/run/docker.sock`, host credentials, or sibling worktrees):

```bash
docker run --rm --user 10001:10001 --memory=2g --cpus=2 --network=none \
  -v "$PWD:/workspace:ro" -w /workspace \
  node:24-bookworm-slim \
  npm run typecheck
```

`tests/integration/admission/fixture.ts` is reusable by M-02 (roster contention) and M-06 (midstream denial).
