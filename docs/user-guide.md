# Archon-Lite user guide

Archon-Lite is a shared, sessions-only coding-agent UI. It runs on one server and members use Microsoft Edge to submit tasks, inspect progress, share work, and follow pull requests. The server owns execution; closing Edge does not stop a task.

## Install and start

Install Node 24+, npm, and Git. From the repository root:

```powershell
npm ci
$env:IDENTITY_MODE = 'standalone'
npm start
```

Open `http://127.0.0.1:4500/`. The explicit standalone mode uses disk under `c5-data/`; set `DATA_DIR` to an external persistent directory if desired. It is not the shared production deployment. On POSIX, the equivalent is `IDENTITY_MODE=standalone npm start`.

Shared production uses PostgreSQL, not disk fallback. Configure `DATABASE_URL`, `IDENTITY_MODE=shared`, `AGENT_MODE=sdk`, `IDENTITY_ROSTER` (GitHub account IDs and logins), `GITHUB_CLIENT_ID`, `TLS_CERT_FILE`, `TLS_KEY_FILE`, and `PUBLIC_ORIGIN` (exact HTTPS origin). The server requires a trusted TLS certificate when other users connect; operator certificates must be trusted by their browsers. Keep PostgreSQL and Docker controls private. Use `npm start` after configuring the environment. The owned Ubuntu walkthrough used `https://192.168.1.55:4501/`. Never copy credentials into the checkout or use global host tokens for shared operation.

## Sign in and admission

Open the server origin in Edge and choose **Sign in with GitHub**. GitHub sign-in, admission, Copilot access, and repository write permission are separate. The owner configures the admitted roster; an unadmitted account cannot read sessions, search, or subscribe. GitHub DEVICE sign-in shows a code and link; complete it in GitHub and return to Sessions. If sign-in fails, verify the account is on the roster and that GitHub has granted the requested scopes. If the SDK reports missing credentials, sign in again in Sessions and check that the original account has Copilot access. The account menu shows the current actor and roster; **Sign out** ends the browser session.

![Alice's account menu](versions/evidence/e2e/10-account/01-account-menu.png)

## Create and share sessions

Use the **New session** box above the list. Enter a first task to create the session and submit it together, or leave it empty to create an empty session. The session has an ordinary URL; admitted members may open it in their own Edge window and see the same ordered history. Search on the home page finds sessions and transcript passages; filters may narrow by creator, participant, status, repository or date.

![New session box](versions/evidence/e2e/01-shared/02-alice-home.png)
![Alice and Bob's shared history](versions/evidence/e2e/01-shared/05-bob-same-history.png)

Only the turn holder may submit. **Claim turn** transfers submission rights, not authorship or run controls. Bob can submit while Alice runs; his task is queued. Only Alice can stop or resume her run, and Bob cannot stop it. When Alice asks an author question, the model request and host capacity are released, but her session still holds its FIFO position; Bob's queued task starts after Alice stops or finishes. Alice can answer her own question, or stop and resume later; a resumed run does not interrupt another active task.

![Bob claiming and submitting](versions/evidence/e2e/02-claim/01-bob-claim.png)
![Bob's task is queued while Alice waits](versions/evidence/e2e/02-claim/02-bob-submitted.png)
![Alice's stopped run and Bob's completion](versions/evidence/e2e/03-stop/02-bob-completed.png)

## Pull requests and repair

The PR menu shows linked pull requests, exact head, current checks, reviews, blockers and next action. GitHub is opened through ordinary links; browser writes are not exposed. The agent can commit, test in a disposable container, push the tested commit and open a PR under the original author's account. It can opt in to follow a PR; a waiting check or review releases model capacity and is polled in the background.

If checks fail or a reviewer asks for an in-scope change, the original SDK can repair, retest and push to the same branch. At most three distinct repairs are automatic; repeated observations do not increase the count. A fourth needed repair is blocked. A question may be answered without a new commit; an out-of-scope request must not change the task, branch rules or actor. Merge requires the tested head, passing configured checks and review, no blocking threads and permitted branch rules. The account's automatic merge policy is separate from explicit merge; a waiting review is not a failure.

![Linked PR and gate details](versions/evidence/e2e/08-pr/02-bob-pr-details.png)
![GitHub PR opened from the UI](versions/evidence/e2e/08-pr/03-github-bob-pr.png)

## Files and Memory

**Files** opens the merged SDK file tree. It combines SDK-authored files for the session across admitted authors and runs; directory names and file paths are monospace. An ordinary link opens Markdown, JSON, static HTML or images in a new tab. HTML is isolated, with scripts and external loads blocked. Unsupported executable content is never opened. A colliding filename keeps the original holder's name; the newcomer receives a stable numbered suffix. The SDK `sdk_file` tool writes bounded text files in the current run's registered SDK home.

![Merged SDK Files](versions/evidence/e2e/07-files/01-merged-sdk-files.png)
![Alice's shared Markdown](versions/evidence/e2e/07-files/02-alice-markdown.png)

Memory is shared and attributed, but is accessed through agent tools, not a separate browser editor. Ask the agent to use `memory_search`, `memory_query`, `memory_read` or `memory_create`/`memory_update`; entries record the acting author and source run. Sessions tools similarly support `session_search`, `session_query`, `session_read` and `session_note`. Identical request IDs replay rather than duplicate; an entry can be updated only by the acting author with source attribution.

![Agent note and search](versions/evidence/e2e/05-memory/01-search-query-note.png)
![Home search result](versions/evidence/e2e/05-memory/02-home-search.png)

## Troubleshooting

| Symptom | Action |
|---|---|
| `401` or sign-in page | Sign in again to GitHub in Sessions; do not use a host token. |
| `403 Not admitted` | The roster owner must verify the stable GitHub account ID; sign-in alone does not admit it. |
| `403` on Stop/Resume | Only the original task author may control that run; claim changes submission only. |
| `Copilot SDK unavailable` | Sign in again in Sessions and check the account's Copilot seat; a different member's SDK is never substituted. |
| `Waiting for author answer` | The original author should answer in the run; Stop preserves the question for later Resume. |
| `503` isolation or restore suspension | The operator must investigate isolation/attribution and reconcile any outstanding GitHub effects; no host execution fallback is permitted. |
| PR waiting or blocked | Read the specific gate and next action; required checks and review must pass for the current exact head. |
| Certificate warning | Use a trusted HTTPS certificate and exact configured origin; do not disable browser certificate checks for normal operation. |

The [E2E evidence index](versions/evidence/e2e/README.md) maps walkthrough screenshots to sessions and GitHub evidence and identifies deliberately skipped human-account scenarios.
