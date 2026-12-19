# Archon-Lite Repository Map

Archon-Lite is a local-first coding agent with one shared Session interface on Ubuntu 26 Server.

## Design and planning handoff

The owning session dispatches the authors in sequence, not through nested calls or Stop hooks. For "design and plan", run `talk-feature`, then, if unblocked, `plan-feature` on the checked saved design (including an already current one) without asking again. For planning alone start with `plan-feature`. Never advance discussion or design alone into planning.

1. If the planner reports `Design blocker:`, send the issue, original scope, settled decisions, evidence and actual design-write authority to `talk-feature`. Relay only questions that block planning and return the user's answers to the designer.
2. An explicit request to design and plan carries design-write authority through this loop for user-confirmed, in-scope design changes, unless the user holds design edits. The designer first decides whether each answer changes durable design intent, records only that delta without a second prompt, and returns planning, verification, delivery or implementation details to their owner. Planning alone, proposals and generic agreement grant no design-write authority; request permission for any needed change.
3. Resume `plan-feature` once the saved design settles the blocker or the designer justifies that no design change is needed, passing the clarification, disposition, design references and prior work. A proposed default or a design decision held only in conversation is not a resolution. Reuse the same author contexts when available; otherwise pass a concise handoff. Retry once per underlying issue. If unresolved or repeated, surface the blocker and what is still needed instead of cycling.
4. Preserve required checks, reviews and delivery holds. Stop on tool, environment or review failures; never infer plan approval, implementation or merge authority from a handoff.

## Document Map

- [Design](docs/design-docs/design.md) (`DESIGN`): product decisions, assumptions, mechanisms, component contracts, flows and invariants.
- [Execution plan](docs/exec-plans/active/plan.md) (`PLAN`): sequencing, approval, enforcement and progress evidence.
- [Verification](docs/verification.md) (`VERIFICATION`): verification cases, commands, the repository gate, CI and human checks.
- [Review and PR lifecycle](docs/review-pr-lifecycle.md) (`LIFECYCLE`): the whole review and PR sequence, from draft PR to merge.

The `DESIGN`, `VERIFICATION` and `LIFECYCLE` paths are fixed on purpose: custom agents and hooks reference them by exactly these paths. Agents must not rename, move or split these files, add alternative policy files or redirect these links. For `PLAN`, only the `plan.md` entry point and the `docs/exec-plans/active/` folder are fixed; it may link `plan-<slug>.md` files in that folder. Changing a path requires an explicit owner decision and matching updates to every agent definitions block and the hooks.

## Agents

- [talk-feature](.github/agents/talk-feature.agent.md) records design decisions; [simplify-design](.github/agents/simplify-design.agent.md) advises.
- [plan-feature](.github/agents/plan-feature.agent.md) updates `PLAN` and verification cases; [simplify-plan](.github/agents/simplify-plan.agent.md) checks delivery cost and sequencing.
- [code-feature](.github/agents/code-feature.agent.md) implements approved assignments; [simplify-code](.github/agents/simplify-code.agent.md) checks the change for unnecessary complexity.
- [review-design-docs](.github/agents/review-design-docs.agent.md), [review-code-quality](.github/agents/review-code-quality.agent.md) and [review-code-security](.github/agents/review-code-security.agent.md) review written changes.
