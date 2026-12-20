# Repository map

<!-- One line on what the product is. -->

## Documents

- [Design](docs/design-docs/design.md): what the product must do and why, its components, contracts and flows. Written by `talk-feature`.
- [Plan](docs/exec-plans/active/plan.md): the order of work and its progress. Written by `plan-feature`.
- [PR workflow](docs/pr-workflow.md): how reviews and PRs work.

## Environments

<!-- Each environment where the product is developed, run or tested, what differs between them, and what each one must show. -->

## Design and planning handoff

The parent session calls `talk-feature` and `plan-feature` in turn; they don't call each other. For "design and plan", run `talk-feature`, then `plan-feature` once the user approves the design. For planning alone, start with `plan-feature`.

When `plan-feature` reports a `Design blocker:`, the parent session decides from its reasoning whether the design needs to change. If it does, invoke `talk-feature` again with the blocker, then resume `plan-feature` once the user approves the changed design. If it doesn't, return it to `plan-feature` without invoking `talk-feature`.
