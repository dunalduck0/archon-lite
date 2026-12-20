# Archon-Lite design

**Version v0.4: GitHub sign-in for the owner, HTTPS only, and every conversation runs on its author's own Copilot credentials.** Each version grows this file toward the [v1.0 target design](../target/design-v1.0.md) and [UI design](../target/ui-v1.0.md); [v0.1](../versions/design-v0.1.md), [v0.2](../versions/design-v0.2.md) and [v0.3](../versions/design-v0.3.md) are kept in `docs/versions/`. Decisions are the user's. Anything marked **Proposal** came up in the design discussion; the user accepted every v0.1–v0.4 proposal.

## Scope and assumptions

The engineer opens https://192.168.1.55:4143 in Edge, accepts the self-signed certificate, presses **Sign in with GitHub** and comes back signed in, with their avatar and login at the foot of the sidebar. Their conversations, v0.3's included, now run on their own GitHub token, kept encrypted in PostgreSQL, instead of the host's login. Anyone else who signs in with GitHub sees only "not admitted". If Copilot rejects the token, that turn fails with a notice to sign in again, and the pages keep working.

### Decisions

- **Goal:** the target's Identity and INV-3 for one account, the owner: GitHub sign-in, HTTPS, and turns that run on their author's own credentials.
- **GitHub sign-in, owner only:** the GitHub OAuth web flow (authorization code) with `state` and PKCE (S256), returning to `/auth/github/callback`. Settings: `ARCHON_GITHUB_CLIENT_ID`, the client secret in the file named by `ARCHON_GITHUB_CLIENT_SECRET_FILE`, `ARCHON_GITHUB_OAUTH_URL` (default `https://github.com`) and `ARCHON_GITHUB_API_URL` (default `https://api.github.com`). After the token exchange, `GET /user` must return the numeric ID in `ARCHON_OWNER_GITHUB_ID`: admission is by that ID, never the login. Any other account sees only a "not admitted" page and gets no session. Admission is re-checked on every protected request and live stream. The roster, approval and the ten-account limit wait for v0.9; the users table is built so the roster can grow.
- **The access key is replaced:** the key, its form and its attempt limit (v0.3's C-06) are removed, and every mode, loopback included, requires sign-in. v0.3's `access_tokens` table gives way to browser sessions tied to a user. The cookie is `__Host-` prefixed, `Secure`, `HttpOnly` and `SameSite=Lax`; only its hash is stored, for 30 days. **Sign out** is a POST protected against cross-site forgery and ends only this browser's session.
- **HTTPS only:** Node `https` on 192.168.1.55:4143; plain HTTP on 4110 is retired. A self-signed certificate made with `openssl` on the host, SAN `IP:192.168.1.55`, lives in `~/arena/c1/data/tls/` (key 0600), named by `ARCHON_TLS_CERT_FILE` and `ARCHON_TLS_KEY_FILE`. Playwright uses `ignoreHTTPSErrors`.
- **Per-user SDK credentials:** the user's OAuth token is stored encrypted (AES-256-GCM, key in `<dataDir>/secret-key`, 0600, created on first start) with GitHub ID, login, avatar URL and update time. One Copilot client per user, with `useLoggedInUser: false` and `gitHubToken`; a changed token retires the old client before new work. Each conversation records its author and its turns run only on the author's client. Missing or rejected credentials fail the turn with a redacted, service-specific notice, never falling back to the host login. Copilot homes become `<dataDir>/copilot/users/<githubId>`: the existing `<dataDir>/copilot` moves once to the owner's, and the migration makes the owner the author of every existing session, so resume keeps working. `src/agent/copilot.ts` stays the only SDK importer; tokens are never logged or returned.
- **Stand-ins for operator-only steps:** there is no real OAuth app yet. Tests use an in-process **fake GitHub** (authorize, token and `GET /user`, with configurable users, so both the owner and another account are tested). Ubuntu runs an **OAuth stand-in**, the transient unit `c1-oauth-standin` on 192.168.1.55:4144: an authorize page with one **Authorize (stand-in)** button and a token endpoint, checking `client_id`, `redirect_uri`, `state` and PKCE, which hands out a real token read from `~/arena/c1/data/standin-token` (0600, written from `gh auth token` at deploy, never committed or printed). `ARCHON_GITHUB_API_URL` stays real there, so identity and the per-user client are proven live; only the app's redirect is stood in. GitHub is used read-only.
- **UI, kept small:** a sign-in page with one **Sign in with GitHub** button, the "not admitted" page, and the avatar and login at the foot of the sidebar opening a menu with **Sign out**. Themes wait.
- **Done means:** `npm test` (including "not admitted" through the fake GitHub) and Windows `npm run test:e2e` pass, and `npm run test:pg` passes in CI and on Ubuntu; deploy installs the certificate, the stand-in unit and the new settings; `npm run remote -- status` covers both units; `npm run test:remote` (Flow 4) and the deployed live smoke pass. Environments are in [AGENTS.md](../../AGENTS.md#environments).

### Carried over

The user kept these; the code, README and [v0.3 design](../versions/design-v0.3.md) hold the details.

- **Host and deploy (v0.2):** `homeserver-dev` (user `copilot-dev`, Ubuntu 26.04, Node 24.24, no sudo, systemd user manager with linger); `npm run deploy` ships the local commit into a release folder, switches the `app` symlink, starts the transient unit `c1-archon` and waits for `/healthz`. Arena rules: only `~/arena/c1/`, ports 4100–4199, `c1-` names, bind 192.168.1.55, never 0.0.0.0.
- **Chat (v0.1–v0.2):** a chat-only agent with no tools and an empty workspace, restart notices and resume, demonstrated in the [v0.2 report](../versions/report.md); [the Edge and SSH probe](edge-ssh-probe.md) demonstrated disposable headless Edge.
- **Database (v0.3):** PostgreSQL 17 as `c1-pg` in rootless Docker on 127.0.0.1:4132 only (volume `c1-pgdata`, password in `~/arena/c1/data/db-password`), `ARCHON_STORE=postgres|file` (Windows keeps `file`), forward-only migrations, an outage costing only logged saves, `npm run remote -- db up|status|stop|test`, and `npm run test:pg` in CI and on Ubuntu. The v0.2 import was demonstrated (see the report).

### Assumptions and boundaries

- **Trusted:** the operator with SSH to `homeserver-dev`, and the owner's GitHub account. **Untrusted:** every other GitHub account, everyone else on the LAN, other websites in the same Edge, answers from GitHub and the stand-ins until checked, the model's output and other contestants' containers.
- **The stand-in admits whoever reaches it:** while `c1-oauth-standin` runs, anyone on the LAN who can open ports 4143 and 4144 can press its button and is signed in as the owner, because the token it hands out is the owner's. That is weaker than v0.3's key and lasts until the real OAuth app replaces it.
- **Assumed, not demonstrated:** a token from a registered GitHub OAuth app is accepted by the Copilot SDK (the stand-in hands out the gh CLI's token); the host's gh login is the owner's account (deploy checks it); Edge keeps a `__Host-` cookie over plain HTTP on 127.0.0.1 (Flow 1 tests it).
- **Outstanding live proof,** recorded in `docs/versions/report.md`: the real OAuth app's authorize and token steps, and a real certificate (a domain with ACME).
- **Left to later versions** (see the target): repositories, worktrees and dev containers (v0.5); background runs (v0.6); PRs (v0.7–v0.8); members (v0.9); Memory, backups, operations (v1.0). Unscheduled: token refresh beyond "a rejected token fails the turn", themes, Markdown, sidebar sorting, restart after a host reboot.

## Component dependency diagram

```mermaid
flowchart TD
  Main --> Web
  Main --> Identity
  Main --> Sessions
  Main --> SDKAdapter["SDK adapter"]
  Main --> Store["Session store"]
  Main --> PgStore["Postgres store"]
  Main --> Import["Store import"]
  Web --> Sessions
  Web --> Identity
  Sessions --> SDKAdapter
  Sessions --> Store
  Sessions --> Identity
  Identity --> Store
  PgStore --> Store
  Import --> Store
  Import --> PgStore
  Deploy
  Standins["GitHub stand-ins"]
```

Sessions depends only on interfaces: the adapter's, the store's and Identity's token lookup; Identity only on the store's. Main picks the store and wires the rest; tests pass the scripted SDK, a memory store or temporary folder, and the fake GitHub. Deploy runs on Windows and reaches the host only over SSH and HTTPS. Nothing in `src/` imports Deploy or the GitHub stand-ins.

## Components and contracts

C-06 (Access) is retired with the access key; Identity is C-10.

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | Main | `src/main.ts` | `npm start`, the `c1-archon` unit; tests | `startServer({ host, port, tls?, dataDir, store, agent, identity, log }) → { url, close() }`. Adds the TLS pair and the GitHub and owner settings, all required, to v0.3's. **Proposals:** TLS is required on any host but 127.0.0.1, where `npm start` may stay plain HTTP; a GitHub URL may use `http:` only on 127.0.0.1 or `ARCHON_HOST`, for stand-ins. Before the adapter starts, if `<dataDir>/copilot` holds entries besides `users/` and the owner's folder is missing, Main moves them into `users/<ownerId>/` (0700) and logs one line; a failed move stops startup and a rerun finishes it. Every startup problem exits with one line naming the setting or file, never a secret. Shutdown is as in v0.3. |
| C-02 | Web | `src/web/` (static files in `src/web/static/`) | Main | Routes, Host and Origin checks (with the scheme served), `/healthz`, pages and streams as before. Open without sign-in: `/healthz`, `/static/*`, `/signin`, `POST /auth/github` and `/auth/github/callback`. Any other GET without an admitted session gets 303 to `/signin`, anything else 401 `Sign in first.` The callback sets the session cookie, or shows "not admitted" (403) or the sign-in page with a fixed reason. `POST /signout` needs this site's Origin and the form's anti-forgery token, else 403 and nothing changes. **Proposals:** a stream is checked when it opens, before each event and every 60 seconds, and closes once its browser session ends; the account menu is a `<details>` element; the content security policy allows images only from itself and `https://avatars.githubusercontent.com`, and any other avatar shows the login's first letter. |
| C-03 | Sessions | `src/sessions/` | Web, Main | As in v0.3, plus `create(prompt, authorId)` and an author on every record. **Proposals:** each turn asks Identity for the author's token and opens the conversation with it, so a new token applies from the next turn. No token fails the turn with notice kind `no-credentials`: "Your GitHub sign-in for Copilot is missing. Sign out, sign in again, then send again." A rejected one (`not-signed-in`) reads "Copilot did not accept your GitHub sign-in. Sign out, sign in again, then send again." |
| C-04 | SDK adapter | `src/agent/` (real one in `src/agent/copilot.ts`; stand-in in `test/support/`) | Sessions (interface only), Main | `openConversation({ resumeId?, user: { githubId, token } })`: one client per GitHub ID with `useLoggedInUser: false`, `gitHubToken` and home `<dataDir>/copilot/users/<githubId>` (0700). Errors as in v0.2; a token never appears in a log, record or error. **Proposal:** a changed token gets a new client for all new work and the old one stops once no turn runs on it; a live SDK session on the current client is reused, otherwise resumed. The live smokes pass the token from `gh auth token` on their machine, in memory only. |
| C-05 | Session store | `src/store/store.ts`, `src/store/file-store.ts` | Sessions and Identity (interfaces only), Main, Postgres store, Store import | Session operations as in v0.3, records gaining `authorId`. The token operations give way to `loadUsers()`, `saveUser({ githubId, login, avatarUrl, sealedToken, updatedAt })`, `loadBrowserSessions()` (unexpired), `addBrowserSession({ hash, githubId, expiresAt })`, which drops expired ones, and `deleteBrowserSession(hash)`; errors carry a code only. **Proposal:** the file store keeps these in `<dataDir>/identity.json` (0600, replaced atomically), reads a session file without an author as the owner's, and ignores the old `access-tokens.json`. |
| C-07 | Deploy | `scripts/` | `npm run deploy`, `npm run remote`, `npm run test:remote` | As in v0.3. **Proposals:** deploy creates, once, the certificate (`openssl`, P-256, SAN `IP:192.168.1.55`) and the stand-in's client secret `data/github-client-secret` (0600); rewrites `data/standin-token` from `gh auth token` under `umask 077` every time; stops with one line unless the host's `gh api user` returns the owner ID fixed in `scripts/ubuntu.ts`; then starts `c1-oauth-standin` and `c1-archon` on 4143 and probes `/healthz` over HTTPS, trusting only the deployed certificate, read over SSH. `remote -- status|stop|logs|restart` covers both units. |
| C-08 | Postgres store | `src/store/postgres-store.ts`, `src/store/migrations/` | Main, Store import | As in v0.3, implementing the new C-05. **Proposal:** migration 002 creates `users` (`github_id` bigint key, login, avatar URL, sealed token, `updated_at`) and `browser_sessions` (hash key, `github_id` referencing users, expiry, created time), drops `access_tokens`, adds `sessions.author_github_id` and, in the same transaction, sets it to the owner ID, passed to `openPostgresStore`, wherever it is empty. |
| C-09 | Store import | `src/store/import.ts` | Main | As in v0.3 for sessions only: it no longer imports tokens, and imported sessions get the owner as author. |
| C-10 | Identity | `src/identity/` | Web, Sessions (token lookup only), Main | `openIdentity({ dataDir, store, github, ownerId, log })` creates `secret-key` if missing and loads users and unexpired browser sessions into memory. `begin() → { authorizeUrl, signinCookie }`; `finish(callbackQuery, signinCookie) → { sessionCookie, user } \| "not-admitted" \| "failed"`; `check(cookie) → user \| undefined` (from memory, hashes compared in constant time, unexpired and admitted); `formToken(cookie)`; `signOut(cookie, formToken)`; `tokenFor(githubId) → string \| undefined`. **Proposals:** a pending sign-in (state and PKCE verifier) lives in memory for 10 minutes, tied to the browser by a short-lived `__Host-archon_signin` cookie, and is used once; GitHub calls time out after 10 seconds; a not-admitted account's token is discarded unstored; a sealed token is version, IV, ciphertext and tag, with the GitHub ID as associated data; the form token is an HMAC of the session hash under a key derived from `secret-key`; a failed save logs one line and the user stays signed in until restart. |
| C-11 | GitHub stand-ins | `test/support/fake-github.ts`, `test/standin/oauth-standin.ts` | tests; the `c1-oauth-standin` unit; `npm run standin` | `startFakeGitHub({ host, port, clientId, clientSecret, redirectUri, users \| tokenFile })`: the authorize page, the token endpoint and, given `users`, `GET /user`. It refuses a wrong client, secret or redirect URI and a failed PKCE check, and returns `state` unchanged. The stand-in entry runs it without `/user`, handing out the token in its file. **Proposals:** it serves plain HTTP, which C-01 allows only on the service's own address, so the token travels only inside the host; `npm run standin` runs it on 127.0.0.1:4101, so Windows `npm start` can sign in. |

### Why these boundaries

Each component alone knows:

- **Main:** the settings, TLS, the data folder layout, which store runs and the wiring. **Web:** HTTP, HTML, cookies, streams, escaping and the request checks.
- **Identity:** OAuth, the GitHub API, admission, browser sessions, `secret-key` and token sealing; Sessions sees only `tokenFor`.
- **Sessions:** turns, authors, the busy rule and notices; never HTTP, SDK types, stored tokens, files or SQL. **SDK adapter:** the SDK, per-user clients and their homes.
- **Session store, Postgres store and Store import:** files, SQL, the schema, migrations and the database password; the import can go once no v0.2 data remains. **Deploy:** SSH, systemd, Docker, certificates and releases. **GitHub stand-ins:** what GitHub would answer.

## End-to-end flows

### 1. Sign in and chat on Windows

1. With `npm run standin` and the settings the README lists, `npm start` uses the file store in `./data` and serves http://127.0.0.1:4100. A browser without a session lands on `/signin`.
2. **Sign in with GitHub** goes to the stand-in, **Authorize (stand-in)** comes back to the callback, and the home page shows the avatar menu. Chat works as before, on the owner's token, saved to the session's file.
3. **Proposal:** `npm run test:e2e` runs this with the fake GitHub over HTTPS on 127.0.0.1, with a throwaway certificate a test helper makes without a new dependency or a tool Windows lacks; one test signs in over plain loopback HTTP to show the cookie works there.

### 2. Sign-in: the owner, another account, a failure

1. `POST /auth/github`: Identity makes `state` and a PKCE verifier, Web sets the sign-in cookie and redirects to `<oauth>/login/oauth/authorize` with the client ID, the callback URL, the state and the S256 challenge.
2. GitHub, or a stand-in, returns to `/auth/github/callback?code&state`. Identity requires the state in the cookie, exchanges the code with the secret and verifier, and calls `GET <api>/user`.
3. The owner's ID: Identity seals and saves the token with the login and avatar and creates a browser session; Web sets the cookie and goes home.
4. Any other ID: the "not admitted" page, no cookie, nothing stored. A denied, expired or mismatched sign-in, or a GitHub failure, shows the sign-in page with "Sign-in did not finish. Try again." and logs one line with a code.

### 3. Deploy v0.4

`npm run deploy` runs `db up`, creates the missing certificate and client secret, refreshes the stand-in token, checks the owner ID and starts `c1-oauth-standin`, then `c1-archon` on 4143; nothing listens on 4110 any more. The service applies migration 002 (the owner becomes every session's author; v0.3's tokens are dropped, so v0.3 browsers sign in again), moves the Copilot home into the owner's folder and passes the HTTPS health check. Failures stop with one line, as in v0.3.

### 4. Remote check

`npm run test:remote` drives headless Edge with a disposable profile and `ignoreHTTPSErrors`; its prompts start with "[test:remote]" and its sessions stay.

1. Port 4110 refuses connections; an unauthenticated `GET /sessions` lands on `/signin`.
2. It signs in through the stand-in and the footer shows the owner's login. Every session is listed, and a read-only query over SSH in `c1-pg` finds none without the owner as author.
3. **Proposal:** in the newest code-word session from before the deploy, the recall prompt returns that session's word, proving the moved home resumes v0.3 conversations on the owner's client.
4. A new session gets a real reply, survives a service restart (new unit instance) without signing in again, and a follow-up recalls its code word.
5. Flow 5 runs, still signed in.
6. A sign-out POST with another site's Origin, or without the form token, gets 403 and the browser stays signed in. **Sign out** returns to `/signin`, and the old cookie no longer opens a page.

### 5. Database restart under a running service

As in v0.3: `db stop` under the running service, the reply still arrives, the failed saves are logged, and after `db up` the next change saves the whole session. Signed-in browsers stay signed in, because Identity checks in memory.

### 6. Rejected or changed credentials

Copilot rejects the owner's token: that turn fails with the sign-in-again notice, the session stays usable and nothing falls back to the host login. After the owner signs in again, the next turn runs on a new client and the old one stops once idle. Offline tests prove both with the scripted SDK.

## Architecture invariants

- **A-01 Configured address only.** The service listens only on `ARCHON_HOST`, never 0.0.0.0, and rejects a foreign Host or cross-site Origin. *Behavior test.*
- **A-02 Chat-only agent.** SDK sessions get no tools and the empty working folder; permission requests are denied. *Adapter unit test; live smoke.*
- **A-03 Text never becomes markup.** All text, logins included, is escaped, with no inline script and a strict content security policy. *End-to-end test.*
- **A-04 One turn per session.** A send during a turn returns "busy" and changes nothing; a loaded session is never running. *Behavior test.*
- **A-05 No raw errors or secrets.** Errors and notices show users only fixed texts. Signed-in session pages show the escaped conversation (A-03), but logs and error diagnostics never hold prompts or replies. Logs, pages and errors never hold raw error text, SQL, GitHub tokens, OAuth codes, PKCE verifiers, the client secret, cookies, `secret-key`, the TLS key or the database password; stored sessions hold no credentials. *Behavior test with a stand-in error carrying a fake token.*
- **A-06 SDK behind the adapter.** Only `src/agent/copilot.ts` imports `@github/copilot-sdk`, and imports follow the diagram. *Structural check.*
- **A-07 No build step.** Erasable TypeScript only, `.ts` extensions on imports, `tsc --noEmit` in `npm test`. *Type check.*
- **A-08 Tests leave real data and GitHub alone.** `npm test` and `npm run test:e2e` use the scripted SDK, the fake GitHub and temporary folders or a memory store; `npm test` needs no network, login, browser or database. `test:pg` refuses a database whose name does not end in `_test` and resets it by dropping only what the test role owns. *Structural check; `test:pg` self-check.*
- **A-09 Storage behind the store.** Only `src/store/` reads or writes sessions, users and browser sessions; Sessions and Identity depend only on the store interfaces. *Structural check.*
- **A-10 Atomic, forgiving storage.** A save leaves the old or the new state, never a mix: a file rename, or one transaction. An unreadable file is skipped with one log line, never deleted, and the server still starts. *Offline tests and `test:pg`.*
- **A-11 Restart keeps sessions and sign-ins.** After a restart every saved session is listed and opens, a cut-off turn shows the restart notice, and a signed-in browser stays signed in. *Offline test; `npm run test:remote`.*
- **A-12** is retired with the access key; A-19 replaces it.
- **A-13 Stay inside the arena.** On Ubuntu, deploy, the services and the tests write only under `~/arena/c1` (plus the journal, `c1-pg` and `c1-pgdata`), use ports 4100–4199, bind 192.168.1.55 or 127.0.0.1, and use `c1-` names (`c1-archon`, `c1-oauth-standin`, `c1-pg`), naming every Docker object they touch. *Structural check of the deploy constants; `npm run test:remote`.*
- **A-14 Driver behind the Postgres store.** Only `src/store/postgres-store.ts` imports `pg`. *Structural check.*
- **A-15 Forward-only migrations.** Numbered files run in order, each once, in a transaction under an advisory lock, recorded in `schema_migrations`, never edited once applied; a newer schema stops startup with one line. *`test:pg`, including two servers starting at once.*
- **A-16 Database private, password in its file.** `c1-pg` is published only on 127.0.0.1:4132. The password lives only in its 0600 file and the database, never in a URL, command line, unit or container environment, log or error text. *`test:pg`; structural check of the deploy commands; `db status`.*
- **A-17 Import keeps the files.** The import runs only into a database without sessions, in one transaction, is safe to repeat and never deletes a file. *`test:pg`.*
- **A-18 A database outage is not a crash.** Unreachable at startup: exit with one line. At runtime: failed saves are logged, the service and sign-ins keep working, `/healthz` never queries the database, and the next change saves the whole session. *`test:pg`; Flow 5.*
- **A-19 Signed in and admitted.** Every request except the open routes needs an unexpired browser session whose account is admitted, checked on every request and while streaming. Admission compares numeric GitHub IDs, never logins; only cookie hashes are stored. *Behavior tests with the fake GitHub.*
- **A-20 HTTPS only.** On any address but 127.0.0.1 the service serves only TLS; nothing of ours listens on 4110 on the host; the TLS key is 0600. *Startup test; `npm run test:remote`.*
- **A-21 The author's credentials only.** A turn runs only on its session author's client, made from that author's token with `useLoggedInUser: false`; missing or rejected credentials fail the turn and nothing falls back to the host login. *Adapter and Sessions tests; `npm run test:remote`.*
- **A-22 Tokens sealed at rest.** A stored GitHub token is only AES-256-GCM ciphertext under `<dataDir>/secret-key` (0600). *Store tests that read the raw rows and file.*
- **A-23 Sign-in integrity.** A sign-in needs this browser's single-use `state` and the PKCE (S256) verifier; a not-admitted account gets no cookie and no stored row; sign-out needs the form token. *Fake GitHub tests.*
- **A-24 Stand-ins stay out of the product.** Nothing in `src/` imports the GitHub stand-ins, and v0.4 makes no GitHub writes. *Structural check.*

## Open questions and risks

- **OAuth app tokens and Copilot:** whether Copilot accepts a token from the registered OAuth app, and with which scopes, stays unproven until the operator registers it. **Proposal:** ask for no extra scope now (enough for `GET /user`) and revisit then.
- **Losing `secret-key`:** stored tokens can no longer be opened, and turns fail with the sign-in-again notice until the owner signs in again. Like the database, it has no backup until v1.0.
- **Rollback to a v0.3 release** stops at startup on the newer schema; going back means restoring the database.
- **Certificate:** Edge warns on the self-signed certificate. **Proposal:** it lasts 825 days; nothing renews it.
- **Token in the SDK runtime:** the client hands the token to the Copilot runtime; that it never writes it into the user's Copilot home is assumed, not checked.
- **Carried from v0.3:** the password-file and memory-cap fallbacks; a full disk loses changes quietly; after a host reboot only `c1-pg` returns; SDK error categories, which now also mark a rejected token, are still assumed separable.
