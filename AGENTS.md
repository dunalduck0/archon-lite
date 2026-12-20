# Archon-Lite Repository Map & Agent Rules

Archon-Lite is a local-first coding agent with one shared Session interface on Ubuntu 26 Server.

## Review, PR & Merge Policy

For written designs, plans and assigned implementation work, the working session automatically opens or reuses one draft PR from the feature branch to `main` under existing permissions. It drives the [review and PR lifecycle](docs/review-pr-lifecycle.md) through review, fixes and Ready status, then merges only with separate authorization and all merge conditions satisfied. Discussion alone requires neither a PR nor reviews.

## Design and planning handoff

The parent session calls `talk-feature` and `plan-feature` in turn; they don't call each other. For "design and plan", run `talk-feature`, then `plan-feature` once the user approves the design. For planning alone, start with `plan-feature`.

When `plan-feature` reports a `Design blocker:`, the parent session decides from its reasoning whether the design needs to change. If it does, invoke `talk-feature` again with the blocker, then resume `plan-feature` once the user approves the changed design. If it doesn't, return it to `plan-feature` without invoking `talk-feature`.

## Document Map

- [Design](docs/design-docs/design.md): product decisions, assumptions, proposed mechanisms, component contracts, flows and invariants. Start here for runtime behavior; the repository delivery policy above governs contributor PRs.
- [Verification](docs/verification.md): positive and negative cases, [Linux gate](docs/verification.md#repository-gate) and separate human checks. Windows authoring is supported; never weaken checks or substitute local results for the gate.
- [Execution plan](docs/exec-plans/active/plan.md): sole source for sequencing, approval, enforcement and append-only progress evidence.

## Agents

- [talk-feature](.github/agents/talk-feature.agent.md) records design decisions; [simplify-design](.github/agents/simplify-design.agent.md) advises.
- [plan-feature](.github/agents/plan-feature.agent.md) updates the plan and verification cases; [simplify-plan](.github/agents/simplify-plan.agent.md) checks delivery cost and sequencing.
- [code-feature](.github/agents/code-feature.agent.md) implements approved assignments; [simplify-code](.github/agents/simplify-code.agent.md) checks the change for unnecessary complexity.
- Both rounds pair [review-code-security](.github/agents/review-code-security.agent.md) with [review-design-docs](.github/agents/review-design-docs.agent.md) for designs and plans, or [review-code-quality](.github/agents/review-code-quality.agent.md) for implementation. All are read-only.
