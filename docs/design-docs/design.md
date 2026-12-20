# Archon-Lite design

**Version v0.5: a session can work on a GitHub repository, in its own working copy on the server, with file and git tools for the agent and builds and tests in a disposable dev container.** Each version grows this file toward the [v1.0 target design](../target/design-v1.0.md) and [UI design](../target/ui-v1.0.md); [v0.1](../versions/design-v0.1.md), [v0.2](../versions/design-v0.2.md), [v0.3](../versions/design-v0.3.md) and [v0.4](../versions/design-v0.4.md) are kept in `docs/versions/`. Decisions are the user's. Anything marked **Proposal** came up in the design discussion; the user accepted every v0.1–v0.4 proposal.

## Scope and assumptions

The owner signs in at https://192.168.1.55:4143, types `c1-fixture/demo` into the new **Repository** field and asks for a `multiply` function with a test. The session header shows the repository and its branch, `archon/1a2b3c4d`. The agent clones the repository with the owner's token, edits files, runs `node --test` in a throwaway container without network and commits on its branch; each step shows in the conversation as a small entry that opens to its output. After a restart, a follow-up still sees the edits. A failed clone ends the turn with a notice; a container that can't start is reported to the agent and nothing runs on the host. Sessions without a repository chat as before.

### Decisions

- **Goal:** the target's Agent tools, worktree and dev container (INV-3, INV-6, "Untrusted material", "Bob resumes") for one author, with local commits only. Push and PRs wait for v0.7.
- **Repository sessions:** the new-session form gets an optional **Repository** field (`owner/repo`). Without one, the session stays chat-only exactly as in v0.4. A repository session is bound to its author and repository for life. Its page header shows `owner/repo` and the working branch.
- **Worktree:** on the first turn, Archon clones the repository with the **author's** token, never the host's or another user's, into `<dataDir>/worktrees/<sessionId>/` on a new branch `archon/<short-id>` (the session ID's first 8 characters). The token reaches git only through its environment, never a file or the remote URL. Git runs on the host with hooks off, and never runs repository scripts. The worktree survives restarts and container removal. `ARCHON_GIT_BASE_URL` (default `https://github.com`) lets tests use local `file://` bare repositories.
- **Agent tools:** custom SDK tools registered whenever a conversation opens or resumes: `list_files`, `read_file`, `write_file`, `edit_file`, `run_command`, `git_status`, `git_diff` and `git_commit`; the SDK's built-in tools stay off and other permission requests are denied. File tools stay in the worktree (no `..`, absolute paths or escaping symlinks), with size caps. `run_command` runs only in the dev container, with a timeout (default 10 minutes) and an output cap, returning the exit code and truncated output. `git_commit` commits locally as the session author's login and noreply address; nothing is pushed. Handlers check that the session is a repository session and the run's author is its author; the model can't change the author, repository or worktree, and repository content can't authorize tools. Tool calls show in the transcript as collapsible, escaped entries (name, short arguments, status, truncated output) and count as progress for the 90-second idle timeout.
- **Dev container (INV-6):** rootless Docker on Ubuntu, one `docker run --rm` per `run_command`, named `c1-dc-<short-id>-<n>`, from `node:24-alpine` pinned by digest; repository devcontainer and Dockerfile configs are ignored. Limits: no network, 1 GB memory, 2 CPUs, 256 processes, all capabilities dropped, `no-new-privileges`. Only the worktree is mounted, at `/workspace`: no Docker socket, credentials, other worktrees, data folder or secrets. Any Docker failure returns a fixed error, never a host fallback. Windows has no Docker, so `run_command` answers "Dev container unavailable." unless a test double is injected; offline tests use a fake runner and Ubuntu proves the real one.
- **Stand-ins and live proof:** deploy seeds a stand-in bare repository at `~/arena/c1/data/git-standin/c1-fixture/demo.git`, a tiny Node project (`package.json`, `src/math.js`, `test/math.test.js` on `node:test`, no dependencies) whose tests run without network. `npm run test:remote` drives a real session on it and a real read-only clone of `dunalduck0/archon-lite` from github.com (Flow 4). GitHub is still only read.
- **Kept:** v0.4's sign-in, HTTPS, per-user clients, PostgreSQL and migrations; migration 003 adds the repository fields and tool entries.
- **Done means:** `npm test`, Windows `npm run test:e2e` and `npm run test:pg` (CI and Ubuntu) pass; deploy seeds the stand-in repository and checks git, rootless Docker and the pinned image; `npm run test:remote` (Flow 4) and the deployed live smoke pass. Environments are in [AGENTS.md](../../AGENTS.md#environments).

### Carried over

The user kept these; the code, README and [v0.4 design](../versions/design-v0.4.md) hold the details.

- **Host and deploy (v0.2):** `homeserver-dev` (user `copilot-dev`, Ubuntu 26.04, Node 24.24, no sudo, systemd user manager with linger); `npm run deploy` ships releases behind an `app` symlink and runs the transient unit `c1-archon`. Arena rules: A-13.
- **Chat (v0.1–v0.2):** streaming replies, one turn per session, restart notices and resume, demonstrated in the [v0.2 report](../versions/report.md); [the Edge and SSH probe](edge-ssh-probe.md) demonstrated disposable headless Edge.
- **Database (v0.3):** PostgreSQL 17 as `c1-pg` in rootless Docker on 127.0.0.1:4132 only (volume `c1-pgdata`, password in `~/arena/c1/data/db-password`), `ARCHON_STORE=postgres|file` (Windows keeps `file`), forward-only migrations, an outage costing only logged saves, `npm run remote -- db up|status|stop|test` and `npm run test:pg`.
- **Identity and HTTPS (v0.4):** owner-only GitHub OAuth (`state`, PKCE S256) admitting the numeric ID in `ARCHON_OWNER_GITHUB_ID`; hashed 30-day `__Host-` browser sessions and a forgery-protected **Sign out**; HTTPS only on 192.168.1.55:4143 with a self-signed certificate (4110 retired); tokens sealed with AES-256-GCM under `<dataDir>/secret-key`; one Copilot client per user (`useLoggedInUser: false`, home `<dataDir>/copilot/users/<githubId>`), turns only on the author's client, with no fallback; the fake GitHub for tests and the `c1-oauth-standin` unit on 4144 handing out the host's `gh auth token`.

### Assumptions and boundaries

- **Trusted:** the operator with SSH, the owner's GitHub account and the pinned `node:24-alpine` image. **Untrusted:** every other GitHub account, everyone else on the LAN, other websites, unchecked answers from GitHub and the stand-ins, the model's output and tool arguments, everything in a repository and whatever a command prints, and other contestants' containers.
- **The stand-in admits whoever reaches it** (v0.4): while `c1-oauth-standin` runs, anyone on the LAN reaching 4143 and 4144 signs in as the owner, and now can also clone the owner's repositories and run commands in dev containers.
- **Assumed, not demonstrated:** a registered OAuth app's token works for Copilot and for git; github.com accepts the token as a Basic `x-access-token` header over HTTPS, and container root writes files as `copilot-dev` (Flow 4 tests both).
- **Known limit:** with `--network none`, `npm ci` and every download fail inside the container, so only tests that need no install run. **Proposal for later:** an allow-listed registry proxy.
- **Outstanding live proof** (`docs/versions/report.md`): the real OAuth app and a real certificate.
- **Left to later versions:** background runs, the queue, Stop/Resume and questions (v0.6); push and PRs (v0.7); CI repair and merge (v0.8); members (v0.9); Memory, files and backups, worktrees included (v1.0). Unscheduled: long-lived containers, network in containers, removing worktrees, themes, Markdown, sidebar sorting, restart after a host reboot.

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
  Main --> Tools["Agent tools"]
  Main --> Workspaces
  Main --> DevContainer["Dev container"]
  Web --> Sessions
  Web --> Identity
  Sessions --> SDKAdapter
  Sessions --> Store
  Sessions --> Identity
  Sessions --> Tools
  Sessions --> Workspaces
  Tools --> SDKAdapter
  Tools --> Workspaces
  Tools --> DevContainer
  Identity --> Store
  PgStore --> Store
  Import --> Store
  Import --> PgStore
  Deploy
  Standins["GitHub stand-ins"]
```

Agent tools never imports Sessions; Sessions hands it each turn's context. Main picks the store and the runner and wires the rest; tests substitute the fakes in A-08. Deploy reaches the host only over SSH and HTTPS; nothing in `src/` imports Deploy or the GitHub stand-ins.

## Components and contracts

C-06 (Access) is retired; Identity is C-10. C-12 to C-14 are new in v0.5.

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|
| C-01 | Main | `src/main.ts` | `npm start`, the `c1-archon` unit; tests | `startServer({ host, port, tls?, dataDir, store, agent, identity, git, container, log }) → { url, close() }`, otherwise as in v0.4. New settings: `ARCHON_GIT_BASE_URL` (`https:` or `file:`), `ARCHON_GIT_OWNER_URLS` and `ARCHON_DEVCONTAINER` (`docker` selects the real runner; otherwise the unavailable one). **Proposals:** `ARCHON_GIT_OWNER_URLS` maps owners to other bases (`c1-fixture=file:///…/git-standin/c1-fixture`), so the fixture never reaches GitHub. Main creates `<dataDir>/worktrees`, `<dataDir>/gitdirs` and `<dataDir>/git/` (an empty `hooks/` and an empty `config`), refuses to start if `hooks/` is not empty or git is older than 2.31, and with `docker` runs the runner's cleanup before serving. |
| C-02 | Web | `src/web/` (static files in `src/web/static/`) | Main | As in v0.4 (routes, request checks, the sign-in gate, sign-out, streams). New: the form's optional **Repository** field, with Sessions' refusal shown as "Enter the repository as owner/name.", the session header's `owner/repo` and branch, and tool entries. **Proposals:** a tool entry is a closed `<details>` whose summary reads "name · arguments · status" and whose body is a `<pre>` of the output, all escaped; streams add `tool-started` and `tool-finished` events and the status updates in place. |
| C-03 | Sessions | `src/sessions/` | Web, Main | As in v0.4, with `create(prompt, authorId, repository?)`. **Proposals:** a repository must be `owner/name` (owner `[A-Za-z0-9-]{1,39}`, name `[A-Za-z0-9._-]{1,100}`, not `.` or `..`), else `create` returns `invalid-repository` and makes nothing; the branch is fixed at creation. A repository turn asks Workspaces to `prepare`, then opens the conversation with Agent tools' set for the session and a 60-minute turn limit. New notices: `clone-failed` "The repository could not be cloned. Check its name and your access to it, then send again." and `worktree-missing` "This session's working copy is missing on the server, so its changes are lost." During a turn, the context it hands Agent tools returns `{ authorId, runAuthorId, login, worktree }`, and nothing otherwise. A tool entry joins the history when its call finishes, before the reply; one cut off by a restart is saved as `interrupted`. |
| C-04 | SDK adapter | `src/agent/` (real one in `src/agent/copilot.ts`; stand-in in `test/support/`) | Sessions and Agent tools (interface only), Main | `openConversation({ resumeId?, user, tools?, turnLimitMs? })`, otherwise as in v0.4. `tools` are `{ name, description, parameters (JSON Schema), run(args) → Promise<string> }`. **Proposals:** each becomes an SDK tool with `skipPermission`, and `availableTools` lists exactly `custom:<name>` for each (empty for chat-only), so no built-in or MCP tool exists; tools are registered again on every resume; the SDK's working folder stays the empty `<dataDir>/workspace` and custom instructions stay off, so repository files never configure the agent. The idle timer pauses while a tool runs and restarts when it returns. A tool that throws returns "Tool failed." to the model, never the error. |
| C-05 | Session store | `src/store/store.ts`, `src/store/file-store.ts` | Sessions and Identity (interfaces only), Main, Postgres store, Store import | As in v0.4, records gaining optional `repository`, `branch` and `worktree`, and messages gaining role `tool` with `toolName`, `summary` and `status` (`ok`, `failed`, `refused` or `interrupted`), its text the output cut to 4 KB. **Proposal:** session files keep format 1; one without `repository` is chat-only. |
| C-07 | Deploy | `scripts/` | `npm run deploy`, `npm run remote`, `npm run test:remote` | As in v0.4. **Proposals:** deploy also stops with one line unless the host has git 2.31 or later, a rootless Docker daemon and the pinned `node:24-alpine` digest (checked read-only); it seeds the stand-in bare repository once from `scripts/fixtures/demo/` and never rewrites it; `c1-archon` starts with `ARCHON_DEVCONTAINER=docker` and the `c1-fixture` owner URL. `remote -- status` also lists running `c1-dc-*` containers. |
| C-08 | Postgres store | `src/store/postgres-store.ts`, `src/store/migrations/` | Main, Store import | As in v0.4, implementing the new C-05. **Proposal:** migration 003 adds nullable `sessions.repository`, `branch` and `worktree` (repository and branch both or neither), allows message role `tool` and adds `tool_name`, `tool_summary` and `tool_status`, set only for that role. |
| C-09 | Store import | `src/store/import.ts` | Main | As in v0.4: v0.2 sessions only, chat-only, with the owner as author. |
| C-10 | Identity | `src/identity/` | Web, Sessions (lookups only), Main | As in v0.4 (`openIdentity`, `begin`, `finish`, `check`, `formToken`, `signOut`, `tokenFor`), plus `profileFor(githubId) → { login } \| undefined` for commit authors. |
| C-11 | GitHub stand-ins | `test/support/fake-github.ts`, `test/standin/oauth-standin.ts` | tests; the `c1-oauth-standin` unit; `npm run standin` | As in v0.4. The stand-in repository is data deploy writes, not a component. |
| C-12 | Workspaces | `src/workspaces/` | Sessions and Agent tools (interfaces only), Main | `openWorkspaces({ dataDir, baseUrl, ownerUrls, log })`. `prepare({ sessionId, repository, branch, token }) → { worktree } \| "clone-failed" \| "missing"` clones on the first call and checks the worktree later; `resolve(worktree, path) → absolute path \| "refused"`; `status`, `diff`; `commit(worktree, message, { githubId, login }) → sha \| "nothing-to-commit"`. Errors carry a code only. **Proposals:** the clone takes the default branch only, into a staging folder renamed when complete, within 5 minutes. The git dir is `<dataDir>/gitdirs/<sessionId>.git` (`--separate-git-dir`), outside the mounted worktree; every call names it through `GIT_DIR` and `GIT_WORK_TREE`, never following the worktree's `.git` link, so a container can't configure host git. Only the clone gets the token, as an `http.extraHeader` (Basic `x-access-token`) through `GIT_CONFIG_COUNT`, and a check afterwards finds it nowhere in the git dir. Every call sets `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL` to the empty `git/config` (so the host's gh credential helper is never used), `GIT_TERMINAL_PROMPT=0`, `core.hooksPath` to the empty `git/hooks`, `core.fsmonitor=false`, no pager and `--no-ext-diff --no-textconv`; no submodules or LFS. Commits go on `archon/<short-id>` only, unsigned, as `<login> <<id>+<login>@users.noreply.github.com>`. `resolve` enforces A-26 (also refusing NUL), checking the real location of the path or its nearest existing parent. |
| C-13 | Agent tools | `src/tools/` | Sessions, Main | `createTools({ workspaces, container, log })`; `forSession(sessionId, context, report) → tools` (C-04's shape). Every call first asks `context()`: outside a turn, or if the run's author is not the session's, it returns "Tool refused." Calls in one session run one at a time. `report` gets each call's start and finish: name, argument summary, status and output. **Proposals:** results to the model are cut to 32 KB, keeping head and tail with a marker. Caps: `list_files` 1,000 entries, skipping `.git`; `read_file` 256 KB of text, refusing binary; `write_file` 1 MB, creating folders, never through a symlink; `edit_file` one exact match; `git_diff` 32 KB; `run_command` takes `timeoutSeconds` up to 600 (the default). Fixed results: "Path refused.", "Dev container unavailable.", "Dev container failed to start." and "Command timed out after N seconds." |
| C-14 | Dev container | `src/devcontainer/` | Agent tools (interface only), Main | `run({ sessionId, worktree, command, timeoutMs, outputCap }) → { exitCode, output, truncated } \| "unavailable" \| "failed-to-start" \| "timed-out"`; `cleanUp()`. The real runner starts, from an argument list, never a host shell, `docker run --rm --pull never --name c1-dc-<short-id>-<n> --network none --memory 1g --memory-swap 1g --cpus 2 --pids-limit 256 --cap-drop ALL --security-opt no-new-privileges --user 0:0 -v <worktree>:/workspace -w /workspace -e HOME=/tmp <image>@<digest> sh -c <command>`, giving docker only `PATH` and `DOCKER_HOST` from the environment; a timeout kills the container by its exact name. **Proposals:** container root, which rootless Docker maps to `copilot-dev`, so files stay the service's, and with no capabilities it gains nothing; a non-root container user would map to a subordinate ID whose files the service can't edit. It refuses unless `docker info` reports rootless. `<n>` counts up from the startup time in milliseconds, so names never repeat; `cleanUp` force-removes only `c1-dc-*` containers. The unavailable runner always answers "unavailable"; the fake one in `test/support/` records arguments and scripts results. |

### Why these boundaries

Each component alone knows:

- **Main:** settings, TLS, folders, wiring. **Web:** HTTP, HTML, cookies, streams, escaping. **Identity:** OAuth, admission, browser sessions, token sealing.
- **Sessions:** turns, authors, notices, each turn's tool context; never HTTP, SDK types, git, Docker or SQL. **SDK adapter:** the SDK, per-user clients, tool registration, timers.
- **Agent tools:** tool arguments, caps and checks. **Workspaces:** git, the token's route to it, path confinement. **Dev container:** Docker, image, limits, names.
- **Stores and import:** files, SQL, migrations. **Deploy:** SSH, systemd, host checks. **Stand-ins:** what GitHub would answer.

## End-to-end flows

### 1. Sign in and chat on Windows

As in v0.4 (`npm run standin`, then `npm start` on http://127.0.0.1:4100). A repository session clones from github.com with the signed-in user's token, but `run_command` answers "Dev container unavailable." **Proposal:** `npm run test:e2e` adds a repository session on a local bare repository, with scripted tool calls and the fake runner, showing closed, escaped tool entries that open to their output.

### 2. A repository turn

1. The owner sends a first prompt with `owner/repo`. Sessions checks the name, records repository and branch and starts the turn; Web shows both in the header.
2. Sessions gets the author's token from Identity (none: `no-credentials`) and asks Workspaces to `prepare`. The first time it clones; a failure ends the turn with `clone-failed`, leaves nothing behind, and the next send retries. Later, a missing worktree ends the turn with `worktree-missing`; nothing is re-cloned.
3. The adapter opens or resumes the conversation on the author's client with the session's tools.
4. For each call, Agent tools checks the context, waits for the session's previous call, runs it through Workspaces or the Dev container and reports its start and finish, which Web shows. Refusals, failing commands and an unavailable container are results for the model, so the turn still ends with a reply.
5. The reply ends the turn and is saved after the tool entries; later calls are refused.

### 3. Deploy v0.5

`npm run deploy` runs as in v0.4 and also checks git, rootless Docker and the pinned image, and seeds the stand-in repository if missing. The service applies migration 003, prepares its folders and removes leftover `c1-dc-*` containers before passing the HTTPS health check. Failures stop with one line.

### 4. Remote check

`npm run test:remote` drives headless Edge with a disposable profile; its prompts start with "[test:remote]" and its sessions stay. It runs v0.4's checks (4110 closed, stand-in sign-in, sessions and sign-in across a restart, Flow 5, forged and real sign-out) and, before signing out:

1. A session on `c1-fixture/demo` asks the agent to add `multiply(a, b)` to `src/math.js` with a test, run `node --test` and commit. Edge sees tool entries for an edit, `run_command` and `git_commit`.
2. Over SSH it finds, in that session's git dir, a new commit on `archon/<short-id>` authored by the owner's login; `node --test` passes again in a fresh `c1-dc-<short-id>-verify` container with the same limits; the worktree's files belong to `copilot-dev`; no `c1-dc-*` container remains; and `grep -F -f data/standin-token` over the git dir, the worktree and the unit's journal finds nothing (counts only; the token is never printed).
3. After `remote -- restart`, a follow-up in that session asks the agent to run the tests and list the functions in `src/math.js`: a new container runs and the reply names `multiply`, so the edits survived (Bob resumes).
4. A session on `dunalduck0/archon-lite` asks for the `name` in `package.json`; the reply says `archon-lite`, proving a real clone from github.com with the owner's token.

### 5. Database restart under a running service

As in v0.3 (A-18); signed-in browsers stay signed in.

### 6. Rejected or changed credentials

As in v0.4 (A-21); a clone uses the token current at that turn.

## Architecture invariants

- **A-01 Configured address only.** Listen only on `ARCHON_HOST`, never 0.0.0.0; reject a foreign Host or cross-site Origin. *Behavior test.*
- **A-02 Only Archon's tools.** Chat-only sessions get no tools; repository sessions get only Agent tools' set. Built-in and MCP tools stay off, custom instructions are skipped, the SDK works in the empty workspace and every permission request is denied. *Adapter unit test; live smoke.*
- **A-03 Text never becomes markup.** All text, logins, repository names and tool output included, is escaped, with no inline script and a strict content security policy. *End-to-end test.*
- **A-04 One turn per session.** A send during a turn returns "busy" and changes nothing; a loaded session is never running. *Behavior test.*
- **A-05 No raw errors or secrets.** Users see only fixed failure texts; logs never hold prompts, replies or tool output. No log, page, tool result, worktree, git dir, container or error holds raw error text, SQL, tokens, OAuth codes, PKCE verifiers, the client secret, cookies, `secret-key`, the TLS key or the database password, and stored sessions hold no credentials. *Behavior tests with a fake token.*
- **A-06 SDK behind the adapter.** Only `src/agent/copilot.ts` imports `@github/copilot-sdk`; imports follow the diagram. *Structural check.*
- **A-07 No build step.** Erasable TypeScript, `.ts` imports, `tsc --noEmit` in `npm test`. *Type check.*
- **A-08 Tests leave real data and GitHub alone.** `npm test` and `npm run test:e2e` use the scripted SDK, the fake GitHub, the fake runner, local bare repositories and temporary folders or a memory store; `npm test` needs no network, login, browser, Docker or database. `test:pg` touches only `*_test` databases and the test role's objects. *Structural check; `test:pg` self-check.*
- **A-09 Storage behind the store.** Only `src/store/` reads or writes sessions, users and browser sessions. *Structural check.*
- **A-10 Atomic, forgiving storage.** A save leaves the old or the new state; an unreadable file is skipped with one log line, never deleted. *Offline tests and `test:pg`.*
- **A-11 Restart keeps sessions, sign-ins and worktrees.** After a restart every session opens, a cut-off turn shows the restart notice, browsers stay signed in and a repository session continues in its worktree. *Offline test; `npm run test:remote`.*
- **A-12** is retired with the access key; A-19 replaces it.
- **A-13 Stay inside the arena.** On Ubuntu everything writes only under `~/arena/c1` (plus the journal and rootless Docker's storage for `c1-` objects), uses ports 4100–4199 (never 4190), binds 192.168.1.55 or 127.0.0.1 and uses `c1-` names (`c1-archon`, `c1-oauth-standin`, `c1-pg`, `c1-pgdata`, `c1-dc-*`), named in every Docker command. The shared `node:24-alpine` image is only read and run by digest, never pulled, tagged or removed. *Structural check of the constants; `npm run test:remote`.*
- **A-14 Driver behind the Postgres store.** Only `src/store/postgres-store.ts` imports `pg`. *Structural check.*
- **A-15 Forward-only migrations.** Numbered files run once, in order, in a transaction under an advisory lock, never edited once applied; a newer schema stops startup. *`test:pg`.*
- **A-16 Database private.** `c1-pg` is published only on 127.0.0.1:4132; its password lives only in its 0600 file and the database. *`test:pg`; structural check; `db status`.*
- **A-17 Import keeps the files.** Only into a database without sessions, in one transaction, never deleting a file. *`test:pg`.*
- **A-18 A database outage is not a crash.** Without it, startup exits with one line; at runtime saves fail with a log line, the service and sign-ins keep working, `/healthz` never queries it and the next change saves the whole session. *`test:pg`; Flow 5.*
- **A-19 Signed in and admitted.** Every request but the open routes needs an unexpired browser session of an admitted account, checked on every request and while streaming, by numeric GitHub ID; only cookie hashes are stored. *Fake GitHub tests.*
- **A-20 HTTPS only.** Off 127.0.0.1 the service serves only TLS; nothing listens on 4110; the TLS key is 0600. *Startup test; `npm run test:remote`.*
- **A-21 The author's credentials only.** A turn, its clone and its tools use only the session author's client and token; missing or rejected credentials fail the turn, never falling back to the host login, the host's git credentials or another user. *Adapter, Sessions and Workspaces tests; `npm run test:remote`.*
- **A-22 Tokens sealed at rest.** A stored GitHub token is only AES-256-GCM ciphertext under `secret-key` (0600). *Store tests on raw rows and files.*
- **A-23 Sign-in integrity.** Single-use `state` and PKCE S256; a not-admitted account gets no cookie or stored row; sign-out needs the form token. *Fake GitHub tests.*
- **A-24 No GitHub writes; stand-ins outside the product.** v0.5 only reads GitHub: no push and no API write. Nothing in `src/` imports the GitHub stand-ins. *Structural check.*
- **A-25 Bound for life.** A repository session's author, repository and branch are set at creation and never change, and its worktree is only `<dataDir>/worktrees/<sessionId>`. Tools act only during a running turn of their own session whose run author is the session's author; no argument chooses the author, repository, branch or worktree. *Behavior tests, including a call after the turn ends.*
- **A-26 Paths stay in the worktree.** File tools refuse absolute paths, `..`, `.git` and anything whose real location is outside the worktree, and never write through a symlink. *Behavior tests with hostile paths and symlinks.*
- **A-27 Host git runs no repository code and keeps no token.** Only `src/workspaces/` starts git, from an argument list with C-12's settings: hooks off, host config ignored, the git dir outside the worktree. The token is only in the clone's environment, never in the git dir, a remote URL or the worktree. *Behavior tests with a hostile hook and `.git` link; structural check; Flow 4.*
- **A-28 Commands only in the dev container.** Only `src/devcontainer/` starts a process for a command: C-14's `docker run --rm` with the pinned digest, the fixed limits and only the worktree mounted, never a host shell. Any failure returns a fixed result and nothing runs on the host. *Runner argument tests; structural check; `npm run test:remote`.*

## Open questions and risks

- **OAuth app tokens:** whether Copilot accepts a registered OAuth app's token is unproven, and cloning private repositories with it needs the `repo` scope, which v0.4's "no extra scope" proposal did not ask for. Decide when the app is registered.
- **Repository text steers the model:** files and command output reach the model and may try to redirect it. Tools confine it to the worktree and an offline container, and nothing is pushed; a future push needs more care (v0.7).
- **Disk and capacity:** worktrees are never removed and there is no host-wide container limit beyond one call per session at a time; a large clone or many sessions can fill the disk.
- **Container isolation** rests on rootless Docker, user namespaces and the kernel; a kernel escape reaches `copilot-dev`, not root.
- **The shared image:** if another contestant removes `node:24-alpine`, commands fail with "Dev container failed to start." until the operator restores it; deploy reports it.
- **Carried:** losing `secret-key` forces a new sign-in; a rollback to an older release stops on the newer schema; the self-signed certificate lasts 825 days with no renewal; the SDK runtime is assumed never to write the token into the Copilot home; a full disk loses changes quietly; after a host reboot only `c1-pg` returns.
