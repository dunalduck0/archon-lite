# Archon-Lite operator and user guide

Archon-Lite gives an admitted workspace a shared coding-agent UI in Microsoft
Edge. The server, PostgreSQL and rootless Docker run on Ubuntu. Each task uses
its submitter's GitHub and Copilot permissions, not the turn holder's or owner's.

For new C3 acceptance tasks, use the [isolated test repository](test-repository.md),
not the shared repository referenced in historical walkthrough captures.

## Install on Ubuntu

These are operator instructions, not commands run automatically by sign-in.
Use a dedicated unprivileged account with Node.js 24+, Git, rootless Docker
29+, OpenSSL, the `acl` package (`setfacl`), and PostgreSQL client tools installed. Complete Docker's documented
rootless setup for that account first. Verify:

```sh
node --version
git --version
docker info
pg_dump --version
setfacl --version
```

For the c3 deployment, all files are under `~/arena/c3/`, PostgreSQL is private
on port 4332, and the web server uses only `192.168.1.55:4343`. Substitute your
own dedicated IP when installing elsewhere; never bind to `0.0.0.0` or `::`.

```sh
umask 077
mkdir -p ~/arena/c3/{app,data,worktrees,copilot-homes,tls}
chmod 700 ~/arena/c3/worktrees ~/arena/c3/copilot-homes
git clone --branch arena/c3-neon https://github.com/dunalduck0/archon-lite.git ~/arena/c3/app
cd ~/arena/c3/app
npm ci --no-audit --no-fund
npm run typecheck
npm test
```

If `app` already exists, use a separately reviewed checkout/update instead of
overwriting an active installation. Install the desired reviewed revision.
Create `~/arena/c3/postgres.env` with a strong generated password:

```sh
printf 'POSTGRES_USER=archon\nPOSTGRES_DB=archon_live\nPOSTGRES_PASSWORD=%s\n' \
  "$(openssl rand -hex 32)" > ~/arena/c3/postgres.env
chmod 600 ~/arena/c3/postgres.env
docker run -d --name c3-postgres --restart unless-stopped --memory=1g \
  --env-file ~/arena/c3/postgres.env \
  -p 127.0.0.1:4332:5432 \
  -v "$HOME/arena/c3/data:/var/lib/postgresql/data" postgres:16-alpine
docker exec c3-postgres pg_isready -U archon -d archon_live
docker pull node@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f
```

Do not run the container creation command a second time against an existing
deployment. Preserve its data directory and password. Use a trusted TLS
certificate for the server IP/name. For a private test installation only:

```sh
openssl req -x509 -newkey rsa:3072 -nodes -days 30 \
  -keyout ~/arena/c3/tls/key.pem -out ~/arena/c3/tls/cert.pem \
  -subj '/CN=192.168.1.55' -addext 'subjectAltName=IP:192.168.1.55'
chmod 600 ~/arena/c3/tls/key.pem
```

Trust the certificate through your organization's normal certificate process.
Do not disable certificate validation in ordinary user browsers. Register a
GitHub OAuth app with device flow enabled. Its client ID is public; no client
secret is required. Obtain each admitted user's numeric ID (`gh api users/LOGIN
--jq .id`), then create `~/arena/c3/service.env` with real absolute paths:

```ini
HOST=192.168.1.55
PORT=4343
DATABASE_URL=postgres://archon:REPLACE_WITH_DATABASE_PASSWORD@127.0.0.1:4332/archon_live
ARCHON_AUTH_MODE=device
ARCHON_GITHUB_CLIENT_ID=REPLACE_WITH_OAUTH_APP_CLIENT_ID
ARCHON_ADMITTED_GITHUB_IDS=REPLACE_WITH_OWNER_ID,REPLACE_WITH_SECOND_USER_ID
ARCHON_OWNER_GITHUB_ID=REPLACE_WITH_OWNER_ID
ARCHON_COOKIE_SECRET=REPLACE_WITH_OPENSSL_RAND_HEX_32
ARCHON_COPILOT_MODE=live
ARCHON_GITHUB_MODE=live
ARCHON_DEVCONTAINER_RUNNER=docker
ARCHON_DEVCONTAINER_IMAGE=node@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f
ARCHON_WORKTREES_DIR=/home/copilot-dev/arena/c3/worktrees
ARCHON_COPILOT_HOMES_DIR=/home/copilot-dev/arena/c3/copilot-homes
ARCHON_TLS_CERT=/home/copilot-dev/arena/c3/tls/cert.pem
ARCHON_TLS_KEY=/home/copilot-dev/arena/c3/tls/key.pem
```

Use the password from the protected PostgreSQL environment file; do not put it
in a shell command, repository or screenshot. Protect `service.env` with mode
600. Retain the cookie secret securely: changing it invalidates browser sessions
and prevents decrypting credentials written with the old secret.

### Run as a user service

Create `~/.config/systemd/user/c3-archon.service` (replace paths and the Node
executable with the absolute result of `command -v node`):

```ini
[Unit]
Description=c3 Archon-Lite
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/home/copilot-dev/arena/c3/app
EnvironmentFile=/home/copilot-dev/arena/c3/service.env
Environment=PATH=/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/bin/node /home/copilot-dev/arena/c3/app/src/index.ts
Restart=on-failure
RestartSec=5
UMask=0077
NoNewPrivileges=yes

[Install]
WantedBy=default.target
```

```sh
systemctl --user daemon-reload
systemctl --user enable --now c3-archon.service
systemctl --user status c3-archon.service --no-pager
journalctl --user -u c3-archon.service -n 50 --no-pager
```

An administrator may enable lingering for the dedicated account so its user
services survive logout. Verify the service's Node and Docker paths, rootless
Docker socket and PostgreSQL readiness. Failed isolation checks suspend
admissions and writes with HTTP 503; there is no fallback to host commands.
The host prepares only the selected worktree's POSIX ACLs using the actual
rootless UID mapping. Containers remain non-root, network-isolated, and mounted
to that one worktree. The trusted image includes local Git/build tools; it
deliberately has no GitHub credentials or `gh`. Authenticated GitHub actions use
the product's author-bound tools, never container networking.
The deployment used for the evidence ran Ubuntu 26.04.1 LTS; a fresh OS
installation is not implied by that observation.

## Sign in and admit members

Open `https://192.168.1.55:4343/login` in Edge, start GitHub sign-in, and complete
the displayed device code on GitHub as yourself. Return to the app. A successful
GitHub login does **not** admit an account automatically: an unlisted ID sees
**not admitted**, even when there are free places. The workspace starts with
two places; only its owner can expand the cap, to a maximum of ten.

![Sign-in page](versions/evidence/e2e/s1-shared-session/01-sign-in-page.png)

The current UI has no roster management screen. The owner can use the
authenticated, CSRF-protected `POST /api/admin/members` endpoint. In the owner's
app tab, use Edge developer tools with the page's CSRF value (do not copy
cookies or tokens to another site):

```js
const csrfToken = document.querySelector('input[name="csrfToken"]').value;
await fetch("/api/admin/members", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    action: "admit", githubId: "NUMERIC_GITHUB_ID", login: "GITHUB_LOGIN",
    avatarUrl: "", csrfToken
  })
}).then(async response => {
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
});
```

Use `action: "setCap", cap: 3` to increase the cap before adding a third member,
or `action: "revoke", githubId: "ID"` to remove a member. The owner cannot revoke
themself. Revocation ends access to shared history and active event streams;
it does not transfer ownership of a user's running tasks.

Signing out ends that browser's session, not the server's tasks or another
browser's session. Reuse an existing signed-in browser; do not repeatedly
generate grants merely because you reopen a tab. When the service supplies
refresh credentials, renewal uses that same account. Rejected authorization
requires that user to sign in again, never someone else's token.

## Create a session and work with the agent

On Home, enter a title and optional `owner/repository`, then choose **New
session**. Describe the task, constraints and desired verification, and
**Send**. The conversation shows queued/running/waiting/completed states and
streams the agent's progress. Keep the tab open to watch, or return later:
the server continues independently of the browser.

![New shared session](versions/evidence/e2e/s1-shared-session/04-new-session.png)

The run's submitter alone can **Stop**, **Resume** or answer its question.
Stop cancels the current attempt but preserves committed conversation and
worktree edits. Resume queues a fresh attempt under the same author. A question
holds this session's FIFO while releasing host execution capacity; answer it
to continue that task, or Stop it to release the next queued task.

![Stop and Resume](versions/evidence/e2e/s3-stop-and-resume/04-alice-resumed.png)

After an unexpected server interruption, the saved SDK session and worktree
are used for continuation. If the server cannot establish a safe continuation
or an external write's outcome, it blocks instead of blindly rerunning the
original prompt. Read the blocker and its next action.

For pipelines or compound shell commands, ask the agent to use
`workspace_runCommand` with the full `command` and omitted/empty `args`, for
example `printf %s hello | sha256sum`. This uses `sh -c` **inside the container**.
For literal executable arguments, use `command: "node"` with
`args: ["--test", "example.test.mjs"]`. Shell syntax inside nonempty argv is
literal, not evaluated. Commands requiring more time must set `timeoutMs`,
up to 120000. Neither form enables host execution or container network access.

## Share a session and claim the turn

Every admitted workspace member can open a session and see the same history.
**Claim turn** gives you the prompt box; it does not stop someone else's run.
Your submitted task queues behind theirs. The original submitter's controls
and credentials remain theirs even after you claim the turn.

![Bob claims the turn](versions/evidence/e2e/s2-turn-and-queue/02-bob-claims-turn.png)

Home creator/participant filters and sorting are reflected in the URL, so
you can bookmark a view. Viewing or claiming alone does not make someone a
participant; submitting a prompt does.

## Pull requests, repair and the red dot

Ask the agent explicitly to push and open a PR when ready. Its changes stay in
the run's worktree until a requested GitHub action succeeds. PRs created by a
session's runs appear in its **PRs (n)** menu, with links opening GitHub in a new
tab. Home also shows compact PR state marks. The worst-state dot is **red** if
any listed PR has failed CI or requested changes; it is not a count of bugs.
Merged is green; a closed-unmerged PR is a separate state.

The server waits for required CI/review without occupying a model slot.
Failures or review change requests allow up to three automatic repair attempts;
the next failure blocks for human direction. A passing build is not permission
to ignore an outstanding review or unresolved thread. Merge rechecks the
expected head SHA, checks and review state, so a newer push cannot silently
merge an unverified revision.

![Fresh same-PR CI and review repair completed](versions/evidence/e2e-round4/s8-pr-repair/09-merged-green.png)

The [round-4 capture](versions/evidence/e2e-round4/README.md) records the
initial real CI failure, subsequent repair commits and final merge on one PR.
The [current acceptance index](versions/walkthrough.md) separates those newer
proofs from retained historical captures and explicitly deferred S4.
If a GitHub response is lost, inspect the recorded intent/outcome and remote
state before retrying. Do not manually repeat an uncertain merge.

## Files and Memory

Expand **Files** in a session to see artifacts written to its authors' SDK
session folders. Open a viewable file in a new tab; use **Preview**/**Code**
for Markdown or HTML. HTML previews are sandboxed and cannot load remote
resources or use the signed-in app's authority. Unsupported binary entries
are not downloadable links. Conversation redaction does **not** redact the
artifact file itself; never ask an agent to put credentials in an artifact.

Memory is a shared agent tool, not a separate user-editable notebook screen.
Ask, for example: "Search our sessions for the deployment decision, read its
context, and save the reusable decision to Memory with the source session."
Ask a later task to query/read it. Notes show their agent and author attribution.

![Sessions and Memory result](versions/evidence/e2e/s5-shared-memory/02-tool-results.png)

## When something fails

GitHub rate limiting is not an authorization failure. Wait until the displayed
retry time; the server backs off automatically without changing the author or
consuming a repair attempt. Do not repeatedly sign in or switch accounts.
Large retained PR backlogs can make individual status updates take minutes.
Keep the relevant session open to give all its PRs visible-session polling
slots; a closed tab's PRs still refresh in the background. Do not repeatedly
reload or sign in to force checks.

An authorization failure affects the original author only. Check that author's
GitHub/Copilot access, restore it using sign-in if rejected, and then follow the
run's recovery instructions. A Docker/isolation blocker needs the operator to
repair the trusted runner, not to enable host execution. A reconciliation
blocker needs the remote PR/branch checked before retrying a write. Preserve
the run ID, visible message and timestamp when reporting an error; do not
include tokens, cookies, private keys or database URLs.

Before upgrading, stop the service and back up PostgreSQL, worktrees, author
SDK homes and keys together using the protected backup tooling. Restore only
to an isolated deployment and complete the product's reconciliation step before
reopening writes. With the protected environment loaded and service stopped:

```sh
npm run backup -- --backup-dir "$HOME/arena/c3/backups/REVIEWED_BACKUP_NAME" \
  --pg-container c3-postgres --pg-db archon_live --pg-user archon \
  --worktrees-dir "$HOME/arena/c3/worktrees" --keys-dir "$HOME/arena/c3/tls"
```

Back up the separately configured author `copilot-homes` directory and protected
environment files as well. A restore uses `npm run restore --` with the same
named flags against a dedicated target database and paths; provide its
`DATABASE_URL` in the protected environment. The command performs reconciliation.
Do not point a trial restore at the running production database. Keep backups
outside the web-served artifact tree and treat them as credentials.

The [walkthrough](versions/evidence/e2e/README.md) lists the actual screenshot
and GitHub reference for each scenario and explicitly marks human-gated or
unfinished proof. In particular, stored-grant reuse is not a new sign-in
recording, and token deletion is not proof of GitHub-side Copilot revocation.
