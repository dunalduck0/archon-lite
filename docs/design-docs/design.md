# Archon-Lite design

**Version v0.2: the server runs on the Ubuntu home server, saves sessions to disk, and the engineer uses it from Edge on Windows over the LAN.** Each version grows this file toward the [v1.0 target design](../target/design-v1.0.md) and [UI design](../target/ui-v1.0.md); v0.1 is kept in [versions/design-v0.1.md](../versions/design-v0.1.md). Decisions are the user's. Anything marked **Proposal** came up in the design discussion; the user accepted every v0.1 and v0.2 proposal.

## Scope and assumptions

On Windows, the engineer runs `npm run deploy`, which installs the current local commit on the Ubuntu home server and starts it. The engineer opens http://192.168.1.55:4110 in Edge, enters the access key once and chats as in v0.1. After a restart (a deploy, a crash, `npm run remote -- restart`), every conversation comes back from disk, old links work, and a follow-up continues with the agent's earlier context. A reply cut off by the restart keeps the text saved so far and says "The server restarted during this reply. Send again." A failed deploy says so and leaves earlier releases on the server. On Windows, `npm start` still serves http://127.0.0.1:4100 with no key, and now keeps sessions too.

### Decisions

- **Ubuntu host on the home LAN.** `homeserver-dev` is an SSH alias (user `copilot-dev`, Ubuntu 26.04, Node 24.24, no sudo, systemd user manager with linger). SSH port forwarding is disabled on purpose, so there are no tunnels: the server binds to 192.168.1.55 port 4110, never 0.0.0.0. *Why, in the user's words:* "deploy the backend to ubuntu using disk space only".
- **Configuration by environment:** `ARCHON_HOST` (default 127.0.0.1), `ARCHON_PORT` (default 4100), `ARCHON_DATA_DIR` (default `./data`, git-ignored). The Host check accepts exactly the configured `host:port`, plus `localhost:<port>` only on loopback.
- **Everything on Ubuntu lives under `~/arena/c1/`:** `app/` (the code), `data/` (sessions, access key, SDK state), `logs/` if needed. Nothing is written elsewhere on that machine, not even `~/.config/systemd`. Ports 4100–4199 only; process and unit names start with `c1-`.
- **Service:** a transient systemd user unit (`systemd-run --user --unit=c1-archon -p Restart=on-failure`, working folder `~/arena/c1/app`, the three settings on the command line). Logs go to the journal (`journalctl --user -u c1-archon`). The unit does not survive a host reboot; that is a known limit of v0.2.
- **One deploy command on Windows.** `npm run deploy` (a Node script in `scripts/`) ships the current local commit, not the pushed branch, since pushes happen once per version: `git archive HEAD` over `ssh -o BatchMode=yes homeserver-dev` into a fresh release folder, `npm ci`, stop the old unit, point the `~/arena/c1/app` symlink at the release, start the unit and wait for `GET /healthz` to return 200 (no secrets). `npm run remote -- status|stop|logs|restart` manages the service. A couple of old releases are kept; older ones are pruned.
- **Sessions saved to disk, no database.** One JSON file per session, `<dataDir>/sessions/<id>.json`, written atomically (temp file, then rename) when a message is added, a turn finishes or fails, or the title or state changes; not on every reply delta. Startup loads every file; one that can't be read or parsed is skipped with one log line (ID and reason), never crashing the server and never deleted. A narrow `SessionStore` hides storage so PostgreSQL can replace it in v0.3 without touching Web; only the file store knows paths.
- **Restarts.** A turn cut off by a restart keeps its partial text, adds the fixed notice above and accepts new messages (the "failed" list state). Old links keep working. The SDK session ID is stored with the session, and the first send after a restart continues it with the SDK's `resumeSession`. If resuming fails, a fresh SDK conversation starts with a fixed notice that earlier context was not available.
- **Credentials and SDK state.** The SDK still uses the host's single logged-in user (copilot-dev's gh login) until per-user credentials in v0.4. No token is ever written to the repository, the data folder or logs. The SDK's own home is `<dataDir>/copilot` if the Ubuntu live smoke shows sign-in works there; otherwise it is the default Copilot home, and this design says so. *Evidence:* on Ubuntu, `new CopilotClient()` with the default home replied PONG (checked by the user; no evidence document). SDK 1.0.34's types have the home option (`baseDirectory`, which sets COPILOT_HOME) and `resumeSession`; neither is demonstrated.
- **Interim access key off loopback.** Until sign-in in v0.4, a server on a non-loopback address requires a key. On first start it creates a random `<dataDir>/access-key` (mode 0600); the operator reads it over SSH. Without a valid cookie, the engineer gets a small "Enter access key" form (`GET /access`, `POST /access`). A correct key sets an HttpOnly, SameSite=Strict cookie with a random token valid for 30 days; only its hash is on disk, so restarts don't log anyone out. Keys are compared in constant time; failed attempts are limited (10 per minute for the server, then 429). Only `/healthz` and the key form itself are open. Loopback needs no key.
- **Unchanged from v0.1:** chat-only agent (no tools, an empty working folder that holds no repository files, every permission denied), escaped plain text, one turn at a time per session, no raw errors, no build step, the SDK only behind `src/agent/copilot.ts`, and the LibreChat-like sidebar UI.
- **Done means:** offline `npm test` (SDK stand-in, temporary data folder) covers the file store, a restart mid-turn, the access key and the Host check; the Windows Edge tests still pass; `npm run test:remote` passes against the deployed server (Flow 4); and `npm run smoke:live`, run on Ubuntu over SSH, shows tools are off and sign-in works with the chosen Copilot home. [The Edge and SSH probe](edge-ssh-probe.md) demonstrated disposable headless Edge and SSH from Windows; environments are in [AGENTS.md](../../AGENTS.md#environments).

### Assumptions and boundaries

- **Trusted:** the operator who can SSH to `homeserver-dev`, and whoever holds the access key. **Untrusted:** everyone else on the LAN, other websites in the same Edge, and the model's output.
- **Plain HTTP, accepted until v0.4:** the key and cookie cross the home LAN unencrypted, so anyone watching that traffic can copy them, and the cookie cannot be `Secure`. HTTPS and GitHub sign-in replace the key.
- **Proposal, working folder in the data folder:** the agent's empty working folder moves from the system temp folder to `<dataDir>/workspace`, because nothing may be written outside `~/arena/c1`; a resumed conversation then finds the same folder. On Windows the default `./data` sits inside the checkout, so the Windows smoke must show the agent picks up no repository files or instructions.
- **Proposal, installs stay in the arena:** deploy runs `npm ci --omit=dev` with npm's cache at `~/arena/c1/npm-cache`, since npm's default cache is in the home folder and the server needs no dev tools. The only writes outside `~/arena/c1` are then the journal and, if needed, the default Copilot home.
- **Left to later versions** (see the target): PostgreSQL (v0.3); GitHub sign-in for the owner, HTTPS with a self-signed certificate and per-user SDK credentials (v0.4); repositories and the dev container (v0.5); background runs, the queue, Stop/Resume, questions and full recovery (v0.6); PRs (v0.7–v0.8); members (v0.9); Memory, session tools, files, operations and backups (v1.0). Not yet scheduled: Markdown, the theme menu, sidebar sorting and filtering, restarting after a host reboot.

## Component dependency diagram

```mermaid
flowchart TD
  Main --> Web
  Main --> Sessions
  Main --> SDKAdapter["SDK adapter"]
  Main --> Store["Session store"]
  Main --> Access
  Web --> Sessions
  Web --> Access
  Sessions --> SDKAdapter
  Sessions --> Store
  Deploy
```

Sessions depends only on the interfaces of the SDK adapter and the Session store; Main passes in the real ones, and tests pass a stand-in agent and a temporary folder. Deploy runs on Windows, imports nothing from `src/` and reaches the server only over SSH and HTTP.

## Components and contracts

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | Main | `src/main.ts` | `npm start`, the `c1-archon` unit; tests | `startServer({ host, port, dataDir, agent, log }) → { url, close() }`. Reads the three settings, creates the data folder, wires the store, Access (off loopback only), Sessions and Web, and loads sessions before listening. Prints the URL, never the key. **Proposal:** `ARCHON_HOST` must be an IPv4 address other than 0.0.0.0, and 127.0.0.1 counts as loopback. A bad setting, a port in use or an address this machine lacks exits non-zero with one clear line. Ctrl+C or SIGTERM saves running sessions, then closes streams and the adapter. |
| C-02 | Web | `src/web/` (static files in `src/web/static/`) | Main | v0.1 routes, status codes and checks (Host, Origin, content security policy, escaping, generic 500 page) unchanged. New: `GET /healthz` returns 200 `ok`. Off loopback, `GET /access` shows the key form; `POST /access` (field `key`) sets the cookie and redirects (303) to `/`, or returns 401 "That key is not right." or 429 "Too many attempts. Wait a minute."; any other request without a valid cookie gets 401 (the key form, or plain text for posts and streams). **Proposal:** the key form uses no stylesheet, so nothing else is open; on loopback `/access` redirects to `/`. |
| C-03 | Sessions | `src/sessions/` | Web, Main | `load()` reads every saved session through the store before the server listens; `create`, `send`, `list`, `get` and `subscribe` as in v0.1; `stop()` saves running sessions with their partial text. **Proposal:** a session saved as running loads as failed, with the restart notice after its partial text. The SDK session ID is saved once a conversation opens. During a turn the partial reply is saved at most every 5 seconds, so a crash loses only seconds of text. A session's saves run one at a time; a failed save logs one line (ID and error code) and the next change retries. Resume notice: "Earlier context was not available after the restart. This reply starts a new conversation." |
| C-04 | SDK adapter | `src/agent/` (real one in `src/agent/copilot.ts`; stand-in in `test/support/`) | Sessions (interface only), Main | `openConversation({ resumeId? }) → conversation` with `id` (the SDK session ID) and `resumed`; `send` and `close()` as in v0.1, rejecting only with `AgentError` categories. With `resumeId` it calls `resumeSession` with the same chat-only settings. If that fails other than for sign-in or network, it opens a fresh conversation with `resumed: false`; sign-in and network failures reject, so the next send retries the resume. **Proposal:** Main passes `<dataDir>/copilot` as the SDK home and `<dataDir>/workspace` as the working folder. |
| C-05 | Session store | `src/store/` | Sessions (interface only), Main | `loadAll() → records` and `save(record) → Promise`. A record holds ID, title, state, messages, partial text, last activity, SDK session ID and a format version. The file store writes `<id>.json` through a temp file in the same folder and a rename. It loads only `<uuid>.json` files whose ID matches the name, and skips any that fail with one line, `session file skipped: <name> (unreadable \| invalid JSON \| wrong shape)`, leaving the file untouched. |
| C-06 | Access | `src/access/` | Web, Main | Exists only off loopback. Opening it creates the key file if missing (32 random bytes, base64url, mode 0600); an empty or unreadable key file stops startup with one line. `redeem(key) → token \| "wrong" \| "limited"`; `check(token) → boolean`. **Proposal:** `<dataDir>/access-tokens.json` (mode 0600) holds only SHA-256 hashes of the 32-byte tokens and their expiry. The cookie is `archon_access`, `Path=/`, 30-day `Max-Age`. After 10 wrong keys in any 60 seconds, every attempt gets 429 until the window passes. Deleting the tokens file signs every browser out. |
| C-07 | Deploy | `scripts/` | `npm run deploy`, `npm run remote`, `npm run test:remote` | Runs on Windows; each command exits non-zero with one clear line on failure. **Proposal:** releases go to `~/arena/c1/releases/<UTC time>-<short commit>`, keeping the current one and two before it; the symlink switch is atomic. The unit runs Node by the absolute path found over SSH, as the user manager's PATH may lack it. Health is checked from Windows for up to 30 seconds; a failure prints the last 20 journal lines. `restart` starts the unit the way deploy does, because a stopped transient unit no longer exists. Deploy warns that uncommitted changes are not shipped. |

### Why these boundaries

- **Main** alone knows the settings, the data folder layout and the wiring.
- **Web** alone knows HTTP, HTML, cookies, server-sent events, escaping and the request checks. It never sees SDK objects or files.
- **Sessions** alone knows turns, the busy rule, the fixed notices and which SDK session belongs to which session. It never sees HTTP, SDK types or file paths.
- **Session store** alone knows the files and their format; PostgreSQL replaces it in v0.3.
- **Access** alone knows the key, the tokens and the attempt limit; Identity replaces it in v0.4.
- **SDK adapter** alone knows the SDK, including resume and its home folder. It is the part tests replace.
- **Deploy** alone knows SSH, systemd and release folders.

## End-to-end flows

### 1. Chat on Windows

1. `npm start` loads sessions from `./data` and prints `http://127.0.0.1:4100`.
2. A request submitted in Edge goes through `Sessions.create`, and Edge opens `/sessions/<id>`. Sessions saves the session as running, opens an SDK conversation, saves its ID and sends the prompt.
3. The reply streams in, escaped. When it ends, Sessions saves it and marks the session idle; every tab's sidebar updates.
4. Follow-ups, the 409 "busy" answer, parallel sessions and Copilot failures behave as in v0.1.

### 2. Deploy and first use from the LAN

1. `npm run deploy` prints the commit it ships, installs it in a new release folder, switches `app`, starts `c1-archon` on 192.168.1.55:4110, waits for `/healthz`, prunes old releases and prints the URL. The first start creates the data folder and the key.
2. If install or the health check fails, deploy exits non-zero with the last journal lines; earlier releases stay for switching back by hand.
3. The operator reads the key over SSH. Edge opens http://192.168.1.55:4110, shows the key form and, after the key, goes to `/`. That browser needs no key for 30 days, across restarts. A wrong key shows "That key is not right."; the eleventh within a minute gets 429.

### 3. Restart

1. The server stops mid-reply (a deploy, `npm run remote -- restart`, or a crash that systemd restarts). A planned stop saves the partial text; after a crash, the last periodic save remains.
2. On start, sessions load. The cut-off session shows its partial text and the restart notice, lists as failed and accepts messages. An unreadable file is skipped with one log line and stays on disk.
3. Old links work; open pages reconnect and get a fresh snapshot.
4. The next message resumes the saved SDK session, so the agent remembers. If resuming fails, the resume notice comes first and the reply starts a fresh conversation.

### 4. Remote check

1. `npm run test:remote` on Windows reads the access key over SSH at test time and keeps it in memory only.
2. Headless Edge with a disposable profile sees the key form, enters the key and asks Copilot, in a new session, to remember a random code word. A real reply arrives.
3. The test restarts the service over SSH and reloads: the history is there. A follow-up asks for the code word, and the reply contains it.
4. **Proposal:** test sessions stay on the server; their prompts start with "[test:remote]".

## Architecture invariants

- **A-01 Configured address only.** The server listens only on `ARCHON_HOST`, never 0.0.0.0, and rejects a foreign Host or a cross-site Origin. *Behavior test.*
- **A-02 Chat-only agent.** New and resumed SDK sessions get no tools and the empty working folder, and every permission request is denied. *Unit test of the adapter's settings; live smoke.*
- **A-03 Text never becomes markup.** Every title, prompt, reply and notice is escaped, with no inline script and a strict content security policy. *End-to-end test with markup in the prompt and in a stand-in reply.*
- **A-04 One turn per session.** A second send during a turn returns "busy" and changes nothing. A session loaded from disk is never running. *Behavior test.*
- **A-05 No raw errors or secrets.** Pages, responses and the conversation show only the fixed text for each category. Logs never hold prompts, replies, raw error text, the access key, tokens or cookies; session files hold no credentials. *Behavior test with a stand-in error that contains a fake token and a stack trace.*
- **A-06 SDK behind the adapter.** Only `src/agent/copilot.ts` imports `@github/copilot-sdk`, and imports follow the diagram. *Structural check.*
- **A-07 No build step.** The code runs as written on Node 24: only erasable TypeScript syntax (`erasableSyntaxOnly`) and `.ts` extensions on imports. `npm test` includes `tsc --noEmit`. *Type check.*
- **A-08 Tests leave real data alone.** `npm test` and `npm run test:e2e` use the stand-in and a temporary data folder, never `./data`, a Copilot home or the server's data; `npm test` needs no network, login or browser. *Structural check.*
- **A-09 Storage behind the store.** Only `src/store/` reads or writes session files, and Sessions depends only on the `SessionStore` interface. *Structural check.*
- **A-10 Atomic, forgiving storage.** A crash mid-save leaves the old or the new file, never a mix. An unreadable file is skipped with one log line, never deleted, and the server still starts. *Behavior test.*
- **A-11 Restart keeps sessions.** After a restart every saved session is listed, its link works, and a cut-off turn shows the restart notice and accepts messages. *Offline behavior test; `npm run test:remote`.*
- **A-12 Key required off loopback.** Off loopback, every request except `/healthz` and `/access` needs a valid, unexpired cookie. Keys are compared in constant time, wrong attempts are limited, only token hashes are on disk and the key file is 0600. *Behavior test.*
- **A-13 Stay inside the arena.** On Ubuntu, deploy, the service and the tests write only under `~/arena/c1` (plus the journal and the Copilot home fallback), use ports 4100–4199 and `c1-` names. *Structural check of the deploy constants; `npm run test:remote`.*

## Open questions and risks

- **Copilot home:** sign-in with `<dataDir>/copilot` is assumed. The Ubuntu smoke decides; on Windows the login may also depend on the default home, so the Windows smoke must pass too. The fallback writes `~/.copilot`, outside the arena.
- **Resume:** assumed that `resumeSession` restores context and keeps tools off. `test:remote` proves the context. **Proposal:** the live smoke also checks that a resumed conversation runs no tools.
- **Reaching the port:** without sudo, a host firewall blocking 4110 can't be opened; the deploy health check from Windows would show it.
- **Node for the unit:** assumed that the Node path found over SSH works under the user manager.
- **Disk:** sessions are never pruned, and a failed save is only logged, so a full disk loses changes quietly until operations arrive in v1.0.
- **Error categories:** still assumed SDK errors can be told apart; otherwise notices fall back to "Copilot could not reply".
