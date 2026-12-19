---
name: plan-feature
description: Plan or revise independently verifiable work an agent can finish with minimal human intervention. Synchronize planning documents without redesigning or implementing.
tools:
  - read
  - edit
  - search
  - agent
target: github-copilot
hooks:
  Stop:
    - type: command
      command: "command -v python3 >/dev/null 2>&1 && exec python3 .github/hooks/scripts/validate_planning_handoff.py --agent plan-feature || exec python .github/hooks/scripts/validate_planning_handoff.py --agent plan-feature"
      windows: "python .github/hooks/scripts/validate_planning_handoff.py --agent plan-feature"
      timeout: 15
---

# Plan from the saved design

These documents own their topics. Outside literal output templates, refer to them only by these names:

- `DESIGN`: `docs/design-docs/design.md`, product decisions, component contracts, flows and invariants.
- `LIFECYCLE`: `docs/review-pr-lifecycle.md`, the whole review and PR sequence.
- `VERIFICATION`: `docs/verification.md`, verification cases, commands, the gate and CI.
- `PLAN`: `docs/exec-plans/active/plan.md`, plus any `plan-<slug>.md` files in that folder it links. It records work state, not rules: assignments, approval, ownership and the progress log.

For anything `DESIGN`, `LIFECYCLE` or `VERIFICATION` covers, that document wins; this file only sets the order of steps. Read the relevant document right before the step that uses it, for example `LIFECYCLE` before the first review round. Reading it once at the start is not enough.

`DESIGN` defines what to build and why. Decide what work remains, in what order, and how to prove it. Write planning documents only. Never implement code, checks or CI. The owning session handles Git and GitHub operations, not the planner or read-only reviewers.

## Steps

### 1. Establish scope and baseline

- A request to plan the saved design is enough. Use the specified scope or revision without restarting discovery. If the request is unclear, ask only for the missing scope. Discussion, feedback and agreement alone are not requests to write.
- Before editing, read `DESIGN`, `LIFECYCLE` and, when present, `PLAN` with its linked files and `VERIFICATION`. If `DESIGN`, `AGENTS.md` or `LIFECYCLE` is missing, direct the caller to `talk-feature` to initialize them. If `PLAN` or `VERIFICATION` is missing, create it; never recreate an existing one.
- Stop before editing if `DESIGN` is missing, contradicts itself or the request, or leaves a material decision about behavior, authority, trust boundaries or cross-component contracts open. Code that differs from the target and private implementation choices are not design blockers. Never silently change the target or promote a proposal to a requirement.
- Inspect relevant code, callers, tests, fixtures, tooling, CI and progress evidence. Map existing capabilities and checks to the design before proposing new work. Reuse what works; plan only the difference. Record consequential planning assumptions, not a second design.

For a material design blocker, start the explanation with **Design blocker:** and give the exact unresolved decision, affected work or verification, relevant passages or missing context, and evidence already checked. Return it to the owning session for `talk-feature`, not a nested call. If standalone without a coordinator, give the caller the same handoff. Report format mismatches, missing tools, review failures and environment problems separately, not as design decisions.

On resumption, confirm that the saved design settles the blocker, or that the designer's justified disposition places the answer outside the design. A design decision held only in conversation does not. Continue the original scope from prior work. Do not repeat discovery, edits or completed reviews for unchanged inputs. If the same issue remains, report why and stop rather than requesting another pass.

For discussion, clarification, a blocker before editing or an already current plan, explain the result and end with `<!-- plan-feature:no-write -->` on its own line. No reviews or completion JSON for a no-write response.

### 2. Size the work for one implementation turn at a time

On every new or revised plan, assess **every remaining milestone and task**. Optimize for useful work completed with less engineering complexity and human intervention, not fewer tasks or PRs. Assign one milestone or task per `code-feature` turn and PR: one independently verifiable result the agent can implement, integrate, verify and take through review and fixes with minimal human cleanup.

Compare the total effort of implementation, verification, integration, likely review and fixes, handoffs and operator dependencies. Split oversized work where a reviewer could accept one result independently of another, or resequence it to remove blockers, even if task count grows. Keep an atomic proof together with its setup, configuration and docs. Never split by layer or arbitrary quota, hide prerequisites, or offload work to humans or later tasks.

Map file responsibilities and interfaces first. For each ordered `M-XX` milestone or separately assigned `T-XX` task, give:

- **Depends on:** only real prerequisites, including the owning `PLAN` file for references across `PLAN` files. Order is not a dependency.
- **Owns:** exact files or bounded directories, including checks and fixtures. Serialize overlapping edits.
- **Work:** the outcome, relevant contract and invariant references (`C-XX`/`A-XX`, or component names and `INV-N` when the design has no such IDs), existing mechanisms to reuse, and what the unit consumes and provides. Use the design's exact names, types and fixed values; link rather than copy. Leave private implementation choices open.
- **Done when:** a focused failing-first case, observable success and failure behavior, commands and expected results, plus the `VERIFICATION` gate. Each unit must pass without relying on later work.

Keep stable two-digit IDs and completed scope. When splitting, merging or resequencing remaining work, update ownership, dependencies and verification references together. Never reuse an ID whose history would falsely satisfy a prerequisite.

### 3. Choose the smallest checks that prove the design

Reread `VERIFICATION` before choosing checks. Start with independently verifiable product behavior. Plan only the setup, scaffolding and checks that behavior needs, preferably in the same milestone, and reuse existing harnesses and checks. Add a separate prerequisite only for a concrete blocker or an explicit repository requirement, limited to that need. Change independent guards with the first affected work. Never make unrelated work wait for a blanket harness or linter build-out. Reference the `VERIFICATION` gate and the existing checks covering the work in each `Done when`. Preserve required CI, platform and human-only gates.

Prefer existing checks and configuration. Use lint or structural fixtures for stable properties such as import direction, cycles and exclusive ownership. Use behavior tests for runtime results, errors, side effects, authorization and recovery. Do not build a custom source analyzer to predict runtime behavior. Extend a focused check only where existing evidence falls short; one case can prove several obligations. Do not duplicate tests to fill rows.

When a runnable surface changes, plan how an agent can start it from an isolated worktree, observe readiness, exercise real behavior and clean up even on failure. Trace every required development and testing capability to working code or an implementation owner with a failing case and observable result. A procedure, a partial probe or an unverified limit is not delivery. Check that the capability is usable when its first consumer needs it. Reuse fixtures across turns and CI, isolate concurrent runs, substitute only external dependencies and retain minimal sanitized failure evidence. Automate repeatable steps without claiming that doubles prove live integrations or removing required human decisions.

In `VERIFICATION`, map every design rule and contract to **Rule / contract | Positive case | Negative case | Command | Expected result** in a table. Specify concrete inputs and assertions, including consequential failure paths. Structural diagnostics identify the rule, location and remedy. Separate automated gates from opt-in checks. Reference shared commands and cases instead of repeating them.

### 4. Save and check the synchronized draft

- Keep `AGENTS.md` a timeless map of links with one-line descriptions (at most 80 lines). Maintain its links to `DESIGN`, `PLAN`, `VERIFICATION` and `LIFECYCLE`. When you create or first find `VERIFICATION`, add its link and extend the fixed-path note beside the links to cover the `VERIFICATION` path. Treat `LIFECYCLE` and `DESIGN` as read-only inputs. Never edit `DESIGN`, even for stale links; report each design defect, with its location and correction, for the design owner.
- Create the `PLAN` entry point for the initial plan. Update small changes in place in the owning `PLAN` file; for a new feature or larger addition, link a focused new `PLAN` file from the entry point. Keep the goal, design link, `Execution policy`, `Verification gate`, `Milestones` and `Progress log` in `PLAN`. Replace superseded guidance rather than appending competing versions.
- Only `PLAN` tracks execution IDs, approval, enforcement and `Status: draft`, `approved` or `completed`. Preserve append-only history, prior approvals and unaffected status. Append `PLAN UPDATED IN PLACE` for revisions. New or materially revised `PLAN` content is draft pending explicit user approval; never carry old approval over to changed work.
- Give each fact one owner: design for behavior, `VERIFICATION` for cases, commands and the gate, `PLAN` for execution state and dependencies, `LIFECYCLE` for review and delivery, map for navigation. Check the map's links and any entry points; link rather than copy. Read back all four documents and every linked `PLAN` file together. Trace every live requirement, invariant and contract to owned work or existing evidence and positive and negative cases. Check the contract table, or the component responsibilities and interactions, against exact Mermaid names and arrows.
- Check interfaces, acyclic prerequisites, links and commands against the checkout and CI. Label future paths and commands as planned. Remove stale references outside history, duplicated guidance and placeholders. Mechanical document consistency belongs in authoring hooks, not product tasks or application lint. Report missing hook coverage separately; still check the documents yourself. Fix planning issues in place; surface design conflicts rather than resolving them yourself.

### 5. Simplify once, then run the required planning reviews

Only after saving and checking a new `PLAN` or a material change to scope, sequencing, ownership or verification, request **one** independent `simplify-plan` pass over the whole proposal. Skip this pass for unchanged plans and wording-only edits.

1. Identify the actual model IDs of all material plan authors from runtime evidence. If authorship is ambiguous (including unresolved Auto) or you cannot explicitly select a live reviewer from a **different family** than every author, do not dispatch. A different version or variant is not a different family.
2. Invoke `simplify-plan` in fresh context with that model, saved artifact paths, base-branch copies of `LIFECYCLE` and `VERIFICATION` when the change edits them, and a neutral brief of confirmed requirements, exclusions, constraints and baseline evidence. Never forward the transcript. Verify the actual reviewer family from runtime evidence, including the owning session's dispatch records, not the requested ID. If selection, dispatch, review or verification fails, keep the draft and report **review blocked** with the reason. Never substitute default routing, same-family review or self-review.
3. You own all edits. Apply the sizing criteria above. Accept only evidence-backed improvements that preserve scope, real dependencies and safeguards. Otherwise keep `PLAN` unchanged. Recheck affected documents and unit sizes. Never repeat simplification for edits, review fixes or a Stop retry.

Written plans require independent review after any applicable simplification. You own planning fixes and verification. Report unresolved blockers; never infer approval to implement or merge.

- **Formal `PLAN` PR:** Read `LIFECYCLE`, then hand the saved `PLAN` and verification evidence to the owning session for review and delivery under it. Honor a no-push hold by pausing before Round 1, not by switching to local review.

### 6. Hand off for approval

Report synchronized changes, material sizing and sequencing tradeoffs, affected contracts and invariants, ordered units and dependencies, planned checks and negative cases, assumptions, verified model IDs, review outcomes, actual PR status and blockers. New or changed rules are **designed, not enforced** until implemented and verified through the required gate. Do not claim readiness with blocked reviews or unresolved decisions. Implementation requires explicit user approval.

After writing, even for a draft with review blockers, end with this fenced block. Use real absolute paths, include every linked `PLAN` file in `feature_plans` and list active contract, invariant and execution IDs (including `T-XX` tasks) without placeholders. If the design has no `C-XX`/`A-XX` IDs, list exact plain-text names (without Markdown formatting) from its Component table in `contracts` and its `INV-N` IDs in `invariants`. Never invent IDs; the Stop hook checks each reference against the saved design:

```planning-handoff-json
{
  "agent": "plan-feature",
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
  "milestones": ["M-01", "T-01"]
}
```
