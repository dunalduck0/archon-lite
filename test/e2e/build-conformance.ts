import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const source = process.argv[2] ?? "docs/versions/conformance.md";
const text = fs.readFileSync(source, "utf8");
const rows = text.split(/\r?\n/).filter((line) =>
  /^\| \d+ \|/.test(line) && /\| (REAL|PARTIAL|MISSING|STAND-IN|HUMAN-GATED) \|/.test(line));
assert.equal(rows.length, 212, "The reviewed requirement set must contain exactly 212 rows.");
const updates = new Map<number, [string, string]>([
  [5, ["REAL", "evidence/13-v21-closure.txt: /etc/os-release reports Ubuntu 26.04.1 LTS. No fresh OS installation is claimed."]],
  [24, ["REAL", "sessions-v02 GitHub write journal test; github-pr SHA-pinned merge test. Push, merge and reply intents/outcomes persist in sessions_runs.safety_json; PR creation retains its prior intent."]],
  [25, ["REAL", "sessions-v02 GitHub write journal test observes the saved push SHA before retry is possible; unknown results block. GitHub merge reconciliation tests retain lost-response coverage."]],
  [34, ["REAL", "evidence/16-v21-postgres.txt and pg-conformance.ts: two independent PostgreSQL identity pools race for the final place; exactly one succeeds, one AdmissionLimitError, final admitted count 10. Isolated test database dropped afterward."]],
  [48, ["REAL", "memory.test.ts: existing-entry updates, attribution, immutable retries/conflicts and rollback; optional entryId exposed by memory.write agent tool."]],
  [61, ["REAL", "github-live pendingCheckNames/requestedReviewers observation; Sessions persists named waitingMessage; ui-conformance test renders it through HTML/SSE. Live named-review capture remains in walkthrough scope."]],
  [65, ["REAL", "RunSnapshot.lastConfirmedStep; blocked display always includes a last-confirmed step, conservatively Task accepted when no later checkpoint exists; GitHub journal records confirmed remote outcomes."]],
  [66, ["REAL", "Blocked snapshots append an explicit next action if absent; uncertainty and original-author auth errors provide service-specific recovery guidance."]],
  [67, ["REAL", "sessions-v02 recovery test preserves partial text and sends explicit continuation context to the saved SDK session. Missing continuation state blocks instead of replaying the task."]],
  [69, ["REAL", "Missing Copilot credential message names Copilot, GitHub sign-in/entitlement and task recovery; existing SDK-auth and original-author isolation tests."]],
  [76, ["REAL", "sessions-v02 journal test records a late push result after Stop without reviving the run. Merge uses the same durable outcome method."]],
  [78, ["REAL", "sessions-v02 journal/recovery tests plus workspace-worktree recovery test: outstanding effects observed, prior text/worktree preserved, fresh attempt fenced."]],
  [82, ["REAL", "Pending GitHub journal entries prevent PR creation/new writes and Resume; recovery reconciles branch SHA, merged PR or reply marker before unblocking."]],
  [94, ["REAL", "evidence/37-round4-delivery.json and e2e-round4/: actual missing-banner CI failure, same-PR CI and inline review repairs, current approval and merge on isolated C3 PR23. S8 independently passed round5. Historical shared PR46 remains an incomplete earlier attempt."]],
  [95, ["REAL", "github-live.test.ts reply test: paginated retry-marker reconciliation after a lost response posts one comment, no commit; tool binds the original author and restricts replies to this run's own PR, with a durable payload fingerprint. This is regression evidence, not a live PR-question screenshot."]],
  [96, ["REAL", "agent-tools.test.ts bounded sessions.block(reason,nextAction) test verifies actual blocked state, explanatory next action and immutable run context. No fresh live reviewer escalation is claimed."]],
  [98, ["REAL", "github-live tests: paginated GraphQL reviewThreads, unresolved thread prevents merge even without branch protection, malformed/error observations fail closed."]],
  [105, ["REAL", "github-pr.test.ts shared repair-budget test reopens the store after repair 2, retains the count across new pushed heads, and rejects repair 4. No hard-coded preseeded budget."]],
  [106, ["REAL", "github-pr.test.ts: repair 3 passes checks while review is pending, remains waiting with count 3, then the saved third-fix state can recover, receive approval and merge without a fourth repair. Deterministic service-double proof."]],
  [111, ["REAL", "Durable journal and continuation tests cover uncertain push/merge; no transcript clearing or original-prompt replay. Unknown outcomes block further mutation."]],
  [125, ["REAL", "Trusted default is Node 24 Bookworm pinned to node@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f. Evidence 19 exercises that exact image with Git/build tools, scoped/default ACLs, nonzero UID, one worktree, no socket/network/sibling/token exposure; evidence 20 deploys it."]],
  [137, ["REAL", "Restore CLI calls Sessions.recover; same durable push/merge/reply journal reconciliation runs before dispatch; unresolved effects block."]],
  [140, ["REAL", "Persisted GitHub journal, continuation context, named waitingMessage and lastConfirmedStep. Focused Sessions/GitHub/UI tests."]],
  [143, ["REAL", "Fresh Edge profiles/session and shared Alice/Bob history are captured in e2e/s1-shared-session; evidence 13 identifies Ubuntu 26.04.1. The user guide documents the standalone Node/PostgreSQL/rootless-Docker installation, with no Azure/Archon service dependency. No fresh OS reinstall or repeated device-flow sign-in is claimed."]],
  [145, ["REAL", "evidence/41-restart-authorship.json and e2e-restart-authorship/: Alice's actual running container and Bob's queued task survive the single deployment; Bob Stop returns 403; the same PR54 receives Alice-authored/committed post-restart ec6933e after pre-restart 557bd5f, then genuinely approved-head merges. Bob completes under Bob; a separate stopped run stays stopped until Alice resumes/answers. Producer intent-snapshot error retained; observation resumed without another restart or operator PR writes."]],
  [146, ["REAL", "sessions-v02 and sessions-v06 FIFO tests: a question holds its session but not host capacity; Bob starts only after Alice answers or stops. Fresh browser recapture recorded separately."]],
  [147, ["HUMAN-GATED", "S4 UNTESTED by explicit user deferral. sessions-v06 covers Alice service rejection while Bob continues using a service double, not a genuine GitHub-side grant revoke. Do not execute or substitute a revoke."]],
  [149, ["REAL", "Fresh e2e/observations.json S6: supervisor-owned real server SIGKILL/restart preserves Alice's partial history and resumes queued Bob under Bob. Prior ev09/ev11 commit stopped persistence and stale-attempt rejection. The literal target permits restart OR reboot; no shared-host reboot is claimed."]],
  [151, ["REAL", "evidence/37-round4-delivery.json: C3 PR23 actual failed CI and review repairs through approved-head merge; C3 PR25 three repairs then fourth-request block. S8/S8B independently passed round5. Waiting releases host capacity in regression tests; not a new simultaneous live-capacity measurement."]],
  [154, ["REAL", "ui-conformance tests: avatar details closed initially; authenticated error pages retain avatar/theme/logout."]],
  [167, ["REAL", "UI monospace PR references/file paths/identifiers; ui-conformance coverage and stylesheet selectors."]],
  [168, ["REAL", "Explicit light/dark syntax palettes; ui-conformance palette contrast test."]],
  [169, ["REAL", "ui-conformance test checks syntax tokens/status text and non-text PR dots in both themes, in addition to prior live body/link/button measurements."]],
  [170, ["REAL", "ui-conformance merged PR worst-state test and green merged style; failures outrank merge."]],
  [175, ["REAL", "Independent round5 U1-U4 passed live Home/PR UI. pr-and-files/UI snapshot repair regressions and earlier live ui-pr-marks screenshots cover mark rendering and reconnect; round4-ci captures actual no-reload check transitions."]],
  [183, ["REAL", "Prior v1.7 open-to-closed PR #23 proof (10-v17-live-proof.txt); stopped-before-waiting poller regression and correct state fields. Historical #17/#18 screenshots remain explicitly stale."]],
  [186, ["REAL", "v1.7 independent display polling continues after Stop/finish; github-pr regression covers Stop before waiting. Historical ev08 does not describe current polling."]],
  [189, ["REAL", "artifacts tests: persisted collision assignments survive added/removed entries, author runs and restart; confined metadata and tamper/symlink tests."]],
  [191, ["REAL", "ui-conformance tests: 2-second serialized Files refresh while running, preserved folder state, stopped on auth loss/pagehide."]],
  [201, ["REAL", "pr-and-files.test.ts writes an actual Markdown link to a second session's artifact, follows it successfully as another admitted member, and receives 401 without a browser session."]],
]);
const result = rows.map((row, index) => {
  const cells = row.split(" | ");
  assert.equal(Number(cells[0]!.slice(2)), index + 1);
  const update = updates.get(index + 1);
  if (!update) return row;
  assert.ok(cells.length >= 5);
  return `${cells.slice(0, 3).join(" | ")} | ${update[0]} | ${update[1]} |`;
});
const counts = new Map<string, number>();
for (const row of result) {
  const grade = row.match(/\| (REAL|PARTIAL|MISSING|STAND-IN|HUMAN-GATED) \|/)?.[1];
  assert.ok(grade, row);
  counts.set(grade, (counts.get(grade) ?? 0) + 1);
}
const header = `# v1.0 requirement-level conformance

The 212 requirement IDs/source references are preserved from the independent
review of ba00076. Unchanged rows retain that review's evidence/grade; old line
numbers refer to ba00076, not the current source. Changed rows name the new
implementation and focused evidence. REAL means product code plus regression
or committed live evidence, **not** that every scenario was freshly exercised.
The [walkthrough](evidence/e2e/README.md) separately labels fresh, retained and
unfinished live browser steps. Human sign-in/revoke is not replaced by a mock.

Abbreviations retained from the review: idx=web/index.ts, tpl=web/templates.ts,
app=web/assets/app.js, css=web/assets/styles.css, ses=sessions/index.ts,
art=sessions/artifacts.ts, tools=agent-tools/index.ts, dc=agent-tools/devcontainer.ts,
gh-live=github/live-backend.ts, cop=copilot-adapter/index.ts. Paths start at src/.
evNN denotes evidence/NN-*.txt.

| Grade | Rows |
|---|---:|
${[...counts].map(([grade, count]) => `| ${grade} | ${count} |`).join("\n")}
| Total | 212 |

Regenerate without changing IDs:
\`node test/e2e/build-conformance.ts [path-to-original-review]\`.
Do not upgrade partial live scenarios from screenshots of retained end states.
The original review asked for a host reboot in S6; the target permits server
restart **or** host reboot. A shared-host reboot has not been performed.

| # | Source | Requirement | Grade | Evidence |
|---|---|---|---|---|
`;
fs.writeFileSync(path.resolve("docs/versions/conformance.md"), header + result.join("\n") + "\n");
console.log(JSON.stringify({ rows: result.length, grades: Object.fromEntries(counts) }));
