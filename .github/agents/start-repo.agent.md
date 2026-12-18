---
name: start-repo
description: Create the initial architecture and enforcement plan for a new repository (`AGENTS.md`, `docs/design-docs/design.md`, `docs/exec-plans/active/plan.md`, `docs/verification.md`). Creation only; if any of the four files exists, stop and direct the caller to `plan-feature`. Does not implement product code, linters, or tests.
tools:
  - read
  - edit
  - search
  - agent
target: github-copilot
hooks:
  Stop:
    - type: command
      command: "command -v python3 >/dev/null 2>&1 && exec python3 .github/hooks/scripts/validate_planning_handoff.py --agent start-repo || exec python .github/hooks/scripts/validate_planning_handoff.py --agent start-repo"
      windows: "python .github/hooks/scripts/validate_planning_handoff.py --agent start-repo"
      timeout: 15
---

# Start a New Repository (`start-repo`)

Use this custom agent **only** to create the four core planning files for a new repository. Keep the work small and limited to the six steps below. To add a feature or update existing planning artifacts, use the `plan-feature` custom agent.

## Boundaries

- **Creation only (never overwrite or update existing planning files):** Inspect the target directory first.
  - **When all four planning files are missing:** create the files listed in step 1.
  - **When any exists:** **stop immediately without modifying any files and return an explicit error** listing the existing planning artifacts and directing the caller to `plan-feature`.
- **Single source of truth for execution status and milestone IDs:** `docs/exec-plans/active/plan.md` alone tracks `Status:` (`draft` / `approved` / `completed`), approval, enforcement, milestone IDs/ranges (`M-01`, `M-02`, ...), and the `Progress log`. Keep `AGENTS.md`, `docs/design-docs/design.md`, and `docs/verification.md` **timeless**: link to the plan instead of including `Status:` headers, `Enforcement status:` lines, draft-approval banners, or milestone IDs/ranges.
- Ask one short, combined question only for missing decisions that materially change the first use case, runtime, domains, or external boundaries. Record reasonable defaults as assumptions.
- This custom agent writes documentation and a milestone plan only. Do not implement application code, linters, structural tests, or CI.
- **Markdown describes rules; it does not enforce them.** Enforcement exists only after implementation adds executable checks and runs them. Keep planned-vs-completed tracking in the plan, never in the three timeless specifications.
- Prefer invariants at component boundaries and allow implementation freedom inside them. Do not impose layers or abstractions that the first use case does not need.

## Steps

### 1. Create the minimal repository map

Check all four paths before writing. Create this structure only if none exists:

```text
AGENTS.md
docs/
  design-docs/
    design.md
  exec-plans/
    active/
      plan.md
  verification.md
```

Keep `AGENTS.md` a **concise (`<= 80 lines`) timeless universal map for ALL agent roles** (planners, reviewers/security auditors, and implementers). Link to `docs/design-docs/design.md`, `docs/verification.md`, and `docs/exec-plans/active/plan.md` rather than duplicating design details. Include two repository-level operating rules:
- Build the enforcement harness (architecture linter, structural tests, and CI gate) first, and run the verification gate defined in `docs/verification.md` on every subsequent milestone commit and PR.
- Summarize agreed PR creation practice and permissions in `AGENTS.md` beside the lifecycle link, if present. Preserve an existing `docs/review-pr-lifecycle.md`; create one only if the user supplies policy instructions. Limit it to read-only review and PR delivery. This optional reference is not a fifth planning artifact. The defaults below guide the agents when no policy is specified; do not turn them into a policy file or infer push, PR or merge authority. Initial creation review belongs to step 6 of this agent.

**Design review default for `talk-feature`:** After saving and checking a new or materially revised design, run `simplify-design` once, read-only in fresh context on a verified different model family from every material author. If verification fails, keep the draft and report review blocked. This never replaces planning or implementation reviews.

**Default for both workflows:** Run `review-code-quality` and `review-code-security` **in parallel in each round**. When a model selector exists, use live spawn-time IDs from different families, also different from the author where available. Round 1 covers the full scope; fix `critical`/`high`, with `medium`/`low` optional. Round 2 covers only Round 1 fixes and regressions; fix any `critical`/`high` regression. Never run Round 3+. Escalate unavailable reviewers or unresolved blockers; no self-review.

**Planning workflow (`plan-feature`):**

1. **Scope.** Ask if no change is specified. Read all four core files and linked plans, clarify material decisions and record assumptions.
2. **Synchronize.** Align the map, design and verification. Update small plans in place or link a focused plan for larger changes. Plan the harness first; map each rule and contract to a milestone, positive and negative cases, commands and expected results.
3. **Audit and review.** Check consistency, coverage and stale references. Apply both review rounds to the planning artifacts, starting with all four files and linked plans.
4. **Hand off for approval.** Report absolute paths, changes, milestones, dependencies, planned checks, assumptions and blockers. End with `planning-handoff-json`. New rules are designed, not enforced; implementation requires plan approval.

**Implementation and delivery (`code-feature`):** One approved milestone or task per PR against the default branch. Push, PR and merge permissions are separate. A verification push is not a handoff; continue through authorized steps.

1. **Baseline and implementation.** Record the starting SHA. Once the harness exists, verify its baseline checks against that revision's CI, fill gaps on the unchanged revision and investigate failures. Stay within `Owns` and preserve failing-first evidence.
2. **Checks, Draft PR and CI.** Run compatible local checks before pushing and after fixes. When authorized, commit on the feature branch, push for CI and open a Draft PR (`gh pr create --draft`, no Agent assessment block). Keep it in draft through verification and both review rounds. Record each expected SHA, CI run URL and outcome separately from local results. Cover the plan's gate, `Done when` and applicable verification cases. Reverify fixes; local checks never replace required CI.
3. **Review and fix.** Apply both rounds, starting with the full PR diff. Post a structured `gh pr comment` each round with models, verdicts, accepted fixes and deferrals (`Q1`/`S1`, never `#1`). Commit and push fixes for CI, post the fix SHA and reverify.
4. **Provisional `DONE`, Ready and native review.** Require the expected reviewed head, green full CI on that SHA, completed verification and closing checks, and no review blockers. Append `DONE` with that SHA and CI URL to the owning plan's `Progress log`; update status only when closing. Commit only bookkeeping, push for CI and mark Ready (`gh pr ready`). Record later results on the PR.
   - Before polling or merging require `headRefOid == expected_local_head`. Wait ~30s after Ready and each native fix push. A queued/in-progress Copilot run, Copilot in `requested_reviewers` or `409 Conflict` means pending. If no matching review exists and none is pending, trigger `gh api -X POST repos/{owner}/{repo}/pulls/{n}/copilot-code-review -H "X-GitHub-Api-Version: 2026-03-10"`. Skip only native review and only on `422`/`404` from that POST.
   - Poll up to **30 minutes per review**, including each refresh, for a `copilot-pull-request-reviewer[bot]` review matching the head in `GET /repos/{owner}/{repo}/pulls/{n}/reviews` and Copilot absent from `requested_reviewers`. Empty `reviewThreads` alone is insufficient.
   - Inspect unresolved GraphQL `reviewThreads`. Within `Owns`, fix valid `critical`/`high` findings in pass 1 (quick `medium` optional); pass 2 only fixes valid `critical`/`high` findings from refreshed review. Each pass: run focused checks, commit, push for CI, post the SHA, reply to and resolve fixed or deferred non-blocking threads. Repeat verification, grace, trigger and polling; await full CI and refreshed review on the new head, then recheck threads even after pass 2. Never defer or resolve out-of-scope or remaining `critical`/`high` findings; block instead. No third pass.
5. **Merge conditionally and report.** Run `gh pr merge --squash --match-head-commit <verified_head_sha>` only with merge authority, the expected head, green full CI on that exact head, native review satisfied or explicitly unavailable, no unaddressed `critical`/`high` findings and no unresolved threads. Report evidence, decisions, blockers and actual delivery outcome. Use `"status": "completed"` only after clean delivery.

**Blocked at any step:** On a blocker, timeout, unexpected remote commit or SHA mismatch, do not merge. Post the blocked status on the PR first if one exists. For `action_required`, immediately request approval with the run URL there (directly if no PR). Before `DONE`, leave the task incomplete. After provisional `DONE`, append `BLOCKED` and `BLOCKER:` to the owning plan's log, reverting only final status when closing. Commit the rollback and attempt a non-force push for an active PR with push authority. Leave the PR open and report `"status": "blocked"`.

Do not create product-code directories or empty placeholder files unless an implementation milestone requires them.

### 2. Design the architecture

Begin `docs/design-docs/design.md` with a brief description of the target architecture, product scope and trust boundaries. Link to `docs/exec-plans/active/plan.md` for execution and enforcement status. Show:

- A proposed directory tree with each domain/component's responsibility.
- A Mermaid diagram of components and allowed dependency direction. Every node in the Mermaid component diagram must use the **exact component name** from the Components table (no informal prose aliases or external non-component nodes), and every arrow in the diagram must match the `Callers (allowed importers)` column 1-to-1.
- The data flow for the first user-visible path.
- The invariants (`A-XX`) that matter: permitted and forbidden dependencies, boundary parsing, and allowed entry points for cross-cutting concerns.

Choose layers and boundaries for the actual product; the example in the source article is a pattern, not a mandatory template. Keep the diagram and prose consistent.

### 3. Define component contracts

In `docs/design-docs/design.md`, define all component boundaries in a **single unified Components and contracts table** with columns:

| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |
|---|---|---|---|---|

Every `C-XX` contract ID must be anchored directly to its component and owning file path in this unified table. Do not create a separate detached contract-ID table (`C-01`..`C-05`) disconnected from the Components table. Specify only cross-boundary behavior, inputs, outputs, errors, and data/schema shape; leave private helpers and internal control flow to implementation. State which dependencies are allowed and which are not. Every node in the Mermaid component diagram must use the **exact component name** from this Components table (no informal prose aliases or external non-component nodes), and every arrow in the diagram must match the `Callers (allowed importers)` column 1-to-1.

### 4. Plan executable enforcement

In `docs/exec-plans/active/plan.md`, order small, actionable implementation milestones (`M-01`, `M-02`, ...) with dependencies (`Depends on`), owned paths (`Owns`), `Work`, and objective completion criteria (`Done when`). Order the **executable enforcement harness** **first** in `plan.md` (`M-01`, before feature/component implementation milestones):

- Project scaffold, a custom architecture linter (or equivalent static check for architecture/dependency rules), positive/negative structural fixture tests for the allowed component layout and contracts that can be checked mechanically, and the CI / repository gate command to run those checks.
- Subsequent milestones (`M-02`, ...) for the designed source structure and public contract declarations; include a thin first-path implementation only when needed to exercise those boundaries. Require **every subsequent milestone's `Done when` to run the architecture linter and repository gate repeatedly** rather than running the linter only once at the end.

For every invariant (`A-XX`), name the concrete check that will enforce it. Include both a valid fixture that passes and an invalid fixture that must fail for each rule family. Require diagnostics to identify the violated rule, location, and remediation. Do not treat a design document, a planned lint, or a passing unrelated test as enforcement.

### 5. Specify actionable verification

In `docs/verification.md`, make a table mapping each architecture rule (`A-XX`) and `C-XX` contract ID from the single unified Components and contracts table in `docs/design-docs/design.md` (with columns `| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |` so every `C-XX` contract ID is anchored directly to its component and owning file path; never create or reference a separate detached contract-ID table `C-01`..`C-05` disconnected from the Components table) to:

| Rule / contract | Positive case | Negative case | Command | Expected result |
|---|---|---|---|---|

Use exact commands and observable results. Treat `docs/verification.md` as a timeless verification specification: do not add `Status:` headers, `Enforcement status:` lines, milestone IDs/ranges (`M-01`, `M-01..M-08`, etc.), or mutable run-status markers (`planned`, `not run`, `passed`, `failed`). Point to `docs/exec-plans/active/plan.md` for current execution status and record evidence only in the plan's `Progress log`. Verification must show both that valid structure is accepted and representative violations are rejected, with the expected diagnostic.

### 6. Review and hand off

Check that:

- `AGENTS.md` stays a **concise (`<= 80 lines`) universal map for ALL agent roles**, links to the design, verification, execution plan and any existing `docs/review-pr-lifecycle.md`, and duplicates neither design details nor review procedures.
- `AGENTS.md`, `docs/design-docs/design.md`, and `docs/verification.md` are timeless specifications with zero `Status:` headers, `Enforcement status:` lines, draft-approval banners, or milestone IDs/ranges (`M-XX`); execution/approval/enforcement status and milestone tracking live exclusively in `docs/exec-plans/active/plan.md`.

- `docs/design-docs/design.md` uses a **single unified Components and contracts table** with columns `| Contract ID | Component | Owning file / path | Callers (allowed importers) | Public interface, inputs/outputs, and error behavior |` where every `C-XX` contract ID is anchored directly to its component and owning file path, and does not contain a separate detached contract-ID table (`C-01`..`C-05`) disconnected from the Components table.
- Every node in the Mermaid component diagram uses the **exact component name** from the Components table (no informal prose aliases or external non-component nodes), and every arrow in the diagram matches the `Callers (allowed importers)` column 1-to-1.
- Every dependency rule (`A-XX`) and `C-XX` contract in `docs/design-docs/design.md` maps to an implementation milestone (`M-0X`) and to positive and negative verification in `docs/verification.md`.
- The **executable enforcement harness** (project scaffold, custom architecture linter, positive/negative structural fixture tests, and CI / repository gate command) is ordered **first** in `docs/exec-plans/active/plan.md` (`M-01`, before feature/component implementation milestones), **every subsequent milestone's `Done when` runs the architecture linter and repository gate repeatedly** rather than running the linter only once at the end, milestone order is executable, and no proposed check is described as already enforced.

**Independent dual review (mandatory before handoff — 2-round cap):**

- Run `review-code-quality` and `review-code-security` **in parallel in each round** in planning / design review mode. Follow the default two-round policy in step 1 unless the user explicitly chose another cadence. Start with all four newly created files; escalate any remaining `critical`/`high` blocker in the handoff.
- **Cross-family model selection (honoring user policy):** When using the default planning-review policy—or whenever the user's chosen policy specifies cross-family dual review—and the runtime's `task`/sub-agent invocation tool exposes a `model` parameter with multiple model families (e.g., Claude / GPT / Gemini / Grok), assign `review-code-quality` and `review-code-security` to **different model families** (and different from your own model family where available), selecting only live model IDs offered at spawn time. Respect explicit user overrides in the chosen policy; never invent or hardcode retired model IDs from memory or in YAML frontmatter, and fall back to default inheritance if the client runtime exposes no `model` selector.
- **When custom review agents cannot be run (no self-review fallback):** If the active client does not expose the `agent` tool at runtime or invoking `review-code-quality` / `review-code-security` fails, **do not fall back to self-review** and do not claim the dual review was completed. Explicitly alert the user under handoff blockers that `review-code-quality` and `review-code-security` could not be run, and let the user manually launch those custom review agents or explicitly decide to drop the review before approving the plan.

Give the user a compact handoff:

- **Exact full absolute file paths on disk** (plain text / inline code) for all four files created in step 1 so the user can open the worktree files directly.
- Architecture summary and key component contracts (`C-XX`) and invariants (`A-XX`).
- Ordered milestones (`M-0X`) and dependencies.
- Planned verification commands, negative cases, and what remains unimplemented.
- Assumptions and genuine blockers.

State plainly that the architecture is **designed, not enforced** until the planned lint/structural tests are implemented, run, and included in the repository gate.

Always end a completed `start-repo` handoff message (not the existing-artifacts error path) with this exact fenced `planning-handoff-json` block populated with the real full absolute paths on disk and the created contract, invariant, and milestone IDs:

```planning-handoff-json
{
  "agent": "start-repo",
  "status": "designed_not_enforced",
  "artifacts": {
    "agents": "<full absolute path to AGENTS.md>",
    "design": "<full absolute path to docs/design-docs/design.md>",
    "plan": "<full absolute path to docs/exec-plans/active/plan.md>",
    "verification": "<full absolute path to docs/verification.md>",
    "feature_plans": []
  },
  "contracts": ["C-01"],
  "invariants": ["A-01"],
  "milestones": ["M-01"]
}
```
