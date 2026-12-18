# Archon-Lite Repository Map & Agent Rules

Archon-Lite is a local-first coding agent with one shared Session interface on Ubuntu 26 Server.

## Review, PR & Merge Policy

For a plan or an assigned `code-feature` milestone or task, the working session **automatically opens one draft PR** from its feature branch to `main` under existing push and PR permissions. No additional per-item approval is needed. Keep unrelated work out. Merge requires separate authorization.

This section incorporates the [review and PR lifecycle](docs/review-pr-lifecycle.md) as mandatory policy for both plans and implementations. Follow it instead of local fallback rules: run quality and security in parallel on different model families, post both rounds on the draft, then verify Ready before native review.

## Document Map

- [Design](docs/design-docs/design.md): product decisions, assumptions, proposed mechanisms, component contracts, flows and invariants. Start here for runtime behavior; the repository delivery policy above governs contributor PRs.
- [Verification](docs/verification.md): positive and negative cases, [Linux gate](docs/verification.md#repository-gate) and separate human checks. Windows authoring is supported; never weaken checks or substitute local results for the gate.
- [Execution plan](docs/exec-plans/active/plan.md): sole source for sequencing, approval, enforcement and append-only progress evidence.

## Agents

- [talk-feature](.github/agents/talk-feature.agent.md) records design decisions; [simplify-design](.github/agents/simplify-design.agent.md) advises.
- [plan-feature](.github/agents/plan-feature.agent.md) plans from the saved design.
- [code-feature](.github/agents/code-feature.agent.md) implements assigned work. [Quality](.github/agents/review-code-quality.agent.md) and [security](.github/agents/review-code-security.agent.md) reviewers are read-only.
